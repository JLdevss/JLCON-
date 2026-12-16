// The window's link to the local engine. Plain node:http instead of fetch: fetch (undici) gives up on a
// response after 300 s ("TypeError: fetch failed") and reuses keep-alive sockets the engine may already
// have closed, and a long planning or scan call is normal here. No Electron import, so it can be tested.
import http from 'node:http';

export interface EngineConn { url: string; token: string }
export interface Engine {
  /** Live connection, starting the engine when it is not running. */
  connect(): Promise<EngineConn>;
  /** Whether the engine process is still running. */
  alive(): boolean;
}

function post(c: EngineConn, body: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(new URL('/api/rpc', c.url), {
      method: 'POST',
      agent: false, // a fresh connection per call: no stale keep-alive socket
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        authorization: `Bearer ${c.token}`,
        'x-jlcon-client': 'ui',
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The engine never received the call: safe to send again. */
const notReceived = (e: unknown) => ['ECONNREFUSED', 'ENOENT', 'EADDRNOTAVAIL'].includes((e as NodeJS.ErrnoException)?.code ?? '');

export async function callEngine(engine: Engine, method: string, params: unknown, opts = { attempts: 5, waitMs: 300 }): Promise<unknown> {
  const body = JSON.stringify({ method, params });
  let lastError: unknown;
  let resentAfterCrash = false;
  for (let attempt = 0; attempt < opts.attempts; attempt++) {
    let r: { status: number; text: string };
    try {
      r = await post(await engine.connect(), body);
    } catch (e) {
      lastError = e;
      if (notReceived(e)) { await sleep(opts.waitMs * (attempt + 1)); continue; } // still starting or restarting
      // The connection broke mid-call. If the engine is still up the call may have run: do not send it twice.
      await sleep(opts.waitMs); // the process exit is reported a moment after its socket closes
      if (engine.alive() || resentAfterCrash) break;
      resentAfterCrash = true; // the engine stopped: connect() brings it back, then the call is sent once more
      continue;
    }
    let j: { result?: unknown; error?: string };
    try { j = JSON.parse(r.text); } catch { throw new Error(`Resposta inválida do motor da JL CON (HTTP ${r.status}).`); }
    if (r.status < 200 || r.status >= 300) throw new Error(j.error ?? `HTTP ${r.status}`);
    return j.result;
  }
  throw new Error(`O motor da JL CON não respondeu (${(lastError as Error)?.message ?? 'sem resposta'}).`);
}
