// JL CON headquarters in 3D: a cut-away office building that grows one storey per project (Térreo at the bottom,
// one floor per project in the middle, Direção on top) with articulated characters. Pure view layer — it only renders what app.ts hands it (agent ids,
// states derived from real events) and reports picks back. No business logic lives here.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { geo, mat, mesh, box, cyl, sph, oval, rounded, hash, shade, canvasTex, rr, fit, FONT } from './hq-primitives.js';
import { flooring, windowGlass, wallFinish, concreteFinish, ceilingFinish, woodFinish } from './hq-surfaces.js';
import { makeHuman } from './hq-people.js';
import { makeMascot } from './hq-mascot.js';
import { signTexture, boardTexture, makePlate } from './hq-signs.js';
import type { AgentLook } from '../core/types.js';
import { BUILDING, deskSlots, type FloorDef } from './hq-layout.js';
import { batchStatic, disposeBatches } from './hq-batch.js';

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

// ───────── agent labels ─────────
/** Layer for labels, icons and bubbles: kept out of the ambient-occlusion pass. */
const OVERLAY = 1;
function sprite(tex: THREE.Texture, w: number, h: number, xray = false) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: !xray }));
  s.scale.set(w, h, 1);
  s.userData.base = [w, h];
  s.renderOrder = 10;
  s.layers.set(OVERLAY); // drawn after ambient occlusion so labels stay crisp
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

// Both models use the same pick target and status overlays, independent of their animation.
function makeMarkers() {
  const root = new THREE.Group();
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
  return { root, ring, tag, icon, bubble };
}

function makePerson(id: string, look: Required<AgentLook>, color: string) {
  const h = hash(id);
  const build = 0.92 + ((h >>> 3) % 17) / 100;
  const markers = makeMarkers();
  const rig = makeHuman(look, color);
  const body = new THREE.Group();
  body.scale.setScalar(0.95 * build);
  body.add(rig.hips);
  markers.root.add(body);
  return { ...markers, ...rig, body, build, phase: (h % 628) / 100 };
}

function makeDirector() {
  const markers = makeMarkers();
  const mascot = makeMascot();
  const shadow = contact(1.48, 0.98);
  markers.root.add(mascot.model, shadow);
  return { ...markers, mascot, shadow };
}

type Person = ReturnType<typeof makePerson> | ReturnType<typeof makeDirector>;

// ───────── furniture ─────────
const BRUSHED = { metal: 0.42, rough: 0.39 };
// Soft contact in areas shaded by the slab above. One small mask for all furniture.
let contactMaterial: THREE.MeshBasicMaterial | undefined;
function contact(w: number, d: number, x = 0, z = 0) {
  contactMaterial ??= new THREE.MeshBasicMaterial({
    map: canvasTex(64, 64, (ctx) => {
      const fade = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      fade.addColorStop(0, 'rgba(10,17,23,0.47)');
      fade.addColorStop(0.55, 'rgba(10,17,23,0.26)');
      fade.addColorStop(1, 'rgba(18,24,32,0)');
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, 64, 64);
    }),
    transparent: true, depthWrite: false,
  });
  const shadow = new THREE.Mesh(geo('contact', () => new THREE.PlaneGeometry(1, 1)), contactMaterial);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(x, 0.016, z);
  shadow.scale.set(w, d, 1);
  shadow.raycast = () => {}; // the fade extends beyond the pickable furniture
  return shadow;
}

/** A box bent around the vertical axis so its sides wrap forward, like a moulded chair shell. */
function shellPanel(w: number, h: number, d: number, wrap: number, color: string | THREE.Material, x: number, y: number, z: number) {
  const g = geo(`shell:${w},${h},${d},${wrap}`, () => {
    const b = new THREE.BoxGeometry(w, h, d, 18, 6, 1);
    const p = b.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i) / (w / 2), v = p.getY(i) / (h / 2);
      // wrap the sides forward; round the top corners back a little
      p.setZ(i, p.getZ(i) + wrap * u * u + 0.02 * Math.max(0, v) ** 2);
      p.setX(i, p.getX(i) * (1 - 0.08 * Math.max(0, v) ** 3));
    }
    b.computeVertexNormals();
    return b;
  });
  return mesh(g, typeof color === 'string' ? mat(color, { rough: 0.7 }) : color, x, y, z);
}

/** Ergonomic task chair: moulded mesh back with lumbar pad, waterfall seat, padded arms, chrome lift, five-star base on casters. */
function chair(seatColor: string) {
  const g = new THREE.Group();
  const frame = '#1b2127';
  const chrome = { metal: 0.95, rough: 0.22 };
  const fabric = mat(seatColor, { rough: 0.92 });
  const mesh_ = mat(shade(seatColor, 0.55), { rough: 0.95 });
  g.add(
    // seat pan and cushion with a rolled front edge
    rounded(0.52, 0.07, 0.5, 0.03, frame, 0, 0.44, 0),
    rounded(0.5, 0.075, 0.48, 0.035, fabric, 0, 0.51, 0.005),
    cyl(0.038, 0.038, 0.5, seatColor, 0, 0.5, 0.235, 14).rotateZ(Math.PI / 2),
    // back: frame shell, breathable mesh panel, lumbar pad
    shellPanel(0.5, 0.64, 0.035, 0.07, frame, 0, 0.93, -0.28).rotateX(-0.14) as THREE.Mesh,
    shellPanel(0.44, 0.57, 0.02, 0.065, mesh_, 0, 0.935, -0.258).rotateX(-0.14) as THREE.Mesh,
    shellPanel(0.4, 0.1, 0.045, 0.05, fabric, 0, 0.74, -0.23).rotateX(-0.08) as THREE.Mesh,
    box(0.07, 0.34, 0.035, frame, 0, 0.6, -0.29, BRUSHED).rotateX(-0.2),
    // tilt mechanism, gas lift and its sleeve
    rounded(0.24, 0.06, 0.24, 0.02, frame, 0, 0.385, 0),
    cyl(0.026, 0.026, 0.16, '#cfd6dc', 0, 0.29, 0, 14),
    cyl(0.042, 0.05, 0.16, frame, 0, 0.16, 0, 14),
  );
  (g.children[g.children.length - 2] as THREE.Mesh).material = mat('#cfd6dc', chrome);
  for (const side of [-1, 1]) g.add(
    box(0.03, 0.2, 0.05, frame, side * 0.27, 0.56, -0.03, BRUSHED),
    box(0.03, 0.03, 0.14, frame, side * 0.245, 0.46, -0.03, BRUSHED),
    rounded(0.075, 0.035, 0.26, 0.016, '#2a3138', side * 0.27, 0.675, -0.01),
  );
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const spoke = box(0.05, 0.03, 0.3, '#cfd6dc', 0, 0.1, 0, chrome);
    spoke.rotateY(a).translateZ(0.15).rotateX(0.12);
    const cap = sph(0.022, '#cfd6dc', 0, 0.075, 0, chrome);
    cap.rotateY(a).translateZ(0.29);
    const caster = sph(0.036, '#15191d', 0, 0.036, 0);
    caster.rotateY(a).translateZ(0.3);
    caster.scale.set(0.7, 1, 1);
    g.add(spoke, cap, caster);
  }
  return g;
}

function plant(x: number, z: number, s = 1) {
  const g = new THREE.Group();
  g.add(
    cyl(0.195, 0.14, 0.31, '#c77752', 0, 0.175, 0, 16),
    cyl(0.204, 0.2, 0.047, '#edac80', 0, 0.317, 0, 16),
    cyl(0.178, 0.178, 0.008, '#46352e', 0, 0.341, 0, 16),
    cyl(0.15, 0.145, 0.035, '#874f3b', 0, 0.018, 0, 16),
  );
  // Bend a closed, tapered blade along an arch so it reads from either side of the cutaway.
  const leaf = geo('foliage', () => {
    const shape = new THREE.SphereGeometry(1, 6, 6);
    const p = shape.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const t = (p.getY(i) + 1) / 2;
      p.setXYZ(i, p.getX(i) * (0.02 + 0.07 * t), t * (1.6 - t), p.getZ(i) * 0.016 + 0.36 * t * t);
    }
    shape.computeVertexNormals();
    return shape;
  });
  const greens = ['#29694d', '#488d51', '#71ab5b'];
  for (let i = 0; i < 11; i++) {
    const m = mesh(leaf, mat(greens[i % 3]), 0, 0.335, 0);
    m.scale.set(1, 0.72 + i * 0.072, 1.15 - i * 0.091);
    m.rotation.y = i * 2.4;
    g.add(m);
  }
  g.scale.setScalar(s);
  g.position.set(x, 0, z);
  return g;
}

function mug(x: number, y: number, z: number, color: string) {
  const g = new THREE.Group();
  g.add(
    cyl(0.051, 0.043, 0.11, color, 0, 0.055, 0, 14),
    cyl(0.043, 0.043, 0.003, '#44281c', 0, 0.11, 0, 14),
    mesh(geo('mugHandle', () => new THREE.TorusGeometry(0.029, 0.008, 5, 10)), mat(color), 0.05, 0.058, 0),
  );
  g.position.set(x, y, z);
  return g;
}

function sofa(x: number, z: number, width: number, color: string) {
  const g = new THREE.Group();
  const trim = shade(color, 0.65);
  const cushion = (width - 0.39) / 2;
  g.add(contact(width * 1.4, 1.55), rounded(width, 0.22, 0.88, 0.06, trim, 0, 0.235, 0));
  for (const side of [-1, 1]) {
    const cx = side * (cushion + 0.012) / 2;
    for (const dz of [-0.32, 0.32]) g.add(cyl(0.045, 0.033, 0.14, '#493830', side * (width / 2 - 0.15), 0.07, dz));
    g.add(
      rounded(0.18, 0.42, 0.87, 0.07, trim, side * (width / 2 - 0.09), 0.455, 0),
      rounded(cushion, 0.17, 0.69, 0.068, color, cx, 0.4, -0.095),
      rounded(cushion, 0.61, 0.205, 0.08, color, cx, 0.605, 0.326).rotateX(0.15),
      rounded(0.33, 0.33, 0.13, 0.064, side === 1 ? '#c99d62' : '#c4c8ba', side * (width / 2 - 0.4), 0.634, 0.098)
        .rotateX(0.18).rotateZ(-side * 0.21),
    );
  }
  g.position.set(x, 0, z);
  return g;
}

function bookshelf() {
  const g = new THREE.Group();
  const wood = woodFinish('#a77857');
  g.add(box(0.045, 2.52, 2.8, '#563e34', -0.23, 1.3, 0));
  for (const z of [-1.37, 0, 1.37]) g.add(box(0.52, 2.56, 0.06, wood, 0, 1.28, z));
  const spines = ['#98564a', '#35506a', '#347369', '#d1a357', '#e0d4b6'];
  for (let i = 0; i <= 4; i++) {
    const y = 0.08 + i * 0.62;
    g.add(box(0.54, 0.07, 2.8, wood, 0, y, 0));
    if (i === 4) break;
    for (const side of [-1, 1]) {
      const z = side * 0.685;
      if ((i === 0 && side === 1) || (i === 2 && side === -1)) {
        for (const offset of [-0.29, 0.29]) g.add(
          box(0.43, 0.335, 0.53, '#8a9190', 0.028, y + 0.203, z + offset),
          box(0.45, 0.045, 0.55, '#bac0bb', 0.028, y + 0.39, z + offset),
          box(0.015, 0.07, 0.165, '#333e46', 0.246, y + 0.25, z + offset),
        );
      } else {
        for (let k = 0; k < 6; k++) {
          const height = 0.34 + ((k * 3 + i) % 5) * 0.038;
          const center = z + (k - 2.5) * 0.156 + side * 0.14;
          g.add(box(0.34, height, 0.143, spines[(k + i) % spines.length], 0.075, y + 0.035 + height / 2, center));
          if (k % 2 === 0) g.add(box(0.008, 0.035, 0.12, '#e5d9ba', 0.246, y + height - 0.065, center));
        }
      }
    }
  }
  g.position.set(-W / 2 + 0.48, 0, -3.5);
  return g;
}

const artCache = new Map<number, THREE.MeshStandardMaterial>();
/** Abstract print in the house palette: four seeded compositions, cached per variant. */
function artwork(seed: number) {
  const v = seed % 4;
  let m = artCache.get(v);
  if (!m) {
    const map = canvasTex(256, 320, g => {
      g.fillStyle = ['#efe7d8', '#1f2b33', '#e9ecea', '#2a2622'][v];
      g.fillRect(0, 0, 256, 320);
      if (v === 0) {
        // Sun over layered hills.
        g.fillStyle = '#d8794f'; g.beginPath(); g.arc(150, 120, 62, 0, Math.PI * 2); g.fill();
        for (const [y, c] of [[190, '#87a98a'], [222, '#2f5d75'], [258, '#1f3946']] as const) {
          g.fillStyle = c; g.beginPath(); g.moveTo(0, 320); g.lineTo(0, y);
          for (let x = 0; x <= 256; x += 16) g.lineTo(x, y + Math.sin(x / 40 + y) * 18);
          g.lineTo(256, 320); g.fill();
        }
      } else if (v === 1) {
        // Diagonal bands in brand lime and teal.
        const bands = ['#b8e94b', '#4fd1c5', '#e9eef0', '#5b6b78', '#b8e94b'];
        for (let i = 0; i < bands.length; i++) {
          g.fillStyle = bands[i]; g.beginPath();
          g.moveTo(-60 + i * 70, 320); g.lineTo(20 + i * 70, 320); g.lineTo(200 + i * 70, 0); g.lineTo(120 + i * 70, 0); g.fill();
        }
        g.fillStyle = 'rgba(31,43,51,.55)'; g.fillRect(0, 0, 256, 320);
        g.fillStyle = '#b8e94b'; g.beginPath(); g.arc(78, 92, 34, 0, Math.PI * 2); g.fill();
      } else if (v === 2) {
        // Stacked colour fields.
        for (const [y, h, c] of [[26, 120, '#c45c4a'], [158, 54, '#d0a14c'], [222, 74, '#2f5d75']] as const) {
          g.fillStyle = c; g.fillRect(26, y, 204, h);
          g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(26, y, 204, 6);
        }
      } else {
        // Half circles, mid-century.
        const c = ['#e6b85c', '#d8794f', '#efe7d8', '#6f8f7a'];
        for (let i = 0; i < 4; i++) {
          g.fillStyle = c[i]; g.beginPath();
          g.arc(64 + (i % 2) * 128, 96 + Math.floor(i / 2) * 140, 58, i % 2 ? 0 : Math.PI, i % 2 ? Math.PI : 0); g.fill();
        }
        g.strokeStyle = '#efe7d8'; g.lineWidth = 4; g.beginPath(); g.moveTo(26, 160); g.lineTo(230, 160); g.stroke();
      }
      // Paper grain.
      for (let i = 0; i < 1800; i++) {
        g.fillStyle = `rgba(${i % 2 ? '255,255,255' : '0,0,0'},.04)`;
        g.fillRect((i * 97) % 256, (i * 53) % 320, 2, 2);
      }
    });
    m = new THREE.MeshStandardMaterial({ map, roughness: 0.92 });
    artCache.set(v, m);
  }
  return m;
}

/** Black gallery frame with a white mat around the print; faces +z. */
function framedArt(w: number, h: number, seed: number) {
  const g = new THREE.Group();
  g.add(
    box(w + 0.08, h + 0.08, 0.05, '#1b2025', 0, 0, 0),
    box(w - 0.02, h - 0.02, 0.012, '#f4f1ea', 0, 0, 0.026),
    mesh(geo(`art:${w},${h}`, () => new THREE.PlaneGeometry(w - 0.2, h - 0.2)), artwork(seed), 0, 0, 0.034, false),
  );
  return g;
}

const SHADE_METAL = new THREE.MeshStandardMaterial({ color: '#20272d', metalness: 0.6, roughness: 0.35, side: THREE.DoubleSide });
/** Ceiling pendant: cord from the slab, dark metal dome and a warm glowing bulb. */
function pendant(x: number, z: number, drop = 1.6) {
  const g = new THREE.Group();
  const top = H - 0.3;
  g.add(
    cyl(0.045, 0.045, 0.03, '#1d2328', 0, top - 0.015, 0, 12),
    cyl(0.006, 0.006, drop, '#15191c', 0, top - drop / 2, 0, 6),
    mesh(geo('pendantShade', () => new THREE.CylinderGeometry(0.05, 0.21, 0.24, 24, 1, true)), SHADE_METAL, 0, top - drop - 0.12, 0),
    sph(0.06, '#fff4dc', 0, top - drop - 0.2, 0, { emissive: '#ffe2a8', ei: 2.2 }),
  );
  g.position.set(x, 0, z);
  return g;
}

/** Arc floor lamp that leans over a lounge; the arc reaches along local -x. */
function arcLamp(x: number, z: number, yaw: number) {
  const g = new THREE.Group();
  const R = 0.9, pole = 1.55;
  const arc = mesh(geo('lampArc', () => new THREE.TorusGeometry(R, 0.016, 6, 28, Math.PI / 2)), mat('#c9ccc8', { metal: 0.9, rough: 0.25 }), -R, pole, 0);
  const dome = mesh(geo('lampDome', () => new THREE.SphereGeometry(0.22, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2)), mat('#2a3136', { metal: 0.5, rough: 0.4 }), -R - 0.02, pole + R - 0.12, 0);
  g.add(
    cyl(0.2, 0.22, 0.05, '#3a3f43', 0, 0.025, 0, 24),
    cyl(0.016, 0.016, pole, '#c9ccc8', 0, pole / 2, 0, 8),
    arc,
    dome,
    sph(0.07, '#fff4dc', -R - 0.02, pole + R - 0.14, 0, { emissive: '#ffe2a8', ei: 2.4 }),
  );
  g.position.set(x, 0, z);
  g.rotation.y = yaw;
  return g;
}

function meetingTable() {
  const g = new THREE.Group();
  // Broad, rounded ends on a thin walnut top, supported by two inset trestles.
  const top = geo('conferenceTop', () => {
    const shape = new THREE.Shape();
    shape.absarc(-1.3, 0, 0.9, Math.PI / 2, Math.PI * 1.5, false);
    shape.absarc(1.3, 0, 0.9, -Math.PI / 2, Math.PI / 2, false);
    shape.closePath();
    return new THREE.ExtrudeGeometry(shape, { depth: 0.06, bevelThickness: 0.014, bevelSize: 0.014, bevelSegments: 1, curveSegments: 8 }).rotateX(-Math.PI / 2);
  });
  g.add(contact(6.2, 3.8), mesh(top, woodFinish('#aa7554'), 0, 0.726, 0));
  for (const side of [-1, 1]) {
    const x = 1.22 * side;
    g.add(
      box(0.2, 0.68, 0.86, '#594034', x, 0.39, 0),
      box(0.43, 0.05, 1.06, '#37404a', x, 0.044, 0, BRUSHED),
      box(0.55, 0.014, 0.135, '#384250', side * 0.67, 0.804, 0, BRUSHED),
    );
    for (const seat of [-1.32, 0, 1.32]) {
      const c = chair('#46556a');
      c.position.set(seat, 0, side * 1.31);
      if (side === 1) c.rotation.y = Math.PI;
      g.add(c, box(0.61, 0.008, 0.36, '#4c4948', seat, 0.805, side * 0.535));
      if (seat === side * 1.32) g.add(box(0.23, 0.018, 0.29, '#e4dbc5', seat, 0.818, side * 0.535).rotateY(0.1));
    }
  }
  g.add(plant(0, 0, 0.42).translateY(0.8));
  g.position.set(6.6, 0, 2.4);
  return g;
}

// All workstations share the same editor pattern. paintSlot tints each screen independently.
let editorMap: THREE.CanvasTexture | undefined;
function displayMaterial() {
  editorMap ??= canvasTex(256, 144, (ctx) => {
    ctx.fillStyle = '#59636e';
    ctx.fillRect(0, 0, 256, 144);
    ctx.fillStyle = '#868e98';
    ctx.fillRect(0, 0, 256, 14);
    ctx.fillRect(0, 0, 38, 144);
    for (let r = 0; r < 10; r++) {
      const y = 23 + r * 12;
      ctx.fillStyle = '#d7d7d7';
      ctx.fillRect(7, y, 18 + r % 3 * 4, 4);
      const x = 54 + (r % 4) * 10;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, y, 24 + r % 3 * 12, 6);
      ctx.fillStyle = '#bcbcbc';
      ctx.fillRect(x + 55, y, 28 + r % 5 * 11, 6);
    }
  });
  const material = mat('#101722', { emissive: '#4fd1c5', ei: 1.15, rough: 0.35 }).clone();
  material.emissiveMap = editorMap;
  return material;
}

interface Desk { group: THREE.Group; screen: THREE.Mesh; lamp: THREE.Mesh }
function desk(id: string, color: string, wide = false): Desk {
  const h = hash(id);
  const g = new THREE.Group();
  const w = wide ? 2.4 : 1.7;
  const wood = woodFinish(wide ? '#875d40' : ['#e3c79d', '#d7b88e', '#e5d2b4'][h % 3]);
  const frame = '#38414d';
  const left = -w / 2 + 0.09, right = w / 2 - 0.25;
  g.add(
    contact(w * 1.55, 2.18, 0, 0.39),
    rounded(w, 0.065, 0.82, 0.018, wood, 0, 0.7575, 0.62),
    box(w - 0.11, 0.035, 0.75, frame, 0, 0.709, 0.62, BRUSHED),
    box(0.055, 0.045, 0.72, frame, left, 0.04, 0.62, BRUSHED),
    box(w - 0.55, 0.12, 0.055, frame, -0.17, 0.57, 0.935, BRUSHED),
    box(0.38, 0.61, 0.65, frame, right, 0.387, 0.62),
    box(0.33, 0.08, 0.57, '#272f38', right, 0.044, 0.62),
  );
  for (const z of [0.295, 0.945]) g.add(box(0.055, 0.67, 0.055, frame, left, 0.37, z, BRUSHED));
  for (let i = 0; i < 3; i++) {
    const y = 0.19 + i * 0.2;
    g.add(box(0.36, 0.181, 0.03, wood, right, y, 0.281), box(0.14, 0.018, 0.026, frame, right, y + 0.045, 0.256, BRUSHED));
  }
  // Shallow laptop hinge keeps the seated face visible from the open side.
  g.add(box(0.52, 0.018, 0.305, '#838e9c', 0, 0.8, 0.45, BRUSHED), box(0.46, 0.005, 0.15, '#29323c', 0, 0.811, 0.496));
  const lid = box(0.52, 0.295, 0.018, '#3c4654', 0, 0.948, 0.632, BRUSHED).rotateX(0.22);
  g.add(lid, box(0.085, 0.048, 0.004, color, 0, 0.948, 0.644).rotateX(0.22));
  const mouse = sph(0.04, '#343c47', 0.34, 0.802, 0.45);
  mouse.scale.set(0.83, 0.58, 1.35);
  g.add(mouse);

  const monitor = new THREE.Group();
  monitor.position.set(wide ? -0.78 : -0.57, 1.1, 0.691);
  monitor.rotation.y = 1.22;
  monitor.add(
    rounded(0.62, 0.376, 0.038, 0.012, '#212832', 0, 0, 0),
    box(0.585, 0.016, 0.006, '#697788', 0, -0.17, 0.019, BRUSHED),
    box(0.06, 0.29, 0.042, '#626c77', 0, -0.155, -0.039, BRUSHED),
    box(0.235, 0.018, 0.17, frame, 0, -0.301, -0.022, BRUSHED),
  );
  const screen = mesh(geo('display', () => new THREE.PlaneGeometry(0.585, 0.326)), displayMaterial(), 0, 0, 0, false);
  screen.position.copy(monitor.position);
  screen.rotation.copy(monitor.rotation);
  screen.translateY(0.008).translateZ(0.02);
  g.add(monitor, screen);
  // Workstation dressing: a felt rug that marks the station, an articulated lamp and a stack of books.
  if (!wide) {
    const felt = (k: number) => '#' + new THREE.Color(color).lerp(new THREE.Color('#5b6168'), 0.72).multiplyScalar(k).getHexString();
    const rug = rounded(w + 0.5, 0.012, 2.25, 0.08, mat(felt(0.95), { rough: 1 }), 0, 0.006, 0.32);
    rug.receiveShadow = true;
    rug.castShadow = false;
    g.add(rug, rounded(w + 0.36, 0.014, 2.11, 0.07, mat(felt(0.78), { rough: 1 }), 0, 0.008, 0.32));
  }
  const arm = new THREE.Group();
  arm.position.set(-w / 2 + 0.2, 0.79, 0.88);
  arm.add(
    cyl(0.07, 0.075, 0.022, '#22282e', 0, 0.011, 0, 16),
    box(0.018, 0.36, 0.018, '#2b3238', 0, 0.19, 0, BRUSHED).rotateZ(-0.35),
    box(0.018, 0.3, 0.018, '#2b3238', 0.1, 0.43, 0, BRUSHED).rotateZ(0.95),
    cyl(0.03, 0.075, 0.1, '#2b3238', 0.24, 0.47, 0, 16).rotateZ(0.5),
  );
  g.add(arm);
  const spines = ['#8e4a3f', '#2f5d75', '#d0a14c', '#4b7a55'];
  for (let i = 0; i < 2 + (h % 3); i++) g.add(box(0.26 - i * 0.02, 0.04, 0.19, spines[(h + i) % 4], -w / 2 + 0.47, 0.81 + i * 0.042, 0.93).rotateY(0.08 * (i % 2 ? 1 : -1)));
  if (h % 2 || wide) g.add(mug(right, 0.79, 0.46, ['#cd6353', '#558dc4', '#f2f2f2'][h % 3]));
  if (h % 5 === 1 || wide) g.add(plant(right - 0.05, 0.79, 0.36).translateY(0.79));
  else if (h % 3 === 0) g.add(box(0.23, 0.028, 0.3, '#f3f1e8', right - 0.04, 0.804, 0.76), box(0.24, 0.007, 0.31, color, right - 0.04, 0.82, 0.76));
  const lamp = sph(0.041, '#222', w / 2 - 0.12, 0.816, 0.98, { emissive: '#4fd1c5', ei: 1 });
  lamp.scale.y = 0.65;
  lamp.castShadow = false;
  g.add(cyl(0.05, 0.057, 0.025, frame, w / 2 - 0.12, 0.802, 0.98, 16));
  lamp.material = (lamp.material as THREE.MeshStandardMaterial).clone();
  g.add(lamp);
  if (!wide) g.add(chair(shade(color, 0.75)));
  batchStatic(g);
  return { group: g, screen, lamp };
}

function disposeDesk(d: Desk) {
  d.group.removeFromParent();
  disposeBatches(d.group);
  (d.screen.material as THREE.MeshStandardMaterial).dispose();
  (d.lamp.material as THREE.MeshStandardMaterial).dispose();
}

// ───────── the scene ─────────
interface Slot { person: Person; desk: Desk; data: HqAgent; standing: number; floor: string }
/** One storey of the building. `lift` > 0 while it moves up out of the way of a lower floor in focus. */
interface Storey {
  def: FloorDef;
  group: THREE.Group;
  rearWall: THREE.Group;
  leftWall: THREE.Group;
  sign: THREE.Mesh;
  signSig: string;
  lift: number;
  order: string[];
  vacant: Desk[];
}
const DEFAULT_FLOORS: FloorDef[] = [
  { key: 'terreo', kind: 'terreo', level: 0, short: 'T', name: 'Térreo · descanso' },
  { key: 'direcao', kind: 'direcao', level: 1, short: 'D', name: 'Direção' },
];
const TINTS = ['#a3b0bf', '#9fbfae', '#b4a9c4', '#a9bcc8', '#bfb39f'];
const MISSION_STATUS: Record<string, string> = { draft: 'rascunho', running: 'em andamento', paused: 'pausado', done: 'concluído', failed: 'precisa de decisão', cancelled: 'cancelado' };
type Tween = { p0: THREE.Vector3; t0: THREE.Vector3; p1: THREE.Vector3; t1: THREE.Vector3; start: number; dur: number };

// ───────── architecture ─────────
// Project the same metres-per-tile scale onto each face. Keep the cached
// primitive untouched, since the same dimensions may also carry a wood grain.
function panel(w: number, h: number, d: number, finish: THREE.Material, x: number, y: number, z: number) {
  const geometry = geo(`panel:${w},${h},${d}`, () => {
    const shape = new THREE.BoxGeometry(w, h, d);
    const { uv, normal, position } = shape.attributes;
    for (let i = 0; i < uv.count; i++) {
      const u = normal.getX(i) ? position.getZ(i) : position.getX(i);
      const v = normal.getY(i) ? -position.getZ(i) : position.getY(i);
      uv.setXY(i, u / 4, v / 4);
    }
    return shape;
  });
  return mesh(geometry, finish, x, y, z);
}

// A small air gap behind the fins gives the cladding a real shadow line.
function battens(parent: THREE.Group, width: number, height: number, x: number, y: number, z: number) {
  const count = Math.round(width / 0.158);
  const pitch = width / count;
  const colors = ['#ac7750', '#c28c5d', '#b88459'];
  for (let i = 0; i < count; i++) {
    const finish = woodFinish(colors[hash(String(i)) % colors.length]);
    const fin = box(height, pitch * 0.71, 0.068, finish, x - width / 2 + (i + 0.5) * pitch, y, z);
    parent.add(fin.rotateZ(Math.PI / 2));
  }
}

const STEEL = '#374650';
const ACCENT = '#55e6df', GLOW = { emissive: '#5be0e9', ei: 0.32 };

// Local +Z points into the room. Leave solid bays for the whiteboards, signs and bookcases.
function facade(width: number, bays: [number, number][]) {
  const wall = new THREE.Group();
  const h = H - 0.3, plaster = wallFinish();
  let start = -width / 2;
  for (const [i, [left, right]] of bays.entries()) {
    const w = right - left, x = (left + right) / 2;
    const n = Math.ceil(w / 1.8);
    wall.add(
      panel(left - start, h, 0.22, plaster, (start + left) / 2, h / 2, 0),
      panel(w, 0.78, 0.22, plaster, x, 0.39, 0),
      panel(w, h - 3.48, 0.22, plaster, x, (h + 3.48) / 2, 0),
      mesh(geo(`window:${w}`, () => new THREE.PlaneGeometry(w, 2.7)), windowGlass(i), x, 2.13, 0, false),
      panel(w + 0.18, 0.075, 0.41, concreteFinish('#a3a299'), x, 0.76, 0.045),
      box(w + 0.08, 0.034, 0.026, '#907253', x, 0.704, 0.133, BRUSHED),
      // Spandrel cassettes on the outside, inset lining on the office side.
      panel(w, 0.62, 0.06, concreteFinish('#34424b'), x, 0.4, -0.148),
      panel(w - 0.09, 0.48, 0.024, concreteFinish('#bdb9ac'), x, 0.42, 0.124),
      box(0.016, 0.48, 0.024, '#84847d', x, 0.42, 0.14),
    );
    for (const y of [0.83, 2.88, 3.43]) wall.add(box(w, 0.085, 0.18, STEEL, x, y, 0, BRUSHED));
    // Roller shade, pulled down to a different height in each bay.
    const drop = 0.35 + ((i * 7 + Math.round(width)) % 3) * 0.28;
    wall.add(
      box(w - 0.04, 0.09, 0.09, '#d9d6cf', x, 3.37, 0.14),
      box(w - 0.1, drop, 0.008, mat('#ece7dc', { rough: 1 }), x, 3.33 - drop / 2, 0.118),
      box(w - 0.1, 0.022, 0.02, '#8d8a83', x, 3.33 - drop, 0.12, BRUSHED),
    );
    for (let i = 0; i <= n; i++) wall.add(box(0.075, 2.7, 0.19, STEEL, left + w * i / n, 2.13, 0, BRUSHED));
    start = right;
  }
  wall.add(
    panel(width / 2 - start, h, 0.22, plaster, (width / 2 + start) / 2, h / 2, 0),
    box(width, 0.15, 0.085, '#2e3a3d', 0, 0.075, 0.15, BRUSHED),
    box(width, 0.025, 0.06, '#be9970', 0, 0.158, 0.16, BRUSHED),
    box(width, 0.026, 0.042, '#99805b', 0, h - 0.195, 0.127, BRUSHED),
    box(width, 0.18, 0.31, STEEL, 0, h - 0.09),
  );
  return wall;
}

function storeyShell(g: THREE.Group, kind: FloorDef['kind'], tint: string) {
  const executive = kind === 'direcao';
  const work = kind === 'trabalho';
  g.add(panel(W, 0.29, D, concreteFinish('#525c63'), 0, -0.155, 0), flooring(W, D));
  if (kind !== 'terreo') {
    const ceiling = panel(W - 0.38, 0.025, D - 0.38, ceilingFinish(), 0, -0.308, 0);
    ceiling.castShadow = false;
    g.add(ceiling);
  }
  if (executive) {
    g.add(flooring(7.4, 5.1, 6.6, 2.4, '#596674'), flooring(5.4, 3.7, -5.2, -2.35, '#74817f'));
  } else if (work) {
    g.add(flooring(19.8, 8.7, 2.2, 0.45, shade(tint, 0.54)));
  } else {
    g.add(flooring(6.8, 2.5, 6.8, 5.55, '#788893'), flooring(3.45, 1.8, -2.38, 6, '#476167'));
  }
  g.add(flooring(4.4, 3.7, -10, 4.4, executive ? '#997a65' : '#788893'));

  // Layered cut edges, recessed light line and column shoes.
  for (const side of [false, true]) {
    const edge = new THREE.Group(), width = side ? D : W;
    edge.position.set(side ? W / 2 : 0, 0, side ? 0 : D / 2);
    if (side) edge.rotation.y = Math.PI / 2;
    edge.add(
      box(width, 0.29, 0.12, STEEL, 0, -0.15, 0, BRUSHED),
      box(width, 0.075, 0.2, '#bcc4c4', 0, -0.042, 0, BRUSHED),
      box(width - 0.4, 0.032, 0.02, ACCENT, 0, -0.126, 0.065, GLOW),
      box(width, 0.045, 0.17, '#9c8161', 0, -0.258, 0, BRUSHED),
    );
    g.add(edge);
  }
  const rear: [number, number][] = [[-12.45, -9.15], [-8.6, -5.3]];
  if (work) rear.push([-4.85, -1.55], [-1.1, 2.2]);
  rear.push([2.65, 5.95]);
  const rearWall = new THREE.Group(), leftWall = new THREE.Group();
  leftWall.add(facade(D, [[-6.45, -4.25], executive ? [-3.75, 1.15] : [1.15, 6.45]]).translateX(-W / 2).rotateY(Math.PI / 2));
  rearWall.add(
    facade(W, rear).translateZ(-D / 2),
    panel(6.16, H - 0.59, 0.1, concreteFinish('#2d3839'), 9.35, 2.04, -D / 2 + 0.162),
    box(6.16, 0.06, 0.19, STEEL, 9.35, 0.17, -D / 2 + 0.2, BRUSHED),
  );
  battens(rearWall, 6.08, 3.71, 9.35, 2.065, -D / 2 + 0.256);
  if (!work) {
    // Mineral wall with recessed brass reveals in the solid central bay.
    const w = 7.52 / 5;
    for (let i = -2; i <= 2; i++) rearWall.add(
      panel(w - 0.018, 3.67, 0.055, concreteFinish(executive ? '#5d6865' : '#9baaa4'), -1.23 + i * w, 2.045, -D / 2 + 0.142),
      box(0.015, 3.63, 0.014, '#99764c', -1.23 + (i + 0.5) * w, 2.045, -D / 2 + 0.133, BRUSHED),
    );
  }
  for (const x of [-W / 2 + 0.21, W / 2 - 0.21]) for (const z of [-D / 2 + 0.21, D / 2 - 0.21]) {
    if (executive && x > 0 && z > 0) continue;
    g.add(
      panel(0.39, H - 0.3, 0.39, concreteFinish('#a8afab'), x, (H - 0.3) / 2, z),
      box(0.25, H - 0.8, 0.035, STEEL, x, 2, z + 0.2, BRUSHED),
      box(0.03, H - 0.8, 0.038, '#d7b788', x - 0.05, 2, z + 0.204, BRUSHED),
      box(0.46, 0.29, 0.46, STEEL, x, 0.145, z, BRUSHED),
      box(0.52, 0.2, 0.52, STEEL, x, H - 0.4, z, BRUSHED),
    );
  }
  // Lights lift with the slab above, keeping the focused floor open to the camera.
  if (kind !== 'terreo') for (const x of [-9, -3, 3, 9]) for (const z of [-2.6, 3]) {
    g.add(
      box(3.7, 0.11, 0.42, STEEL, x, -0.355, z),
      box(3.56, 0.045, 0.33, '#fff9eb', x, -0.43, z, { emissive: '#fff6dd', ei: 1.45 }),
    );
  }
  return { rearWall, leftWall };
}

function reception(g: THREE.Group) {
  // deskSlots ends at z=3.6. Desks reach about 4.04 and the standing pose stays
  // behind that edge. Keep the counter past z=5.1, beside the entrance mat.
  const counter = new THREE.Group();
  counter.position.set(1.35, 0, 5.65);
  counter.add(
    contact(4.5, 1.9),
    box(3.2, 0.14, 0.83, STEEL, 0, 0.08, 0),
    box(3.4, 0.83, 0.9, '#674936', 0, 0.55, 0),
    panel(3.58, 0.11, 1.04, concreteFinish('#fffaf4'), 0, 1.02, 0),
    box(3.32, 0.045, 0.05, ACCENT, 0, 0.92, 0.49, GLOW),
    // End cap stands 3 cm proud of the wooden body so the two side faces never z-fight.
    panel(0.94, 1.1, 1.06, concreteFinish('#f8f6f1'), 1.26, 0.56, 0),
    box(0.36, 0.04, 0.24, STEEL, -0.86, 1.09, 0),
    box(0.08, 0.14, 0.08, STEEL, -0.86, 1.16, 0),
    box(0.6, 0.34, 0.05, '#222c35', -0.86, 1.28, 0.06).rotateY(0.22).rotateX(0.36),
    plant(1.25, 0, 0.66).translateY(1.11),
  );
  battens(counter, 2.4, 0.75, -0.5, 0.51, 0.47);
  const plate = makePlate(2.16, 0.42, 'reception', signTexture('RECEPÇÃO', 'JL CON'));
  plate.group.position.set(-0.45, 0.53, 0.548);
  counter.add(plate.group);
  g.add(counter, flooring(3.87, 2.35, 1.35, 5.65, '#608181'));
}


export class HQ {
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  readonly renderer: THREE.WebGLRenderer;
  /** Ambient occlusion pipeline: soft contact shadows in corners, under furniture and between bodies. */
  private composer?: EffectComposer;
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
  private environment!: THREE.WebGLRenderTarget;
  private boardSig = '';
  private tween?: Tween;
  private view: HqView = { mode: 'overview' };
  private clock = new THREE.Clock();
  private raf = 0;
  private running = false;
  private ray = (() => { const r = new THREE.Raycaster(); r.layers.enableAll(); return r; })();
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
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    host.appendChild(this.renderer.domElement);
    try {
      const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
      this.composer = new EffectComposer(this.renderer, target);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      const ao = new GTAOPass(this.scene, this.camera, 1, 1);
      ao.updateGtaoMaterial({ radius: 0.55, distanceExponent: 1.4, thickness: 1.2, scale: 1.1, samples: 12 });
      ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
      ao.blendIntensity = 0.9;
      this.composer.addPass(ao);
      this.composer.addPass(new OutputPass());
    } catch {
      this.composer = undefined; // fall back to plain rendering on GPUs without float targets
    }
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
    // Bake a single studio environment for brushed metal, the glass and the visor.
    const room = new RoomEnvironment();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.environment = pmrem.fromScene(room, 0.035, 0.1, 100, { size: 128 });
    this.scene.environment = this.environment.texture;
    this.scene.environmentIntensity = 0.31;
    pmrem.dispose();
    room.dispose();
    this.scene.add(new THREE.HemisphereLight('#e4efff', '#b89e86', 0.91));
    const sun = new THREE.DirectionalLight('#fff0d9', 2.12);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: 1, far: 90 });
    sun.shadow.bias = -0.00022;
    sun.shadow.normalBias = 0.018;
    sun.shadow.radius = 2.2;
    sun.shadow.intensity = 0.85;
    this.scene.add(sun, sun.target);
    this.sun = sun;
    const fill = new THREE.DirectionalLight('#c6dfff', 0.46);
    fill.position.set(-16, 9, 24);
    this.scene.add(fill);
  }

  private ground() {
    const plaza = new THREE.Group();
    // Transparent canvas: only the shadows land on the backdrop.
    const ground = mesh(new THREE.CircleGeometry(24, 64), new THREE.ShadowMaterial({ opacity: .33, transparent: true }), 0, -0.32, 0, false);
    ground.receiveShadow = true;
    ground.rotation.x = -Math.PI / 2;
    this.scene.add(ground);
    // Slate paving, a shallow entry stoop and a planted border around the cutaway.
    plaza.add(box(W + 8, 0.06, D + 9, '#202834', 0, -0.326, 1.5));
    for (let i = 0; i < 12; i++) for (let j = 0; j < 8; j++) {
      const w = (W + 8) / 12, d = (D + 9) / 8;
      const x = (i - 5.5) * w, z = (j - 3.5) * d + 1.5;
      if (Math.abs(x) + w / 2 < W / 2 && Math.abs(z) + d / 2 < D / 2) continue;
      plaza.add(panel(w - 0.035, 0.04, d - 0.035, concreteFinish(['#3e4855', '#3a4453', '#36404e'][(i * 5 + j * 7) % 3]), x, -0.28, z));
    }
    plaza.add(panel(6.9, 0.13, 1.42, concreteFinish('#65727e'), -1.2, -0.2, D / 2 + 0.71),
      panel(6.6, 0.13, 0.75, concreteFinish('#a1abb2'), -1.2, -0.075, D / 2 + 0.38));
    const tree = (x: number, z: number, s: number) => {
      const t = new THREE.Group();
      t.add(cyl(0.82, 0.73, 0.28, '#434f58', 0, 0.14, 0, 16),
        cyl(0.73, 0.73, 0.03, '#293a32', 0, 0.28, 0, 16),
        cyl(0.09, 0.14, 1.65, '#6a4937', 0, 1.08));
      for (let i = 0; i < 4; i++) {
        const a = i * 2.4, dx = Math.cos(a), dz = Math.sin(a);
        const branch = cyl(0.038, 0.062, 0.82, '#694932', dx * 0.22, 1.37 + i * 0.11, dz * 0.22, 7);
        branch.rotateY(-a).rotateZ(-0.65);
        t.add(branch, oval(i % 2 ? '#32745b' : '#3e8260', dx * 0.46, 1.86 + i * 0.13, dz * 0.46, 0.65, 0.78, 0.66));
      }
      t.add(oval('#558c61', 0, 2.48, 0, 0.79, 0.91, 0.75));
      t.position.set(x, -0.26, z);
      t.scale.setScalar(s);
      plaza.add(t);
    };
    for (const [x, z, s] of [[-15.3, 5, 1.1], [-15.3, -4, 0.96], [15.5, 6, 1], [15.5, -4, 1.1], [-15, 11, 0.87], [14, 11, 0.8]]) tree(x, z, s);
    const monument = new THREE.Group();
    monument.position.set(-10.5, 0, D / 2 + 4.2);
    monument.rotation.y = 0.35;
    const street = makePlate(5.2, 1.02, 'street', signTexture('JL CON', 'sede · microempresa de IA'));
    street.group.position.set(0, 1.03, 0.14);
    monument.add(street.group, box(5.3, 0.13, 0.65, STEEL, 0, -0.18, 0, BRUSHED));
    for (const side of [-1, 1]) {
      monument.add(box(0.16, 0.8, 0.21, STEEL, side * 1.89, 0.2, -0.08, BRUSHED),
        box(0.42, 0.05, 0.42, '#839093', side * 1.89, -0.09, -0.08, BRUSHED));
    }
    plaza.add(monument);
    batchStatic(plaza);
    this.scene.add(plaza);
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
        for (const d of st.vacant) disposeDesk(d);
        disposeBatches(st.group);
        st.group.removeFromParent();
        (st.sign.material as THREE.MeshBasicMaterial).map?.dispose();
        (st.sign.material as THREE.MeshBasicMaterial).dispose();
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
    // Centre the shadow volume on the stack without changing the key light angle.
    this.sun.target.position.y = levels * H / 2;
    this.sun.position.set(26, 32 + this.sun.target.position.y, 16);
    const half = Math.max(23, levels * H / 2 + 8);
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
    const { rearWall, leftWall } = storeyShell(g, f.kind, tint);
    // floor sign on the back wall: number + project (or AI) name
    const { group: plaque, face: sign } = makePlate(4.6, 0.9, 'floor');
    plaque.position.set(9.35, H - 1.64, -D / 2 + 0.43);
    rearWall.add(plaque);
    const st: Storey = { def: f, group: g, rearWall, leftWall, sign, signSig: '', lift: 0, order: [], vacant: [] };
    this.storeys.set(f.key, st);
    this.paintSign(st);
    this.scene.add(g);
    if (f.kind === 'trabalho') {
      this.furnishEngenharia(g, leftWall);
    }
    if (f.kind === 'terreo') {
      this.furnishOperacoes(g, leftWall);
      reception(g);
      // Gallery wall over a low credenza in the solid rear bay.
      const z = -D / 2 + 0.2;
      rearWall.add(framedArt(1.5, 1.9, 0).translateX(-3.6).translateY(2.15).translateZ(z),
        framedArt(1.1, 1.35, 1).translateX(-1.75).translateY(2.42).translateZ(z),
        framedArt(1.1, 1.35, 2).translateX(-0.45).translateY(1.92).translateZ(z),
        framedArt(1.5, 1.9, 3).translateX(1.25).translateY(2.15).translateZ(z));
      g.add(
        box(5.2, 0.56, 0.46, woodFinish('#8a6246'), -1.2, 0.33, -D / 2 + 0.5),
        box(5.1, 0.05, 0.4, '#2b3238', -1.2, 0.025, -D / 2 + 0.5, BRUSHED),
        rounded(5.26, 0.04, 0.5, 0.012, '#e9e4da', -1.2, 0.63, -D / 2 + 0.5),
        plant(-3.4, -D / 2 + 0.5, 0.55).translateY(0.65), plant(1.1, -D / 2 + 0.5, 0.48).translateY(0.65),
      );
      const spines = ['#8e4a3f', '#2f5d75', '#d0a14c', '#4b7a55', '#e0d4b6'];
      for (let i = 0; i < 7; i++) g.add(box(0.05, 0.3 - (i % 3) * 0.03, 0.24, spines[i % 5], -1.6 + i * 0.06, 0.8 - (i % 3) * 0.015, -D / 2 + 0.5));
    }
    if (f.kind === 'direcao') this.board = this.buildDirecao(g, rearWall);
    // Batch each wall with its glazing and mounted fixtures so it can be cut away independently.
    batchStatic(g);
    batchStatic(rearWall);
    batchStatic(leftWall);
    g.add(rearWall, leftWall);
    if (f.kind === 'direcao') {
      if (this.boardSig) setMap(this.board, boardTexture(...(JSON.parse(this.boardSig) as [string[], string | undefined])));
      if (this.mgr) {
        g.add(this.mgr.desk.group);
      } else this.mgr = this.buildManager(g);
    } else this.layoutFloor(f.key);
  }

  private paintSign(st: Storey) {
    const f = st.def;
    const [text, sub] =
      f.kind === 'terreo' ? ['TÉRREO', 'Recepção e descanso'] : f.kind === 'direcao' ? ['DIREÇÃO', 'Gerente Geral'] : [`${f.short} · ${f.name}`, f.provider ? 'andar da IA' : MISSION_STATUS[f.status ?? ''] ?? 'projeto'];
    const sig = text + '|' + sub;
    if (sig === st.signSig) return;
    st.signSig = sig;
    setMap(st.sign, signTexture(text, sub));
  }

  private furnishEngenharia(g: THREE.Group, leftWall: THREE.Group) {
    // server rack with blinking LEDs, whiteboard, plants, a sofa corner
    for (let r = 0; r < 2; r++) {
      const x = -11.6 + r * 0.95;
      g.add(box(0.85, 2.2, 0.9, '#23272f', x, 1.1, -5.8, BRUSHED));
      for (let k = 0; k < 7; k++) {
        const y = 0.35 + k * 0.26;
        g.add(box(0.75, 0.22, 0.04, '#424d5a', x, y, -5.34, BRUSHED), box(0.44, 0.11, 0.015, '#1e2530', x + 0.09, y, -5.315));
        const led = box(0.06, 0.04, 0.02, '#111', x - 0.26, y, -5.31, { emissive: k % 2 ? '#4fd1c5' : '#5ee0a0', ei: 1.5 });
        led.material = (led.material as THREE.MeshStandardMaterial).clone();
        led.castShadow = false;
        this.leds.push(led);
        g.add(led);
      }
    }
    const wb = box(0.06, 1.5, 3.4, '#f5f4ef', -W / 2 + 0.16, 1.8, 1.2);
    leftWall.add(wb);
    const notes = ['#ffd166', '#ef8f8f', '#8fd3ef', '#b6e58f'];
    for (let k = 0; k < 9; k++) leftWall.add(box(0.02, 0.26, 0.26, notes[k % 4], -W / 2 + 0.2, 2.2 - Math.floor(k / 3) * 0.38, 0.2 + (k % 3) * 0.8));
    g.add(sofa(-10.6, 5.2, 2.2, '#506788'), plant(-12, 3.2, 1.3), plant(-8.6, -5.6, 1.1), plant(12, 5.8, 1.2));
  }

  private furnishOperacoes(g: THREE.Group, leftWall: THREE.Group) {
    // kanban wall (TODO / FAZENDO / FEITO), QA test bench, coffee corner
    leftWall.add(box(0.06, 1.6, 4.6, '#f5f4ef', -W / 2 + 0.16, 1.85, 1.6));
    const cols = ['#ffd166', '#8fd3ef', '#b6e58f'];
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3 + c; k++) leftWall.add(box(0.02, 0.24, 0.3, cols[c], -W / 2 + 0.2, 2.35 - k * 0.32, -0.3 + c * 1.5));
    g.add(box(2.6, 0.06, 0.9, '#3d4350', -10.4, 0.92, -5.6));
    for (let k = 0; k < 3; k++) {
      const x = -11.2 + k * 0.8;
      g.add(
        box(0.7, 0.43, 0.05, '#202834', x, 1.35, -5.85),
        box(0.65, 0.366, 0.01, '#111', x, 1.36, -5.821, { emissive: k === 1 ? '#f5c451' : '#5ee0a0', ei: 0.5 }),
        box(0.055, 0.23, 0.05, '#717b87', x, 1.06, -5.85, BRUSHED),
        box(0.25, 0.02, 0.18, '#717b87', x, 0.96, -5.85, BRUSHED),
      );
    }
    for (const x of [-11.6, -9.2]) for (const z of [-5.3, -5.9]) g.add(box(0.06, 0.9, 0.06, '#4b505a', x, 0.45, z, BRUSHED));
    // coffee corner
    g.add(
      box(2.4, 0.91, 0.7, woodFinish('#976746'), -10.6, 0.455, 5.7),
      rounded(2.45, 0.055, 0.75, 0.022, '#e2dbcc', -10.6, 0.935, 5.7),
      rounded(0.46, 0.51, 0.41, 0.04, '#525e6a', -11.2, 1.215, 5.7),
      box(0.36, 0.29, 0.045, '#1d2732', -11.2, 1.16, 5.91),
      box(0.38, 0.034, 0.15, '#a6b1bb', -11.2, 0.98, 5.956, BRUSHED),
      box(0.12, 0.08, 0.13, '#a6b1bb', -11.2, 1.3, 5.946, BRUSHED),
      mug(-11.2, 1, 5.965, '#f2f2f2'), mug(-10.4, 0.963, 5.6, '#f2f2f2'), mug(-10.1, 0.963, 5.75, '#c75d50'),
    );
    // Low seating stays clear of the front row, including on a crowded ground floor.
    g.add(sofa(6.55, 6.1, 3, '#427873'), plant(4.35, 6.03, 1.4), plant(8.77, 6.03, 1.4),
      cyl(0.53, 0.53, 0.065, '#a87854', 6.55, 0.4, 4.92, 24),
      cyl(0.18, 0.31, 0.36, STEEL, 6.55, 0.19, 4.92, 16),
      box(0.35, 0.036, 0.25, '#e0d4b6', 6.45, 0.45, 4.88).rotateY(0.21),
      mug(6.77, 0.433, 4.99, '#e7ebef'));
    for (const [x, z, c] of [[-8.4, 4.6, '#d27f54'], [-7.85, 5.6, '#5686ac']] as const) {
      g.add(cyl(0.375, 0.35, 0.32, shade(c, 0.76), x, 0.19, z, 20),
        oval(c, x, 0.35, z, 0.383, 0.097, 0.383));
    }
    g.add(plant(-12, 3.6, 1.2), plant(12, -5.6, 1.3), plant(12.1, 5.8, 1));
    g.add(pendant(-11.2, 5.6, 1.7), pendant(-10.0, 5.6, 1.7), arcLamp(8.3, 6.5, -0.735));
  }

  private buildDirecao(g: THREE.Group, rearWall: THREE.Group): THREE.Mesh {
    // plan board, meeting table, bookshelf, lounge
    const { group: frame, face: board } = makePlate(6.4, 2.38, 'board', boardTexture(['Sem missão ainda']));
    frame.position.set(-1.2, 2.05, -D / 2 + 0.31);
    rearWall.add(frame);
    g.add(meetingTable(), bookshelf(), sofa(-9.5, 4.8, 2.6, '#99524b'));
    g.add(rounded(1.26, 0.07, 0.71, 0.035, woodFinish('#a57049'), -9.5, 0.36, 3.4), mug(-9.2, 0.395, 3.4, '#dbe1e8'));
    for (const x of [-9.96, -9.04]) g.add(box(0.055, 0.325, 0.52, '#3b414a', x, 0.165, 3.4, BRUSHED));
    g.add(plant(-12, 0.6, 1.4), plant(11.8, -5.6, 1.3), plant(11.8, 5.6, 1.1));
    // Perimeter roof and louvred plant leave the office open to the cutaway camera.
    g.add(
      box(W + 0.3, 0.29, 1.55, STEEL, 0, H - 0.155, -D / 2 + 0.58, BRUSHED),
      box(1.05, 0.29, D - 1.35, STEEL, -W / 2 + 0.375, H - 0.155, 0.675, BRUSHED),
      box(W + 0.3, 0.085, 1.59, '#abb6bd', 0, H, -D / 2 + 0.58, BRUSHED),
      box(W, 0.05, 0.05, ACCENT, 0, H - 0.13, -D / 2 + 1.37, GLOW),
    );
    for (const x of [-10.5, -7.8]) {
      g.add(box(2.35, 0.54, 1.1, '#99a6aa', x, H + 0.31, -D / 2 + 0.57, BRUSHED));
      for (let i = 0; i < 4; i++) g.add(box(2.08, 0.046, 0.06, STEEL, x, H + 0.14 + i * 0.105, -D / 2 + 1.13));
    }
    const logo = makePlate(6, 1.17, 'roof', signTexture('JL CON', 'um andar por projeto'));
    logo.group.position.set(6.8, H + 0.91, -D / 2 + 0.78);
    for (const x of [4.68, 8.92]) {
      g.add(box(0.14, 0.78, 0.18, STEEL, x, H + 0.42, -D / 2 + 0.55, BRUSHED),
        box(0.35, 0.07, 0.68, STEEL, x, H + 0.07, -D / 2 + 0.55, BRUSHED));
    }
    g.add(logo.group);
    return board;
  }

  private buildManager(floor: THREE.Group): Slot {
    const look: Required<AgentLook> = { skin: '#d9a77f', hair: '#9a9a9a', hairStyle: 'curto', outfit: 'terno', accessory: 'oculos', pants: '#262b36' };
    const d = desk('manager', '#a3e635', true);
    d.group.position.set(-5.2, 0, -2.8);
    floor.add(d.group);
    const p = makeDirector();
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
    disposeDesk(s.desk);
    (s.person.ring.material as THREE.MeshBasicMaterial).dispose();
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
    const vacancies = pos.slice(ids.length);
    while (st.vacant.length > vacancies.length) disposeDesk(st.vacant.pop()!);
    for (const [i, p] of vacancies.entries()) {
      if (st.vacant[i]) {
        st.vacant[i].group.position.set(p.x, 0, p.z - 0.6);
        continue;
      }
      const d = desk(`vaga-${key}-${p.i}`, '#59606b');
      (d.screen.material as THREE.MeshStandardMaterial).emissive = new THREE.Color('#151920');
      (d.lamp.material as THREE.MeshStandardMaterial).emissive = new THREE.Color('#222');
      d.group.position.set(p.x, 0, p.z - 0.6);
      st.group.add(d.group);
      st.vacant.push(d);
    }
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
    const p = s.person;
    if ('mascot' in p) p.mascot.model.getWorldPosition(v);
    else {
      p.torso.getWorldPosition(v);
      v.y += 0.25;
    }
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
      // Raycaster also intersects children of hidden cutaway walls.
      for (let o: THREE.Object3D | null = h.object; o?.visible; o = o.parent) {
        if (o.userData.agentId) return { agent: o.userData.agentId };
        if (o.userData.floor !== undefined) return { floor: o.userData.floor as string };
      }
    }
    return undefined;
  }

  // ── loop ──
  private resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.composer?.setPixelRatio(this.renderer.getPixelRatio());
    this.composer?.setSize(w, h);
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
    const elapsed = this.clock.getDelta();
    const dt = Math.min(0.05, elapsed);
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
    // The camera flies in real time. Capping lift time like the character poses
    // can leave the destination storey several floors above it on slow frames.
    const liftBlend = 1 - Math.exp(-5.5 * elapsed);
    this.storeys.forEach(({ group: g, lift, def, rearWall, leftWall }) => {
      const target = lift * 16;
      const cur = g.position.y - g.userData.baseY;
      const next = cur + (target - cur) * liftBlend;
      g.position.y = g.userData.baseY + next;
      g.visible = next < 15.5;
      const focused = this.view.mode === 'agent' && this.view.floor === def.key;
      rearWall.visible = !focused || this.camera.position.z > -D / 2 + 0.3;
      leftWall.visible = !focused || this.camera.position.x > -W / 2 + 0.3;
    });
    this.leds.forEach((l, i) => ((l.material as THREE.MeshStandardMaterial).emissiveIntensity = Math.sin(t * 3 + i * 1.7) > 0.2 ? 1.6 : 0.15));
    const camPos = this.camera.position;
    for (const s of [this.mgr, ...this.slots.values()]) this.animate(s, t, dt, camPos);
    if (this.composer) {
      this.composer.render(dt);
      // Labels on top, after the occlusion pass.
      this.camera.layers.set(OVERLAY);
      this.renderer.autoClear = false;
      this.renderer.clearDepth();
      const background = this.scene.background;
      this.scene.background = null; // keep the occluded frame underneath
      this.renderer.render(this.scene, this.camera);
      this.scene.background = background;
      this.renderer.autoClear = true;
      this.camera.layers.set(0);
    } else {
      this.camera.layers.enableAll();
      this.renderer.render(this.scene, this.camera);
    }
  }

  private poseHuman(s: Slot, p: ReturnType<typeof makePerson>, t: number, dt: number) {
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
        R(p.armR.a, -2.85, 0, 0.23 + Math.sin(ph * 6) * 0.25);
        R(p.armR.b, -0.25);
        R(p.armL.a, -2.3, 0, -0.14);
        R(p.armL.b, -1.9);
        R(p.head, 0.05, 0, 0.18);
        break;
      case 'done':
        R(p.torso, 0);
        R(p.armL.a, -2.75 + Math.sin(ph * 5) * 0.15, 0, -0.35);
        R(p.armR.a, -2.75 + Math.sin(ph * 5 + 1) * 0.15, 0, 0.35);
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
    return (p.hips.position.y + p.torso.position.y + p.head.position.y + 0.34) * p.body.scale.y;
  }

  private animate(s: Slot, t: number, dt: number, cam: THREE.Vector3) {
    const p = s.person;
    const st = s.data.state;
    const ph = 'phase' in p ? t + p.phase : t;
    let headY: number;
    if ('mascot' in p) {
      const { model } = p.mascot;
      const breath = Math.sin(t * 2.15);
      const bounce = st === 'done' ? 0.1 * Math.abs(Math.sin(t * 4.5)) : 0;
      model.position.set(0, 1.53 + 0.035 * breath + bounce, 0.08);
      // The plush is a relief of the official artwork, so it always turns to face the camera.
      const eye = p.root.worldToLocal(cam.clone());
      const yaw = Math.atan2(eye.x, eye.z - model.position.z);
      model.rotation.set(Math.sin(t * 1.6) * 0.025, yaw + Math.sin(t * 1.2) * 0.05, st === 'blocked' ? 0.08 * Math.sin(t * 5) : 0);
      model.scale.set(1.12, 1.12 + breath * 0.018, 1.12);
      p.shadow.scale.set(1.48 + bounce + breath * 0.04, 0.98 + bounce, 1);
      p.mascot.update(st, t);
      headY = model.position.y + 0.55;
    } else headY = this.poseHuman(s, p, t, dt);
    // Labels stay above the silhouette and readable from far away.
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
    if ('mascot' in this.mgr.person) this.mgr.person.mascot.dispose();
    this.environment.dispose();
    disposeBatches(this.scene);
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
