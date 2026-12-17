import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type { JlEvent, State } from './types.js';

export function jlconHome(): string {
  return process.env.JLCON_HOME || path.join(os.homedir(), '.jlcon');
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

export const now = () => new Date().toISOString();

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_\-]{16,}/g, // OpenAI / DeepSeek style
  /sk-ant-[A-Za-z0-9_\-]{16,}/g,
  /xai-[A-Za-z0-9_\-]{16,}/g,
  /AIza[0-9A-Za-z_\-]{30,}/g, // Google
  /jlc_[a-f0-9]{32,}/g, // our own tokens
];

/** Remove anything that looks like a credential before it reaches logs or the UI. */
export function redact(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) out = out.replace(re, '[redacted]');
  return out;
}

function redactDeep<T>(v: T): T {
  if (typeof v === 'string') return redact(v) as T;
  if (Array.isArray(v)) return v.map(redactDeep) as T;
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) o[k] = redactDeep(val);
    return o as T;
  }
  return v;
}

export function emptyState(): State {
  return { version: 1, chat: [], proposals: [], reports: [], agents: [], missions: [], tasks: [], sessions: [], grants: [], settings: { setupPending: true, maxGlobalSessions: 8, autoApprove: { enabled: false } } };
}

/** Local history: state.json (atomic writes) + events.jsonl (append-only). */
export class Store {
  readonly dir: string;
  state: State;
  private listeners = new Set<(e: JlEvent) => void>();
  private eventsFile: string;
  private stateFile: string;
  private backupFile: string;
  private committed?: string;
  private recent: JlEvent[] = [];

  constructor(dir = jlconHome()) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.stateFile = path.join(dir, 'state.json');
    this.eventsFile = path.join(dir, 'events.jsonl');
    this.backupFile = path.join(dir, 'state.backup.json');
    const primary = this.readState(this.stateFile);
    const backup = primary && fs.existsSync(this.backupFile) ? undefined : this.readState(this.backupFile);
    const recovering = !primary && !!backup;
    if (!primary && !backup && (fs.existsSync(this.stateFile) || fs.existsSync(this.backupFile))) {
      throw new Error('Histórico inválido. Preserve a pasta ' + dir + ' e restaure uma cópia válida de state.json.');
    }
    this.state = primary ?? backup ?? emptyState();
    if (primary) this.committed = JSON.stringify(primary, null, 2);
    if (fs.existsSync(this.eventsFile)) {
      const raw = fs.readFileSync(this.eventsFile, 'utf8');
      const lines = raw.split('\n').filter((l) => l.trim());
      for (const line of lines.slice(-5000)) {
        try {
          const ev = JSON.parse(line);
          if (ev && typeof ev.ts === 'string') this.recent.push(ev);
        } catch { /* Keep incomplete records on disk. Never hide the valid history after them. */ }
      }
      if (raw && !raw.endsWith('\n')) fs.appendFileSync(this.eventsFile, '\n');
    }
    if (recovering) {
      // An older snapshot must not restart jobs or bring revoked access back to life.
      for (const m of this.state.missions) if (m.status === 'running') m.status = 'paused';
      for (const g of this.state.grants) if (g.status === 'granted' || g.status === 'pending') g.status = 'revoked';
      this.state.clients = [];
      this.state.settings.autoApprove = { enabled: false };
      this.state.settings.autonomy = { enabled: false };
      if (fs.existsSync(this.stateFile)) fs.copyFileSync(this.stateFile, this.stateFile + '.' + newId('corrupt'), fs.constants.COPYFILE_EXCL);
      this.save();
      this.emit({ kind: 'action', action: 'state_recovered', measured: true, data: { message: 'Histórico recuperado da cópia local. Revise as missões e reconecte as CLIs.' } });
    }
  }

  private readState(file: string): State | undefined {
    if (!fs.existsSync(file)) return;
    const raw = fs.readFileSync(file, 'utf8');
    let data: State;
    try { data = JSON.parse(raw); } catch { return; }
    if (typeof data?.version === 'number' && data.version > 1) throw new Error('Histórico de uma versão mais recente. Atualize a JL CON.');
    if (data?.version !== 1 || !Number.isInteger(data.settings?.maxGlobalSessions)) return;
    for (const k of ['missions', 'agents', 'sessions', 'tasks', 'grants'] as const) {
      if (!Array.isArray(data[k]) || data[k].some((v) => !v || typeof v.id !== 'string')) return;
    }
    for (const k of ['chat', 'reports', 'proposals', 'clients'] as const) if (k in data && !Array.isArray(data[k])) return;
    return { ...emptyState(), ...data };
  }

  save(): void {
    const next = JSON.stringify(this.state, null, 2);
    if (this.committed === next && fs.existsSync(this.stateFile) && fs.existsSync(this.backupFile)) return;
    if (this.committed || !fs.existsSync(this.backupFile)) this.writeAtomic(this.backupFile, this.committed ?? next);
    if (this.committed !== next || !fs.existsSync(this.stateFile)) this.writeAtomic(this.stateFile, next);
    this.committed = next;
  }

  private writeAtomic(file: string, text: string): void {
    const tmp = file + '.' + newId('save') + '.tmp';
    try {
      fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx', flush: true });
      for (let i = 0; ; i++) {
        try {
          fs.renameSync(tmp, file);
          return;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (i >= 8 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (i + 1));
        }
      }
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  emit(e: Omit<JlEvent, 'id' | 'ts'>): JlEvent {
    const ev: JlEvent = redactDeep({ id: newId('ev'), ts: now(), ...e });
    fs.appendFileSync(this.eventsFile, JSON.stringify(ev) + '\n');
    this.recent.push(ev);
    if (this.recent.length > 5000) this.recent.splice(0, this.recent.length - 5000);
    for (const l of this.listeners) l(ev);
    return ev;
  }

  /** Drop events for good, from memory and from events.jsonl (the owner deleted what they belong to).
   *  Lines that can't be parsed are kept: never hide history that isn't ours to judge. */
  forgetEvents(match: (e: JlEvent) => boolean): number {
    const before = this.recent.length;
    this.recent = this.recent.filter((e) => !match(e));
    let dropped = before - this.recent.length;
    if (fs.existsSync(this.eventsFile)) {
      const lines = fs.readFileSync(this.eventsFile, 'utf8').split('\n').filter((l) => l.trim());
      const keep = lines.filter((line) => {
        try {
          return !match(JSON.parse(line));
        } catch {
          return true;
        }
      });
      dropped = Math.max(dropped, lines.length - keep.length);
      if (keep.length !== lines.length) this.writeAtomic(this.eventsFile, keep.map((l) => l + '\n').join(''));
    }
    return dropped;
  }

  /** Save, and make the backup copy match too, so deleted data doesn't survive in state.backup.json. */
  saveClean(): void {
    const next = JSON.stringify(this.state, null, 2);
    this.writeAtomic(this.stateFile, next);
    this.writeAtomic(this.backupFile, next);
    this.committed = next;
  }

  events(filter: { missionId?: string; agentId?: string; taskId?: string; since?: string; limit?: number } = {}): JlEvent[] {
    let out = this.recent;
    if (filter.missionId) out = out.filter((e) => e.missionId === filter.missionId);
    if (filter.agentId) out = out.filter((e) => e.agentId === filter.agentId);
    if (filter.taskId) out = out.filter((e) => e.taskId === filter.taskId);
    if (filter.since) out = out.filter((e) => e.ts > filter.since!);
    return out.slice(-(filter.limit ?? 500));
  }

  onEvent(fn: (e: JlEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}
