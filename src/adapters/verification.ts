import path from 'node:path';

/** Never accept an arbitrary executable or extra arguments from the RPC caller. */
export function assertVerificationCommand(cmd: unknown): asserts cmd is ['node', '--test'] {
  if (!Array.isArray(cmd) || cmd.length !== 2 || cmd[0] !== 'node' || cmd[1] !== '--test') {
    throw Object.assign(new Error('Verificação não permitida. Use apenas node --test.'), { status: 400 });
  }
}

/** Use the bundled runtime and keep the verifier away from session tokens, credential
 * variables and shell commands. Node's permissions are a guardrail, not an OS sandbox. */
export function verificationSpec(cwd: string, cmd: readonly string[]) {
  assertVerificationCommand(cmd);
  const root = path.resolve(cwd);
  if (root.includes('*')) throw new Error('Pasta de verificação inválida.');
  const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: '1' };
  for (const k of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ']) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  return {
    command: process.execPath,
    args: ['--permission', `--allow-fs-read=${root}`, '--experimental-test-isolation=none', '--test-reporter=tap', '--test'],
    env,
  };
}
