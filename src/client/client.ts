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
  const identity = env.JLCON_CLIENT || client;
  const readToken = (file: string) => {
    try {
      const token = fs.readFileSync(file, 'utf8').trim();
      if (token) return token;
    } catch { /* Never substitute the operator if this identity was removed. */ }
    throw new Error('Credencial da JL CON indisponível. Reconecte esta CLI no painel de integrações.');
  };
  if (env.JLCON_URL) {
    const token = env.JLCON_TOKEN_FILE ? readToken(env.JLCON_TOKEN_FILE) : env.JLCON_TOKEN;
    if (!token) throw new Error('Falta a credencial para o endereço configurado da JL CON.');
    return { url: env.JLCON_URL, token, client: identity };
  }
  const info = path.join(jlconHome(), 'daemon.json');
  let d: { url: string; token: string };
  try {
    d = JSON.parse(fs.readFileSync(info, 'utf8'));
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(d.url) || typeof d.token !== 'string' || !d.token) throw new Error();
  } catch {
    throw new Error('Motor da JL CON indisponível. Abra o aplicativo e tente de novo.');
  }
  return { url: d.url, token: env.JLCON_TOKEN_FILE ? readToken(env.JLCON_TOKEN_FILE) : d.token, client: identity };
}

export async function call<T = unknown>(conn: Conn, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const r = await fetch(conn.url + '/api/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${conn.token}`, 'x-jlcon-client': conn.client },
    body: JSON.stringify({ method, params }),
    redirect: 'error',
  }).catch(() => {
    throw new Error('Conexão com a JL CON interrompida. Abra o aplicativo e confira o estado da missão antes de repetir a ação.');
  });
  const j = (await r.json()) as { result?: T; error?: string };
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j.result as T;
}
