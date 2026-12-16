// Live proof of "Aceitar tudo" setup with the CLIs installed on this computer — isolated: each CLI writes its MCP
// config into a temporary home (CODEX_HOME / CLAUDE_CONFIG_DIR / GEMINI_CLI_HOME), never the owner's real one.
// Runs the full-drive scan (up to ~2 min). Usage: npm run build && node scripts/auto-setup-proof.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-auto-'));
const homes = { CODEX_HOME: path.join(root, 'codex'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), GEMINI_CLI_HOME: path.join(root, 'gemini') };
for (const d of Object.values(homes)) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(homes.CODEX_HOME, 'config.toml'), '# isolated\n');
Object.assign(process.env, homes); // before the engine starts: every CLI child inherits these homes
const { startDaemon } = await import('../dist/daemon.mjs');
const d = await startDaemon({ home: path.join(root, 'jl') });
const call = async (method, params = {}) => {
  const r = await fetch(d.url + '/api/rpc', { method: 'POST', headers: { authorization: `Bearer ${d.ownerToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ method, params }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j.result;
};
const check = (name, ok, detail) => {
  console.log(`${ok ? 'OK  ' : 'FALHOU'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) process.exitCode = 1;
};
try {
  await call('autoSetup').then(() => check('recusa com Aceitar tudo desligado', false), (e) => check('recusa com Aceitar tudo desligado', /desligado/.test(e.message)));
  await call('setAutoApprove', { enabled: true });
  const t0 = Date.now();
  const r = await call('autoSetup', { registerMcp: true });
  check('busca em todos os discos', r.scannedDirs > 1000, `${r.scannedDirs} pastas em ${Math.round((Date.now() - t0) / 1000)} s${r.truncated ? ' (limite de tempo)' : ''}, ${r.found} instalações`);
  for (const m of r.mcp) console.log(`     MCP ${m.provider}: ${m.ok ? 'conectada' : m.skipped ?? 'falhou'}`);
  const ok = r.mcp.filter((m) => m.ok).map((m) => m.provider);
  check('pelo menos uma CLI conectada por MCP', ok.length > 0, ok.join(', '));
  const st = d.svc.state;
  check('conexões marcadas como automáticas', (st.clients ?? []).length === ok.length && st.clients.every((c) => c.auto));
  if (ok.includes('codex-cli')) {
    const cfg = fs.readFileSync(path.join(homes.CODEX_HOME, 'config.toml'), 'utf8');
    check('Codex: entrada jlcon na config isolada', /jlcon/.test(cfg));
    const bk = st.clients.find((c) => c.provider === 'codex-cli').backup;
    check('Codex: cópia da config antes da mudança', !!bk && fs.readFileSync(bk, 'utf8') === '# isolated\n', bk);
    check('Codex: token fora da config', !/jlc_[a-f0-9]{20}/.test(cfg));
  }
  const status = await call('mcpStatus');
  for (const s of status.filter((x) => x.installed)) console.log(`     mcp list ${s.provider}: ${s.connected}`);
  const undo = await call('autoUndo');
  check('desfazer remove todas as conexões automáticas', undo.length === ok.length && undo.every((u) => u.ok), undo.map((u) => u.provider).join(', '));
  check('nenhum cliente restante', (d.svc.state.clients ?? []).length === 0);
  if (ok.includes('codex-cli')) check('Codex: entrada removida', !/mcp_servers\.jlcon/.test(fs.readFileSync(path.join(homes.CODEX_HOME, 'config.toml'), 'utf8')));
  await call('setAutoApprove', { enabled: false });
} finally {
  await d.close();
  console.log('Pasta da prova (descartável):', root);
}
