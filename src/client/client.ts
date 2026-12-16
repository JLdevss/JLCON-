import fs from 'node:fs';
import path from 'node:path';
import { jlconHome } from '../core/store.js';

export interface Conn {
  url: string;
  token: string;
  client: string;
}

/**
 * Resolve how to reach the daemon:
 *  1. JLCON_URL + JLCON_TOKEN_FILE  (scoped agent sessions)
 *  2. JLCON_URL + JLCON_TOKEN       (explicit)
 *  3. ~/.jlcon/daemon.json          (local operator)
 */
export function resolveConn(client: string): Conn {
  const env = process.env;
  if (env.JLCON_URL && env.JLCON_TOKEN_FILE) return { url: env.JLCON_URL, token: fs.readFileSync(env.JLCON_TOKEN_FILE, 'utf8').trim(), client: env.JLCON_CLIENT || client };
  if (env.JLCON_URL && env.JLCON_TOKEN) return { url: env.JLCON_URL, token: env.JLCON_TOKEN, client: env.JLCON_CLIENT || client };
  const info = path.join(jlconHome(), 'daemon.json');
  if (!fs.existsSync(info)) throw new Error('JL CON não está rodando. Abra o app ou rode "jlcon daemon".');
  const d = JSON.parse(fs.readFileSync(info, 'utf8'));
  // 4. A CLI connected via "Conectar MCP": its own identity token file + the running daemon's URL (port changes).
  if (env.JLCON_TOKEN_FILE) return { url: d.url, token: fs.readFileSync(env.JLCON_TOKEN_FILE, 'utf8').trim(), client: env.JLCON_CLIENT || client };
  return { url: d.url, token: d.token, client: env.JLCON_CLIENT || client };
}

export async function call<T = unknown>(conn: Conn, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const r = await fetch(conn.url + '/api/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${conn.token}`, 'x-jlcon-client': conn.client },
    body: JSON.stringify({ method, params }),
  });
  const j = (await r.json()) as { result?: T; error?: string };
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j.result as T;
}
