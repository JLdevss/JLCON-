import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnvironment } from '../adapters/process.js';
import { assertCan } from '../core/permissions.js';
import type { Service } from '../core/service.js';
import type { Principal } from '../core/types.js';
import { workspaceFile } from './workspace-path.js';

const MAX_BYTES = 32 * 1024 * 1024;
const NULL_FILE = process.platform === 'win32' ? 'NUL' : '/dev/null';
const tooLarge = () => fail('A exportação excede o limite de 32 MiB.', 413);
function fail(message: string, status = 400) {
  return Object.assign(new Error(message), { status });
}
function oid(value: string): string {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) throw fail('A entrega não possui um identificador Git válido.');
  return value;
}

// Binary-safe and deliberately independent of user Git configuration, credentials and hooks.
function runGit(cwd: string, args: string[], objects?: string): Promise<Buffer> {
  const env = childEnvironment({
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: NULL_FILE, GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '',
    ...(objects ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: objects.includes(path.delimiter) ? JSON.stringify(objects) : objects } : {}),
  });
  const fixed = ['-c', 'user.name=JL CON', '-c', 'user.email=jlcon@localhost', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=' + NULL_FILE];
  return new Promise((resolve, reject) => {
    execFile('git', [...fixed, ...args], {
      cwd, env, shell: false, windowsHide: true, encoding: 'buffer', maxBuffer: MAX_BYTES, timeout: 60_000,
    }, (err, out) => {
      if (!err) return resolve(out);
      if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(tooLarge());
      if (args[0] === 'merge-tree' && err.code === 1) return reject(fail('Há conflitos entre as entregas. Revise as diferenças antes de exportar.', 409));
      reject(fail('O Git não conseguiu preparar as entregas para exportação. Verifique a cópia da missão.', 409));
    });
  });
}

function inspectTree(listing: Buffer, scratch: string): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  for (const row of decoder.decode(listing).split('\0')) {
    if (!row) continue;
    const match = /^100(?:644|755) blob [a-f0-9]+ +(\d+)\t(.+)$/s.exec(row);
    if (!match) throw fail('O ZIP não permite links simbólicos, submódulos ou entradas especiais.');
    const [, bytes, name] = match;
    size += Number(bytes);
    if (size > MAX_BYTES) throw tooLarge();
    // Prevent ambiguous paths when the ZIP is unpacked on a different operating system.
    if (name.includes('\\') || name.split('/').includes('.') || seen.has(name.normalize('NFC').toLowerCase())) throw fail('Nome de arquivo ambíguo no ZIP.');
    workspaceFile(path.join(scratch, 'listing'), name);
    const sensitive = name.split('/').some((part) =>
      /^(?:\.ssh|\.aws|\.gnupg|\.jlcon|\.codex|\.claude|\.npmrc|\.netrc|\.git-credentials|credentials\.json|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx))$/i.test(part) ||
      (/^\.env(?:\.|$)/i.test(part) && !/^\.env\.(?:example|sample|template)$/i.test(part)));
    if (sensitive) throw fail('A entrega contém um arquivo de configuração privada ou uma chave. Remova-o antes de exportar.');
    seen.add(name.normalize('NFC').toLowerCase());
    files.push(name);
  }
  if (!files.length) throw fail('Não há arquivos para exportar.');
  return files;
}

/** Export recorded successful commits, not the current values of mutable agent branches or files on disk. */
export async function exportMission(svc: Service, p: Principal, missionId: string): Promise<{ data: string; files: string[] }> {
  assertCan(p, 'mission.control');
  if (typeof missionId !== 'string' || !/^[a-z0-9_-]{1,80}$/i.test(missionId)) throw fail('Missão inválida.');
  const mission = svc.mission(missionId);
  const commits = [...new Set(svc.state.tasks
    .filter((t) => t.missionId === missionId && t.status === 'done' && t.result?.commit)
    .map((t) => oid(t.result!.commit!)))];
  if (!commits.length) throw fail('Nenhuma entrega concluída com alterações para exportar.');

  const workspaces = path.resolve(svc.store.dir, 'workspaces');
  const project = path.join(workspaces, missionId);
  const repo = path.join(project, 'repo');
  const gitDir = path.join(repo, '.git');
  const objects = path.join(gitDir, 'objects');
  const directories = [workspaces, project, repo, gitDir, objects];
  if (path.resolve(mission.repoPath) !== repo || !directories.every((d) => fs.lstatSync(d, { throwIfNoEntry: false })?.isDirectory()) ||
      fs.lstatSync(path.join(objects, 'info', 'alternates'), { throwIfNoEntry: false })) {
    throw fail('A cópia da missão precisa ser um repositório local e isolado.');
  }
  let base = oid((await runGit(repo, ['rev-parse', '--verify', 'refs/heads/main^{commit}'])).toString().trim());

  // Only read the mission's object database. Virtual commits and merge results live in a separate, short-lived bare repo.
  const scratch = await fs.promises.mkdtemp(path.join(project, 'export-'));
  try {
    await runGit(scratch, ['init', '--bare', '--quiet', '--template=', '--object-format=' + (base.length === 64 ? 'sha256' : 'sha1')]);
    await fs.promises.mkdir(path.join(scratch, 'info'), { recursive: true });
    // The manifest and the archive must contain the same bytes, regardless of a project's .gitattributes.
    await fs.promises.writeFile(path.join(scratch, 'info', 'attributes'), '* -export-ignore -export-subst -filter -text -ident -working-tree-encoding !merge\n');
    const run = (args: string[]) => runGit(scratch, args, objects);
    for (const commit of commits) {
      if (commit === base) continue;
      const merged = await run(['merge-tree', '--write-tree', '--name-only', '--no-messages', base, commit]);
      const tree = oid(merged.toString().trim());
      base = oid((await run(['commit-tree', tree, '-p', base, '-p', commit, '-m', 'JL CON virtual export'])).toString().trim());
    }
    const files = inspectTree(await run(['ls-tree', '-r', '-l', '-z', base]), scratch);
    const zip = await run(['archive', '--format=zip', '--prefix=jlcon-' + missionId + '/', base]);
    if (zip.length > MAX_BYTES) throw tooLarge();
    return { data: zip.toString('base64'), files };
  } finally {
    await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
}
