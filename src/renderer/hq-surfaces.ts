import * as THREE from 'three';
import { canvasTex, geo, mesh } from './hq-primitives.js';

// Texture keys describe the finish, not the floor or agent. Tints are applied
// by the material so every storey can use the same set of source images.
const maps = new Map<string, THREE.CanvasTexture>();
const finishes = new Map<string, THREE.MeshStandardMaterial>();
type Context = CanvasRenderingContext2D;

function randomStream(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function surface(key: string, size: number, draw: (g: Context, rand: () => number) => void) {
  let map = maps.get(key);
  if (!map) {
    map = canvasTex(size, size, g => draw(g, randomStream(4937)));
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.anisotropy = 8;
    maps.set(key, map);
  }
  return map;
}

function finish(map: THREE.Texture, color: string, roughness: number, relief: number) {
  const key = map.id + ':' + color;
  let m = finishes.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, map, roughness, bumpMap: map, bumpScale: relief });
    finishes.set(key, m);
  }
  return m;
}

// Quarter-sawn oak. Warp the grain around an occasional knot. Plank coordinates
// wrap at the texture edges so the staggered end joints continue across tiles.
function oak(planks: boolean) {
  const size = planks ? 768 : 512;
  return surface(planks ? 'parquet' : 'veneer', size, (g, rand) => {
    const image = g.createImageData(size, size);
    const rows = planks ? 16 : 1, height = size / rows;
    for (let row = 0; row < rows; row++) {
      const start = planks ? Math.floor(rand() * size) : 0;
      const split = planks ? Math.floor(size * (0.36 + 0.28 * rand())) : size;
      const tints = [rand() * 25 - 13, rand() * 25 - 13];
      const knot = rand() * size, axis = height * (0.23 + rand() * 0.54);
      const bend = rand() * 6.28, hasKnot = !planks || rand() < 0.48;
      for (let y = 0; y < height; y++) {
        const streak = (rand() - 0.5) * 4;
        for (let x = 0; x < size; x++) {
          const col = (x + start) % size, right = col >= split;
          const u = col / size * Math.PI * 2;
          const dx = (col - knot) / (planks ? 46 : 63);
          const dy = (y - axis) / (planks ? 12 : 30);
          const radius = dx * dx + dy * dy;
          const curl = hasKnot && radius < 7 ? Math.exp(-radius) : 0;
          const grain = y * (planks ? 0.68 : 0.39) + 1.25 * Math.sin(2 * u + y * 0.028 + bend)
            + 0.5 * Math.sin(4 * u + bend) + dy * curl * 8 + (right ? 6 : 0);
          const fibre = Math.sin(grain * 2.8 + Math.sin(grain)) * 4 + Math.sin(grain * 0.66) * 5;
          const fleck = (rand() - 0.5) * 11 + streak;
          let value = fibre + fleck - 44 * curl ** 8;
          if (planks) {
            value += tints[right ? 1 : 0];
            if (!y || !col || col === split) value -= 45;
            else if (y === 1 || col === 1 || col === split + 1) value += 14;
          }
          const i = ((row * height + y) * size + x) * 4;
          image.data[i] = (planks ? 192 : 231) + value;
          image.data[i + 1] = (planks ? 155 : 228) + value;
          image.data[i + 2] = (planks ? 116 : 224) + value;
          image.data[i + 3] = 255;
        }
      }
    }
    g.putImageData(image, 0, 0);
  });
}

export function woodFinish(color = '#a97851') {
  return finish(oak(false), color, 0.46, 0.012);
}

function carpetTile() {
  return surface('wool', 512, (g, rand) => {
    g.fillStyle = '#b5b5b5';
    g.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
      g.save();
      g.translate(i * 64 + 32, j * 64 + 32);
      if ((i + j) % 2) g.rotate(Math.PI / 2);
      const hue = 218 + rand() * 18;
      for (let k = -32; k < 32; k++) {
        const v = Math.round(hue + (rand() - 0.5) * 27 + (k % 3 ? 5 : -9));
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.fillRect(k, -32, 1, 63.5);
      }
      for (let k = 0; k < 240; k++) {
        g.fillStyle = k % 2 ? 'rgba(255,255,255,.46)' : 'rgba(45,45,45,.17)';
        g.fillRect(rand() * 63 - 32, rand() * 58 - 32, 0.9, 1 + rand() * 5);
      }
      g.restore();
    }
  });
}

/** 1 UV tile spans four metres for all architectural finishes. */
export function flooring(w: number, d: number, x = 0, z = 0, carpet?: string) {
  const material = carpet ? finish(carpetTile(), carpet, 0.97, 0.022) : finish(oak(true), '#fffaf5', 0.53, 0.025);
  const plane = geo(`floor:${w},${d},${!!carpet}`, () => {
    // Short falloff into the skirting of the two closed walls. Bake it into
    // the parquet vertices rather than adding full-size transparent overlays.
    const edges = carpet ? [0] : [0, 0.22, 0.64, 1.5];
    const g = new THREE.PlaneGeometry(w, d, edges.length, edges.length);
    const { position, uv } = g.attributes;
    const light = [];
    for (let i = 0; i < uv.count; i++) {
      const u = edges[i % (edges.length + 1)] ?? w;
      const v = edges[Math.floor(i / (edges.length + 1))] ?? d;
      position.setXY(i, u - w / 2, d / 2 - v);
      uv.setXY(i, u / 4, (d - v) / 4);
      const intensity = 1 - 0.48 * Math.exp(-Math.min(u, v) * 3.4);
      light.push(intensity, intensity, intensity);
    }
    if (!carpet) g.setAttribute('color', new THREE.Float32BufferAttribute(light, 3));
    return g.rotateX(-Math.PI / 2);
  });
  material.vertexColors = !carpet;
  return mesh(plane, material, x, carpet ? 0.011 : 0, z, false);
}

// Layer scales of seamless, interpolated noise to suggest trowel marks and
// fine grain. This is baked once. No per-frame noise or extra shader passes.
function mineral(concrete: boolean) {
  return surface(concrete ? 'stone' : 'paint', 512, (g, rand) => {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 512, 512);
    for (const cells of [8, 32, 128, 512]) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = cells + 2;
      const ctx = tile.getContext('2d')!;
      const data = ctx.createImageData(cells + 2, cells + 2);
      const noise = Uint8Array.from({ length: cells * cells }, () => Math.floor(rand() * 255));
      for (let y = 0; y < cells + 2; y++) for (let x = 0; x < cells + 2; x++) {
        const v = noise[(y % cells) * cells + x % cells];
        const i = 4 * (y * (cells + 2) + x);
        data.data[i] = data.data[i + 1] = data.data[i + 2] = v;
        data.data[i + 3] = 255;
      }
      ctx.putImageData(data, 0, 0);
      g.globalAlpha = (concrete ? 0.053 : 0.021) * (cells === 512 ? 1.4 : 1);
      const step = 512 / cells;
      g.drawImage(tile, -step, -step, 512 + step * 2, 512 + step * 2);
    }
    g.globalAlpha = 1;
    if (concrete) for (let i = 0; i < 2700; i++) {
      g.fillStyle = i % 2 ? 'rgba(76,71,62,.16)' : 'rgba(255,255,250,.7)';
      g.fillRect(rand() * 512, rand() * 512, 0.6 + rand() * 1.8, 0.6 + rand() * 1.1);
    }
  });
}

export function wallFinish() {
  return finish(mineral(false), '#ece9df', 0.85, 0.034);
}

export function concreteFinish(color = '#9fa8aa') {
  return finish(mineral(true), color, 0.42, 0.028);
}

export function ceilingFinish() {
  const map = surface('acoustic', 512, (g, rand) => {
    g.fillStyle = '#969e9f';
    g.fillRect(0, 0, 512, 512);
    for (let y = 0; y < 512; y += 64) for (let x = 0; x < 512; x += 64) {
      g.fillStyle = '#eceee9';
      g.fillRect(x + 1, y + 1, 62, 62);
      g.fillStyle = '#cdd2ce';
      g.fillRect(x + 1, y + 1, 62, 1);
      for (let i = 0; i < 180; i++) {
        g.fillStyle = 'rgba(75,83,78,.28)';
        g.fillRect(x + 2 + rand() * 59, y + 2 + rand() * 59, 0.8, 0.7 + rand());
      }
    }
  });
  return finish(map, '#ffffff', 0.91, 0.028);
}

export function windowGlass(bayIndex = 0) {
  const variant = bayIndex % 3;
  const key = 'sky' + variant;
  let glass = finishes.get(key);
  if (!glass) {
    const map = canvasTex(384, 320, g => {
      const rand = randomStream(572 + variant * 211);
      const sky = g.createLinearGradient(0, 0, 0, 320);
      sky.addColorStop(0, '#567893');
      sky.addColorStop(0.58, '#b4d5dd');
      sky.addColorStop(0.76, '#f0e7cf');
      sky.addColorStop(1, '#91b6c4');
      g.fillStyle = sky;
      g.fillRect(0, 0, 384, 320);
      for (let layer = 0; layer < 3; layer++) {
        for (let x = -12; x < 384;) {
          const w = 11 + Math.floor(rand() * 32);
          const y = 228 + 28 * layer - Math.floor(rand() ** 2 * 56);
          g.fillStyle = ['#acc4c9', '#91adb7', '#7396a8'][layer];
          g.fillRect(x, y, w, 320 - y);
          g.fillRect(x + 3, y - 4, w * 0.4, 5);
          g.fillStyle = 'rgba(48,76,94,.1)';
          g.fillRect(x + w * 0.67, y, w * 0.33, 320 - y);
          g.fillStyle = 'rgba(229,242,240,.25)';
          for (let j = y + 5; j < 320; j += 6) if (rand() < 0.7) g.fillRect(x + 2, j, w * 0.54, 1.5);
          x += w + Math.floor(rand() * 5);
        }
      }
      const reflection = g.createLinearGradient(0, 0, 355, 145);
      reflection.addColorStop(0, 'rgba(255,255,255,0)');
      reflection.addColorStop(0.3, 'rgba(255,255,255,.11)');
      reflection.addColorStop(0.32, 'rgba(255,255,255,0)');
      reflection.addColorStop(0.78, 'rgba(255,255,255,.14)');
      reflection.addColorStop(0.8, 'rgba(255,255,255,0)');
      g.fillStyle = reflection;
      g.fillRect(0, 0, 384, 320);
    });
    glass = new THREE.MeshStandardMaterial({
      map, emissiveMap: map, emissive: '#e7f7ff', emissiveIntensity: 0.4, roughness: 0.15, metalness: 0.12,
      transparent: true, opacity: 0.86, depthWrite: false, side: THREE.DoubleSide,
    });
    glass.forceSinglePass = true;
    finishes.set(key, glass);
  }
  return glass;
}
