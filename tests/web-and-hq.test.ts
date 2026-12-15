import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { deskSlots, floorOf, FLOORS } from '../src/renderer/hq-layout.js';

// Local web mode (`npm run web`): the browser gets the same UI and the same permission layer, via a single-use pairing link.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-web-'));
let proc: ChildProcess;
let pair = '';
let base = '';

function req(p: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const u = new URL(p, base);
  return new Promise((resolve, reject) => {
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: o.method ?? 'GET', headers: { host: u.host, ...o.headers } }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: b }));
    });
    r.on('error', reject);
    r.end(o.body);
  });
}

beforeAll(async () => {
  proc = spawn(process.execPath, [path.resolve('dist/web.mjs')], { env: { ...process.env, JLCON_HOME: home }, stdio: ['ignore', 'pipe', 'inherit'] });
  pair = await new Promise<string>((resolve) => {
    let out = '';
    proc.stdout!.on('data', (c) => {
      out += c;
      const m = /(http:\/\/127\.0\.0\.1:\d+\/ui\/pair\?code=[\w-]+)/.exec(out);
      if (m) resolve(m[1]);
    });
  });
  base = new URL(pair).origin;
}, 30000);

afterAll(() => {
  proc?.kill();
  setTimeout(() => fs.rmSync(home, { recursive: true, force: true }), 500);
});

describe('web mode (open in a local browser)', () => {
  it('refuses the UI and the API without pairing', async () => {
    expect((await req('/ui/')).status).toBe(401);
    expect((await req('/api/rpc', { method: 'POST', headers: { 'x-jlcon-client': 'web-ui', origin: base }, body: '{"method":"listAgents"}' })).status).toBe(401);
    expect((await req('/ui/pair?code=errado')).status).toBe(403);
  });

  let cookie = '';
  it('pairing link is single-use and sets an HttpOnly SameSite=Strict cookie', async () => {
    const r = await req(pair);
    expect(r.status).toBe(302);
    const set = String(r.headers['set-cookie']);
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Strict/);
    cookie = set.split(';')[0];
    expect((await req(pair)).status).toBe(403); // second use
  });

  it('serves only the UI files, with CSP', async () => {
    const r = await req('/ui/', { headers: { cookie } });
    expect(r.status).toBe(200);
    expect(r.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
    expect(r.body).toContain('renderer.js');
    expect((await req('/ui/daemon.mjs', { headers: { cookie } })).status).toBe(404);
    expect((await req('/ui/constructor', { headers: { cookie } })).status).toBe(404);
    expect((await req('/ui/..%2Fpackage.json', { headers: { cookie } })).status).toBe(404);
  });

  it('RPC needs the cookie, this exact origin and host', async () => {
    const body = JSON.stringify({ method: 'whoami' });
    const ok = await req('/api/rpc', { method: 'POST', headers: { cookie, origin: base, 'x-jlcon-client': 'web-ui', 'content-type': 'application/json' }, body });
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body).result.role).toBe('owner');
    expect((await req('/api/rpc', { method: 'POST', headers: { cookie, origin: 'http://evil.example', 'x-jlcon-client': 'web-ui' }, body })).status).toBe(403);
    expect((await req('/api/rpc', { method: 'POST', headers: { cookie, origin: base, 'x-jlcon-client': 'web-ui', host: 'evil.example' }, body })).status).toBe(403);
    // plain browser origin without the web client header still gets the old rule: no browsers on the API
    expect((await req('/api/rpc', { method: 'POST', headers: { cookie, origin: base }, body })).status).toBe(403);
  });
});

describe('3D headquarters layout', () => {
  it('three floors, keys 1..3 top to bottom', () => {
    expect(FLOORS.map((f) => f.name)).toEqual(['Direção', 'Engenharia', 'Operações/QA']);
  });
  it('maps roles to floors without changing profiles', () => {
    expect(floorOf({ role: 'Implementação' })).toBe(1);
    expect(floorOf({ role: 'Pesquisa' })).toBe(1);
    expect(floorOf({ role: 'Testes' })).toBe(2);
    expect(floorOf({ role: 'Revisão' })).toBe(2);
    expect(floorOf({ role: 'Documentação' })).toBe(2);
  });
  it('more agents fit on the same floor: more, tighter rows inside fixed bounds', () => {
    for (const n of [1, 4, 8, 12, 20, 30]) {
      const s = deskSlots(n);
      expect(s).toHaveLength(n);
      for (const p of s) {
        expect(p.x).toBeGreaterThanOrEqual(-6.2);
        expect(p.x).toBeLessThanOrEqual(10.6);
        expect(p.z).toBeGreaterThanOrEqual(-2.2);
        expect(p.z).toBeLessThanOrEqual(3.6);
      }
      expect(new Set(s.map((p) => `${p.x},${p.z}`)).size).toBe(n); // no two agents share a desk
    }
  });
});
