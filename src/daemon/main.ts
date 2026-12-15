// JL CON runtime: the process that executes agent sessions. Separate from the UI process.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, jlconHome } from '../core/store.js';
import { Service } from '../core/service.js';
import { makeRpc } from './rpc.js';
import { Manager } from '../core/manager.js';
import { codexAdapter } from '../adapters/codex.js';
import { claudeAdapter } from '../adapters/claude.js';
import { scriptedAdapter } from '../adapters/scripted.js';
import { deskClick } from '../adapters/deskcrew.js';
import { locateDeskcrew } from '../adapters/locate.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export async function startDaemon(opts: { home?: string; port?: number; ownerTokenFile?: string } = {}) {
  const home = opts.home ?? jlconHome();
  const store = new Store(home);
  const svc = new Service(store, {
    adapters: { 'codex-cli': codexAdapter, 'claude-code': claudeAdapter, simulated: scriptedAdapter },
    desk: locateDeskcrew() ? { click: deskClick } : undefined,
  });
  const manager = new Manager(svc);
  const rpc = makeRpc(svc, manager);
  const owner = svc.tokens.issue({ role: 'owner', name: 'ui' });
  const operator = svc.tokens.issue({ role: 'operator', name: 'local-operator' });

  const server = http.createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      // Only loopback, and never from a browser page (no CORS, reject Origin headers).
      if (req.headers.origin) return send(403, { error: 'browser origins are not allowed' });
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      let principal = svc.tokens.resolve(token);
      if (!principal) return send(401, { error: 'invalid token' });
      const client = String(req.headers['x-jlcon-client'] || '');
      if (client && principal.role === 'operator') principal = { ...principal, name: client.slice(0, 60) };
      if (req.method === 'POST' && req.url === '/api/rpc') {
        const body = await readBody(req);
        const { method, params } = JSON.parse(body || '{}');
        return send(200, { result: await rpc.call(principal, method, params) });
      }
      if (req.method === 'POST' && req.url === '/api/desk/act') {
        const params = JSON.parse((await readBody(req)) || '{}');
        return send(200, await rpc.call(principal, 'deskAct', params));
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      const err = e as Error & { status?: number };
      return send(err.status ?? 500, { error: err.message });
    }
  });

  await new Promise<void>((r) => server.listen(opts.port ?? 0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}`;
  svc.configure({ url, mcp: { command: process.execPath, args: [path.join(here, 'mcp.mjs')] } });
  svc.start();
  manager.start();

  // Discovery file for the CLI / MCP (operator role). Owner token is NOT written here.
  const info = path.join(home, 'daemon.json');
  fs.writeFileSync(info, JSON.stringify({ url, pid: process.pid, token: operator, startedAt: new Date().toISOString() }), { mode: 0o600 });
  if (opts.ownerTokenFile) fs.writeFileSync(opts.ownerTokenFile, owner, { mode: 0o600 });

  const close = async () => {
    await manager.stop();
    await svc.shutdown();
    server.close();
    try {
      const cur = JSON.parse(fs.readFileSync(info, 'utf8'));
      if (cur.pid === process.pid) fs.unlinkSync(info);
    } catch {
      /* ignore */
    }
  };
  return { url, port, ownerToken: owner, operatorToken: operator, svc, manager, close };
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 5_000_000) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

// Entry point when run as a process (`node dist/daemon.mjs`, or forked by Electron main).
const isMain = !!process.argv[1] && /^daemon.(mjs|js|ts)$/.test(path.basename(process.argv[1]));
if (isMain) {
  startDaemon({ port: arg('--port') ? Number(arg('--port')) : undefined, ownerTokenFile: arg('--owner-token-file') }).then((d) => {
    // When forked by the Electron main process, hand the owner token over IPC (never on disk).
    if (process.send) process.send({ type: 'ready', url: d.url, ownerToken: d.ownerToken });
    else console.log(`JL CON daemon em ${d.url} (home: ${jlconHome()})`);
    const stop = () => d.close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    process.on('disconnect', stop);
  });
}
