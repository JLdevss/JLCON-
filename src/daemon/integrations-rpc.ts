// RPC methods for connecting AI CLIs to JL CON (MCP) and for the opt-in folder scan.
// Changes to CLI profiles require an explicit owner action.
// Background discovery cannot authorize a new registration.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { Service } from '../core/service.js';
import type { Principal } from '../core/types.js';
import { assertCan } from '../core/permissions.js';
import { AI_IDENTITY, MCP_PROVIDERS, backupConfig, isConnected, matchesRegistration, locateFor, mcpCommands, preview, run, tokenFileFor, type McpLaunch, type McpProvider } from '../adapters/mcp-connect.js';
import { locateCodex, locateClaude, locateGemini, locateGrok, locateHermes } from '../adapters/locate.js';
import { TARGETS, applyToolPaths, isAllowedToolPath } from '../adapters/discover.js';
import { findTools, type Inventory } from '../adapters/inventory.js';

type Params = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function integrationMethods(svc: Service, opts: { mcpEnv?: Record<string, string> } = {}) {
  let running: Promise<Inventory> | undefined;
  let previous: Inventory | undefined;
  const choices = new Set<string>();
  const prov = (a: Params): McpProvider => {
    if (!MCP_PROVIDERS.includes(a.provider)) throw Object.assign(new Error('provedor sem suporte a MCP'), { status: 400 });
    return a.provider;
  };
  const launch = (p: McpProvider): McpLaunch => {
    const base = svc.mcpLaunchBase();
    if (!base) throw new Error('servidor MCP da JL CON indisponível neste modo');
    const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1', JLCON_TOKEN_FILE: tokenFileFor(svc.store.dir, p), JLCON_CLIENT: AI_IDENTITY[p] };
    if (process.env.JLCON_HOME || opts.mcpEnv) env.JLCON_HOME = svc.store.dir;
    // Overrides that isolate the CLI process must never be copied to its persistent MCP entry.
    return { command: base.command, args: base.args, env };
  };

  const updating = new Set<McpProvider>();
  async function exclusive<T>(provider: McpProvider, action: () => Promise<T>): Promise<T> {
    if (updating.has(provider)) throw new Error('Já existe uma alteração MCP em andamento para esta CLI.');
    updating.add(provider);
    try { return await action(); }
    finally { updating.delete(provider); }
  }

  /** Register the JL CON MCP in one CLI. `auto`: skip (no throw) when an entry exists or can't be checked. */
  const connectOne = (p: Principal, pv: McpProvider, auto = false) => exclusive(pv, async () => {
    const bin = locateFor(pv);
    if (!bin) throw new Error('CLI não encontrada');
    const l = launch(pv);
    const before = await isConnected(pv, opts.mcpEnv);
    if (before !== false) {
      if (auto) return { provider: pv, ok: false, skipped: before === true ? 'já registrada' : 'não foi possível verificar o registro' };
      throw new Error('A entrada jlcon já existe ou não pôde ser verificada. Nenhuma configuração foi substituída.');
    }
    const backup = backupConfig(svc.store.dir, pv, opts.mcpEnv);
    const token = svc.issueClientToken(p, pv, AI_IDENTITY[pv]);
    let ok = false;
    let connected: boolean | 'unknown' = 'unknown';
    try {
      fs.writeFileSync(l.env.JLCON_TOKEN_FILE, token, { mode: 0o600 });
      const r = await run(bin, mcpCommands(pv, l).add, opts.mcpEnv);
      connected = await isConnected(pv, opts.mcpEnv);
      ok = r.ok && connected === true && await matchesRegistration(pv, l, opts.mcpEnv);
    } finally {
      if (!ok) {
        svc.revokeClient(p, pv);
        fs.rmSync(l.env.JLCON_TOKEN_FILE, { force: true });
      }
    }
    if (ok) {
      const c = svc.state.clients?.find((x) => x.provider === pv);
      if (c) Object.assign(c, { auto, backup });
      svc.store.save();
    }
    svc.store.emit({ kind: 'permission', action: ok ? 'mcp_connected' : 'mcp_connect_failed', measured: true, data: { provider: pv, auto, backup } });
    return { provider: pv, ok, connected, backup };
  });

  const disconnectOne = (p: Principal, pv: McpProvider, auto = false) => exclusive(pv, async () => {
    if (!svc.state.clients?.some((c) => c.provider === pv && (!auto || c.auto))) throw new Error('Esta entrada não foi criada pela JL CON.');
    const bin = locateFor(pv);
    if (!bin) throw new Error('CLI não encontrada. Não foi possível verificar nem remover o registro MCP.');
    const l = launch(pv);
    if (!(await matchesRegistration(pv, l, opts.mcpEnv))) {
      throw new Error('O registro jlcon mudou ou pertence a outra instalação. A configuração foi preservada.');
    }
    const backup = backupConfig(svc.store.dir, pv, opts.mcpEnv);
    const r = await run(bin, mcpCommands(pv, l).remove, opts.mcpEnv);
    const connected = await isConnected(pv, opts.mcpEnv);
    const ok = r.ok && connected === false;
    if (ok) {
      svc.revokeClient(p, pv);
      fs.rmSync(l.env.JLCON_TOKEN_FILE, { force: true });
    }
    svc.store.emit({ kind: 'permission', action: ok ? 'mcp_disconnected' : 'mcp_disconnect_failed', measured: true, data: { provider: pv, auto, backup } });
    return { provider: pv, ok, connected, backup };
  });
  const scanWith = async (scope: 'auto' | 'full' | 'folders', folders: string[]) => {
    if (running) throw new Error('Há uma busca em andamento. Aguarde a conclusão.');
    running = findTools(scope, folders);
    const r = await running.finally(() => { running = undefined; });
    if (scope === 'auto') previous = r;
    for (const f of r.found) if (f.usable && !f.detectionOnly) choices.add(JSON.stringify([f.provider, f.path]));
    svc.store.emit({ kind: 'permission', action: 'folder_scan', measured: true, data: { scope, found: r.found.length, scannedDirs: r.scannedDirs, truncated: r.truncated } });
    return r;
  };
  const LOCATE: Record<string, () => unknown> = { 'codex-cli': locateCodex, 'claude-code': locateClaude, 'gemini-cli': locateGemini, hermes: locateHermes, 'grok-build': locateGrok };
  let lastAuto: Promise<unknown> | undefined;

  return {
    /** "Aceitar tudo" setup, once per engine start (or forced): search every local drive, use what was found for
     *  CLIs the app could not locate, and register the JL CON MCP in Codex/Claude/Gemini (backup first). */
    autoSetup: async (p: Principal, a: Params) => {
      assertCan(p, 'secrets');
      if (!svc.autoApprove()) throw Object.assign(new Error('"Aceitar tudo" está desligado.'), { status: 400 });
      if (lastAuto && !a.force && a.registerMcp !== true) return lastAuto;
      lastAuto = (async () => {
        const inv = await scanWith('full', []);
        const applied: { provider: string; path: string }[] = [];
        for (const f of inv.found) {
          if (!f.usable || f.detectionOnly || f.kind === 'shim' || LOCATE[f.provider]?.()) continue; // keep what already works
          if (!isAllowedToolPath(f.provider, f.path) || applied.some((x) => x.provider === f.provider)) continue;
          svc.state.settings.toolPaths = { ...(svc.state.settings.toolPaths ?? {}), [f.provider]: f.path };
          applied.push({ provider: f.provider, path: f.path });
        }
        if (applied.length) {
          svc.store.save();
          applyToolPaths(svc.state.settings.toolPaths ?? {});
          svc.store.emit({ kind: 'permission', action: 'tool_paths_auto', measured: true, data: { applied } });
        }
        // Discovery on startup must respect entries removed outside JL CON.
        const mcp = [];
        for (const pv of a.registerMcp === true ? MCP_PROVIDERS : []) {
          if (!svc.autoApprove()) break;
          if (!locateFor(pv)) continue;
          try {
            mcp.push(await connectOne(p, pv, true));
          } catch (e) {
            mcp.push({ provider: pv, ok: false, skipped: (e as Error).message });
          }
        }
        return { scannedDirs: inv.scannedDirs, truncated: inv.truncated, found: inv.found.length, applied, mcp, at: new Date().toISOString() };
      })().catch((e) => {
        lastAuto = undefined;
        throw e;
      });
      return lastAuto;
    },
    /** Undo every MCP registration "Aceitar tudo" made (each CLI's own `mcp remove`; the backups stay on disk). */
    autoUndo: async (p: Principal) => {
      assertCan(p, 'secrets');
      const out = [];
      for (const c of (svc.state.clients ?? []).filter((x) => x.auto)) {
        const pv = c.provider as McpProvider;
        try {
          const r = await disconnectOne(p, pv, true);
          out.push({ provider: pv, ok: r.ok, backup: c.backup });
        } catch (e) {
          out.push({ provider: pv, ok: false, skipped: (e as Error).message, backup: c.backup });
        }
      }
      lastAuto = undefined;
      return out;
    },
    /** Opens the CLI's own sign-in in a visible terminal window (the owner types there; JL CON never sees it).
     *  Fixed subcommands checked against each CLI's --help: codex `login`, claude `auth login`, gemini (first run asks
     *  for sign-in), hermes `setup`. */
    openLogin: (p: Principal, a: Params) => {
      assertCan(p, 'secrets');
      const LOGIN: Record<string, [() => ReturnType<typeof locateCodex>, string[]]> = {
        'codex-cli': [locateCodex, ['login']],
        'claude-code': [locateClaude, ['auth', 'login']],
        'gemini-cli': [locateGemini, []],
        hermes: [locateHermes, ['setup']],
      };
      const entry = LOGIN[String(a.provider)];
      if (!entry) throw Object.assign(new Error('Esta integração não tem login por terminal.'), { status: 400 });
      const bin = entry[0]();
      if (!bin) throw new Error('CLI não encontrada neste computador.');
      const argv = [bin.command, ...bin.prefixArgs, ...entry[1]];
      const shown = preview(bin, entry[1]);
      if (process.platform !== 'win32') return { opened: false, command: shown };
      // `start` gives the CLI a real console (a detached child would read/write NUL). Every part is a located path or
      // a fixed word; anything cmd could interpret is refused instead of escaped.
      if (argv.some((x) => /["%^&|<>!\r\n]/.test(x))) throw new Error('Caminho da CLI com caracteres não suportados para abrir o login.');
      const line = `/d /s /c "start "JL CON - login" ${argv.map((x) => `"${x}"`).join(' ')}"`;
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const cmd = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
      spawn(cmd, [line], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', env, cwd: process.env.USERPROFILE }).unref();
      svc.store.emit({ kind: 'permission', action: 'cli_login_opened', measured: true, data: { provider: a.provider } });
      return { opened: true, command: shown };
    },
    /** What each CLI would get and whether it is connected (reads the CLI's own `mcp list`). */
    mcpStatus: async (p: Principal) => {
      assertCan(p, 'secrets');
      return Promise.all(
        MCP_PROVIDERS.map(async (pv) => {
          const bin = locateFor(pv);
          if (!bin) return { provider: pv, installed: false, connected: false };
          const l = launch(pv);
          const cmds = mcpCommands(pv, l);
          const connected = await isConnected(pv, opts.mcpEnv);
          const managed = connected === true && !!svc.state.clients?.some((c) => c.provider === pv)
            && await matchesRegistration(pv, l, opts.mcpEnv);
          return { provider: pv, installed: true, managed, identity: AI_IDENTITY[pv], connected, addPreview: preview(bin, cmds.add), removePreview: preview(bin, cmds.remove) };
        }),
      );
    },
    mcpConnect: async (p: Principal, a: Params) => {
      assertCan(p, 'secrets'); // owner only
      const r = await connectOne(p, prov(a));
      return { ok: r.ok, connected: r.connected, backup: r.backup };
    },
    mcpDisconnect: async (p: Principal, a: Params) => {
      assertCan(p, 'secrets');
      return disconnectOne(p, prov(a));
    },
    /** Opt-in scan of folders the owner picked in the OS dialog. */
    scanFolders: async (p: Principal, a: Params) => {
      assertCan(p, 'secrets');
      const folders = (Array.isArray(a.folders) ? a.folders : []).map(String).slice(0, 20);
      const scope = folders.length ? 'folders' : a.scope === 'full' ? 'full' : 'auto';
      if (scope === 'auto' && !a.refresh && previous) return previous;
      return scanWith(scope, folders);
    },
    /** Use a path found by the scan for one provider (kept in settings, applied now and at every start). */
    useToolPath: (p: Principal, a: Params) => {
      assertCan(p, 'secrets');
      const t = TARGETS.find((x) => x.provider === a.provider);
      if (!t || !choices.has(JSON.stringify([a.provider,a.path])) || !isAllowedToolPath(a.provider, a.path)) throw Object.assign(new Error('Selecione uma CLI válida da última busca.'), { status: 400 });
      svc.state.settings.toolPaths = { ...(svc.state.settings.toolPaths ?? {}), [t.provider]: String(a.path) };
      svc.store.save();
      applyToolPaths(svc.state.settings.toolPaths);
      return svc.state.settings.toolPaths;
    },
  };
}
