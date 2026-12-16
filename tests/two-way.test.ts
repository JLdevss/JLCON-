import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, fork, type ChildProcess } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// End-to-end: real daemon process, real MCP stdio server, real `jlcon` CLI process.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-2way-'));
const env = { ...process.env, JLCON_HOME: home, JLCON_ALLOW_SIMULATED: '1' } as Record<string, string>;
let daemon: ChildProcess;
let ownerToken = '';
let url = '';

function cli(args: string[], extraEnv: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(process.execPath, [path.resolve('dist/jlcon.mjs'), ...args], { env: { ...env, ...extraEnv } }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve(out))),
  );
}

beforeAll(async () => {
  daemon = fork(path.resolve('dist/daemon.mjs'), [], { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const ready = await new Promise<{ url: string; ownerToken: string }>((r) => daemon.once('message', r as never));
  url = ready.url;
  ownerToken = ready.ownerToken;
}, 30000);

afterAll(() => {
  daemon?.disconnect();
  daemon?.kill();
  setTimeout(() => fs.rmSync(home, { recursive: true, force: true }), 500);
});

describe('two-way integration: MCP client creates, CLI finds, task shows on the panel', () => {
  it('MCP → CLI → task → metrics', async () => {
    const mcp = new Client({ name: 'external-ai-test', version: '1' });
    await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [path.resolve('dist/mcp.mjs')], env: { ...env, JLCON_CLIENT: 'mcp:external-ai-test' } }));
    const tools = (await mcp.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['create_agent', 'edit_agent', 'assign_task', 'start_mission', 'pause_mission', 'cancel_mission', 'get_progress', 'read_delivery', 'request_desktop_access', 'list_teams']));

    const created = await mcp.callTool({ name: 'create_agent', arguments: { name: 'Lia', role: 'Pesquisa', provider: 'simulated', color: '#00bcd4', floor: '2º andar' } });
    expect(created.isError).toBeFalsy();
    await mcp.callTool({ name: 'edit_agent', arguments: { id: 'Lia', story: 'Criada por uma IA externa via MCP.', avatar: 'LI' } });

    // Another tool finds the same agent through the CLI
    const listed = JSON.parse(await cli(['agents', '--json']));
    const lia = listed.find((a: { name: string }) => a.name === 'Lia');
    expect(lia).toMatchObject({ role: 'Pesquisa', story: 'Criada por uma IA externa via MCP.', createdBy: 'mcp:external-ai-test', color: '#00bcd4' });

    // It receives a task (via CLI) and runs
    const m = JSON.parse(await cli(['mission', 'create', '--title', 'Teste mão dupla', '--goal', 'provar MCP+CLI', '--json']));
    // scripted provider needs a script; assign via MCP using assign_task is AI-only, so give a prompt and use rpc directly for the script
    const r = await fetch(url + '/api/rpc', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'assignTask', params: { missionId: m.id, agentId: lia.id, title: 'Escrever NOTAS.md', prompt: 'x', script: [{ write: { path: 'NOTAS.md', content: '# notas\n' } }, { message: 'NOTAS.md escrito' }] } }),
    });
    const task = (await r.json()).result;
    await cli(['mission', 'start', m.id]);
    let delivery: { task: { status: string; result?: { files: { path: string }[] } } } | undefined;
    for (let i = 0; i < 100; i++) {
      const d = await mcp.callTool({ name: 'read_delivery', arguments: { id: task.id } });
      delivery = JSON.parse((d.content as { text: string }[])[0].text);
      if (delivery!.task.status === 'done' || delivery!.task.status === 'failed') break;
      await new Promise((res) => setTimeout(res, 200));
    }
    expect(delivery!.task.status).toBe('done');
    expect(delivery!.task.result!.files.map((f) => f.path)).toEqual(['NOTAS.md']);
    const metrics = JSON.parse(await cli(['metrics', '--mission', m.id, '--json']));
    expect(metrics.find((x: { agentId: string }) => x.agentId === lia.id).tasksDone).toBe(1);
    await mcp.close();
  }, 60000);

  it('MCP clients can request desktop access but not approve it', async () => {
    const out = await cli(['whoami', '--json']);
    expect(JSON.parse(out).role).toBe('operator');
    const r = await fetch(url + '/api/rpc', {
      method: 'POST',
      headers: { authorization: `Bearer ${JSON.parse(fs.readFileSync(path.join(home, 'daemon.json'), 'utf8')).token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'decideDesk', params: { id: 'x', decision: 'granted' } }),
    });
    expect(r.status).toBe(403);
  });

  it('rejects requests from browser origins and bad tokens', async () => {
    const r1 = await fetch(url + '/api/rpc', { method: 'POST', headers: { origin: 'https://evil.example', authorization: `Bearer ${ownerToken}` }, body: '{}' });
    expect(r1.status).toBe(403);
    const r2 = await fetch(url + '/api/rpc', { method: 'POST', headers: { authorization: 'Bearer nope' }, body: '{}' });
    expect(r2.status).toBe(401);
  });
});
