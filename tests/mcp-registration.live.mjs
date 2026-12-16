// Opt-in local smoke test. No prompts, auth commands, user profiles or installed app settings.
// From the project root: node tests/mcp-registration.live.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const temp = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temp, 'jlcon-mcp-live-'));
const out = path.join(root, 'JL CON');
const banner = { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" };
try {
  buildSync({ entryPoints: { lookup: 'src/adapters/mcp-connect.ts', engine: 'src/daemon/main.ts', mcp: 'src/mcp/server.ts' },
    outdir: out, outExtension: { '.js': '.mjs' }, platform: 'node', format: 'esm', target: 'node22', bundle: true, banner });
  const tools = await import(pathToFileURL(path.join(out, 'lookup.mjs')));
  const runner = path.join(root, 'runner.mjs');
  fs.writeFileSync(runner, `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { startDaemon } from './JL CON/engine.mjs';
    import { configFileFor, locateFor, run, isConnected, tokenFileFor } from './JL CON/lookup.mjs';
    const provider = process.argv[2], root = process.cwd();
    const conf = configFileFor(provider);
    assert.ok(path.resolve(conf).startsWith(root + path.sep));
    assert.ok(path.resolve(process.env.JLCON_HOME).startsWith(root + path.sep));
    assert.equal(fs.existsSync(conf), false);
    fs.mkdirSync(path.dirname(conf), { recursive: true });
    fs.writeFileSync(conf, provider === 'codex-cli' ? '# fixture\\n' : '{}\\n', { mode: 0o600 });
    const bin = locateFor(provider);
    const ver = await run(bin, ['--version']);
    const d = await startDaemon({ home: process.env.JLCON_HOME });
    async function rpc(method) {
      const r = await fetch(d.url + '/api/rpc', { method: 'POST', headers: {
        authorization: 'Bearer ' + d.ownerToken, 'content-type': 'application/json' },
        body: JSON.stringify({ method, params: { provider } }) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error);
      return body.result;
    }
    try {
      const before = await isConnected(provider);
      const added = await rpc('mcpConnect');
      const after = fs.readFileSync(conf, 'utf8');
      assert.equal(before, false);
      assert.ok(added.ok && added.connected === true, 'Failed to register the expected MCP server');
      assert.ok(added.backup.startsWith(path.join(process.env.JLCON_HOME, 'backups') + path.sep));
      assert.equal(fs.readFileSync(added.backup, 'utf8').includes('JLCON_TOKEN_FILE'), false);
      const token = tokenFileFor(d.svc.store.dir, provider);
      const addedEntry = after.includes('JLCON_TOKEN_FILE') && after.includes('mcp.mjs');
      const registered = await isConnected(provider);
      const modified = after.replace(/ai:(codex|claude|gemini)/g, 'ai:other');
      assert.notEqual(modified, after);
      fs.writeFileSync(conf, modified);
      await assert.rejects(rpc('mcpConnect'), /já existe/);
      const client = d.svc.state.clients.find((c) => c.provider === provider);
      client.auto = true;
      const undo = await rpc('autoUndo');
      assert.ok(undo.length === 1 && !undo[0].ok && undo[0].skipped);
      client.auto = false;
      let refused = false;
      try { await rpc('mcpDisconnect'); } catch { refused = true; }
      const preserved = fs.readFileSync(conf, 'utf8').includes('ai:other');
      assert.ok(refused && preserved, 'Unrelated replacement was removed');
      fs.writeFileSync(conf, after);
      const tokenActive = fs.existsSync(token) && !!d.svc.resolvePrincipal(fs.readFileSync(token, 'utf8'));
      const removed = await rpc('mcpDisconnect');
      const stillInFile = fs.readFileSync(conf, 'utf8').includes('JLCON_TOKEN_FILE');
      const tokenRemoved = !fs.existsSync(token) && !d.svc.state.clients?.length;
      assert.ok(addedEntry && registered === true && tokenActive);
      assert.ok(removed.ok && removed.connected === false && !stillInFile && tokenRemoved);
      assert.notEqual(removed.backup, added.backup);
      assert.ok(removed.backup.startsWith(path.join(process.env.JLCON_HOME, 'backups') + path.sep));
      assert.ok(fs.readFileSync(removed.backup, 'utf8').includes('JLCON_TOKEN_FILE'));
      console.log(JSON.stringify({ provider, version: ver.out.split('\\n')[0], registered, preserved, tokenActive, tokenRemoved, backups: 2 }));
    } finally { await d.close(); }
  `);
  const overrides = { 'codex-cli': 'JLCON_CODEX_PATH', 'claude-code': 'JLCON_CLAUDE_PATH', 'gemini-cli': 'JLCON_GEMINI_PATH' };
  const runs = tools.MCP_PROVIDERS.filter(p => !process.argv[2] || p === process.argv[2]).map((provider) => {
    const cli = tools.locateFor(provider);
    if (!cli) throw new Error('Missing local CLI: ' + provider);
    const home = path.join(root, provider);
    const env = {
      HOME: home, USERPROFILE: home, HOMEDRIVE: path.parse(home).root.slice(0, 2), HOMEPATH: home.slice(2),
      APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local'),
      XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), XDG_CACHE_HOME: path.join(home, 'cache'),
      TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'), TMPDIR: path.join(home, 'tmp'),
      JLCON_HOME: path.join(home, '.jlcon'), CODEX_HOME: path.join(home, '.codex'),
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'), GEMINI_CLI_HOME: home,
      [overrides[provider]]: cli.path, JLCON_NODE: process.execPath,
    };
    for (const k of ['PATH', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'ProgramFiles', 'PROGRAMDATA'])
      if (process.env[k]) env[k] = process.env[k];
    for (const dir of [home, env.APPDATA, env.LOCALAPPDATA, env.TEMP, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR]) fs.mkdirSync(dir, { recursive: true });
    const r = spawnSync(process.execPath, [runner, provider], {
      env, cwd: home, windowsHide: true, timeout: 150000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    console.log(provider, r.status, r.stdout.trim());
    if (r.status !== 0) console.error(r.error?.message ?? r.stderr.slice(0, 600));
    return r.status;
  });
  assert.ok(runs.length && runs.every((n) => n === 0));
} finally {
  if (path.dirname(root) !== temp || !path.basename(root).startsWith('jlcon-mcp-live-') || fs.realpathSync(root) !== root) throw new Error('Unexpected fixture path');
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
}
