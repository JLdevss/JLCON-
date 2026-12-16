import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { callEngine, type Engine } from '../src/electron/rpc-client.js';

const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });
function serve(handler: http.RequestListener, port = 0): Promise<string> {
  const s = http.createServer(handler);
  servers.push(s);
  return new Promise((r) => s.listen(port, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
}
const fast = { attempts: 5, waitMs: 20 };

describe('window to engine calls', () => {
  it('waits for an engine that is still starting instead of failing', async () => {
    const probe = await serve(() => {});
    const url = probe;
    servers.pop()!.close(); // port now refuses connections
    const port = Number(new URL(url).port);
    let calls = 0;
    const engine: Engine = { connect: async () => ({ url, token: 't' }), alive: () => true };
    setTimeout(() => void serve((req, res) => { calls++; res.end(JSON.stringify({ result: req.headers.authorization })); }, port), 30);
    await expect(callEngine(engine, 'ping', {}, fast)).resolves.toBe('Bearer t');
    expect(calls).toBe(1);
  });

  it('does not send a call twice when the engine is alive and the connection broke mid-call', async () => {
    let calls = 0;
    const url = await serve((req) => { calls++; req.socket.destroy(); });
    const engine: Engine = { connect: async () => ({ url, token: 't' }), alive: () => true };
    await expect(callEngine(engine, 'managerSend', {}, fast)).rejects.toThrow(/não respondeu/);
    expect(calls).toBe(1);
  });

  it('keeps the connection after a slow answer and passes engine errors through', async () => {
    const url = await serve((_req, res) => setTimeout(() => { res.statusCode = 403; res.end(JSON.stringify({ error: 'sem permissão' })); }, 50));
    const engine: Engine = { connect: async () => ({ url, token: 't' }), alive: () => true };
    await expect(callEngine(engine, 'x', {}, fast)).rejects.toThrow('sem permissão');
  });

  it('sends once more after the engine stopped and came back', async () => {
    let alive = true;
    const good = await serve((_req, res) => res.end(JSON.stringify({ result: 'ok' })));
    const bad = await serve((req) => { alive = false; req.socket.destroy(); });
    let first = true;
    const engine: Engine = { connect: async () => { const url = first ? bad : good; first = false; return { url, token: 't' }; }, alive: () => alive };
    await expect(callEngine(engine, 'x', {}, fast)).resolves.toBe('ok');
  });
});
