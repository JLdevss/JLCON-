// JL CON headquarters in 3D: a cut-away office building that grows one storey per project (Térreo at the bottom,
// one floor per project in the middle, Direção on top) with procedural low-poly characters. Pure view layer — it only renders what app.ts hands it (agent ids,
// states derived from real events) and reports picks back. No business logic lives here.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { AgentLook } from '../core/types.js';
import { BUILDING, deskSlots, type FloorDef } from './hq-layout.js';

export type HqState = 'idle' | 'waiting' | 'working' | 'blocked' | 'reviewing' | 'done';
export interface HqAgent {
  id: string;
  name: string;
  role: string;
  color: string;
  look: Required<AgentLook>;
  state: HqState;
  bubble?: string;
  simulated: boolean;
  /** floor key from planBuilding(): 'terreo', 'p:<missionId>', 'ia:<provider>' */
  floor: string;
  deskClicks: number;
}
export interface HqManager { state: 'idle' | 'working' | 'alert' | 'done'; bubble?: string; board: string[]; planLabel?: string }
export type HqView = { mode: 'overview' } | { mode: 'floor'; floor: string } | { mode: 'agent'; id: string; floor: string };

const { width: W, depth: D, storey: H } = BUILDING;
export const STATE_COLOR: Record<HqState, string> = { idle: '#7b8494', waiting: '#f5c451', working: '#4fd1c5', blocked: '#f05252', reviewing: '#b38cff', done: '#5ee0a0' };
export const STATE_LABEL: Record<HqState, string> = { idle: 'livre', waiting: 'aguardando', working: 'trabalhando', blocked: 'bloqueado', reviewing: 'revisando', done: 'concluído' };
const STATE_GLYPH: Record<HqState, string> = { idle: '·', waiting: '⏳', working: '</>', blocked: '!', reviewing: '🔍', done: '✓' };

// ───────── small builders (shared geometry/material caches keep the scene light) ─────────
const matCache = new Map<string, THREE.MeshStandardMaterial>();
function mat(color: string | number, o: { emissive?: string | number; ei?: number; rough?: number; metal?: number } = {}) {
  const key = `${color}|${o.emissive ?? ''}|${o.ei ?? 0}|${o.rough ?? 0.82}|${o.metal ?? 0}`;
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: o.rough ?? 0.82, metalness: o.metal ?? 0, flatShading: true });
    if (o.emissive !== undefined) {
      m.emissive = new THREE.Color(o.emissive);
      m.emissiveIntensity = o.ei ?? 1;
    }
    matCache.set(key, m);
  }
  return m;
}
const geoCache = new Map<string, THREE.BufferGeometry>();
function geo<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
  let g = geoCache.get(key) as T | undefined;
  if (!g) geoCache.set(key, (g = make()));
  return g;
}
function mesh(g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, shadow = true) {
  const o = new THREE.Mesh(g, m);
  o.position.set(x, y, z);
  o.castShadow = shadow;
  o.receiveShadow = true;
  return o;
}
const box = (w: number, h: number, d: number, c: string | number, x = 0, y = 0, z = 0, o?: Parameters<typeof mat>[1]) =>
  mesh(geo(`b${w},${h},${d}`, () => new THREE.BoxGeometry(w, h, d)), mat(c, o), x, y, z);
const cyl = (rt: number, rb: number, h: number, c: string | number, x = 0, y = 0, z = 0, seg = 10) =>
  mesh(geo(`c${rt},${rb},${h},${seg}`, () => new THREE.CylinderGeometry(rt, rb, h, seg)), mat(c), x, y, z);
const sph = (r: number, c: string | number, x = 0, y = 0, z = 0, o?: Parameters<typeof mat>[1]) =>
  mesh(geo(`s${r}`, () => new THREE.SphereGeometry(r, 12, 9)), mat(c, o), x, y, z);
const cap = (r: number, len: number, c: string | number, x = 0, y = 0, z = 0) =>
  mesh(geo(`k${r},${len}`, () => new THREE.CapsuleGeometry(r, len, 3, 8)), mat(c), x, y, z);

function hash(s: string) {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
function shade(hex: string, k: number) {
  const c = new THREE.Color(hex);
  c.multiplyScalar(k);
  return '#' + c.getHexString();
}

// ───────── canvas text (labels, signs, boards) ─────────
function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
function rr(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}
function fit(g: CanvasRenderingContext2D, text: string, max: number) {
  if (g.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && g.measureText(t + '…').width > max) t = t.slice(0, -1);
  return t + '…';
}
const FONT = "'Segoe UI', system-ui, sans-serif";

function sprite(tex: THREE.Texture, w: number, h: number, xray = false) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: !xray }));
  s.scale.set(w, h, 1);
  s.userData.base = [w, h];
  s.renderOrder = 10;
  return s;
}
function setSpriteTex(s: THREE.Sprite, tex: THREE.Texture) {
  const m = s.material as THREE.SpriteMaterial;
  m.map?.dispose();
  m.map = tex;
  m.needsUpdate = true;
}

function tagTexture(name: string, role: string, color: string, simulated: boolean, clicks: number) {
  return canvasTex(512, 150, (g) => {
    g.fillStyle = 'rgba(12,14,19,.92)';
    rr(g, 4, 30, 504, 112, 22);
    g.fill();
    g.strokeStyle = '#2f3644';
    g.lineWidth = 3;
    g.stroke();
    g.fillStyle = color;
    rr(g, 4, 30, 18, 112, 9);
    g.fill();
    g.fillStyle = '#f3f4f7';
    g.font = `800 46px ${FONT}`;
    g.fillText(fit(g, name, 440), 38, 82);
    g.fillStyle = '#a3abb9';
    g.font = `500 30px ${FONT}`;
    g.fillText(fit(g, role, 300), 38, 124);
    let x = 500;
    const chip = (text: string, bg: string, fg: string, border: string) => {
      g.font = `800 24px ${FONT}`;
      const w = g.measureText(text).width + 24;
      x -= w;
      g.fillStyle = bg;
      rr(g, x, 0, w, 36, 10);
      g.fill();
      g.strokeStyle = border;
      g.lineWidth = 2;
      g.stroke();
      g.fillStyle = fg;
      g.fillText(text, x + 12, 27);
      x -= 8;
    };
    if (simulated) chip('SIMULAÇÃO', '#241a45', '#d4c6ff', '#7c5cff');
    if (clicks > 0) chip(`Deskcrew · ${clicks} clique${clicks > 1 ? 's' : ''} real${clicks > 1 ? 'is' : ''}`, '#2a2108', '#ffd27a', '#8a6a12');
  });
}
function iconTexture(state: HqState) {
  return canvasTex(128, 128, (g) => {
    g.fillStyle = STATE_COLOR[state];
    g.beginPath();
    g.arc(64, 64, 56, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(0,0,0,.45)';
    g.lineWidth = 6;
    g.stroke();
    g.fillStyle = '#10131a';
    const glyph = STATE_GLYPH[state];
    g.font = `900 ${glyph.length > 2 ? 40 : 64}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(glyph, 64, 68);
  });
}
function bubbleTexture(text: string, state: HqState) {
  const bg = state === 'blocked' ? '#ffe1e1' : state === 'done' ? '#ddf8ea' : state === 'waiting' ? '#fff4d6' : state === 'reviewing' ? '#efe6ff' : '#f7f7f2';
  const fg = state === 'blocked' ? '#8a1c1c' : state === 'done' ? '#0f5132' : '#1b1f27';
  return canvasTex(640, 110, (g) => {
    g.font = `700 34px ${FONT}`;
    const t = fit(g, text, 590);
    const w = Math.min(630, g.measureText(t).width + 44);
    const x = (640 - w) / 2;
    g.fillStyle = bg;
    rr(g, x, 6, w, 74, 22);
    g.fill();
    g.beginPath();
    g.moveTo(300, 78);
    g.lineTo(320, 104);
    g.lineTo(340, 78);
    g.fill();
    g.fillStyle = fg;
    g.textAlign = 'center';
    g.fillText(t, 320, 55);
  });
}
// The real JL mark (green glass "JL.", the same file as the app icon), drawn on every sign once it loads.
const JL_MARK = new Image();
JL_MARK.src = 'jl-mark.png';
function signTexture(text: string, sub?: string) {
  let tex: THREE.CanvasTexture;
  const mark = (g: CanvasRenderingContext2D) => {
    g.save();
    rr(g, 34, 46, 108, 108, 14);
    g.clip();
    if (JL_MARK.complete && JL_MARK.naturalWidth) g.drawImage(JL_MARK, 34, 46, 108, 108);
    else {
      g.fillStyle = '#a3e635';
      g.fillRect(34, 46, 108, 108);
    }
    g.restore();
  };
  tex = canvasTex(1024, 200, (g) => {
    g.fillStyle = '#14171d';
    rr(g, 0, 0, 1024, 200, 26);
    g.fill();
    mark(g);
    g.textAlign = 'left';
    g.fillStyle = '#f1f3f6';
    g.font = `800 72px ${FONT}`;
    g.fillText(fit(g, text, 820), 172, sub ? 104 : 126);
    if (sub) {
      g.fillStyle = '#a3abb9';
      g.font = `500 38px ${FONT}`;
      g.fillText(fit(g, sub, 820), 174, 156);
    }
  });
  if (!JL_MARK.complete)
    JL_MARK.addEventListener('load', () => {
      mark((tex.image as HTMLCanvasElement).getContext('2d')!);
      tex.needsUpdate = true;
    }, { once: true });
  return tex;
}
function boardTexture(lines: string[], planLabel?: string) {
  return canvasTex(1024, 380, (g) => {
    g.fillStyle = '#f4f2ea';
    g.fillRect(0, 0, 1024, 380);
    g.strokeStyle = '#c9c3b2';
    g.lineWidth = 10;
    g.strokeRect(5, 5, 1014, 370);
    g.fillStyle = '#1d2a44';
    g.font = `800 44px ${FONT}`;
    g.fillText('PLANO DA MISSÃO', 40, 70);
    g.font = `600 38px 'Segoe Print', ${FONT}`;
    lines.slice(0, 4).forEach((l, i) => {
      g.fillStyle = i === 0 ? '#22324f' : '#3b3b3b';
      g.fillText(fit(g, l, 940), 44, 140 + i * 58);
    });
    if (planLabel) {
      g.font = `800 30px ${FONT}`;
      const w = g.measureText(planLabel).width + 34;
      g.fillStyle = '#241a45';
      rr(g, 1024 - w - 30, 26, w, 52, 12);
      g.fill();
      g.fillStyle = '#d4c6ff';
      g.fillText(planLabel, 1024 - w - 13, 63);
    }
  });
}

// ───────── characters ─────────
interface Limb { a: THREE.Group; b: THREE.Group }
interface Person {
  root: THREE.Group;
  body: THREE.Group; // everything that moves with the pose (excluding labels)
  hips: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  armL: Limb;
  armR: Limb;
  legL: Limb;
  legR: Limb;
  ring: THREE.Mesh;
  tag: THREE.Sprite;
  icon: THREE.Sprite;
  bubble: THREE.Sprite;
  phase: number;
  build: number;
}

function limb(upperR: number, upperLen: number, lowerR: number, lowerLen: number, upperC: string, lowerC: string, end: THREE.Object3D) {
  const a = new THREE.Group();
  a.add(cap(upperR, upperLen, upperC, 0, -upperLen / 2 - upperR * 0.4, 0));
  const b = new THREE.Group();
  b.position.y = -upperLen - upperR * 0.8;
  b.add(cap(lowerR, lowerLen, lowerC, 0, -lowerLen / 2 - lowerR * 0.4, 0));
  end.position.y += -lowerLen - lowerR;
  b.add(end);
  a.add(b);
  return { a, b };
}

function hair(head: THREE.Group, look: Required<AgentLook>, color: string) {
  const hc = look.hair;
  const capGeo = geo('haircap', () => new THREE.SphereGeometry(0.158, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.46));
  const capMesh = () => {
    const m = mesh(capGeo, mat(hc), 0, 0.15, -0.012);
    m.scale.set(1, 1.12, 1.05);
    m.rotation.x = -0.3; // hairline above the eyes, longer at the back
    return m;
  };
  switch (look.hairStyle) {
    case 'curto':
      head.add(capMesh());
      break;
    case 'longo':
      {
        const back = sph(0.15, hc, 0, 0.06, -0.06); // long hair framing the face, falling behind the shoulders
        back.scale.set(1.08, 1.55, 0.85);
        head.add(capMesh(), back);
      }
      break;
    case 'coque':
      head.add(capMesh(), sph(0.075, hc, 0, 0.33, -0.08));
      break;
    case 'cacheado': {
      const g = geo('curl', () => new THREE.IcosahedronGeometry(0.075, 0));
      for (let i = 0; i < 11; i++) {
        const a = (i / 11) * Math.PI * 2;
        const r = i % 2 ? 0.11 : 0.13;
        head.add(mesh(g, mat(hc), Math.cos(a) * r, 0.25 + (i % 3) * 0.025, Math.sin(a) * r - 0.02));
      }
      head.add(mesh(g, mat(hc), 0, 0.31, 0));
      break;
    }
    case 'moicano':
      head.add(box(0.05, 0.12, 0.28, hc, 0, 0.3, -0.02));
      break;
    case 'careca':
      head.add(box(0.3, 0.05, 0.12, hc, 0, 0.12, -0.08));
      break;
  }
  switch (look.accessory) {
    case 'oculos': {
      const g = geo('lens', () => new THREE.TorusGeometry(0.036, 0.009, 6, 14));
      head.add(mesh(g, mat('#1b1b1b'), -0.055, 0.15, 0.142, false), mesh(g, mat('#1b1b1b'), 0.055, 0.15, 0.142, false), box(0.04, 0.01, 0.01, '#1b1b1b', 0, 0.152, 0.145));
      break;
    }
    case 'fone': {
      const band = mesh(geo('band', () => new THREE.TorusGeometry(0.165, 0.018, 6, 16, Math.PI)), mat('#22252c'), 0, 0.14, 0);
      head.add(band, cyl(0.05, 0.05, 0.05, color, -0.165, 0.13, 0).rotateZ(Math.PI / 2), cyl(0.05, 0.05, 0.05, color, 0.165, 0.13, 0).rotateZ(Math.PI / 2));
      break;
    }
    case 'bone': {
      const capG = geo('bone', () => new THREE.SphereGeometry(0.163, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.5));
      head.add(mesh(capG, mat(color), 0, 0.17, 0), box(0.24, 0.02, 0.16, shade(color, 0.8), 0, 0.18, 0.16));
      break;
    }
  }
}

function makePerson(id: string, look: Required<AgentLook>, color: string, opts: { manager?: boolean } = {}): Person {
  const h = hash(id);
  const build = opts.manager ? 1.06 : 0.92 + ((h >> 3) % 17) / 100; // height/width variation → distinct silhouettes
  const skin = look.skin;
  const outfit = look.outfit;
  const top = outfit === 'jaleco' ? '#eeeeea' : outfit === 'terno' ? '#262b36' : color;
  const sleeveLow = outfit === 'camiseta' ? skin : top;
  const root = new THREE.Group();
  const body = new THREE.Group();
  body.scale.setScalar(0.95 * build);
  root.add(body);

  const hips = new THREE.Group();
  body.add(hips);
  hips.add(box(0.34, 0.16, 0.22, look.pants, 0, 0.02, 0));
  const shoe = () => box(0.11, 0.08, 0.24, '#1e2026', 0, -0.02, 0.05);
  const legL = limb(0.078, 0.3, 0.066, 0.3, look.pants, look.pants, shoe());
  const legR = limb(0.078, 0.3, 0.066, 0.3, look.pants, look.pants, shoe());
  legL.a.position.set(-0.1, -0.02, 0);
  legR.a.position.set(0.1, -0.02, 0);
  hips.add(legL.a, legR.a);

  const torso = new THREE.Group();
  torso.position.y = 0.08;
  hips.add(torso);
  const chest = cap(0.17, 0.3, top, 0, 0.3, 0);
  chest.scale.set(1.15 * (outfit === 'moletom' ? 1.1 : 1), 1, 0.78);
  torso.add(chest);
  // outfit details
  if (outfit === 'terno') torso.add(box(0.1, 0.22, 0.02, '#f2f2f2', 0, 0.45, 0.13), box(0.045, 0.24, 0.02, color, 0, 0.4, 0.145));
  if (outfit === 'camisa') torso.add(box(0.16, 0.05, 0.05, '#f4f4f4', 0, 0.6, 0.1), box(0.015, 0.32, 0.01, shade(color, 0.7), 0, 0.36, 0.135));
  if (outfit === 'jaleco') torso.add(box(0.09, 0.34, 0.02, color, 0, 0.38, 0.134), box(0.08, 0.06, 0.02, '#9aa7b8', 0.08, 0.48, 0.136));
  if (outfit === 'moletom') {
    const hood = mesh(geo('hood', () => new THREE.TorusGeometry(0.12, 0.045, 6, 12)), mat(shade(color, 0.85)), 0, 0.6, -0.08);
    hood.rotation.x = Math.PI / 2.4;
    torso.add(hood, box(0.22, 0.08, 0.03, shade(color, 0.8), 0, 0.2, 0.135));
  }
  if (outfit === 'camiseta') torso.add(box(0.12, 0.1, 0.02, shade(color, 0.7), 0.05, 0.42, 0.135));

  const hand = () => sph(0.052, skin);
  const armL = limb(0.058, 0.2, 0.05, 0.19, top, sleeveLow, hand());
  const armR = limb(0.058, 0.2, 0.05, 0.19, top, sleeveLow, hand());
  armL.a.position.set(-0.235, 0.53, 0);
  armR.a.position.set(0.235, 0.53, 0);
  torso.add(armL.a, armR.a);

  torso.add(cyl(0.05, 0.055, 0.08, skin, 0, 0.66, 0));
  const head = new THREE.Group();
  head.position.y = 0.69;
  torso.add(head);
  const skull = sph(0.145, skin, 0, 0.15, 0);
  skull.scale.set(1, 1.1, 1);
  head.add(skull, sph(0.019, '#1a1a1a', -0.052, 0.16, 0.133), sph(0.019, '#1a1a1a', 0.052, 0.16, 0.133), box(0.03, 0.05, 0.03, shade(skin, 0.86), 0, 0.12, 0.145));
  head.add(box(0.06, 0.012, 0.01, shade(skin, 0.6), 0, 0.075, 0.138)); // mouth
  if (opts.manager) head.add(box(0.2, 0.06, 0.07, look.hair, 0, 0.055, 0.11)); // beard
  hair(head, look, color);

  // state ring on the floor, labels above
  const ring = new THREE.Mesh(geo('ring', () => new THREE.RingGeometry(0.5, 0.64, 32)), new THREE.MeshBasicMaterial({ color: '#888', transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.025;
  root.add(ring);
  // name tags and state icons stay readable through slabs, so the overview shows who is where on every floor
  const tag = sprite(new THREE.Texture(), 1.7, 0.5, true);
  const icon = sprite(new THREE.Texture(), 0.42, 0.42, true);
  const bubble = sprite(new THREE.Texture(), 2.6, 0.45);
  root.add(tag, icon, bubble);
  const p: Person = { root, body, hips, torso, head, armL, armR, legL, legR, ring, tag, icon, bubble, phase: (h % 628) / 100, build };
  root.traverse((o) => (o.userData.pickRoot = root));
  return p;
}

// ───────── furniture ─────────
function chair(seatColor: string) {
  const g = new THREE.Group();
  g.add(box(0.5, 0.08, 0.48, seatColor, 0, 0.44, 0), box(0.5, 0.56, 0.07, shade(seatColor, 0.8), 0, 0.76, -0.25), cyl(0.03, 0.03, 0.36, '#555b66', 0, 0.22, 0));
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    g.add(box(0.05, 0.04, 0.3, '#3a3f49', Math.sin(a) * 0.14, 0.03, Math.cos(a) * 0.14).rotateY(a));
  }
  return g;
}
function plant(x: number, z: number, s = 1) {
  const g = new THREE.Group();
  g.add(cyl(0.18 * s, 0.14 * s, 0.32 * s, '#c96f3b', 0, 0.16 * s, 0));
  const leaf = geo('leaf', () => new THREE.IcosahedronGeometry(0.26, 0));
  for (let i = 0; i < 4; i++) {
    const m = mesh(leaf, mat(i % 2 ? '#3f8f4f' : '#4fa65d'), Math.cos(i * 1.7) * 0.1 * s, (0.5 + i * 0.13) * s, Math.sin(i * 1.7) * 0.1 * s);
    m.scale.setScalar(s * (1 - i * 0.12));
    g.add(m);
  }
  g.position.set(x, 0, z);
  return g;
}
interface Desk { group: THREE.Group; screen: THREE.Mesh; lamp: THREE.Mesh }
function desk(id: string, color: string, wide = false): Desk {
  const h = hash(id);
  const g = new THREE.Group();
  const w = wide ? 2.4 : 1.7;
  const wood = wide ? '#6b4a32' : ['#d8c3a0', '#cdb38c', '#e0cfb2'][h % 3];
  g.add(box(w, 0.06, 0.82, wood, 0, 0.76, 0.62));
  for (const [x, z] of [[-w / 2 + 0.06, 0.28], [w / 2 - 0.06, 0.28], [-w / 2 + 0.06, 0.96], [w / 2 - 0.06, 0.96]]) g.add(box(0.05, 0.74, 0.05, '#4b505a', x, 0.37, z));
  // laptop (lid faces the camera, screen faces the agent) + angled side monitor whose glow shows the state
  g.add(box(0.44, 0.02, 0.3, '#2c3038', -0.05, 0.8, 0.5));
  const lid = box(0.44, 0.3, 0.02, '#2c3038', -0.05, 0.95, 0.66);
  lid.rotation.x = -0.25;
  g.add(lid);
  g.add(box(0.12, 0.08, 0.005, color, -0.05, 0.97, 0.678).rotateX(-0.25));
  const screen = box(0.62, 0.38, 0.03, '#111', -0.62, 1.12, 0.78, { emissive: '#4fd1c5', ei: 0.6 });
  screen.material = (screen.material as THREE.MeshStandardMaterial).clone();
  screen.rotation.y = 0.55;
  g.add(screen, box(0.05, 0.28, 0.05, '#3a3f49', -0.62, 0.92, 0.8), box(0.2, 0.02, 0.14, '#3a3f49', -0.62, 0.8, 0.8));
  // personal clutter varies per desk
  if (h % 2) g.add(cyl(0.045, 0.04, 0.1, ['#e85d5d', '#5d9be8', '#f2f2f2'][h % 3], 0.62, 0.84, 0.5));
  if (h % 3 === 0) g.add(box(0.26, 0.04, 0.34, '#f3f1e8', 0.6, 0.81, 0.78));
  if (h % 5 === 1) g.add(plant(0, 0, 0.45).translateX(0.68).translateY(0.79).translateZ(0.85));
  const lamp = sph(0.05, '#222', w / 2 - 0.12, 0.84, 0.98, { emissive: '#4fd1c5', ei: 1 });
  lamp.material = (lamp.material as THREE.MeshStandardMaterial).clone();
  g.add(lamp);
  g.add(chair(shade(color, 0.75)));
  return { group: g, screen, lamp };
}

// ───────── the scene ─────────
interface Slot { person: Person; desk: Desk; data: HqAgent; standing: number; floor: string }
/** One storey of the building. `lift` > 0 while it moves up out of the way of a lower floor in focus. */
interface Storey { def: FloorDef; group: THREE.Group; sign: THREE.Mesh; signSig: string; lift: number; order: string[]; vacant: THREE.Group[] }
const DEFAULT_FLOORS: FloorDef[] = [
  { key: 'terreo', kind: 'terreo', level: 0, short: 'T', name: 'Térreo · descanso' },
  { key: 'direcao', kind: 'direcao', level: 1, short: 'D', name: 'Direção' },
];
const TINTS = ['#a3b0bf', '#9fbfae', '#b4a9c4', '#a9bcc8', '#bfb39f'];
const MISSION_STATUS: Record<string, string> = { draft: 'rascunho', running: 'em andamento', paused: 'pausado', done: 'concluído', failed: 'precisa de decisão', cancelled: 'cancelado' };
type Tween = { p0: THREE.Vector3; t0: THREE.Vector3; p1: THREE.Vector3; t1: THREE.Vector3; start: number; dur: number };

export class HQ {
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(38, 1, 0.1, 400);
  readonly controls: OrbitControls;
  private storeys = new Map<string, Storey>();
  private slots = new Map<string, Slot>();
  private mgr!: Slot;
  private board!: THREE.Mesh;
  private levels = 0;
  private buildingSig = '';
  private sun!: THREE.DirectionalLight;
  private boardSig = '';
  private tween?: Tween;
  private view: HqView = { mode: 'overview' };
  private clock = new THREE.Clock();
  private raf = 0;
  private running = false;
  private ray = new THREE.Raycaster();
  private hover?: THREE.Object3D;
  private leds: THREE.Mesh[] = [];
  onPick: (id: string) => void = () => {};
  onView: (v: HqView) => void = () => {};

  static supported() {
    try {
      const c = document.createElement('canvas');
      return !!(c.getContext('webgl2') || c.getContext('webgl'));
    } catch {
      return false;
    }
  }

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    host.appendChild(this.renderer.domElement);
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute('aria-label', 'Sede 3D da JL CON. Um andar por projeto: teclas 1 a 9 escolhem o andar, T o térreo, D a Direção; 0 ou Esc volta à visão geral.');

    this.renderer.setClearColor(0x061824, 0);
    this.scene.fog = new THREE.Fog('#133e50', 70, 150);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 2.5;
    this.controls.maxDistance = 85;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('start', () => (this.tween = undefined)); // the user takes over mid-flight

    this.lights();
    this.ground();
    this.setBuilding(DEFAULT_FLOORS);
    this.tween = undefined;
    this.camera.position.copy(this.overviewPose().p);
    this.controls.target.copy(this.overviewPose().t);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.bindPointer();
    this.start();
  }

  // ── setup ──
  private lights() {
    this.scene.add(new THREE.HemisphereLight('#dfe8ff', '#2b2118', 1.15));
    const sun = new THREE.DirectionalLight('#fff1dc', 2.2);
    sun.position.set(20, 34, 22);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: 1, far: 90 });
    sun.shadow.bias = -0.0006;
    this.scene.add(sun);
    this.sun = sun;
    const fill = new THREE.DirectionalLight('#9fc2ff', 0.5);
    fill.position.set(-20, 12, 18);
    this.scene.add(fill);
  }

  private ground() {
    const g = mesh(new THREE.CircleGeometry(24, 64), new THREE.ShadowMaterial({ opacity: .33, transparent: true }), 0, -0.32, 0, false);
    g.receiveShadow = true;
    g.rotation.x = -Math.PI / 2;
    this.scene.add(g);
    this.scene.add(box(W + 8, 0.06, D + 9, '#22425a', 0, -0.3, 1.5)); // plaza
    for (let i = -3; i <= 3; i++) this.scene.add(box(0.06, 0.065, D + 9, '#3b6578', i * 4.4, -0.29, 1.5));
    const tree = (x: number, z: number, s: number) => {
      const t = new THREE.Group();
      t.add(cyl(0.12 * s, 0.16 * s, 1.2 * s, '#5a3e2b', 0, 0.6 * s, 0));
      const crown = mesh(geo('crown', () => new THREE.IcosahedronGeometry(1, 0)), mat('#2f6b45'), 0, 1.9 * s, 0);
      crown.scale.setScalar(0.95 * s);
      t.add(crown);
      t.position.set(x, -0.3, z);
      this.scene.add(t);
    };
    [[-17, 6, 1.2], [-18, -3, 1], [17.5, 7.5, 1.1], [18, -4, 1.3], [-15, 11, 0.9], [14, 12, 0.8], [3, -12, 1.2], [-8, -11.5, 1]].forEach(([x, z, s]) => tree(x, z, s));
    // street sign with the company mark
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 1.02), new THREE.MeshBasicMaterial({ map: signTexture('JL CON', 'sede · microempresa de IA'), toneMapped: false }));
    sign.position.set(-10.5, 0.95, D / 2 + 4.2);
    sign.rotation.y = 0.35;
    this.scene.add(sign, box(5.4, 0.12, 0.3, '#2b2f38', -10.5, 0.36, D / 2 + 4.1).rotateY(0.35));
  }

  /** Rebuilds the stack from planBuilding(): new projects add storeys, finished ones that left the plan are removed,
   *  and everything above moves up or down. Agents and their desks are kept (update() re-seats them). */
  setBuilding(defs: FloorDef[]) {
    const sig = JSON.stringify(defs);
    if (sig === this.buildingSig) return; // called on every refresh; only real changes touch the scene
    this.buildingSig = sig;
    const keep = new Set(defs.map((d) => d.key));
    for (const [key, st] of this.storeys)
      if (!keep.has(key)) {
        for (const id of st.order) this.slots.get(id)?.desk.group.removeFromParent(); // re-seated by the next update()
        st.group.removeFromParent();
        (st.sign.material as THREE.MeshBasicMaterial).map?.dispose();
        this.leds = this.leds.filter((l) => l.parent !== st.group);
        this.storeys.delete(key);
      }
    defs.forEach((d, i) => {
      const st = this.storeys.get(d.key);
      if (!st) return this.buildFloor(d, i);
      const moved = st.def.level !== d.level;
      st.def = d;
      st.group.userData.baseY = d.level * H;
      if (moved) st.group.position.y = d.level * H + st.lift * 16;
      this.paintSign(st);
    });
    const levels = defs.length;
    const grew = levels !== this.levels;
    this.levels = levels;
    this.controls.maxDistance = Math.max(85, levels * H * 3.2);
    (this.scene.fog as THREE.Fog).far = Math.max(150, levels * H * 6);
    const half = Math.max(24, (levels * H) / 2 + 8); // shadows reach the top storeys too
    Object.assign(this.sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, far: Math.max(90, levels * H * 3) });
    this.sun.shadow.camera.updateProjectionMatrix();
    const v = this.view;
    if (v.mode !== 'overview' && !this.storeys.has(v.floor)) this.overview();
    else if (grew && v.mode === 'overview' && !this.tween) this.fly(this.overviewPose(), 900);
    else this.setView(v); // lift levels follow the new numbering
  }

  /** Floors in the building, bottom to top. */
  getFloors(): FloorDef[] {
    return [...this.storeys.values()].map((s) => s.def).sort((a, b) => a.level - b.level);
  }

  private buildFloor(f: FloorDef, idx: number) {
    const g = new THREE.Group();
    g.position.y = f.level * H;
    g.userData.baseY = g.position.y;
    g.userData.floor = f.key;
    const tint = f.kind === 'terreo' ? '#9fbfae' : f.kind === 'direcao' ? '#cfae84' : TINTS[idx % TINTS.length];
    const slab = box(W, 0.3, D, tint, 0, -0.15, 0);
    slab.userData.floor = f.key;
    g.add(slab);
    g.add(box(W + 0.12, 0.16, 0.16, '#55e6df', 0, -0.08, D / 2, { emissive: '#5be0e9', ei: 0.25 }));
    g.add(box(0.16, 0.16, D, '#55e6df', W / 2, -0.08, 0, { emissive: '#5be0e9', ei: 0.25 }));
    // floor pattern: rugs per zone
    g.add(box(8.6, 0.02, 4.8, shade(tint, 0.82), 3, 0.01, -1.2), box(8.6, 0.02, 4.8, shade(tint, 0.88), 3, 0.01, 3.4));
    // walls with windows (back + left); front and right are cut away so we can look inside
    const wall = '#c5dae3';
    const back = box(W, H - 0.3, 0.22, wall, 0, (H - 0.3) / 2, -D / 2);
    back.userData.floor = f.key;
    const left = box(0.22, H - 0.3, D, wall, -W / 2, (H - 0.3) / 2, 0);
    left.userData.floor = f.key;
    g.add(back, left);
    const glass = { emissive: '#9ccaf5', ei: 0.55, rough: 0.2 };
    for (let k = 0; k < 6; k++) if (!(f.kind === 'terreo' && (k === 2 || k === 3))) g.add(box(2.6, 1.7, 0.05, '#7fa7cf', -10 + k * 4.2, 2.1, -D / 2 + 0.13, glass));
    for (let k = 0; k < 2; k++) g.add(box(0.05, 1.7, 3.2, '#7fa7cf', -W / 2 + 0.13, 2.1, -3.2 + k * 6.4, glass));
    for (const [x, z] of [[W / 2 - 0.2, D / 2 - 0.2], [W / 2 - 0.2, -D / 2 + 0.2], [-W / 2 + 0.2, D / 2 - 0.2]]) g.add(box(0.4, H - 0.3, 0.4, '#bfc4cc', x, (H - 0.3) / 2, z));
    // ceiling lights of the room below hang under this slab (they lift away with it)
    if (f.kind !== 'terreo') for (let k = 0; k < 4; k++) g.add(box(3.2, 0.06, 0.4, '#fff', -6 + k * 5.4, -0.42, 0.6, { emissive: '#fff6e0', ei: 1.4 }));
    // floor sign on the back wall: number + project (or AI) name
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 0.9), new THREE.MeshBasicMaterial({ toneMapped: false }));
    sign.position.set(9.2, H - 0.95, -D / 2 + 0.14);
    g.add(sign);
    const st: Storey = { def: f, group: g, sign, signSig: '', lift: 0, order: [], vacant: [] };
    this.storeys.set(f.key, st);
    this.paintSign(st);
    this.scene.add(g);
    if (f.kind === 'trabalho') {
      this.furnishEngenharia(g);
      this.layoutFloor(f.key);
    }
    if (f.kind === 'terreo') {
      this.furnishOperacoes(g);
      this.layoutFloor(f.key);
    }
    if (f.kind === 'direcao') {
      this.board = this.buildDirecao(g);
      if (this.boardSig) setMap(this.board, boardTexture(...(JSON.parse(this.boardSig) as [string[], string | undefined])));
      if (this.mgr) {
        g.add(this.mgr.desk.group);
      } else this.mgr = this.buildManager(g);
    }
  }

  private paintSign(st: Storey) {
    const f = st.def;
    const [text, sub] =
      f.kind === 'terreo' ? ['TÉRREO', 'descanso · quem está livre fica aqui'] : f.kind === 'direcao' ? ['DIREÇÃO', 'Gerente Geral'] : [`${f.short} · ${f.name}`, f.provider ? 'andar da IA' : MISSION_STATUS[f.status ?? ''] ?? 'projeto'];
    const sig = text + '|' + sub;
    if (sig === st.signSig) return;
    st.signSig = sig;
    setMap(st.sign, signTexture(text, sub));
  }

  private furnishEngenharia(g: THREE.Group) {
    // server rack with blinking LEDs, whiteboard, plants, a sofa corner
    for (let r = 0; r < 2; r++) {
      const x = -11.6 + r * 0.95;
      g.add(box(0.85, 2.2, 0.9, '#23272f', x, 1.1, -5.8));
      for (let k = 0; k < 7; k++) {
        const led = box(0.06, 0.04, 0.02, '#111', x - 0.25 + (k % 3) * 0.12, 0.4 + k * 0.26, -5.34, { emissive: k % 2 ? '#4fd1c5' : '#5ee0a0', ei: 1.5 });
        led.material = (led.material as THREE.MeshStandardMaterial).clone();
        this.leds.push(led);
        g.add(led);
      }
    }
    const wb = box(0.06, 1.5, 3.4, '#f5f4ef', -W / 2 + 0.16, 1.8, 1.2);
    g.add(wb);
    const notes = ['#ffd166', '#ef8f8f', '#8fd3ef', '#b6e58f'];
    for (let k = 0; k < 9; k++) g.add(box(0.02, 0.26, 0.26, notes[k % 4], -W / 2 + 0.2, 2.2 - Math.floor(k / 3) * 0.38, 0.2 + (k % 3) * 0.8));
    g.add(box(2.2, 0.45, 0.85, '#4a5a78', -10.6, 0.25, 5.2), box(2.2, 0.55, 0.2, '#41506b', -10.6, 0.6, 5.62), plant(-12, 3.2, 1.3), plant(-8.6, -5.6, 1.1), plant(12, 5.8, 1.2));
  }

  private furnishOperacoes(g: THREE.Group) {
    // kanban wall (TODO / FAZENDO / FEITO), QA test bench, coffee corner
    g.add(box(0.06, 1.6, 4.6, '#f5f4ef', -W / 2 + 0.16, 1.85, 1.6));
    const cols = ['#ffd166', '#8fd3ef', '#b6e58f'];
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3 + c; k++) g.add(box(0.02, 0.24, 0.3, cols[c], -W / 2 + 0.2, 2.35 - k * 0.32, -0.3 + c * 1.5));
    g.add(box(2.6, 0.06, 0.9, '#3d4350', -10.4, 0.92, -5.6));
    for (let k = 0; k < 3; k++) {
      const s = box(0.7, 0.45, 0.04, '#111', -11.2 + k * 0.8, 1.35, -5.85, { emissive: ['#5ee0a0', '#f5c451', '#5ee0a0'][k], ei: 0.5 });
      g.add(s);
    }
    g.add(box(0.06, 0.9, 0.06, '#4b505a', -11.6, 0.45, -5.3), box(0.06, 0.9, 0.06, '#4b505a', -9.2, 0.45, -5.3));
    // coffee corner
    g.add(box(2.4, 0.95, 0.7, '#7a5236', -10.6, 0.47, 5.7), box(0.4, 0.5, 0.35, '#c8ccd2', -11.2, 1.2, 5.7), cyl(0.06, 0.05, 0.12, '#f2f2f2', -10.4, 1.01, 5.6), cyl(0.06, 0.05, 0.12, '#e85d5d', -10.1, 1.01, 5.75));
    const bean = (x: number, z: number, c: string) => {
      const b = sph(0.42, c, x, 0.3, z);
      b.scale.set(1, 0.7, 1);
      g.add(b);
    };
    bean(-8.4, 4.6, '#ef8f5f');
    bean(-7.6, 5.6, '#5f9fef');
    g.add(plant(-12, 3.6, 1.2), plant(12, -5.6, 1.3), plant(12.1, 5.8, 1));
  }

  private buildDirecao(g: THREE.Group): THREE.Mesh {
    // plan board, meeting table, bookshelf, lounge
    const board = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 2.38), new THREE.MeshBasicMaterial({ map: boardTexture(['Sem missão ainda']), toneMapped: false }));
    board.position.set(-1.2, 2.05, -D / 2 + 0.15);
    g.add(board, box(6.6, 0.1, 0.18, '#9aa0a8', -1.2, 0.8, -D / 2 + 0.2));
    g.add(box(4.4, 0.08, 1.8, '#5b3f2c', 6.6, 0.76, 2.4));
    for (const [x, z] of [[4.8, 1.6], [4.8, 3.2], [8.4, 1.6], [8.4, 3.2]]) g.add(box(0.08, 0.74, 0.08, '#3a2a1f', x, 0.37, z));
    for (let k = 0; k < 3; k++) {
      g.add(chair('#3d4657').translateX(5.2 + k * 1.4).translateZ(1.05));
      const c = chair('#3d4657');
      c.position.set(5.2 + k * 1.4, 0, 3.75);
      c.rotation.y = Math.PI;
      g.add(c);
    }
    g.add(box(0.5, 2.6, 2.8, '#6b4a32', -W / 2 + 0.45, 1.3, -3.5));
    const books = ['#c0392b', '#2e86c1', '#27ae60', '#f1c40f', '#8e44ad'];
    for (let s = 0; s < 4; s++) for (let k = 0; k < 7; k++) g.add(box(0.3, 0.42, 0.13, books[(s + k) % 5], -W / 2 + 0.55, 0.42 + s * 0.6, -4.6 + k * 0.32));
    g.add(box(2.6, 0.45, 0.9, '#7a3b3b', -9.5, 0.25, 4.8), box(2.6, 0.6, 0.22, '#6a3232', -9.5, 0.62, 5.25), box(1.2, 0.35, 0.7, '#5b3f2c', -9.5, 0.18, 3.4));
    g.add(plant(-12, 0.6, 1.4), plant(11.8, -5.6, 1.3), plant(11.8, 5.6, 1.1));
    // the company logo on the "roof" edge
    const logo = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.17), new THREE.MeshBasicMaterial({ map: signTexture('JL CON', 'um andar por projeto'), toneMapped: false, side: THREE.DoubleSide }));
    logo.position.set(6.8, H + 0.35, -D / 2 + 0.05);
    g.add(logo, box(6.2, 0.1, 0.12, '#2b2f38', 6.8, H - 0.28, -D / 2 + 0.05));
    return board;
  }

  private buildManager(floor: THREE.Group): Slot {
    const look: Required<AgentLook> = { skin: '#d9a77f', hair: '#9a9a9a', hairStyle: 'curto', outfit: 'terno', accessory: 'oculos', pants: '#262b36' };
    const d = desk('manager', '#a3e635', true);
    d.group.position.set(-5.2, 0, -2.8);
    floor.add(d.group);
    const p = makePerson('manager', look, '#a3e635', { manager: true });
    p.root.userData.agentId = 'manager';
    d.group.userData.agentId = 'manager';
    d.group.add(p.root);
    const data: HqAgent = { id: 'manager', name: 'Gerente Geral', role: 'Direção · distribui as tarefas', color: '#a3e635', look, state: 'idle', simulated: false, floor: 'direcao', deskClicks: 0 };
    const slot: Slot = { person: p, desk: d, data, standing: 0, floor: 'direcao' };
    this.paintSlot(slot, true);
    return slot;
  }

  // ── data → scene ──
  update(manager: HqManager, agents: HqAgent[]) {
    const mstate: HqState = manager.state === 'alert' ? 'blocked' : manager.state === 'working' ? 'working' : manager.state === 'done' ? 'done' : 'idle';
    const md = { ...this.mgr.data, state: mstate, bubble: manager.bubble };
    const mChanged = md.state !== this.mgr.data.state || md.bubble !== this.mgr.data.bubble;
    this.mgr.data = md;
    if (mChanged) this.paintSlot(this.mgr, false);
    const sig = JSON.stringify([manager.board, manager.planLabel]);
    if (sig !== this.boardSig) {
      this.boardSig = sig;
      setMap(this.board, boardTexture(manager.board, manager.planLabel));
    }

    const seen = new Set<string>();
    const relayout = new Set<string>();
    for (const a0 of agents) {
      const a = this.storeys.has(a0.floor) ? a0 : { ...a0, floor: 'terreo' };
      seen.add(a.id);
      const s = this.slots.get(a.id);
      if (!s) {
        this.storeys.get(a.floor)!.order.push(a.id);
        relayout.add(a.floor);
        this.slots.set(a.id, this.makeSlot(a));
        continue;
      }
      const visual = JSON.stringify([a.look, a.color]) !== JSON.stringify([s.data.look, s.data.color]);
      if (a.floor !== s.floor || !s.desk.group.parent) {
        const from = this.storeys.get(s.floor);
        if (from) from.order = from.order.filter((x) => x !== a.id);
        relayout.add(s.floor);
        const to = this.storeys.get(a.floor)!;
        if (!to.order.includes(a.id)) to.order.push(a.id);
        relayout.add(a.floor);
      }
      if (visual) {
        this.disposeSlot(s);
        this.slots.set(a.id, this.makeSlot(a));
        relayout.add(a.floor);
        continue;
      }
      const tagChanged = a.name !== s.data.name || a.role !== s.data.role || a.simulated !== s.data.simulated || a.deskClicks !== s.data.deskClicks;
      const stateChanged = a.state !== s.data.state || a.bubble !== s.data.bubble;
      s.data = a;
      if (tagChanged || stateChanged) this.paintSlot(s, tagChanged);
    }
    for (const [id, s] of this.slots)
      if (!seen.has(id)) {
        const from = this.storeys.get(s.floor);
        if (from) from.order = from.order.filter((x) => x !== id);
        relayout.add(s.floor);
        this.disposeSlot(s);
        this.slots.delete(id);
      }
    for (const f of relayout) this.layoutFloor(f);
  }

  private makeSlot(a: HqAgent): Slot {
    const d = desk(a.id, a.color);
    const p = makePerson(a.id, a.look, a.color);
    p.root.userData.agentId = a.id;
    d.group.userData.agentId = a.id; // clicking the workstation also selects its owner
    d.group.add(p.root);
    this.storeys.get(a.floor)?.group.add(d.group);
    const s: Slot = { person: p, desk: d, data: a, standing: a.state === 'done' ? 1 : 0, floor: a.floor };
    this.paintSlot(s, true);
    return s;
  }

  private disposeSlot(s: Slot) {
    s.desk.group.removeFromParent();
    for (const sp of [s.person.tag, s.person.icon, s.person.bubble]) {
      (sp.material as THREE.SpriteMaterial).map?.dispose();
      sp.material.dispose();
    }
  }

  /** Every project floor shows at least 8 workstations; agents take the front ones first, the rest stay vacant
   *  (ready for more hires). More than 8 agents → more, tighter rows on the same floor. The Térreo has no vacant desks. */
  private layoutFloor(key: string) {
    const st = this.storeys.get(key);
    if (!st || st.def.kind === 'direcao') return;
    const ids = st.order.filter((id) => this.slots.has(id));
    st.order = ids;
    // the Térreo is the rest area: no empty desks waiting there, only the people who are free
    const pos = deskSlots(Math.max(st.def.kind === 'terreo' ? 0 : 8, ids.length))
      .map((p, i) => ({ ...p, i }))
      .sort((a, b) => b.z - a.z || a.x - b.x);
    ids.forEach((id, i) => {
      const s = this.slots.get(id)!;
      if (s.desk.group.parent !== st.group) st.group.add(s.desk.group);
      s.floor = key;
      s.desk.group.position.set(pos[i].x, 0, pos[i].z - 0.6);
    });
    for (const v of st.vacant) v.removeFromParent();
    st.vacant = pos.slice(ids.length).map((p) => {
      const d = desk(`vaga-${key}-${p.i}`, '#59606b');
      (d.screen.material as THREE.MeshStandardMaterial).emissive = new THREE.Color('#151920');
      (d.lamp.material as THREE.MeshStandardMaterial).emissive = new THREE.Color('#222');
      d.group.position.set(p.x, 0, p.z - 0.6);
      st.group.add(d.group);
      return d.group;
    });
  }

  private paintSlot(s: Slot, tag: boolean) {
    const a = s.data;
    const p = s.person;
    if (tag) setSpriteTex(p.tag, tagTexture(a.name, a.role, a.color, a.simulated, a.deskClicks));
    setSpriteTex(p.icon, iconTexture(a.state));
    p.bubble.visible = !!a.bubble;
    if (a.bubble) setSpriteTex(p.bubble, bubbleTexture(a.bubble, a.state));
    const c = new THREE.Color(STATE_COLOR[a.state]);
    (p.ring.material as THREE.MeshBasicMaterial).color = c;
    const sm = s.desk.screen.material as THREE.MeshStandardMaterial;
    sm.emissive = a.state === 'idle' ? new THREE.Color('#1a1f28') : c.clone();
    (s.desk.lamp.material as THREE.MeshStandardMaterial).emissive = c.clone();
  }

  // ── camera ──
  /** Frames the whole building; the camera backs off as storeys are added. */
  private overviewPose() {
    const top = Math.max(3, this.levels) * H;
    const k = Math.pow(Math.max(1, top / (3 * H)), 0.85);
    const t = new THREE.Vector3(1.5, top * 0.33, 1.5);
    return { p: t.clone().add(new THREE.Vector3(20.5 * k, 10.1 * k, 30.5 * k)), t };
  }
  private floorPose(key: string) {
    const y = (this.storeys.get(key)?.def.level ?? 0) * H;
    return { p: new THREE.Vector3(6.5, y + 8.2, 15.5), t: new THREE.Vector3(1.8, y + 0.7, 1.2) };
  }
  private agentPose(id: string) {
    const s = id === 'manager' ? this.mgr : this.slots.get(id);
    if (!s) return undefined;
    const w = new THREE.Vector3();
    s.person.root.getWorldPosition(w);
    const g = this.storeys.get(s.floor)?.group;
    if (g) w.y -= g.position.y - g.userData.baseY; // ignore lift animation
    return { p: w.clone().add(new THREE.Vector3(2.9, 2.3, 4.6)), t: w.clone().add(new THREE.Vector3(0.1, 1.0, 0.4)), floor: s.floor };
  }
  private fly(to: { p: THREE.Vector3; t: THREE.Vector3 }, dur = 1150) {
    this.tween = { p0: this.camera.position.clone(), t0: this.controls.target.clone(), p1: to.p, t1: to.t, start: performance.now(), dur };
  }
  private setView(v: HqView) {
    this.view = v;
    const lvl = v.mode === 'overview' ? 1e9 : this.storeys.get(v.floor)?.def.level ?? 1e9;
    for (const st of this.storeys.values()) st.lift = st.def.level > lvl ? 1 : 0; // floors above the focus get out of the way
    this.onView(v);
  }
  getView() {
    return this.view;
  }
  overview() {
    this.setView({ mode: 'overview' });
    this.fly(this.overviewPose());
  }
  focusFloor(f: string) {
    if (!this.storeys.has(f)) return false;
    this.setView({ mode: 'floor', floor: f });
    this.fly(this.floorPose(f));
    return true;
  }
  focusAgent(id: string) {
    const pose = this.agentPose(id);
    if (!pose) return false;
    this.setView({ mode: 'agent', id, floor: pose.floor });
    this.fly(pose);
    return true;
  }
  isFlying() {
    return !!this.tween;
  }
  /** Live preview while the owner edits the look in the side panel (not saved until they click Salvar). */
  preview(id: string, look: Required<AgentLook>, color: string) {
    const s = this.slots.get(id);
    if (!s) return;
    const a = { ...s.data, look, color };
    this.disposeSlot(s);
    const n = this.makeSlot(a);
    this.slots.set(id, n);
    this.layoutFloor(n.floor);
  }
  /** Screen position of an agent (for the automated tour that clicks the canvas like a user). */
  screenOf(id: string) {
    const s = id === 'manager' ? this.mgr : this.slots.get(id);
    if (!s) return undefined;
    const v = new THREE.Vector3();
    s.person.torso.getWorldPosition(v);
    v.y += 0.25;
    v.project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: Math.round(r.left + ((v.x + 1) / 2) * r.width), y: Math.round(r.top + ((1 - v.y) / 2) * r.height) };
  }
  /** Records the canvas (WebM) for `ms`; used to produce the zoom clip. */
  record(ms: number): Promise<Blob> {
    const stream = this.renderer.domElement.captureStream(30);
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 8_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    return new Promise((resolve) => {
      rec.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }));
      rec.start(200);
      setTimeout(() => rec.stop(), ms);
    });
  }

  // ── input ──
  private bindPointer() {
    const el = this.renderer.domElement;
    let down: { x: number; y: number } | undefined;
    el.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
    el.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5 || e.button !== 0) return;
      const hit = this.pick(e.clientX, e.clientY);
      if (hit?.agent) {
        this.focusAgent(hit.agent);
        this.onPick(hit.agent);
      } else if (hit?.floor !== undefined && this.view.mode === 'overview') this.focusFloor(hit.floor);
    });
    let last = 0;
    el.addEventListener('pointermove', (e) => {
      if (e.buttons || performance.now() - last < 60) return;
      last = performance.now();
      const hit = this.pick(e.clientX, e.clientY);
      el.style.cursor = hit?.agent || (hit?.floor !== undefined && this.view.mode === 'overview') ? 'pointer' : 'grab';
      const root = hit?.agent ? (hit.agent === 'manager' ? this.mgr : this.slots.get(hit.agent))?.person.root : undefined;
      this.hover = root;
    });
  }
  private pick(cx: number, cy: number): { agent?: string; floor?: string } | undefined {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), this.camera);
    const groups = [...this.storeys.values()].map((s) => s.group);
    const targets = groups.filter((f) => f.visible);
    for (const h of this.ray.intersectObjects(targets, true)) {
      if (h.object instanceof THREE.Sprite) continue;
      for (let o: THREE.Object3D | null = h.object; o && !groups.includes(o as THREE.Group); o = o.parent) if (o.userData.agentId) return { agent: o.userData.agentId };
      let o: THREE.Object3D | null = h.object;
      while (o && o.userData.floor === undefined) o = o.parent;
      if (o) return { floor: o.userData.floor as string };
    }
    return undefined;
  }

  // ── loop ──
  private resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.clock.getDelta();
    let lastFrame = -Infinity;
    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      // No GPU submissions while another panel is open. Keep orbit controls responsive.
      const time = performance.now();
      if (!this.host.getClientRects().length || time - lastFrame < (this.reducedMotion.matches ? 49 : 31)) return;
      lastFrame = time;
      this.frame();
    };
    loop();
  }
  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private frame() {
    const dt = Math.min(0.05, this.clock.getDelta());
    const t = this.reducedMotion.matches ? 0 : this.clock.elapsedTime;
    const now = performance.now();
    if (this.tween) {
      const k = Math.min(1, (now - this.tween.start) / this.tween.dur);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.camera.position.lerpVectors(this.tween.p0, this.tween.p1, e);
      this.camera.position.y += Math.sin(e * Math.PI) * 1.2;
      this.controls.target.lerpVectors(this.tween.t0, this.tween.t1, e);
      if (k >= 1) this.tween = undefined;
    }
    this.controls.update();
    this.storeys.forEach(({ group: g, lift }) => {
      const target = lift * 16;
      const cur = g.position.y - g.userData.baseY;
      const next = cur + (target - cur) * Math.min(1, dt * 5);
      g.position.y = g.userData.baseY + next;
      g.visible = next < 15.5;
    });
    this.leds.forEach((l, i) => ((l.material as THREE.MeshStandardMaterial).emissiveIntensity = Math.sin(t * 3 + i * 1.7) > 0.2 ? 1.6 : 0.15));
    const camPos = this.camera.position;
    for (const s of [this.mgr, ...this.slots.values()]) this.animate(s, t, dt, camPos);
    this.renderer.render(this.scene, this.camera);
  }

  private animate(s: Slot, t: number, dt: number, cam: THREE.Vector3) {
    const p = s.person;
    const st = s.data.state;
    const k = Math.min(1, dt * 7);
    const ph = t + p.phase;
    s.standing += ((st === 'done' ? 1 : 0) - s.standing) * Math.min(1, dt * 3);
    const up = s.standing;
    // seated at the desk ↔ standing beside it (done = stands up and celebrates)
    p.root.position.set(up * 1.25, 0, up * 0.35);
    p.root.rotation.y = -up * 0.35;
    const seatH = 0.5 / (0.95 * p.build);
    const standH = 0.81;
    p.hips.position.y = seatH + (standH - seatH) * up + (st === 'done' ? Math.abs(Math.sin(ph * 4)) * 0.08 : 0);
    const R = (o: THREE.Object3D, x: number, y = 0, z = 0) => {
      o.rotation.x += (x - o.rotation.x) * k;
      o.rotation.y += (y - o.rotation.y) * k;
      o.rotation.z += (z - o.rotation.z) * k;
    };
    const sit = 1 - up;
    R(p.legL.a, -1.5 * sit, 0, 0.06 * sit);
    R(p.legR.a, -1.5 * sit + (st === 'waiting' ? Math.sin(ph * 5) * 0.08 : 0), 0, -0.06 * sit);
    R(p.legL.b, 1.5 * sit);
    R(p.legR.b, 1.5 * sit);
    switch (st) {
      case 'working':
        R(p.torso, 0.1);
        R(p.armL.a, -0.75 + Math.sin(ph * 16) * 0.07, 0, 0.12);
        R(p.armR.a, -0.75 + Math.sin(ph * 16 + 1.6) * 0.07, 0, -0.12);
        R(p.armL.b, -0.95, 0, -0.15);
        R(p.armR.b, -0.95, 0, 0.15);
        R(p.head, 0.22 + Math.sin(ph * 2) * 0.05, Math.sin(ph * 0.7) * 0.12);
        break;
      case 'reviewing':
        R(p.torso, 0.22, -0.25);
        R(p.armL.a, -0.7, 0, 0.1);
        R(p.armL.b, -0.9);
        R(p.armR.a, -1.25, 0, -0.35);
        R(p.armR.b, -2.15, 0, 0.3);
        R(p.head, 0.12, -0.35 + Math.sin(ph * 0.9) * 0.3, 0.08);
        break;
      case 'waiting':
        R(p.torso, -0.12);
        R(p.armL.a, -0.55, 0, 0.55);
        R(p.armR.a, -0.55, 0, -0.55);
        R(p.armL.b, -1.75, 0, -0.4);
        R(p.armR.b, -1.75, 0, 0.4);
        R(p.head, -0.05, Math.sin(ph * 0.55) * 0.6);
        break;
      case 'blocked':
        R(p.torso, 0.05, 0, Math.sin(ph * 2) * 0.03);
        R(p.armR.a, -2.85, 0, -0.2 + Math.sin(ph * 6) * 0.25);
        R(p.armR.b, -0.25);
        R(p.armL.a, -2.3, 0, 0.6);
        R(p.armL.b, -1.9);
        R(p.head, 0.05, 0, 0.18);
        break;
      case 'done':
        R(p.torso, 0);
        R(p.armL.a, -2.75 + Math.sin(ph * 5) * 0.15, 0, 0.35);
        R(p.armR.a, -2.75 + Math.sin(ph * 5 + 1) * 0.15, 0, -0.35);
        R(p.armL.b, -0.3);
        R(p.armR.b, -0.3);
        R(p.head, -0.15);
        break;
      default:
        R(p.torso, -0.04 + Math.sin(ph * 1.2) * 0.015);
        R(p.armL.a, -0.45, 0, 0.12);
        R(p.armR.a, -0.45, 0, -0.12);
        R(p.armL.b, -0.85);
        R(p.armR.b, -0.85);
        R(p.head, 0.02, Math.sin(ph * 0.4) * 0.2);
    }
    // labels: keep them above the head and readable from far away
    const headY = (p.hips.position.y + 0.08 + 0.69 + 0.32) * 0.95 * p.build;
    const wp = new THREE.Vector3();
    p.root.getWorldPosition(wp);
    const dist = wp.distanceTo(cam);
    const sc = THREE.MathUtils.clamp(dist / 13, 0.42, 1.8);
    const hov = this.hover === p.root ? 1.15 : 1;
    const set = (sp: THREE.Sprite, y: number) => {
      const [bw, bh] = sp.userData.base as number[];
      sp.scale.set(bw * sc * hov, bh * sc * hov, 1);
      sp.position.set(0, y, 0);
    };
    set(p.tag, headY + 0.18 + 0.25 * sc);
    set(p.icon, headY + 0.18 + 0.5 * sc + 0.25 * sc);
    p.icon.position.y += st === 'blocked' ? Math.abs(Math.sin(ph * 5)) * 0.15 : 0;
    set(p.bubble, headY + 0.18 + 1.02 * sc);
    p.bubble.visible = !!s.data.bubble && (this.view.mode !== 'overview' || dist < 26);
    const rm = p.ring.material as THREE.MeshBasicMaterial;
    rm.opacity = st === 'idle' ? 0.35 : 0.55 + Math.sin(ph * (st === 'blocked' ? 8 : 3)) * 0.3;
    p.ring.scale.setScalar(hov);
  }

  dispose() {
    this.stop();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

function setMap(m: THREE.Mesh, tex: THREE.Texture) {
  const mm = m.material as THREE.MeshBasicMaterial;
  mm.map?.dispose();
  mm.map = tex;
  mm.needsUpdate = true;
}
