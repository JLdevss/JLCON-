// The "Prédio": an inhabited office drawn as SVG. Original JL art — procedural characters built from
// simple shapes. Poses/animations come only from real state (metrics, tasks, proposals); the look
// (hair, clothes, accessories) is the agent's editable fiction and never implies activity.
import type { AgentLook, AgentProfile } from '../core/types.js';

export type PersonState = 'working' | 'waiting' | 'stuck' | 'done' | 'idle';

export interface OfficeAgent {
  agent: AgentProfile;
  state: PersonState;
  simulated: boolean;
  bubble?: string; // short text from the real current task / reason
  deskActions: number;
}

export interface OfficeManager {
  state: 'working' | 'alert' | 'done' | 'idle';
  planLabel?: string; // e.g. "PLANO SIMULADO · sem IA"
  board: string[]; // lines on the board (real counts)
  bubble?: string;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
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

function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * f)));
  return '#' + [c(n >> 16), c((n >> 8) & 255), c(n & 255)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

function hair(l: Required<AgentLook>, back: boolean): string {
  const c = l.hair;
  switch (l.hairStyle) {
    case 'careca':
      return '';
    case 'longo':
      return back ? `<path d="M-17,-108 Q-19,-78 -12,-70 L12,-70 Q19,-78 17,-108 Z" fill="${c}"/>` : `<path d="M-16,-106 Q-15,-124 0,-124 Q15,-124 16,-106 Q8,-116 -2,-113 Q-10,-111 -16,-106 Z" fill="${c}"/>`;
    case 'coque':
      return back ? `<circle cx="0" cy="-125" r="8" fill="${c}"/>` : `<path d="M-16,-104 Q-15,-123 0,-123 Q15,-123 16,-104 Q10,-115 0,-114 Q-10,-115 -16,-104 Z" fill="${c}"/>`;
    case 'cacheado':
      return back
        ? ''
        : `<g fill="${c}">${[-14, -7, 0, 7, 14].map((x, i) => `<circle cx="${x}" cy="${-118 + (i % 2) * 3}" r="7"/>`).join('')}<circle cx="-16" cy="-108" r="5"/><circle cx="16" cy="-108" r="5"/></g>`;
    case 'moicano':
      return back ? '' : `<path d="M-4,-104 L-5,-128 Q0,-133 5,-128 L4,-104 Z" fill="${c}"/>`;
    default: // curto
      return back ? '' : `<path d="M-16,-103 Q-16,-122 0,-122 Q16,-122 16,-103 Q12,-112 2,-112 Q-8,-113 -16,-103 Z" fill="${c}"/>`;
  }
}

function torso(l: Required<AgentLook>, color: string): string {
  const dark = shade(color, 0.72);
  switch (l.outfit) {
    case 'terno':
      return `<path d="M-21,-86 Q-21,-90 -16,-90 L16,-90 Q21,-90 21,-86 L22,-48 L-22,-48 Z" fill="#2a2f3a"/>
        <path d="M-6,-90 L0,-78 L6,-90 Z" fill="#f4f4f4"/><path d="M-2,-82 L2,-82 L3,-58 L0,-54 L-3,-58 Z" fill="${color}"/>`;
    case 'jaleco':
      return `<path d="M-21,-86 Q-21,-90 -16,-90 L16,-90 Q21,-90 21,-86 L23,-44 L-23,-44 Z" fill="#f2f4f7"/>
        <path d="M-7,-90 L0,-72 L7,-90 Z" fill="${color}"/><line x1="0" y1="-72" x2="0" y2="-46" stroke="#c9ced6" stroke-width="1.2"/>
        <rect x="8" y="-70" width="8" height="6" rx="1" fill="#dde3ea"/>`;
    case 'moletom':
      return `<path d="M-21,-84 Q-21,-91 -14,-91 L14,-91 Q21,-91 21,-84 L22,-48 L-22,-48 Z" fill="${color}"/>
        <path d="M-12,-91 Q0,-80 12,-91" stroke="${dark}" stroke-width="3" fill="none"/><rect x="-11" y="-64" width="22" height="9" rx="3" fill="${dark}"/>`;
    case 'camisa':
      return `<path d="M-21,-86 Q-21,-90 -16,-90 L16,-90 Q21,-90 21,-86 L22,-48 L-22,-48 Z" fill="${color}"/>
        <path d="M-7,-90 L0,-83 L7,-90 L4,-92 L0,-88 L-4,-92 Z" fill="#f4f4f4"/><g fill="${dark}"><circle cx="0" cy="-76" r="1.1"/><circle cx="0" cy="-68" r="1.1"/><circle cx="0" cy="-60" r="1.1"/></g>`;
    default: // camiseta
      return `<path d="M-21,-86 Q-21,-90 -16,-90 L16,-90 Q21,-90 21,-86 L22,-48 L-22,-48 Z" fill="${color}"/><path d="M-7,-90 Q0,-84 7,-90" stroke="${dark}" stroke-width="2" fill="none"/>`;
  }
}

function sleeve(l: Required<AgentLook>, color: string): string {
  if (l.outfit === 'jaleco') return '#f2f4f7';
  if (l.outfit === 'terno') return '#2a2f3a';
  return color;
}

function face(l: Required<AgentLook>, state: PersonState): string {
  const mouth =
    state === 'done' ? 'M-5,-97 Q0,-92 5,-97' : state === 'stuck' ? 'M-5,-94 Q0,-98 5,-94' : state === 'working' ? 'M-3,-96 L3,-96' : 'M-4,-96 Q0,-94 4,-96';
  const brows = state === 'stuck' ? `<path d="M-10,-111 L-4,-109 M10,-111 L4,-109" stroke="#3a2a20" stroke-width="1.4"/>` : '';
  let acc = '';
  if (l.accessory === 'oculos') acc = `<g fill="none" stroke="#222" stroke-width="1.5"><circle cx="-6" cy="-104" r="4.5"/><circle cx="6" cy="-104" r="4.5"/><line x1="-1.5" y1="-104" x2="1.5" y2="-104"/></g>`;
  if (l.accessory === 'fone') acc = `<path d="M-16,-104 Q-16,-126 0,-126 Q16,-126 16,-104" stroke="#222" stroke-width="3" fill="none"/><rect x="-19" y="-110" width="6" height="11" rx="2" fill="#333"/><rect x="13" y="-110" width="6" height="11" rx="2" fill="#333"/>`;
  if (l.accessory === 'bone') acc = `<path d="M-16,-110 Q-15,-125 0,-125 Q15,-125 16,-110 Z" fill="${shade(l.pants, 1.6)}"/><path d="M4,-112 L24,-110 L22,-107 L4,-108 Z" fill="${shade(l.pants, 1.3)}"/>`;
  return `<g fill="#2a1d16"><circle cx="-6" cy="-104" r="1.8"/><circle cx="6" cy="-104" r="1.8"/></g>${brows}
    <path d="${mouth}" stroke="#7a3b2a" stroke-width="1.6" fill="none" stroke-linecap="round"/>${acc}`;
}

/** Full-body character, feet at (0,0), ~130px tall. */
export function person(id: string, name: string, color: string, look: Required<AgentLook>, state: PersonState, extra = ''): string {
  const skin = look.skin;
  const sl = sleeve(look, color);
  const laptop =
    state === 'working'
      ? `<g class="laptop"><rect x="-17" y="-66" width="34" height="20" rx="2" fill="#20252e"/><rect x="-15" y="-64" width="30" height="16" rx="1" fill="#4fd1c5" class="glow"/><rect x="-19" y="-47" width="38" height="3" rx="1" fill="#9aa3b2"/></g>`
      : '';
  return `<g class="person st-${state}" data-agent="${esc(id)}" tabindex="0" role="button" aria-label="${esc(name)}: ${state}">
    <ellipse cx="0" cy="0" rx="24" ry="5" fill="#000" opacity=".28"/>
    <g class="body">
      ${hair(look, true)}
      <rect x="-14" y="-50" width="12" height="46" rx="4" fill="${look.pants}"/>
      <rect x="2" y="-50" width="12" height="46" rx="4" fill="${look.pants}"/>
      <ellipse cx="-9" cy="-3" rx="9" ry="4" fill="#1d1d1f"/><ellipse cx="9" cy="-3" rx="9" ry="4" fill="#1d1d1f"/>
      <g class="arm arm-l"><rect x="-29" y="-88" width="9" height="38" rx="4.5" fill="${sl}"/><circle cx="-24.5" cy="-49" r="5" fill="${skin}"/></g>
      ${torso(look, color)}
      <g class="arm arm-r"><rect x="20" y="-88" width="9" height="38" rx="4.5" fill="${sl}"/><circle cx="24.5" cy="-49" r="5" fill="${skin}"/></g>
      ${laptop}
      <g class="head">
        <rect x="-5" y="-94" width="10" height="7" fill="${skin}"/>
        <circle cx="0" cy="-106" r="16" fill="${skin}"/>
        <circle cx="-16" cy="-104" r="3" fill="${skin}"/><circle cx="16" cy="-104" r="3" fill="${skin}"/>
        ${hair(look, false)}
        ${face(look, state)}
      </g>
    </g>
    ${extra}
  </g>`;
}

function bubble(text: string, kind: string, y = -150): string {
  const t = cut(text, 24);
  const w = Math.max(40, t.length * 6.3 + 18);
  return `<g class="bubble b-${kind}" transform="translate(0,${y})"><g class="float">
    <rect x="${-w / 2}" y="-16" width="${w}" height="24" rx="12" class="bubble-bg"/>
    <path d="M-6,8 L0,15 L6,8 Z" class="bubble-bg"/>
    <text x="0" y="0" text-anchor="middle" class="bubble-text">${esc(t)}</text></g></g>`;
}

function desk(state: PersonState, color: string): string {
  const screen =
    state === 'working'
      ? `<g class="code"><rect x="12" y="-117" width="26" height="2.5" fill="#4fd1c5" class="cl c1"/><rect x="12" y="-111" width="18" height="2.5" fill="#f6c453" class="cl c2"/><rect x="16" y="-105" width="22" height="2.5" fill="#9f7aea" class="cl c3"/><rect x="12" y="-99" width="14" height="2.5" fill="#4fd1c5" class="cl c4"/></g>`
      : state === 'stuck'
        ? `<rect x="10" y="-120" width="32" height="26" fill="#5b1f22"/><text x="26" y="-101" text-anchor="middle" fill="#ff8080" font-size="16" font-weight="800">!</text>`
        : state === 'done'
          ? `<rect x="10" y="-120" width="32" height="26" fill="#123a2a"/><path d="M18,-107 L24,-101 L35,-113" stroke="#5ee0a0" stroke-width="3" fill="none"/>`
          : state === 'waiting'
            ? `<rect x="10" y="-120" width="32" height="26" fill="#2c2a1a"/><circle cx="26" cy="-107" r="7" fill="none" stroke="#f5c451" stroke-width="2"/><path d="M26,-111 L26,-107 L29,-105" stroke="#f5c451" stroke-width="2" fill="none"/>`
            : `<rect x="10" y="-120" width="32" height="26" fill="#1a1f29"/>`;
  return `<g class="desk">
    <rect x="4" y="-124" width="44" height="34" rx="3" fill="#11151c" stroke="${color}" stroke-width="1.5"/>
    ${screen}
    <rect x="22" y="-90" width="8" height="10" fill="#3a404c"/>
    <rect x="-6" y="-80" width="92" height="7" rx="2" fill="#8b6b4a"/>
    <rect x="-2" y="-73" width="5" height="73" fill="#6e543a"/><rect x="77" y="-73" width="5" height="73" fill="#6e543a"/>
    <rect x="56" y="-92" width="10" height="12" rx="2" fill="#e9e2d0"/><rect x="66" y="-89" width="3" height="6" rx="1.5" fill="none" stroke="#e9e2d0" stroke-width="1.5"/>
  </g>`;
}

function nameTag(a: OfficeAgent): string {
  const n = cut(a.agent.name, 16);
  const role = cut(a.agent.role, 18);
  const w = Math.max(n.length, role.length) * 6.6 + 22;
  const sim = a.simulated ? `<g transform="translate(0,46)"><rect x="-48" y="-9" width="96" height="15" rx="4" class="sim-tag"/><text x="0" y="2" text-anchor="middle" class="sim-text">SIMULADO · sem IA</text></g>` : '';
  const desk = a.deskActions ? `<g transform="translate(${w / 2 + 12},14)"><circle r="9" fill="${safe(a.agent.color, '#ffb020')}"/><path d="M-3,-4 L4,1 L0,1.5 L2,5 L0.5,5.7 L-1.3,2.3 L-3,4 Z" fill="#111"/></g>` : '';
  return `<g class="tag" transform="translate(0,16)">
    <rect x="${-w / 2}" y="0" width="${w}" height="30" rx="7" class="tag-bg"/><rect x="${-w / 2}" y="0" width="5" height="30" rx="2" fill="${safe(a.agent.color, '#888')}"/>
    <text x="3" y="13" text-anchor="middle" class="tag-name">${esc(n)}</text>
    <text x="3" y="25" text-anchor="middle" class="tag-role">${esc(role)}</text>${desk}${sim}</g>`;
}

const STATE_BUBBLE: Record<PersonState, (b?: string) => [string, string] | undefined> = {
  working: (b) => [b ?? 'trabalhando…', 'work'],
  waiting: (b) => [b ?? 'esperando', 'wait'],
  stuck: (b) => [b ?? 'travado!', 'stuck'],
  done: () => ['✓ entregue', 'done'],
  idle: () => undefined,
};

function room(width: number, h: number, title: string, sub: string, variant: string): string {
  const windows = Array.from({ length: Math.max(1, Math.floor((width - 260) / 260)) }, (_, i) => {
    const x = 250 + i * 260;
    return `<g transform="translate(${x},28)"><rect width="120" height="72" rx="4" fill="url(#sky)"/><rect width="120" height="72" rx="4" fill="none" stroke="#2b3240" stroke-width="5"/>
      <line x1="60" y1="0" x2="60" y2="72" stroke="#2b3240" stroke-width="4"/><g fill="#0f1a2d" opacity=".55"><rect x="8" y="44" width="16" height="28"/><rect x="28" y="34" width="12" height="38"/><rect x="72" y="40" width="18" height="32"/><rect x="94" y="28" width="14" height="44"/></g></g>`;
  }).join('');
  return `<rect x="0" y="0" width="${width}" height="${h}" fill="url(#wall-${variant})"/>
    ${windows}
    <rect x="0" y="${h - 104}" width="${width}" height="104" fill="url(#floor)"/>
    <rect x="0" y="${h - 106}" width="${width}" height="4" fill="#2a2f3a"/>
    <g transform="translate(18,22)"><rect width="190" height="54" rx="8" fill="#0c0f14" opacity=".72"/>
      <text x="14" y="23" class="floor-title">${esc(cut(title, 24))}</text><text x="14" y="42" class="floor-sub">${esc(cut(sub, 30))}</text></g>
    <g transform="translate(${width - 46},${h - 84})"><rect x="-10" y="-30" width="20" height="30" rx="3" fill="#7a4e2d"/><circle cx="0" cy="-44" r="16" fill="#2f7d4f"/><circle cx="-10" cy="-36" r="10" fill="#3a9a5f"/><circle cx="10" cy="-38" r="11" fill="#2c6e46"/></g>`;
}

const DEFS = `<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b5b8c"/><stop offset="1" stop-color="#e9a46a"/></linearGradient>
  <linearGradient id="wall-team" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1f2633"/><stop offset="1" stop-color="#171c26"/></linearGradient>
  <linearGradient id="wall-board" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a2418"/><stop offset="1" stop-color="#1c1912"/></linearGradient>
  <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a3026"/><stop offset="1" stop-color="#241d17"/></linearGradient>
</defs>`;

const FLOOR_H = 298;
const FEET = FLOOR_H - 80; // characters stand on the floor band, tags fit below
const SPACING = 222;
const SCALE = 1.18; // people + desks are drawn a bit larger than the room grid
const X0 = 300; // first desk, clear of the floor name plate

export function renderManagerFloor(m: OfficeManager, width: number): string {
  const look: Required<AgentLook> = { skin: '#d9a77c', hair: '#3b2a1e', hairStyle: 'curto', outfit: 'terno', accessory: 'oculos', pants: '#2a2f3a' };
  const st: PersonState = m.state === 'working' ? 'working' : m.state === 'alert' ? 'stuck' : m.state === 'done' ? 'done' : 'idle';
  const lines = m.board.slice(0, 4).map((l, i) => `<text x="16" y="${30 + i * 18}" class="board-line">${esc(cut(l, 40))}</text>`).join('');
  const plan = m.planLabel ? `<g transform="translate(16,${30 + m.board.length * 18 + 6})"><rect x="0" y="-12" width="170" height="17" rx="4" class="sim-tag"/><text x="85" y="1" text-anchor="middle" class="sim-text">${esc(m.planLabel)}</text></g>` : '';
  const b = m.bubble ? bubble(m.bubble, m.state === 'alert' ? 'stuck' : m.state === 'done' ? 'done' : 'work') : '';
  return `<g class="floor-room" transform="translate(0,0)">
    ${room(width, FLOOR_H, 'Diretoria', 'Gerente Geral', 'board')}
    <g transform="translate(${X0 + 150},36)"><rect width="300" height="120" rx="6" fill="#f4f1ea"/><rect width="300" height="120" rx="6" fill="none" stroke="#8b6b4a" stroke-width="4"/>
      <text x="16" y="-6" class="floor-sub">quadro do plano</text>${lines}${plan}</g>
    <g transform="translate(${X0},${FEET}) scale(${SCALE})" class="mgr">
      ${person('manager', 'Gerente Geral', '#ffb020', look, st, '')}
      ${b}
      <g transform="translate(0,16)"><rect x="-58" y="0" width="116" height="30" rx="7" class="tag-bg"/><rect x="-58" y="0" width="5" height="30" rx="2" fill="#ffb020"/>
        <text x="3" y="13" text-anchor="middle" class="tag-name">Gerente Geral</text><text x="3" y="25" text-anchor="middle" class="tag-role">porta de entrada</text></g>
    </g>
    <rect x="0" y="${FLOOR_H - 2}" width="${width}" height="6" fill="#0b0d10"/>
  </g>`;
}

export function renderTeamFloor(title: string, sub: string, people: OfficeAgent[], width: number, y: number): string {
  const xs = people.map((_, i) => X0 + i * SPACING);
  return `<g class="floor-room" transform="translate(0,${y})">
    ${room(width, FLOOR_H, title, sub, 'team')}
    ${people
      .map((p, i) => {
        const look = lookFor(p.agent);
        const color = safe(p.agent.color, '#888');
        const bb = STATE_BUBBLE[p.state](p.bubble);
        return `<g transform="translate(${xs[i]},${FEET}) scale(${SCALE})">
          <g transform="translate(14,0)">${desk(p.state, color)}</g>
          ${person(p.agent.id, p.agent.name, color, look, p.state, nameTag(p))}
          ${bb ? bubble(bb[0], bb[1]) : ''}
        </g>`;
      })
      .join('')}
    <rect x="0" y="${FLOOR_H - 2}" width="${width}" height="6" fill="#0b0d10"/>
  </g>`;
}

export function renderOffice(manager: OfficeManager, floors: { title: string; sub: string; people: OfficeAgent[] }[]): string {
  const maxPeople = Math.max(4, ...floors.map((f) => f.people.length));
  const width = Math.max(1000, X0 + maxPeople * SPACING);
  const height = FLOOR_H * (floors.length + 1) + 4;
  return `<svg class="building" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, system-ui, sans-serif">
    ${DEFS}
    ${renderManagerFloor(manager, width)}
    ${floors.map((f, i) => renderTeamFloor(f.title, f.sub, f.people, width, FLOOR_H * (i + 1) + 4)).join('')}
  </svg>`;
}
