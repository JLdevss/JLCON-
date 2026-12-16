import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { defaultScanRoots, fullScanRoots, isAllowedToolPath, scanFolders, TARGETS } from '../src/adapters/discover.js';
import { locateCodex, locateGrok, locateHermes } from '../src/adapters/locate.js';

const osQuery = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFileSync: osQuery }));

const win = process.platform === 'win32';
const binary = (name: string) => name + (win ? '.exe' : '');
let root: string;
function fixture(...parts: string[]) {
  const p = path.join(root, ...parts);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'placeholder, never executed', { mode: 0o755 });
  return p;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(process.cwd(), '.cli-discovery-'));
  vi.spyOn(os, 'homedir').mockReturnValue(root);
  for (const name of ['PATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramData']) vi.stubEnv(name, path.join(root, name));
  for (const name of ['NPM_CONFIG_PREFIX', 'PNPM_HOME', 'NVM_HOME', 'NVM_SYMLINK', ...TARGETS.map((t) => t.env)]) vi.stubEnv(name, undefined);
  osQuery.mockReset().mockReturnValue('');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe('local CLI inventory', () => {
  it('deduplicates roots, identifies npm entry points and keeps other tools in inventory only', () => {
    const codex = fixture('npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    fixture('npm', 'node_modules', 'unrelated', binary('codex'));
    for (const name of ['copilot', 'aider', 'cursor-agent', 'opencode', 'qwen']) fixture('bin', binary(name));
    const result = scanFolders([root, root, path.join(root, 'npm')]);
    expect(result.truncated).toBe(false);
    expect(result.found).toHaveLength(6);
    expect(result.found.filter((f) => f.usable)).toEqual([expect.objectContaining({ provider: 'codex-cli', kind: 'npm', path: codex })]);
    expect(result.found.filter((f) => f.detectionOnly)).toHaveLength(5);
    expect(isAllowedToolPath('copilot', path.join(root, 'bin', binary('copilot')))).toBe(false);
    expect(isAllowedToolPath('gemini-cli', codex)).toBe(false);
    expect(isAllowedToolPath('codex-cli', fixture('untrusted', 'codex.js'))).toBe(false);
    expect(isAllowedToolPath('codex-cli', fixture('untrusted', 'codex.cmd'))).toBe(false);
    expect(process.env.JLCON_CODEX_PATH).toBeUndefined();
    expect(osQuery.mock.calls.filter((c) => String(c[0]).endsWith('powershell.exe'))).toHaveLength(0);
  });

  it('ignores browser data, keys, linked roots and npm package junctions, even when requested directly', () => {
    for (const folder of ['User Data', '.ssh', 'Keychains', 'Mozilla', 'Local Storage', 'Profiles']) fixture('scan', folder, binary('claude'));
    const outside = fixture('private', 'bin', 'codex.js');
    fixture('private', binary('hermes'));
    const pkg = path.join(root, 'scan', 'node_modules', '@openai', 'codex');
    fs.mkdirSync(path.dirname(pkg), { recursive: true });
    fs.symlinkSync(path.join(root, 'private'), pkg, win ? 'junction' : 'dir');
    expect(scanFolders([path.join(root, 'scan'), pkg, path.join(root, 'scan', '.ssh')]).found).toEqual([]);
    expect(isAllowedToolPath('codex-cli', path.join(pkg, 'bin', path.basename(outside)))).toBe(false);
    expect(isAllowedToolPath('hermes', path.join(pkg, binary('hermes')))).toBe(false);
  });

  it('reports limits and missing folders and finds native tools without spawning them', () => {
    const hermes = fixture('PATH', binary('hermes'));
    const grok = fixture('PATH', binary('grok'));
    expect(scanFolders([root], { maxDirs: 1 }).truncated).toBe(true);
    expect(scanFolders([root], { maxDepth: 0 }).truncated).toBe(true);
    expect(scanFolders([root], { maxMs: 0 }).truncated).toBe(true);
    expect(scanFolders([path.join(root, 'missing')]).skippedDirs).toBe(1);
    expect(locateHermes()?.path).toBe(hermes);
    expect(locateGrok()?.path).toBe(grok);
    expect(osQuery.mock.calls.filter((c) => String(c[0]).endsWith('powershell.exe'))).toHaveLength(0);
  });

  it.runIf(win)('resolves the Store package without PATH and inventories the Claude bundle, using only mocked OS metadata', () => {
    const app = 'OpenAI.Codex_26.1.2.0_x64__2p2nqsd0c76g0';
    const codex = fixture('WindowsApps', app, 'app', 'resources', 'codex.exe');
    fixture('WindowsApps', app, 'app', 'Codex.exe');
    const claude = fixture('LOCALAPPDATA', 'Claude-Data', 'account', 'claude-code', '1.0', 'build', 'claude.exe');
    const prefix = path.parse(root).root;
    osQuery.mockImplementation((_exe: string, args: string[]) => args.at(-1)?.includes('Get-AppxPackage') ? path.join(root, 'WindowsApps', app) + '\r\n' : prefix + '\r\n');
    expect(locateCodex()).toMatchObject({ path: codex, command: codex, prefixArgs: [] });
    const roots = defaultScanRoots();
    expect(roots).toContain(path.dirname(codex));
    expect(roots).toContain(path.dirname(claude));
    expect(fullScanRoots()).toContain(prefix);
    const found = scanFolders(roots.filter((p) => p.startsWith(root))).found;
    expect(found.map((f) => f.path)).toEqual(expect.arrayContaining([codex, claude]));
    expect(osQuery.mock.calls.every((c) => /(powershell|reg)\.exe$/.test(c[0]) && c[2].windowsHide && !c[2].shell)).toBe(true);
  });
});
