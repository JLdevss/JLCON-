import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { inflateRawSync } from 'node:zlib';
import { Service } from '../src/core/service.js';
import { Store } from '../src/core/store.js';
import type { Mission, Principal } from '../src/core/types.js';
import { scriptedAdapter } from '../src/adapters/scripted.js';
import { addWorktree, git, headOf } from '../src/git/workspace.js';
import { exportMission } from '../src/git/export.js';

const owner: Principal = { role: 'owner', name: 'test' };
const operator: Principal = { role: 'operator', name: 'cli' };
let dir: string, svc: Service, mission: Mission, agentId: string;

// Inspect the generated ZIP without extracting paths or relying on a host ZIP application.
function contents(data: string) {
  const zip = Buffer.from(data, 'base64');
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThan(0);
  const total = zip.readUInt16LE(end + 10);
  const result = new Map<string, Buffer>();
  let cursor = zip.readUInt32LE(end + 16);
  for (let i = 0; i < total; i++) {
    expect(zip.readUInt32LE(cursor)).toBe(0x02014b50);
    const length = zip.readUInt16LE(cursor + 28), offset = zip.readUInt32LE(cursor + 42);
    const name = zip.toString('utf8', cursor + 46, cursor + 46 + length);
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    const payload = zip.subarray(start, start + zip.readUInt32LE(cursor + 20));
    if (!name.endsWith('/')) result.set(name, zip.readUInt16LE(cursor + 10) === 8 ? inflateRawSync(payload) : payload);
    cursor += 46 + length + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32);
  }
  return result;
}

beforeEach(async () => {
  vi.stubEnv('JLCON_SCRIPTED_AGENT', path.resolve('dist/scripted-agent.mjs'));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-export-'));
  svc = new Service(new Store(dir), { adapters: { simulated: scriptedAdapter }, tickMs: 60 });
  mission = await svc.createMission(owner, { title: 'ZIP', goal: 'local', seed: { 'README.md': 'seed\n' } });
  agentId = svc.createAgent(owner, { name: 'Teste', role: 'Local', provider: 'simulated' }).id;
});
afterEach(async () => {
  await svc.shutdown();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
});

// Construct specific Git trees, including entries that a normal simulated session is forbidden to create.
async function delivery(write: (cwd: string) => Promise<void> | void) {
  const task = svc.assignTask(owner, { missionId: mission.id, agentId, title: 'Fixture', prompt: 'local' });
  const cwd = path.join(dir, task.id);
  await addWorktree(mission.repoPath, cwd, task.id);
  await write(cwd);
  await git(cwd, ['-c', 'user.email=test@localhost', '-c', 'user.name=Test', 'commit', '-q', '-m', 'fixture']);
  task.status = 'done';
  task.result = { branch: task.id, commit: await headOf(cwd), exitCode: 0, summary: '', artifacts: [], files: [], linesAdded: 1, linesRemoved: 0 };
  return task;
}

describe('ZIP from disposable mission commits', () => {
  it('combines two scripted deliveries, preserves committed bytes and ignores untracked changes, moved branches and user data', async () => {
    const base = await headOf(mission.repoPath);
    const second = svc.createAgent(owner, { name: 'Outro', role: 'Local', provider: 'simulated' });
    for (const [agent, file, content] of [[agentId, 'src/local.txt', 'ação\n'], [second.id, 'doc.md', 'teste\n']]) {
      svc.assignTask(owner, { missionId: mission.id, agentId: agent, title: file, prompt: 'teste',
        script: [{ write: { path: file, content } }] });
    }
    svc.start();
    svc.startMission(owner, mission.id);
    await vi.waitFor(() => expect(mission.status).toBe('done'), { interval: 100, timeout: 45_000 });
    const workdir = svc.state.sessions[0].workdir;
    fs.writeFileSync(path.join(workdir, 'extra.txt'), 'não incluir');
    await git(workdir, ['add', 'extra.txt']);
    await git(workdir, ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'later']);
    fs.writeFileSync(path.join(mission.repoPath, 'README.md'), 'unsaved');
    fs.writeFileSync(path.join(mission.repoPath, '.env'), 'private test fixture');
    const before = await git(mission.repoPath, ['status', '--porcelain']);
    const result = await exportMission(svc, operator, mission.id);
    const files = contents(result.data);
    const prefix = 'jlcon-' + mission.id + '/';
    expect(result.files.sort()).toEqual(['README.md', 'doc.md', 'src/local.txt']);
    expect([...files.keys()].sort()).toEqual(result.files.map((n) => prefix + n));
    expect(files.get(prefix + 'README.md')?.toString()).toBe('seed\n');
    expect(files.get(prefix + 'src/local.txt')?.toString()).toBe('ação\n');
    expect(files.get(prefix + 'doc.md')?.toString()).toBe('teste\n');
    expect(await headOf(mission.repoPath)).toBe(base);
    expect(await git(mission.repoPath, ['status', '--porcelain'])).toBe(before);
    expect(fs.readdirSync(path.dirname(mission.repoPath)).some((n) => n.startsWith('export-'))).toBe(false);
  }, 60_000);

  it('refuses agents, absent deliveries and invalid IDs', async () => {
    await expect(exportMission(svc, { role: 'agent', name: 'scoped', missionId: mission.id, agentId }, mission.id)).rejects.toMatchObject({ status: 403 });
    await expect(exportMission(svc, owner, mission.id)).rejects.toThrow(/Nenhuma entrega/);
    await expect(exportMission(svc, owner, '../repo')).rejects.toThrow(/inválida/);
  });

  it('rejects competing changes without entering a merge state', async () => {
    for (const text of ['primeiro', 'segundo']) await delivery(async (cwd) => {
      fs.writeFileSync(path.join(cwd, 'README.md'), text);
      await git(cwd, ['add', 'README.md']);
    });
    await expect(exportMission(svc, owner, mission.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/conflitos/) });
    expect(await git(mission.repoPath, ['status', '--porcelain'])).toBe('');
  }, 30_000);

  it('rejects a symbolic link recorded in the Git tree even on Windows', async () => {
    await delivery(async (cwd) => {
      const blob = (await git(cwd, ['rev-parse', 'HEAD:README.md'])).trim();
      await git(cwd, ['update-index', '--add', '--cacheinfo', '120000,' + blob + ',link']);
    });
    await expect(exportMission(svc, owner, mission.id)).rejects.toThrow(/links simbólicos/);
  }, 15_000);

  it('rejects compressed payloads exceeding the uncompressed limit', async () => {
    await delivery(async (cwd) => {
      const file = path.join(cwd, 'large.bin');
      fs.writeFileSync(file, '');
      fs.truncateSync(file, 32 * 1024 * 1024 + 1);
      await git(cwd, ['add', 'large.bin']);
    });
    await expect(exportMission(svc, owner, mission.id)).rejects.toMatchObject({ status: 413 });
  }, 30_000);

  it('blocks tracked secrets, ignores failed tasks and does not let Git attributes suppress a listed file', async () => {
    const secret = await delivery(async (cwd) => {
      fs.writeFileSync(path.join(cwd, '.env.local'), 'private test fixture');
      await git(cwd, ['add', '.env.local']);
    });
    await expect(exportMission(svc, owner, mission.id)).rejects.toThrow(/configuração privada/);
    secret.status = 'failed';
    await delivery(async (cwd) => {
      fs.writeFileSync(path.join(cwd, '.gitattributes'), 'README.md export-ignore\n');
      await git(cwd, ['add', '.gitattributes']);
    });
    const zip = await exportMission(svc, owner, mission.id);
    expect(zip.files).toEqual(['.gitattributes', 'README.md']);
    expect(contents(zip.data).get('jlcon-' + mission.id + '/README.md')?.toString()).toBe('seed\n');
  }, 30_000);
});
