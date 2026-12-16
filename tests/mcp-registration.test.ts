import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { backupConfig, configFileFor, hasJlconRow, matchesRegistration } from '../src/adapters/mcp-connect.js';

describe('MCP labels', () => {
  it('reads full Codex, Claude and Gemini lists, including colour sequences', () => {
    expect(hasJlconRow('demo  previous\n'.repeat(500) + 'jlcon  node  mcp.mjs')).toBe(true);
    expect(hasJlconRow('\x1b[32mjlcon\x1b[0m: node')).toBe(true);
    expect(hasJlconRow('  ○ jlcon: node')).toBe(true);
  });

  it('does not claim another server by its prefix or a word in its command', () => {
    expect(hasJlconRow('jlcon-old: node\nother: jlcon mcp\n○ jlcon.beta: node')).toBe(false);
  });
});

describe('MCP registration files', () => {
  const temp = fs.realpathSync(os.tmpdir());
  let home: string, env: Record<string, string>;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(temp, 'jlcon-mcp-test-'));
    env = {
      HOME: home, USERPROFILE: home, GEMINI_CLI_HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'),
    };
  });
  afterEach(() => {
    if (path.dirname(home) !== temp || !path.basename(home).startsWith('jlcon-mcp-test-') || fs.realpathSync(home) !== home)
      throw new Error('Unexpected test path');
    fs.rmSync(home, { recursive: true, force: true });
  });

  it.each(['claude-code', 'gemini-cli'] as const)('preserves a renamed or replaced %s entry', async (provider) => {
    const config = configFileFor(provider, env);
    expect(config.startsWith(home + path.sep)).toBe(true);
    fs.mkdirSync(path.dirname(config), { recursive: true });
    const launch = { command: 'runtime', args: ['JL CON/mcp.mjs'], env: {
      JLCON_HOME: home, JLCON_TOKEN_FILE: 'client.token', JLCON_CLIENT: 'ai:test', ELECTRON_RUN_AS_NODE: '1',
    } };
    const write = (record: unknown) => fs.writeFileSync(config, JSON.stringify({ mcpServers: { jlcon: record } }));
    write(launch);
    expect(await matchesRegistration(provider, launch, env)).toBe(true);
    for (const other of [
      { ...launch, command: 'another' }, { ...launch, args: ['other.mjs'] },
      { ...launch, env: { ...launch.env, JLCON_TOKEN_FILE: 'different.token' } },
      { ...launch, env: { ...launch.env, JLCON_CLIENT: 'ai:other' } }, undefined,
    ]) {
      write(other);
      expect(await matchesRegistration(provider, launch, env)).toBe(false);
    }
    fs.writeFileSync(config, '{');
    expect(await matchesRegistration(provider, launch, env)).toBe(false);
  });

  it('keeps distinct snapshots private and preserves their bytes', () => {
    const config = configFileFor('codex-cli', env);
    expect(config.startsWith(home + path.sep)).toBe(true);
    expect(backupConfig(home, 'codex-cli', env)).toBeUndefined();
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, '# first\r\n');
    const first = backupConfig(home, 'codex-cli', env)!;
    fs.writeFileSync(config, '# second\n');
    const second = backupConfig(home, 'codex-cli', env)!;
    expect(fs.readFileSync(first, 'utf8')).toBe('# first\r\n');
    expect(fs.readFileSync(second, 'utf8')).toBe('# second\n');
    if (process.platform === 'win32') {
      const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const onlyOwner = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
        '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; ' +
        '$rules = [IO.File]::GetAccessControl($env:PROBE).GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]); ' +
        '($rules.Count -eq 1) -and ($rules[0].IdentityReference.Value -eq $sid)'],
      { env: { ...env, SystemRoot: process.env.SystemRoot, TEMP: home, TMP: home, PROBE: first }, windowsHide: true, encoding: 'utf8', timeout: 8000 });
      expect(onlyOwner.trim()).toBe('True');
    } else {
      expect(fs.statSync(path.dirname(first)).mode & 0o777).toBe(0o700);
      expect(fs.statSync(first).mode & 0o777).toBe(0o600);
    }
  }, 15000);
});
