// Stand-alone process used by the SCRIPTED (non-AI) test provider. One process = one session.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { ScriptStep } from '../core/types.js';

const out = (o: Record<string, unknown>) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function desk(window: string, target: string): Promise<unknown> {
  const url = process.env.JLCON_URL;
  const tokenFile = process.env.JLCON_TOKEN_FILE;
  if (!url || !tokenFile) throw new Error('no JL CON scoped token for desktop actions');
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  const r = await fetch(url + '/api/desk/act', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ window, action: 'click', target }),
  });
  const j = (await r.json()) as Record<string, unknown>;
  if (!r.ok) throw new Error(String(j.error ?? r.status));
  return j;
}

async function main() {
  const { script } = JSON.parse(await readStdin()) as { script: ScriptStep[] };
  const root = process.cwd();
  let messages: string[] = [];
  for (const step of script) {
    if ('sleep' in step) await sleep(step.sleep);
    else if ('message' in step) {
      messages.push(step.message);
      out({ action: 'message', data: { text: step.message } });
    } else if ('write' in step) {
      const p = path.resolve(root, step.write.path);
      if (!p.startsWith(root)) throw new Error('write outside worktree refused');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, step.write.content);
      out({ kind: 'artifact', action: 'file_change', data: { changes: [{ path: step.write.path, kind: 'write' }] } });
    } else if ('run' in step) {
      out({ action: 'command', data: { command: [step.run.command, ...step.run.args].join(' '), phase: 'started' } });
      const code = await new Promise<number>((res) =>
        execFile(step.run.command === 'node' ? process.execPath : step.run.command, step.run.args, { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true }, (e) =>
          res(e ? ((e as { code?: number }).code ?? 1) : 0),
        ),
      );
      out({ action: 'command', data: { command: [step.run.command, ...step.run.args].join(' '), phase: 'completed', exitCode: code } });
    } else if ('desk' in step) {
      out({ action: 'desk_request', data: { window: step.desk.window, target: step.desk.target } });
      const r = await desk(step.desk.window, step.desk.target);
      out({ action: 'desk_result', data: r as Record<string, unknown> });
    }
  }
  out({ type: 'done', summary: messages.at(-1) ?? 'script finished' });
}

main().catch((e) => {
  out({ type: 'fail', error: String(e?.message ?? e) });
  process.exit(1);
});
