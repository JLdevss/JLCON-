import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { efforts, type Effort, type ModelChoice } from '../core/execution.js';

// Return only public option names from the local CLI catalogue. Never load authentication files.
export function codexModels(home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')): ModelChoice[] {
  try {
    const file = path.join(home, 'models_cache.json');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) return [];
    const data = JSON.parse(fs.readFileSync(file,'utf8'));
    const result: ModelChoice[] = [];
    for (const m of data.models) {
      if (m?.visibility !== 'list' || typeof m.slug !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,100}$/i.test(m.slug)) continue;
      const levels = (Object.keys(efforts) as Effort[]).filter(key =>
        Array.isArray(m.supported_reasoning_levels) && m.supported_reasoning_levels.some((x: {effort?: string}) => x?.effort === key));
      result.push({ id: m.slug, levels, fast: Array.isArray(m.additional_speed_tiers) && m.additional_speed_tiers.includes('fast') });
    }
    return result;
  } catch { return []; }
}
