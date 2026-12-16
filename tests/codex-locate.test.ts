import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { locateCodex, parseRegistryPath, shimTarget } from '../src/adapters/locate.js';

const osQuery = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFileSync: osQuery }));

let root: string;
function file(rel: string, text = 'placeholder, never executed') {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, { mode: 0o755 });
  return p;
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-locate-'));
  vi.spyOn(os, 'homedir').mockReturnValue(root);
  for (const name of ['PATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles']) vi.stubEnv(name, path.join(root, name));
  for (const name of ['JLCON_CODEX_PATH', 'NPM_CONFIG_PREFIX', 'PNPM_HOME', 'NVM_SYMLINK']) vi.stubEnv(name, undefined);
  osQuery.mockReset().mockReturnValue('');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('codex discovery', () => {
  it('reads the PATH a new terminal would see from `reg query` output', () => {
    const out = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %APPDATA%\\npm;C:\\Tools;;%MISSING%\\bin\r\n\r\n';
    expect(parseRegistryPath(out, { appdata: 'C:\\Users\\jg\\AppData\\Roaming' })).toEqual(['C:\\Users\\jg\\AppData\\Roaming\\npm', 'C:\\Tools']);
    expect(parseRegistryPath('ERROR: The system was unable to find the specified registry key or value.')).toEqual([]);
  });

  it('follows a pnpm/nvm style shim whose package is not next to it', () => {
    const js = file('store/.pnpm/@openai+codex@1.0.0/node_modules/@openai/codex/bin/codex.js');
    const shim = file('bin/codex.cmd', '@SETLOCAL\r\n"%~dp0\\..\\store\\.pnpm\\@openai+codex@1.0.0\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
    expect(shimTarget(shim, '@openai/codex/bin/codex.js')).toBe(js);
    const npmShim = file('npm/codex.cmd', '"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*');
    const npmJs = file('npm/node_modules/@openai/codex/bin/codex.js');
    expect(shimTarget(npmShim, '@openai/codex/bin/codex.js')).toBe(npmJs);
    // a shim pointing at some other script is not taken for Codex
    const other = file('x/codex.cmd', '"%~dp0\\evil.js" %*');
    file('x/evil.js');
    expect(shimTarget(other, '@openai/codex/bin/codex.js')).toBeUndefined();
  });

  it('finds Codex on the PATH and runs an npm install through node, never through the shim', () => {
    const bin = path.join(root, 'PATH');
    if (process.platform === 'win32') {
      file('PATH/codex.cmd', '"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*');
      const js = file('PATH/node_modules/@openai/codex/bin/codex.js');
      expect(locateCodex()).toMatchObject({ path: js, prefixArgs: [js] });
    } else {
      const exe = file('PATH/codex');
      expect(locateCodex()).toMatchObject({ path: exe, command: exe, prefixArgs: [] });
    }
    expect(fs.existsSync(bin)).toBe(true);
  });
});
