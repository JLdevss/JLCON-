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
  return { version: 1, chat: [], proposals: [], reports: [], agents: [], missions: [], tasks: [], sessions: [], grants: [], settings: { maxGlobalSessions: 8, autoApprove: { enabled: false } } };
}

/** Local history: state.json (atomic writes) + events.jsonl (append-only). */
export class Store {
  readonly dir: string;
  state: State;
  private listeners = new Set<(e: JlEvent) => void>();
  private eventsFile: string;
  private stateFile: string;
  private recent: JlEvent[] = [];

  constructor(dir = jlconHome()) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.stateFile = path.join(dir, 'state.json');
    this.eventsFile = path.join(dir, 'events.jsonl');
    this.state = fs.existsSync(this.stateFile) ? { ...emptyState(), ...JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) } : emptyState();
    if (fs.existsSync(this.eventsFile)) {
      const lines = fs.readFileSync(this.eventsFile, 'utf8').trim().split('\n').filter(Boolean);
      this.recent = lines.slice(-5000).map((l) => JSON.parse(l));
    }
  }

  save(): void {
    // Per-process temp file (two writers must never rename each other's file) + short retry: on Windows an
    // antivirus/indexer can briefly lock the target and rename fails with EPERM/EBUSY.
    const tmp = `${this.stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    for (let i = 0; ; i++) {
      try {
        fs.renameSync(tmp, this.stateFile);
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (i >= 8 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (i + 1));
      }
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
