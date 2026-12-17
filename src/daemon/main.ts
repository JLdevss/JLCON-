import { sendIpc } from '../core/ipc.js';
import { apiAdapters } from '../adapters/api.js';
// JL CON runtime: the process that executes agent sessions. Separate from the UI process.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { Store, jlconHome } from '../core/store.js';
import { Service, type SecretSource } from '../core/service.js';
import { geminiAdapter } from '../adapters/gemini.js';
import { hermesAdapter } from '../adapters/hermes.js';
import { grokAdapter } from '../adapters/grok.js';
import { makeRpc } from './rpc.js';
import { Manager } from '../core/manager.js';
import { codexAdapter } from '../adapters/codex.js';
import { claudeAdapter } from '../adapters/claude.js';
import { scriptedAdapter } from '../adapters/scripted.js';
import { deskClick, deskRun } from '../adapters/deskcrew.js';
import { locateDeskcrew } from '../adapters/locate.js';
import { applyToolPaths } from '../adapters/discover.js';
export { SAMPLE_SEED, SAMPLE_ROLES } from '../core/sample.js';
export { mergeInto, addWorktree } from '../git/workspace.js';
export { verificationSpec } from '../adapters/verification.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const UI_FILES: Record<string, string> = { '': 'text/html; charset=utf-8', 'index.html': 'text/html; charset=utf-8', 'renderer.js': 'text/javascript; charset=utf-8', 'styles.css': 'text/css; charset=utf-8', 'jl-mark.png': 'image/png', 'jl-mark.svg': 'image/svg+xml', 'jl-con-sign.png': 'image/png', 'jl-mascot.png': 'image/png' };
const UI_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** Vault reads go to the Electron main process over the fork IPC channel (the daemon never stores keys). */
export function ipcSecrets(channel: NodeJS.Process = process): SecretSource | undefined {
  if (!channel.send) return undefined;
  let n = 0;
  const pending = new Map<string, (value?: unknown) => void>();
  const onMessage = (message: { type?: string; id?: string; value?: unknown }) => {
    if (message?.type === 'secret' && message.id) pending.get(message.id)?.(message.value);
  };
  const disconnected = () => {
    for (const finish of pending.values()) finish();
  };
  function ask(type: 'secret-get' | 'secret-has', name: string): Promise<unknown> {
    if (!channel.connected) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const id = 's' + ++n;
      const finish = (value?: unknown) => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        if (!pending.size) {
          channel.off('message', onMessage);
          channel.off('disconnect', disconnected);
        }
        resolve(value);
      };
      const timer = setTimeout(finish, 5000);
      if (!pending.size) {
        channel.on('message', onMessage);
        channel.once('disconnect', disconnected);
      }
      pending.set(id, finish);
      sendIpc(channel, { type, id, name }, (sent) => { if (!sent) finish(); });
    });
  }
  return {
    get: async (name) => {
      const value = await ask('secret-get', name);
      return typeof value === 'string' ? value : undefined;
    },
    has: async (name) => (await ask('secret-has', name)) === true,
  };
}

export async function startDaemon(opts: { home?: string; port?: number; ownerTokenFile?: string; web?: { dir: string }; secrets?: SecretSource; allowSimulated?: boolean } = {}) {
  const home = opts.home ?? jlconHome();
  const store = new Store(home);
  if (opts.allowSimulated || process.env.JLCON_TOUR || process.env.JLCON_SHOTS) store.state.settings.setupPending=false;
  applyToolPaths(store.state.settings.toolPaths);
  const svc = new Service(store, {
    // The scripted (non-AI) test provider exists only for automated tests and the UI tour, never in normal use.
    adapters: { ...apiAdapters, 'codex-cli': codexAdapter, 'claude-code': claudeAdapter, 'gemini-cli': geminiAdapter, hermes: hermesAdapter, 'grok-build': grokAdapter, ...((opts.allowSimulated ?? process.env.JLCON_ALLOW_SIMULATED === '1') ? { simulated: scriptedAdapter } : {}) },
    secrets: opts.secrets,
    desk: locateDeskcrew() ? { click: deskClick, run: deskRun } : undefined,
  });
  const manager = new Manager(svc);
  const rpc = makeRpc(svc, manager);
  const owner = svc.tokens.issue({ role: 'owner', name: 'ui' });
  const operator = svc.tokens.issue({ role: 'operator', name: 'local-operator' });

  // Web mode: a single-use pairing code (5 min) is exchanged for an HttpOnly, SameSite=Strict session cookie
  // that maps to an owner token held only in this process. RPC from the page must also come from this exact
  // origin and Host and carry x-jlcon-client: web-ui (a custom header, so cross-site pages cannot send it).
  const web = opts.web ? { dir: opts.web.dir, pair: randomBytes(18).toString('base64url'), pairUntil: Date.now() + 5 * 60_000, sessions: new Map<string, string>() } : undefined;
  let origin = '';
  const page = (res: http.ServerResponse, status: number, msg: string) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': UI_CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>JL CON</title><body style="font:16px system-ui;background:#0e1014;color:#e8eaee;padding:40px"><h2>JL CON</h2><p>${msg}</p>`);
  };
  /** true = response sent; string = owner token for an authorised web RPC; false = not a web request. */
  function serveWeb(req: http.IncomingMessage, res: http.ServerResponse): true | string | false {
    if (!web) return false;
    const u = new URL(req.url ?? '/', origin);
    const isWeb = u.pathname === '/ui' || u.pathname.startsWith('/ui/') || (u.pathname === '/api/rpc' && req.headers['x-jlcon-client'] === 'web-ui');
    if (!isWeb) return false;
    if (req.headers.host !== origin.replace('http://', '')) return (page(res, 403, 'Host inválido.'), true);
    const sid = /(?:^|;\s*)jlc_web=([A-Za-z0-9_-]+)/.exec(String(req.headers.cookie ?? ''))?.[1];
    const owner = sid ? web.sessions.get(sid) : undefined;
    if (req.method === 'GET' && u.pathname === '/ui/pair') {
      const code = u.searchParams.get('code') ?? '';
      if (!web.pair || code !== web.pair || Date.now() > web.pairUntil) return (page(res, 403, 'Link de pareamento inválido, expirado ou já usado. Rode <code>npm run web</code> de novo.'), true);
      web.pair = ''; // single use
      const id = randomBytes(32).toString('base64url');
      web.sessions.set(id, svc.tokens.issue({ role: 'owner', name: 'web-ui' }));
      res.writeHead(302, { 'set-cookie': `jlc_web=${id}; HttpOnly; SameSite=Strict; Path=/`, location: '/ui/', 'cache-control': 'no-store' });
      res.end();
      return true;
    }
    if (!owner) return (page(res, 401, 'Sessão não pareada. Abra o link impresso por <code>npm run web</code>.'), true);
    if (u.pathname === '/api/rpc') {
      if (req.method !== 'POST' || req.headers.origin !== origin) return (page(res, 403, 'Origem não permitida.'), true);
      return owner;
    }
    const name = u.pathname === '/ui' ? '' : u.pathname.slice(4);
    if (req.method !== 'GET' || !Object.hasOwn(UI_FILES, name)) return (page(res, 404, 'Não encontrado.'), true);
    if (u.pathname === '/ui') {
      res.writeHead(302, { location: '/ui/' });
      res.end();
      return true;
    }
    res.writeHead(200, { 'content-type': UI_FILES[name], 'content-security-policy': UI_CSP, 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(path.join(web.dir, name || 'index.html')));
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      // Local web mode (npm run web): the UI page itself is served here, to this exact origin only.
      if (web) {
        const handled = serveWeb(req, res);
        if (handled === true) return;
        if (typeof handled === 'string') {
          const body = await readBody(req);
          const { method, params } = JSON.parse(body || '{}');
          return send(200, { result: await rpc.call(svc.tokens.resolve(handled)!, method, params) });
        }
      }
      // Only loopback, and never from a browser page (no CORS, reject Origin headers).
      if (req.headers.origin) return send(403, { error: 'browser origins are not allowed' });
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      let principal = svc.resolvePrincipal(token);
      if (!principal) return send(401, { error: 'invalid token' });
      const client = String(req.headers['x-jlcon-client'] || '');
      // A header may label the generic local operator (audit trail) but can never claim an AI identity ("ai:…").
      if (client && principal.role === 'operator' && !principal.bound) principal = { ...principal, name: client.replace(/^ai:/i, 'cli:').slice(0, 60) };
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
  origin = url;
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
  const pairUrl = web ? `${url}/ui/pair?code=${web.pair}` : undefined;
  return { url, port, pairUrl, ownerToken: owner, operatorToken: operator, svc, manager, close };
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 5_000_000) {
        // Stop reading (and buffering) an oversized body instead of growing memory without bound.
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

// Entry point when run as a process (`node dist/daemon.mjs`, or forked by Electron main).
const isMain = !!process.argv[1] && /^daemon.(mjs|js|ts)$/.test(path.basename(process.argv[1]));
/** Another live JL CON engine already using this data folder (app window or `npm run web`)? */
export function otherDaemon(home = jlconHome()): { pid: number; url: string } | undefined {
  try {
    const cur = JSON.parse(fs.readFileSync(path.join(home, 'daemon.json'), 'utf8')) as { pid: number; url: string };
    if (!cur.pid || cur.pid === process.pid) return undefined;
    process.kill(cur.pid, 0); // throws if the process is gone
    return { pid: cur.pid, url: cur.url };
  } catch {
    return undefined;
  }
}

/**
 * Windows reuses process ids: after a crash daemon.json can name a pid that now belongs to another program,
 * which would block the engine forever. Only an engine that answers at its address counts as running.
 */
export function engineAnswers(url: string, ms = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean) => { if (!done) { done = true; resolve(v); } };
    try {
      const req = http.get(new URL('/ui', url), { agent: false, timeout: ms }, (res) => { res.resume(); finish(true); });
      req.on('timeout', () => { req.destroy(); finish(false); });
      req.on('error', () => finish(false));
    } catch { finish(false); }
  });
}

async function runAsMain() {
  const forked = !!process.send;
  const claimed = otherDaemon();
  const other = claimed && (await engineAnswers(claimed.url)) ? claimed : undefined;
  if (other) {
    // Two engines on the same data would overwrite each other's state; refuse instead of corrupting it.
    const message = `Outra JL CON (janela do app ou modo navegador) já está usando estes dados (processo ${other.pid}). Feche-a antes de abrir outra.`;
    if (forked) sendIpc(process, { type: 'error', message }, () => process.exit(3));
    else {
      console.error(message);
      process.exit(3);
    }
    return;
  }
  const d = await startDaemon({ port: arg('--port') ? Number(arg('--port')) : undefined, ownerTokenFile: arg('--owner-token-file'), secrets: ipcSecrets() });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void d.close().then(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (forked) {
    process.once('disconnect', stop);
    sendIpc(process, { type: 'ready', url: d.url, ownerToken: d.ownerToken }, (sent) => { if (!sent) stop(); });
  } else console.log('JL CON daemon em ' + d.url + ' (home: ' + jlconHome() + ')');
}
if (isMain) void runAsMain().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : 'Falha ao iniciar o motor da JL CON.';
  if (process.send) sendIpc(process, { type: 'error', message }, () => process.exit(1));
  else { console.error(message); process.exitCode = 1; }
});
