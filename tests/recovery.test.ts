import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/core/store.js';
import { startDaemon } from '../src/daemon/main.js';

const homes: string[] = [];
function profile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-recovery-'));
  homes.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of homes.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

it.each(['zero', 'missing', 'invalid'])('restores a %s profile without reactivating permissions or missions', (mode) => {
  const dir = profile();
  const s = new Store(dir);
  Object.assign(s.state, { missions: [{ id: 'old', status: 'running' }], grants: [{ id: 'g', status: 'granted' }], clients: [{ name: 'cli' }] });
  s.state.settings.autoApprove = { enabled: true };
  s.save();
  s.state.settings.maxGlobalSessions = 3;
  s.save();
  const file = path.join(dir, 'state.json');
  if (mode === 'missing') fs.unlinkSync(file);
  else fs.writeFileSync(file, mode === 'zero' ? Buffer.alloc(335115) : '{"version":1}');
  const restored = new Store(dir);
  expect(restored.state.settings).toMatchObject({ maxGlobalSessions: 8, autoApprove: { enabled: false } });
  expect(restored.state.clients).toEqual([]);
  expect(restored.state.missions[0].status).toBe('paused');
  expect(restored.state.grants[0].status).toBe('revoked');
  expect(fs.readdirSync(dir).filter(n => n.includes('.corrupt_'))).toHaveLength(mode === 'missing' ? 0 : 1);
  expect(new Store(dir).events().filter(e => e.action === 'state_recovered')).toHaveLength(1);
});

it('leaves both damaged copies and future schemas untouched', () => {
  const dir = profile();
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, '{');
  fs.writeFileSync(path.join(dir, 'state.backup.json'), 'broken');
  expect(() => new Store(dir)).toThrow(/Histórico inválido/);
  expect(fs.readFileSync(file, 'utf8')).toBe('{');
  fs.writeFileSync(file, '{"version":2}');
  expect(() => new Store(dir)).toThrow(/mais recente/);
});

it('avoids idle rewrites and keeps events on both sides of a torn log line', () => {
  const dir = profile();
  const s = new Store(dir);
  s.save();
  const event = { kind: 'action' as const, action: 'alive', data: {}, measured: true };
  s.emit(event);
  fs.appendFileSync(path.join(dir, 'events.jsonl'), '{"ts":');
  for (const name of ['state.json', 'state.backup.json']) fs.utimesSync(path.join(dir, name), 100, 100);
  const again = new Store(dir);
  again.save();
  again.emit(event);
  expect(new Store(dir).events()).toHaveLength(2);
  for (const name of ['state.json', 'state.backup.json']) expect(fs.statSync(path.join(dir, name)).mtimeMs).toBe(100000);
});

it('keeps a single MCP client through offline startup, restart, credential rotation and removal', async () => {
  const home = profile();
  const tokenFile = path.join(home, 'test.token');
  const env: Record<string, string> = { ...process.env, JLCON_HOME: home, JLCON_TOKEN_FILE: tokenFile };
  delete env.JLCON_URL;
  delete env.JLCON_TOKEN;
  const client = new Client({ name: 'recovery', version: '1' });
  let engine: Awaited<ReturnType<typeof startDaemon>> | undefined;
  const who = () => client.callTool({ name: 'whoami', arguments: {} });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.resolve('dist/mcp.mjs')], env }));
    expect(JSON.stringify(await who())).toContain('Abra o aplicativo');
    engine = await startDaemon({ home });
    fs.writeFileSync(tokenFile, engine.operatorToken);
    expect((await who()).isError).toBeFalsy();
    await engine.close();
    engine = undefined;
    expect((await who()).isError).toBe(true);
    engine = await startDaemon({ home });
    expect((await who()).isError).toBe(true);
    fs.writeFileSync(tokenFile, engine.operatorToken);
    expect((await who()).isError).toBeFalsy();
    fs.unlinkSync(tokenFile);
    expect(JSON.stringify(await who())).toContain('Credencial');
  } finally {
    await client.close();
    await engine?.close();
  }
}, 30000);
