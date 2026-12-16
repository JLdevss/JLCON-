import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { childEnvironment } from '../src/adapters/process.js';
import { assertVerificationCommand, verificationSpec } from '../src/adapters/verification.js';
import { createDisposableRepo } from '../src/git/workspace.js';
import { workspaceFile } from '../src/git/workspace-path.js';

const dirs: string[] = [];
function fixture() {
  const dir = fs.mkdtempSync(path.resolve('tests', 'jlcon-isolated-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    if (path.dirname(dir) !== path.resolve('tests') || !path.basename(dir).startsWith('jlcon-isolated-')) throw new Error('Unexpected fixture directory');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

describe('execution boundaries', () => {
  it('passes only the provider credential explicitly supplied for this child', () => {
    const source = { Path: 'local', SystemRoot: 'win', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: 'unexpected',
      OPENAI_API_KEY: 'other', GOOGLE_API_KEY: 'ambient', GEMINI_API_KEY: 'ambient', JLCON_TOKEN: 'owner', unknown: 'private' };
    const shared = { Path: 'local', SystemRoot: 'win', ELECTRON_RUN_AS_NODE: '1' };
    expect(childEnvironment({}, source)).toEqual(shared);
    expect(childEnvironment({ GEMINI_API_KEY: 'scoped' }, source)).toEqual({ ...shared, GEMINI_API_KEY: 'scoped' });
    expect(source.GEMINI_API_KEY).toBe('ambient');
  });

  it('validates the entire seed before creating any files', async () => {
    const parent = fixture();
    const root = path.join(parent, 'repo');
    await expect(createDisposableRepo(root, { 'valid.txt': 'ok', '../outside.txt': 'invalid' })).rejects.toMatchObject({ status: 400 });
    expect(fs.readdirSync(parent)).toEqual([]);
    expect(workspaceFile(root, './src/form.js')).toBe(path.join(root, 'src', 'form.js'));
    for (const bad of ['../repo-2/x', '..\\repo-2\\x', 'a/../../b', '/x', 'C:relative', 'C:\\x', '\\\\server\\folder', '.Git/config',
      '.git. /config', 'git~1/hooks', 'notes.txt:alternate', 'dir/NUL.txt', 'aux', 'file.', '', '.']) {
      expect(() => workspaceFile(root, bad)).toThrow(/Caminho/);
    }
  });

  it('rejects a directory link or a file shared with another directory', () => {
    const parent = fixture();
    const root = path.join(parent, 'repo');
    const sibling = path.join(parent, 'other');
    fs.mkdirSync(root);
    fs.mkdirSync(sibling);
    fs.symlinkSync(sibling, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(path.join(sibling, 'file.txt'), 'ok');
    fs.linkSync(path.join(sibling, 'file.txt'), path.join(root, 'linked.txt'));
    expect(() => workspaceFile(root, 'linked/file.txt')).toThrow(/Caminho/);
    expect(() => workspaceFile(root, 'linked.txt')).toThrow(/Caminho/);
  });

  it('accepts only the built-in verifier, with no caller-supplied flags', () => {
    expect(() => assertVerificationCommand(['node', '--test'])).not.toThrow();
    for (const cmd of [[], null, 'node --test', ['other', '--test'], ['node', '-e', 'x'], ['node', '--test', 'extra']]) {
      expect(() => assertVerificationCommand(cmd)).toThrow(/não permitida/);
    }
  });

  it('runs local Node tests without ambient keys, subprocess permission or filesystem writes', () => {
    const cwd = fixture();
    fs.writeFileSync(path.join(cwd, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(cwd, 'guard.test.js'), [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('guards', () => {",
      "  assert.equal(process.permission.has('fs.read', process.cwd()), true);",
      "  assert.equal(process.permission.has('fs.write', process.cwd()), false);",
      "  assert.equal(process.permission.has('child'), false);",
      "  assert.equal(process.env.JLCON_TOKEN_FILE, undefined);",
      '});',
    ].join('\n'));
    const { command, args, env } = verificationSpec(cwd, ['node', '--test']);
    const result = execFileSync(command, args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    expect(result).toContain('# tests 1');
    expect(result).toContain('# pass 1');
  }, 15000);
});
