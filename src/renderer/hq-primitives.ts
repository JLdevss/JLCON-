import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

// ───────── small builders (shared geometry/material caches keep the scene light) ─────────
const matCache = new Map<string, THREE.MeshStandardMaterial>();
export function mat(color: string | number, o: { emissive?: string | number; ei?: number; rough?: number; metal?: number } = {}) {
  const key = `${color}|${o.emissive ?? ''}|${o.ei ?? 1}|${o.rough ?? 0.82}|${o.metal ?? 0}`;
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: o.rough ?? 0.82, metalness: o.metal ?? 0 });
    if (o.emissive !== undefined) {
      m.emissive = new THREE.Color(o.emissive);
      m.emissiveIntensity = o.ei ?? 1;
    }
    matCache.set(key, m);
  }
  return m;
}
const geoCache = new Map<string, THREE.BufferGeometry>();
export function geo<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
  let g = geoCache.get(key) as T | undefined;
  if (!g) geoCache.set(key, (g = make()));
  return g;
}
export function mesh(g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, shadow = true) {
  const o = new THREE.Mesh(g, m);
  o.position.set(x, y, z);
  o.castShadow = shadow;
  o.receiveShadow = true;
  return o;
}
export const box = (w: number, h: number, d: number, c: string | number | THREE.Material, x = 0, y = 0, z = 0, o?: Parameters<typeof mat>[1]) =>
  mesh(geo(`b${w},${h},${d}`, () => new THREE.BoxGeometry(w, h, d)), c instanceof THREE.Material ? c : mat(c, o), x, y, z);
export const cyl = (rt: number, rb: number, h: number, c: string | number, x = 0, y = 0, z = 0, seg = 10) =>
  mesh(geo(`c${rt},${rb},${h},${seg}`, () => new THREE.CylinderGeometry(rt, rb, h, seg)), mat(c), x, y, z);
export const sph = (r: number, c: string | number, x = 0, y = 0, z = 0, o?: Parameters<typeof mat>[1]) =>
  mesh(geo(`s${r}`, () => new THREE.SphereGeometry(r, 12, 9)), mat(c, o), x, y, z);

export function hash(s: string) {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
export function shade(hex: string, k: number) {
  const c = new THREE.Color(hex);
  c.multiplyScalar(k);
  return '#' + c.getHexString();
}

// ───────── canvas text (labels, signs, boards) ─────────
export function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
export function rr(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}
export function fit(g: CanvasRenderingContext2D, text: string, max: number) {
  if (g.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && g.measureText(t + '…').width > max) t = t.slice(0, -1);
  return t + '…';
}
export const FONT = "'Segoe UI', system-ui, sans-serif";

export function oval(color: string, x: number, y: number, z: number, rx: number, ry: number, rz: number) {
  const part = mesh(geo('oval', () => new THREE.SphereGeometry(1, 12, 8)), mat(color), x, y, z);
  part.scale.set(rx, ry, rz);
  return part;
}

export function rounded(w: number, h: number, d: number, radius: number, color: string | THREE.Material, x: number, y: number, z: number) {
  return mesh(geo(`rounded:${w},${h},${d},${radius}`, () => new RoundedBoxGeometry(w, h, d, 1, radius)), typeof color === 'string' ? mat(color) : color, x, y, z);
}
