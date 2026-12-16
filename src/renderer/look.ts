// Default look of a character (stable per agent id), overridden by what the owner customised. Pure fiction:
// it never implies activity. Used by the 3D headquarters and the agent editor.
import type { AgentLook, AgentProfile } from '../core/types.js';
const HEX = /^#[0-9a-f]{6}$/i;
const safe = (c: string | undefined, d: string) => (c && HEX.test(c) ? c : d);

function hash(s: string): number {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

const SKINS = ['#f6d3b3', '#e8b58f', '#c98e62', '#a0663f', '#7a4a2a', '#5a3620'];
const HAIRS = ['#2b1b10', '#5a3825', '#b8862b', '#1c1c1c', '#8e3b26', '#cfcfcf', '#6b4423'];
const PANTS = ['#2f3a4f', '#3b3b3b', '#4a3b2a', '#1f2d3d', '#3d4a3a'];
const STYLES: NonNullable<AgentLook['hairStyle']>[] = ['curto', 'longo', 'coque', 'cacheado', 'careca', 'moicano'];
const OUTFITS: NonNullable<AgentLook['outfit']>[] = ['camiseta', 'moletom', 'camisa', 'jaleco'];
const ACCS: NonNullable<AgentLook['accessory']>[] = ['nenhum', 'oculos', 'fone', 'nenhum', 'bone'];

/** Default look derived from the agent id (stable), overridden by whatever the user customised. */
export function lookFor(a: Pick<AgentProfile, 'id' | 'look'>): Required<AgentLook> {
  const h = hash(a.id);
  const d: Required<AgentLook> = {
    skin: SKINS[h % SKINS.length],
    hair: HAIRS[(h >>> 3) % HAIRS.length],
    hairStyle: STYLES[(h >>> 6) % STYLES.length],
    outfit: OUTFITS[(h >>> 9) % OUTFITS.length],
    accessory: ACCS[(h >>> 12) % ACCS.length],
    pants: PANTS[(h >>> 15) % PANTS.length],
  };
  const l = a.look ?? {};
  return {
    skin: safe(l.skin, d.skin),
    hair: safe(l.hair, d.hair),
    pants: safe(l.pants, d.pants),
    hairStyle: l.hairStyle ?? d.hairStyle,
    outfit: l.outfit ?? d.outfit,
    accessory: l.accessory ?? d.accessory,
  };
}
