import * as THREE from 'three';
import { canvasTex } from './hq-primitives.js';

// JL Devs mascot, built from the official plush artwork (jl-mascot.png): the cut-out picture is
// pushed into a soft relief so it has volume and catches the office light, and it turns to face
// the camera. Only the visor is redrawn, when the manager is blocked or done.

const ART = 'jl-mascot.png';
const PW = 1.16, PH = PW * 710 / 826; // plane size, same aspect as the artwork
const GX = 110, GY = Math.round(GX * PH / PW); // relief grid
const DEPTH = 0.34; // how far the plush bulges out of the picture plane
// Where the visor sits in the artwork, as fractions of its width and height (from the top left).
const VISOR = { x: 0.496, y: 0.514, w: 0.372, h: 0.272 };

function drawVisor(ctx: CanvasRenderingContext2D, state: string) {
  ctx.fillStyle = '#050d12';
  ctx.fillRect(0, 0, 512, 320);
  const sheen = ctx.createRadialGradient(348, -65, 0, 348, -65, 232);
  sheen.addColorStop(0, '#6d8189');
  sheen.addColorStop(0.52, '#24343a');
  sheen.addColorStop(1, 'rgba(23,36,44,0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, 512, 320);

  const alert = state === 'blocked', done = state === 'done';
  ctx.shadowColor = alert ? '#ff4444' : done ? '#53ffb1' : '#9ae7ff';
  ctx.fillStyle = alert ? '#ff8b80' : done ? '#a7ffcc' : '#f8ffff';
  ctx.beginPath();
  const block = (x: number, y: number, w: number, h: number) =>
    ctx.roundRect(256 + x * 18, 160 + y * 18, w * 18, h * 18, 4);
  if (alert) {
    block(-1, -4, 2, 5);
    block(-1, 2, 2, 2);
  } else if (done) {
    for (let i = 0; i < 4; i++) block(i - 5, i - 1, 2, 2);
    for (let i = 1; i <= 6; i++) block(i - 2, 2 - i, 2, 2);
  } else {
    block(-7, -3.5, 3, 2);
    block(-6, -3.5, 2, 6);
    block(-9, 1.5, 4, 2);
    block(-10, 0.5, 2, 2);
    block(4, -3.5, 2, 7);
    block(4, 1.5, 6, 2);
  }
  for (const blur of [34, 12, 4]) {
    ctx.shadowBlur = blur;
    ctx.fill();
  }
  ctx.shadowBlur = 0;
}

export function makeMascot() {
  const model = new THREE.Group();
  const geometry = new THREE.PlaneGeometry(PW, PH, GX, GY);
  const texture = new THREE.TextureLoader().load(ART, (t) => relief(t.image as HTMLImageElement));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  // The picture already carries its own plush shading; the scene light adds a little on top.
  const front = new THREE.MeshStandardMaterial({
    // Mostly the artwork's own colours (emissive, no tone mapping so ACES does not wash them out),
    // with a dimmed diffuse term so the relief still picks up shading from the room.
    map: texture, color: '#4d4d4d', emissive: '#ffffff', emissiveMap: texture, emissiveIntensity: 0.72,
    roughness: 0.95, alphaTest: 0.45, alphaToCoverage: true, envMapIntensity: 0.15, toneMapped: false,
  });
  const back = new THREE.MeshStandardMaterial({ map: texture, color: '#7fa79f', roughness: 1, alphaTest: 0.45, alphaToCoverage: true });
  const plush = new THREE.Mesh(geometry, front);
  plush.castShadow = true;
  const rear = new THREE.Mesh(geometry, back);
  rear.rotation.y = Math.PI; // turned around: a shallower bulge behind the picture
  rear.scale.z = 0.6;
  rear.castShadow = true;
  model.add(plush, rear);

  /** Bulge each vertex by a dome profile taken from the artwork's own silhouette. */
  function relief(img: HTMLImageElement) {
    const w = GX + 1, h = GY + 1;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    let field = Float32Array.from({ length: w * h }, (_, i) => px[i * 4 + 3] / 255);
    const inside = field.map((v) => (v > 0.5 ? 1 : 0));
    // Repeated box blurs of the mask approximate distance from the edge: a soft pillow shape.
    for (let pass = 0; pass < 6; pass++) {
      const next = new Float32Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let sum = 0, n = 0;
        for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
          const xx = x + dx, yy = y + dy;
          sum += xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : field[yy * w + xx] * inside[yy * w + xx];
          n++;
        }
        next[y * w + x] = sum / n;
      }
      field = next;
    }
    let peak = 0;
    for (const v of field) peak = Math.max(peak, v);
    const pos = geometry.attributes.position;
    // PlaneGeometry vertices run row by row from the top left, matching the canvas pixels.
    for (let i = 0; i < pos.count; i++) {
      const t = inside[i] ? Math.sqrt(field[i] / peak) : 0;
      pos.setZ(i, DEPTH * t);
    }
    pos.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    const vx = Math.round(VISOR.x * GX), vy = Math.round(VISOR.y * GY);
    display.position.z = DEPTH * Math.sqrt(field[vy * w + vx] / peak) + 0.012;
  }

  // Visor overlay for the states the artwork does not show.
  const screen = canvasTex(512, 320, (ctx) => paint(ctx, 'idle'));
  function paint(ctx: CanvasRenderingContext2D, state: string) {
    ctx.clearRect(0, 0, 512, 320);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(0, 0, 512, 320, 120);
    ctx.clip();
    drawVisor(ctx, state);
    ctx.restore();
  }
  const display = new THREE.Mesh(
    new THREE.PlaneGeometry(PW * VISOR.w, PH * VISOR.h),
    new THREE.MeshBasicMaterial({ map: screen, transparent: true, toneMapped: false }),
  );
  display.position.set((VISOR.x - 0.5) * PW, (0.5 - VISOR.y) * PH, DEPTH * 0.9);
  display.visible = false;
  model.add(display);

  let last = 'idle';
  function update(state: string, time: number) {
    const own = state === 'blocked' || state === 'done';
    if (own && last !== state) {
      paint((screen.image as HTMLCanvasElement).getContext('2d')!, state);
      screen.needsUpdate = true;
    }
    last = state;
    display.visible = own;
    front.emissiveIntensity = state === 'working' ? 0.76 + 0.06 * Math.sin(time * 4.5) : 0.72;
  }
  return {
    model, update,
    dispose() {
      geometry.dispose();
      front.dispose();
      back.dispose();
      texture.dispose();
      display.geometry.dispose();
      display.material.dispose();
      screen.dispose();
    },
  };
}
