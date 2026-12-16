// `jlcon` — CLI over the same daemon RPC and permission layer as the MCP server.
import { call, resolveConn } from '../client/client.js';
import { findTools } from '../adapters/inventory.js';
import fs from 'node:fs';
import { detectIntegrations } from '../adapters/detect.js';

const HELP = `jlcon — controla a JL CON pela linha de comando

  jlcon daemon [--port N]                       inicia o executor sem interface
  jlcon scan [--full | --folder PASTA] [--json] inventário local sem abrir o app, ler chaves ou executar candidatos
  jlcon ask "<missão>" [--executor codex-cli|claude-code|gemini-cli|mixed|hermes|grok-build|api-openai|api-anthropic|api-gemini|api-deepseek|api-xai]
                       [--planner auto|codex-cli|claude-code|gemini-cli] [--max-parallel N]
  jlcon export <missão> --out ARQUIVO.zip        exporta as entregas sem substituir arquivos
  jlcon chat [--mission M]                      conversa com o Gerente Geral
  jlcon proposals [--mission M]
  jlcon proposal accept|reject <id>
  jlcon report <missionId>
  jlcon status                                  integrações: instalada/autenticada/compatível/indisponível/erro
  jlcon whoami
  jlcon teams
  jlcon agents [--floor F] [--json]
  jlcon agent show <id|nome>
  jlcon agent history <id|nome>
  jlcon agent create --name N --role R [--description D] [--story S] [--avatar A] [--color #rrggbb]
                     [--provider ID] [--model M] [--tools a,b] [--floor F]
  jlcon agent edit <id|nome> [mesmos campos]
  jlcon missions
  jlcon mission create --title T --goal G [--floor F] [--max-parallel N]
  jlcon mission start|pause|cancel <id>
  jlcon task assign --mission M --agent A --title T --prompt P [--depends id1,id2]
  jlcon progress [--mission M]
  jlcon metrics [--mission M]
  jlcon events [--mission M] [--agent A] [--limit N]
  jlcon delivery <taskId>
  jlcon desk request --mission M --agent A --windows "T1,T2" --reason R

  Saída em JSON com --json. Conexão: ~/.jlcon/daemon.json, ou JLCON_URL + JLCON_TOKEN_FILE.`;

function flags(argv: string[]) {
  const pos: string[] = [];
  const f: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1];
      if (v !== undefined && !v.startsWith('--')) ((f[k] = v), i++);
      else f[k] = true;
    } else pos.push(a);
  }
  return { pos, f };
}

const str = (v: string | true | undefined) => (typeof v === 'string' ? v : undefined);
const list = (v: string | true | undefined) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);

function agentFields(f: Record<string, string | true>) {
  const o: Record<string, unknown> = {
    name: str(f.name),
    role: str(f.role),
    description: str(f.description),
    story: str(f.story),
    avatar: str(f.avatar),
    color: str(f.color),
    provider: str(f.provider),
    model: str(f.model),
    tools: list(f.tools),
    floor: str(f.floor),
  };
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

function table(rows: Record<string, unknown>[], cols: string[]) {
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? '').length)));
  const line = (vals: string[]) => vals.map((v, i) => v.padEnd(w[i])).join('  ');
  console.log(line(cols));
  for (const r of rows) console.log(line(cols.map((c) => String(r[c] ?? ''))));
}

const ms = (n: number) => (n < 60000 ? `${Math.round(n / 1000)}s` : `${Math.floor(n / 60000)}m${Math.round((n % 60000) / 1000)}s`);

export async function main(argv = process.argv.slice(2)) {
  const { pos, f } = flags(argv);
  const [cmd, sub, arg] = pos;
  if (!cmd || cmd === 'help' || f.help) return console.log(HELP);
  if (cmd === 'daemon') {
    const { startDaemon } = await import('../daemon/main.js');
    const d = await startDaemon({ port: str(f.port) ? Number(f.port) : undefined, ownerTokenFile: str(f['owner-token-file']) });
    console.log(`JL CON daemon em ${d.url}`);
    return new Promise(() => {});
  }
  const json = !!f.json;
  const out = (v: unknown, pretty?: () => void) => (json || !pretty ? console.log(JSON.stringify(v, null, 2)) : pretty());
  if (cmd === 'scan') {
    const folder = str(f.folder);
    const r = await findTools(folder ? 'folders' : f.full ? 'full' : 'auto', folder ? [folder] : []);
    return out(r, () => {
      table(r.found.map(i => ({ ...i, modo: i.detectionOnly ? 'só detecção' : i.usable ? 'candidato' : 'atalho' })), ['label','modo','path']);
      console.log(`${r.scannedDirs} pastas examinadas · ${r.skippedDirs} ignoradas · ${r.truncated ? 'limite atingido' : 'busca concluída'}. Login não verificado pela busca.`);
    });
  }
  let conn;
  try { conn = resolveConn(process.env.JLCON_CLIENT || 'cli'); }
  catch (e) {
    if (cmd !== 'status') throw e;
    const statuses = await detectIntegrations();
    return out(statuses, () => table(statuses.map(s => ({...s})), ['label','state','version','detail']));
  }

  switch (cmd) {
    case 'export': {
      const dest = str(f.out);
      if (!sub || !dest?.toLowerCase().endsWith('.zip')) throw new Error('Use jlcon export <missão> --out arquivo.zip');
      const result = await call<{data: string; files: string[]}>(conn, 'exportMission', {missionId: sub});
      fs.writeFileSync(dest, Buffer.from(result.data, 'base64'), { flag: 'wx' });
      return out({ path: dest, files: result.files });
    }
    case 'ask': {
      const r = await call<{ mission: { id: string } }>(conn, 'managerSend', { text: pos.slice(1).join(' '), executor: str(f.executor), planner: str(f.planner), maxParallel: f['max-parallel'] ? Number(f['max-parallel']) : undefined });
      const chat = await call<{ from: string; text: string }[]>(conn, 'managerChat', { missionId: r.mission.id });
      return out(r, () => console.log(`missão ${r.mission.id}

${chat.filter((m) => m.from === 'manager').at(-1)?.text ?? ''}`));
    }
    case 'chat': {
      const chat = await call<{ ts: string; author: string; text: string }[]>(conn, 'managerChat', { missionId: str(f.mission) });
      return out(chat, () => chat.forEach((m) => console.log(`[${m.ts.slice(11, 19)}] ${m.author}:
${m.text}
`)));
    }
    case 'proposals':
      return out(await call(conn, 'proposals', { missionId: str(f.mission) }));
    case 'proposal':
      return out(await call(conn, 'decideProposal', { id: arg, decision: sub === 'accept' ? 'accepted' : 'rejected' }));
    case 'report':
      return out(await call(conn, 'getReport', { missionId: sub }));
    case 'status': {
      const s = await call<Record<string, unknown>[]>(conn, 'integrations');
      return out(s, () => table(s, ['label', 'state', 'version', 'detail']));
    }
    case 'whoami':
      return out(await call(conn, 'whoami'));
    case 'teams':
      return out(await call(conn, 'listTeams'));
    case 'agents': {
      const a = await call<Record<string, unknown>[]>(conn, 'listAgents', { floor: str(f.floor) });
      return out(a, () => table(a, ['id', 'name', 'role', 'provider', 'color', 'floor', 'createdBy']));
    }
    case 'agent':
      if (sub === 'show') return out(await call(conn, 'getAgent', { id: arg }));
      if (sub === 'history') return out(await call(conn, 'agentHistory', { id: arg }));
      if (sub === 'create') return out(await call(conn, 'createAgent', agentFields(f)));
      if (sub === 'edit') return out(await call(conn, 'updateAgent', { id: arg, patch: agentFields(f) }));
      break;
    case 'missions': {
      const m = await call<Record<string, unknown>[]>(conn, 'listMissions');
      return out(m, () => table(m, ['id', 'title', 'status', 'floor']));
    }
    case 'mission':
      if (sub === 'create')
        return out(await call(conn, 'createMission', { title: str(f.title), goal: str(f.goal), floor: str(f.floor), limits: str(f['max-parallel']) ? { maxParallelSessions: Number(f['max-parallel']) } : undefined }));
      if (sub === 'start') return out(await call(conn, 'startMission', { id: arg }));
      if (sub === 'pause') return out(await call(conn, 'pauseMission', { id: arg }));
      if (sub === 'cancel') return out(await call(conn, 'cancelMission', { id: arg }));
      break;
    case 'task':
      if (sub === 'assign')
        return out(await call(conn, 'assignTask', { missionId: str(f.mission), agentId: str(f.agent), title: str(f.title), prompt: str(f.prompt), dependsOn: list(f.depends) }));
      break;
    case 'progress':
      return out(await call(conn, 'progress', { missionId: str(f.mission) }));
    case 'metrics': {
      const m = await call<Record<string, unknown>[]>(conn, 'metrics', { missionId: str(f.mission) });
      return out(m, () =>
        table(
          m.map((x) => ({ ...x, active: ms(Number(x.activeMs)), waiting: ms(Number(x.waitingMs)), lines: `+${x.linesAdded}/-${x.linesRemoved}` })),
          ['agentId', 'status', 'provider', 'active', 'waiting', 'tasksDone', 'testsPassed', 'files', 'lines', 'deskActions'],
        ),
      );
    }
    case 'events':
      return out(await call(conn, 'events', { missionId: str(f.mission), agentId: str(f.agent), limit: str(f.limit) ? Number(f.limit) : 50 }));
    case 'delivery':
      return out(await call(conn, 'readDelivery', { id: sub }));
    case 'desk':
      if (sub === 'request') return out(await call(conn, 'requestDesk', { missionId: str(f.mission), agentId: str(f.agent), windows: list(f.windows), reason: str(f.reason) }));
      break;
  }
  console.error(HELP);
  process.exitCode = 2;
}

main().catch((e) => {
  console.error('erro:', e.message);
  process.exitCode = 1;
});
