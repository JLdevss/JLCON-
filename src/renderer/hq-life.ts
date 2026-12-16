// "Life" around the JL CON headquarters: a rest area on every work floor, a wall of screens with the app's real
// numbers, an outdoor totem with the company numbers, and the city around the building (night, lit windows,
// a ring road with cars). Pure view layer: the numbers come from wallStats() in hq-life-rules.ts, which only reads
// the app's real state. Nothing here invents a figure. Brand: black, green and white (no yellow).
import * as THREE from 'three';
import { REST_AREA, type HqStats, type StatPanel, type Tone } from './hq-life-rules.js';

const GREEN = '#a3e635';
const TONE: Record<Tone, string> = { ok: GREEN, busy: '#f3f4f7', alert: '#f05252', muted: '#6b7280' };
const FONT = "'Segoe UI', system-ui, sans-serif";

// ───────── tiny builders (own caches, so this file does not reach into hq3d.ts) ─────────
const mats = new Map<string, THREE.MeshStandardMaterial>();
function mat(color: string, emissive?: string, ei = 1, rough = 0.8) {
  const key = `${color}|${emissive ?? ''}|${ei}|${rough}`;
  let m = mats.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: rough, flatShading: true });
    if (emissive) {
      m.emissive = new THREE.Color(emissive);
      m.emissiveIntensity = ei;
    }
    mats.set(key, m);
  }
  return m;
}
const unit = new THREE.BoxGeometry(1, 1, 1);
function box(w: number, h: number, d: number, color: string, x = 0, y = 0, z = 0, emissive?: string, ei = 1, shadow = true) {
  const m = new THREE.Mesh(unit, mat(color, emissive, ei));
  m.scale.set(w, h, d);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = true;
  return m;
}
const cylGeo = new Map<string, THREE.CylinderGeometry>();
function cyl(rt: number, rb: number, h: number, color: string, x = 0, y = 0, z = 0, emissive?: string) {
  const k = `${rt},${rb},${h}`;
  let g = cylGeo.get(k);
  if (!g) cylGeo.set(k, (g = new THREE.CylinderGeometry(rt, rb, h, 14)));
  const m = new THREE.Mesh(g, mat(color, emissive));
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}
function hash(s: string) {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
function canvas(w: number, h: number) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return { cv, g: cv.getContext('2d')!, tex };
}
function fit(g: CanvasRenderingContext2D, text: string, max: number) {
  if (g.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && g.measureText(t + '…').width > max) t = t.slice(0, -1);
  return t + '…';
}
const JL_MARK = new Image();
JL_MARK.src = 'jl-mark.png';
function drawMark(g: CanvasRenderingContext2D, x: number, y: number, s: number) {
  g.save();
  g.beginPath();
  g.roundRect(x, y, s, s, s * 0.14);
  g.clip();
  if (JL_MARK.complete && JL_MARK.naturalWidth) g.drawImage(JL_MARK, x, y, s, s);
  else {
    g.fillStyle = '#0b0d10';
    g.fillRect(x, y, s, s);
    g.fillStyle = GREEN;
    g.font = `900 ${s * 0.5}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('JL.', x + s / 2, y + s / 2);
  }
  g.restore();
}
/** Redraws once the real logo file has loaded (it is local, so this is quick). */
function whenMark(redraw: () => void) {
  if (!JL_MARK.complete) JL_MARK.addEventListener('load', redraw, { once: true });
}

// ───────── screens ─────────
function drawPanel(g: CanvasRenderingContext2D, p: StatPanel, x: number, y: number, w: number, h: number) {
  g.fillStyle = '#06080b';
  g.fillRect(x, y, w, h);
  g.fillStyle = TONE[p.tone];
  g.fillRect(x, y, 8, h);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.fillStyle = '#9aa3b2';
  g.font = `700 ${h * 0.15}px ${FONT}`;
  g.fillText(fit(g, p.title, w - 40), x + 28, y + h * 0.24);
  g.fillStyle = TONE[p.tone];
  g.font = `800 ${h * 0.4}px ${FONT}`;
  g.fillText(fit(g, p.value, w - 40), x + 26, y + h * 0.66);
  g.fillStyle = '#d7dce4';
  g.font = `500 ${h * 0.14}px ${FONT}`;
  g.fillText(fit(g, p.sub, w - 40), x + 28, y + h * 0.88);
}
const sig = (p: StatPanel[]) => JSON.stringify(p);

/** One wall-mounted screen: a bezel and a canvas that is redrawn only when its numbers change. */
class Screen {
  readonly group = new THREE.Group();
  private c = canvas(512, 196);
  private last = '';
  constructor(w: number, h: number) {
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: this.c.tex, toneMapped: false }));
    face.position.z = 0.026;
    this.group.add(box(w + 0.1, h + 0.1, 0.05, '#111318', 0, 0, 0, undefined, 1, false), face);
    this.set({ title: '', value: '—', sub: 'carregando', tone: 'muted' });
  }
  set(p: StatPanel) {
    const s = sig([p]);
    if (s === this.last) return;
    this.last = s;
    drawPanel(this.c.g, p, 0, 0, 512, 196);
    this.c.tex.needsUpdate = true;
  }
}

/** Outdoor totem in the plaza: the company numbers, readable from the overview camera. */
class Totem {
  readonly group = new THREE.Group();
  private c = canvas(512, 760);
  private panels: StatPanel[] = [];
  private last = '';
  constructor() {
    const face = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 3.56), new THREE.MeshBasicMaterial({ map: this.c.tex, toneMapped: false }));
    face.position.set(0, 2.5, 0.09);
    this.group.add(box(2.6, 3.76, 0.16, '#111318', 0, 2.5, 0), box(0.5, 0.7, 0.5, '#20252d', 0, 0.35, 0), box(2.62, 0.05, 0.18, GREEN, 0, 4.4, 0, GREEN, 1.2, false));
    this.group.add(face);
    whenMark(() => this.draw());
    this.draw();
  }
  set(panels: StatPanel[]) {
    const s = sig(panels);
    if (s === this.last) return;
    this.last = s;
    this.panels = panels;
    this.draw();
  }
  private draw() {
    const g = this.c.g;
    g.fillStyle = '#000';
    g.fillRect(0, 0, 512, 760);
    drawMark(g, 24, 22, 72);
    g.textAlign = 'left';
    g.fillStyle = '#f3f4f7';
    g.font = `800 40px ${FONT}`;
    g.fillText('JL CON', 112, 60);
    g.fillStyle = GREEN;
    g.beginPath();
    g.arc(122, 84, 7, 0, Math.PI * 2);
    g.fill();
    g.font = `700 22px ${FONT}`;
    g.fillText('AO VIVO · números do app', 138, 92);
    const list = this.panels.length ? this.panels : [{ title: 'SEDE', value: '—', sub: 'carregando', tone: 'muted' as Tone }];
    list.slice(0, 4).forEach((p, i) => drawPanel(g, p, 16, 120 + i * 158, 480, 148));
    this.c.tex.needsUpdate = true;
  }
}

// ───────── rest area ─────────
function signTex(text: string) {
  const c = canvas(1024, 180);
  const draw = () => {
    const g = c.g;
    g.fillStyle = '#0b0d10';
    g.beginPath();
    g.roundRect(0, 0, 1024, 180, 24);
    g.fill();
    drawMark(g, 26, 26, 128);
    g.fillStyle = '#f3f4f7';
    g.font = `800 70px ${FONT}`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(text, 182, 92);
    g.fillStyle = GREEN;
    g.fillRect(182, 140, 120, 8);
    c.tex.needsUpdate = true;
  };
  draw();
  whenMark(draw);
  return c.tex;
}

interface Steam { puffs: THREE.Mesh[] }

/** Rest area furniture on a work floor (floor coordinates; it rises and falls with the floor). */
function furnishRest(g: THREE.Group, steam: Steam[]) {
  const { x: cx, z: cz } = REST_AREA;
  const rug = new THREE.Mesh(new THREE.CircleGeometry(2.55, 40), mat('#1d2a1a'));
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(cx, 0.015, cz);
  rug.receiveShadow = true;
  const rim = new THREE.Mesh(new THREE.RingGeometry(2.45, 2.55, 48), new THREE.MeshBasicMaterial({ color: GREEN, transparent: true, opacity: 0.55 }));
  rim.rotation.x = -Math.PI / 2;
  rim.position.set(cx, 0.02, cz);
  g.add(rug, rim);
  // high table with cups
  g.add(cyl(0.45, 0.45, 0.05, '#f1f2f4', cx, 1.05, cz), cyl(0.05, 0.05, 1.02, '#2b3039', cx, 0.52, cz), cyl(0.3, 0.32, 0.04, '#2b3039', cx, 0.02, cz));
  g.add(cyl(0.045, 0.04, 0.1, '#ffffff', cx + 0.18, 1.12, cz + 0.08), cyl(0.045, 0.04, 0.1, GREEN, cx - 0.15, 1.12, cz - 0.12));
  // coffee counter under the left window, espresso machine with steam, cups
  const kx = -12.45, kz = -3.95;
  g.add(box(0.75, 1.0, 1.6, '#16191f', kx, 0.5, kz), box(0.78, 0.05, 1.64, '#e9ebee', kx, 1.02, kz));
  g.add(box(0.5, 0.5, 0.55, '#2a2f37', kx, 1.3, kz - 0.25), box(0.04, 0.08, 0.3, GREEN, kx + 0.27, 1.45, kz - 0.25, GREEN, 1.4, false));
  g.add(cyl(0.045, 0.04, 0.1, '#ffffff', kx + 0.12, 1.1, kz + 0.35), cyl(0.045, 0.04, 0.1, '#ffffff', kx - 0.1, 1.1, kz + 0.5));
  const puffs: THREE.Mesh[] = [];
  for (let k = 0; k < 3; k++) {
    const p = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.3, depthWrite: false }));
    p.position.set(kx + 0.12, 1.62, kz - 0.18);
    p.userData.phase = k / 3;
    puffs.push(p);
    g.add(p);
  }
  steam.push({ puffs });
  // water cooler and two plants
  g.add(box(0.36, 0.9, 0.36, '#e9ebee', -7.95, 0.45, -3.6), cyl(0.15, 0.15, 0.42, '#bfe3ff', -7.95, 1.12, -3.6));
  // hanging sign
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.46), new THREE.MeshBasicMaterial({ map: signTex('ÁREA DE DESCANSO'), toneMapped: false, side: THREE.DoubleSide }));
  sign.position.set(cx, 3.15, cz);
  g.add(sign, box(0.02, 0.6, 0.02, '#3a3f49', cx - 1.1, 3.7, cz), box(0.02, 0.6, 0.02, '#3a3f49', cx + 1.1, 3.7, cz));
}

/** A coffee cup that a resting agent holds (kept upright by the caller). */
export function cupMesh() {
  const g = new THREE.Group();
  g.add(cyl(0.04, 0.034, 0.09, '#ffffff', 0, 0, 0), cyl(0.041, 0.041, 0.02, GREEN, 0, 0.01, 0));
  g.visible = false;
  return g;
}

// ───────── city ─────────
const ROAD = { hx: 23, z0: -16, z1: 20, w: 4.4 }; // ring road centre line around the plaza
interface Car { obj: THREE.Group; u: number; speed: number; lane: number }

function windowsTexture(seed: number) {
  const c = canvas(64, 128);
  const g = c.g;
  g.fillStyle = '#000';
  g.fillRect(0, 0, 64, 128);
  let h = seed || 1;
  const rnd = () => ((h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0) % 1000) / 1000;
  for (let r = 0; r < 10; r++)
    for (let k = 0; k < 4; k++) {
      const on = rnd();
      if (on < 0.5) continue;
      g.fillStyle = on > 0.93 ? '#b8f26a' : on > 0.75 ? '#f4f7fb' : '#7d8794';
      g.fillRect(4 + k * 15, 4 + r * 12.4, 10, 7);
    }
  c.tex.wrapS = c.tex.wrapT = THREE.RepeatWrapping;
  return c.tex;
}

function buildCity(scene: THREE.Scene, avoid: { x: number; z: number; r: number }[]) {
  const city = new THREE.Group();
  city.name = 'cidade';
  const { hx, z0, z1, w } = ROAD;
  const asphalt = '#0f1216', walk = '#22262d', line = '#e9ebee';
  const zc = (z0 + z1) / 2, zl = z1 - z0;
  // ring road with sidewalks and dashed centre lines
  city.add(box(w, 0.02, zl + w, asphalt, -hx, -0.3, zc, undefined, 1, false), box(w, 0.02, zl + w, asphalt, hx, -0.3, zc, undefined, 1, false));
  city.add(box(hx * 2 - w, 0.02, w, asphalt, 0, -0.3, z0, undefined, 1, false), box(hx * 2 - w, 0.02, w, asphalt, 0, -0.3, z1, undefined, 1, false));
  const so = w / 2 + 1;
  city.add(box(2, 0.06, zl + w + 4, walk, -hx - so, -0.28, zc, undefined, 1, false), box(2, 0.06, zl + w + 4, walk, hx + so, -0.28, zc, undefined, 1, false));
  city.add(box(hx * 2 + w + 4, 0.06, 2, walk, 0, -0.28, z0 - so, undefined, 1, false), box(hx * 2 + w + 4, 0.06, 2, walk, 0, -0.28, z1 + so, undefined, 1, false));
  for (let z = z0 + 4; z < z1 - 2; z += 4) city.add(box(0.12, 0.025, 1.4, line, -hx, -0.285, z, undefined, 1, false), box(0.12, 0.025, 1.4, line, hx, -0.285, z, undefined, 1, false));
  for (let x = -hx + 4; x < hx - 2; x += 4) city.add(box(1.4, 0.025, 0.12, line, x, -0.285, z0, undefined, 1, false), box(1.4, 0.025, 0.12, line, x, -0.285, z1, undefined, 1, false));
  // street lights on the outer sidewalk
  const lamp = (x: number, z: number) => {
    city.add(cyl(0.06, 0.08, 4.2, '#2b3039', x, 1.8, z), box(0.5, 0.08, 0.22, '#e9f8d2', x, 3.9, z, '#e9f8d2', 2.2, false));
  };
  for (let z = z0; z <= z1; z += 12) {
    lamp(-hx - so, z);
    lamp(hx + so, z);
  }
  for (let x = -hx + 11.5; x < hx; x += 11.5) {
    lamp(x, z0 - so);
    lamp(x, z1 + so);
  }

  // blocks of buildings: low near the plaza (never in the way of the camera), taller further out, lost in the fog
  const roof = mat('#15181d');
  const side = new Map<string, THREE.MeshStandardMaterial>();
  const texs = Array.from({ length: 6 }, (_, i) => windowsTexture(hash(`janelas-${i}`)));
  const inside = (x: number, z: number) => x > -hx - so - 3 && x < hx + so + 3 && z > z0 - so - 3 && z < z1 + so + 3;
  for (let gx = -84; gx <= 84; gx += 12)
    for (let gz = -84; gz <= 88; gz += 12) {
      const h0 = hash(`${gx},${gz}`);
      const jx = gx + ((h0 % 7) - 3) * 0.3, jz = gz + (((h0 >> 4) % 7) - 3) * 0.3;
      const fw = 6 + ((h0 >> 8) % 5), fd = 6 + ((h0 >> 11) % 5);
      const r = Math.hypot(jx, jz - 2);
      if (r > 92 || h0 % 5 === 0) continue;
      if (inside(jx - fw / 2, jz - fd / 2) || inside(jx + fw / 2, jz + fd / 2) || inside(jx - fw / 2, jz + fd / 2) || inside(jx + fw / 2, jz - fd / 2)) continue;
      if (avoid.some((a) => Math.hypot(jx - a.x, jz - a.z) < a.r)) continue;
      const fh = r < 48 ? 3 + ((h0 >> 14) % 5) : r < 75 ? 8 + ((h0 >> 14) % 15) : 12 + ((h0 >> 14) % 21);
      const ti = (h0 >> 18) % texs.length;
      const key = `${ti}|${fh}|${fw}`;
      let sm = side.get(key);
      if (!sm) {
        const t = texs[ti].clone();
        t.needsUpdate = true;
        t.repeat.set(fw / 4, fh / 5);
        sm = new THREE.MeshStandardMaterial({ color: '#1a1e25', roughness: 0.6, emissive: '#ffffff', emissiveMap: t, emissiveIntensity: 0.85, flatShading: true });
        side.set(key, sm);
      }
      const b = new THREE.Mesh(unit, [sm, sm, roof, roof, sm, sm]);
      b.scale.set(fw, fh, fd);
      b.position.set(jx, -0.3 + fh / 2, jz);
      city.add(b);
      if (h0 % 9 === 1 && fh > 6) city.add(box(fw + 0.05, 0.12, fd + 0.05, GREEN, jx, -0.3 + fh, jz, GREEN, 0.9, false));
    }

  // cars on the ring road, two lanes in opposite directions
  const perim = 2 * (2 * hx) + 2 * zl;
  const cars: Car[] = [];
  const colors = ['#e9ebee', '#1b1f26', '#2f3640', GREEN, '#c9cdd3', '#0e1014'];
  for (let i = 0; i < 12; i++) {
    const c = new THREE.Group();
    const col = colors[i % colors.length];
    c.add(box(1.9, 0.45, 0.9, col, 0, 0.32, 0), box(1.0, 0.36, 0.82, '#0d1014', -0.1, 0.72, 0));
    c.add(box(0.04, 0.12, 0.2, '#ffffff', 0.96, 0.36, 0.28, '#ffffff', 2.5, false), box(0.04, 0.12, 0.2, '#ffffff', 0.96, 0.36, -0.28, '#ffffff', 2.5, false));
    c.add(box(0.04, 0.1, 0.18, '#ff3b3b', -0.96, 0.38, 0.28, '#ff3b3b', 1.8, false), box(0.04, 0.1, 0.18, '#ff3b3b', -0.96, 0.38, -0.28, '#ff3b3b', 1.8, false));
    for (const [x, z] of [[0.6, 0.45], [0.6, -0.45], [-0.6, 0.45], [-0.6, -0.45]]) {
      const wh = cyl(0.17, 0.17, 0.12, '#0a0b0d', x, 0.17, z);
      wh.rotation.x = Math.PI / 2;
      c.add(wh);
    }
    city.add(c);
    cars.push({ obj: c, u: (i / 12) * perim + (hash(`car${i}`) % 9), speed: 6 + (hash(`v${i}`) % 4), lane: i % 2 ? 1 : -1 });
  }
  scene.add(city);

  /** Position on the loop (counter-clockwise seen from above) and its tangent. */
  const loop = (u: number, off: number) => {
    const L1 = 2 * hx, L2 = zl;
    u = ((u % perim) + perim) % perim;
    if (u < L1) return { x: -hx + u, z: z1 + off, a: 0 };
    u -= L1;
    if (u < L2) return { x: hx + off, z: z1 - u, a: Math.PI / 2 };
    u -= L2;
    if (u < L1) return { x: hx - u, z: z0 - off, a: Math.PI };
    u -= L1;
    return { x: -hx - off, z: z0 + u, a: -Math.PI / 2 };
  };
  return (dt: number) => {
    for (const c of cars) {
      c.u += c.speed * dt * c.lane;
      const p = loop(c.u, c.lane * 1.1);
      c.obj.position.set(p.x, -0.3, p.z);
      c.obj.rotation.y = c.lane > 0 ? p.a : p.a + Math.PI;
    }
  };
}

// ───────── everything together ─────────
/** Wall of 4 screens high on the back wall, above the first windows (floor coordinates). */
const SCREEN_X = [-11.0, -8.9, -6.8, -4.7];

export class HqLife {
  private screens = new Map<number, Screen[]>();
  private totem = new Totem();
  private steam: Steam[] = [];
  private cars: (dt: number) => void;

  /** `floors[i]` are the building's floor groups; `work` tells which of them get a rest area. `backZ` is the inner
   *  face of the back wall. */
  constructor(scene: THREE.Scene, floors: THREE.Group[], work: (i: number) => boolean, backZ: number, frontZ: number) {
    floors.forEach((g, i) => {
      if (work(i)) furnishRest(g, this.steam);
      const list = SCREEN_X.map((x) => {
        const s = new Screen(1.95, 0.7);
        s.group.position.set(x, 3.66, backZ + 0.05);
        g.add(s.group);
        return s;
      });
      this.screens.set(i, list);
    });
    this.totem.group.position.set(10.6, -0.3, frontZ + 4.2);
    this.totem.group.rotation.y = -0.38;
    scene.add(this.totem.group);
    this.cars = buildCity(scene, [{ x: 20, z: 27, r: 11 }]); // keep the default camera's spot free
  }

  /** Numbers from wallStats(); floors without their own list show the company numbers. */
  setStats(stats: HqStats) {
    for (const [i, list] of this.screens) {
      const panels = stats.floors[i] ?? stats.company;
      list.forEach((s, k) => panels[k] && s.set(panels[k]));
    }
    this.totem.set(stats.company);
  }

  tick(t: number, dt: number) {
    this.cars(dt);
    for (const s of this.steam)
      for (const p of s.puffs) {
        const k = (t * 0.45 + (p.userData.phase as number)) % 1;
        p.position.y = 1.62 + k * 0.7;
        p.scale.setScalar(0.6 + k * 1.6);
        (p.material as THREE.MeshBasicMaterial).opacity = 0.32 * (1 - k);
      }
  }
}
