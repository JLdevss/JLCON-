import * as THREE from 'three';
import { box, canvasTex, fit, FONT, geo, mat, mesh, rounded, rr } from './hq-primitives.js';

type Context = CanvasRenderingContext2D;
type PlateKind = 'floor' | 'street' | 'roof' | 'reception' | 'board';

// The JL CON mark (blue glass "JL", the same SVG as the app and Windows icon) without its plate, trimmed to the
// letters. `npm run icon` regenerates it from src/renderer/jl-mark.svg together with the other icons.
const LOGO = new Image();
LOGO.src = 'jl-con-sign.png';
const waiting: (() => void)[] = [];
LOGO.onload = () => waiting.splice(0).forEach((repaint) => repaint());

// Draw in the panel's native proportions. Supersample even at 1×, but keep
// a ceiling on the memory used by a full stack of individually named floors.
// Signs painted before the logo finished loading repaint themselves once it arrives.
function artwork(height: number, paint: (g: Context) => void) {
  const scale = Math.min(2, Math.max(1.5, window.devicePixelRatio));
  const draw = (g: Context) => {
    g.save();
    g.clearRect(0, 0, 1024 * scale, height * scale);
    g.scale(scale, scale);
    g.fontKerning = 'normal';
    rr(g, 0, 0, 1024, height, 7);
    g.clip();
    paint(g);
    g.restore();
  };
  const map = canvasTex(1024 * scale, height * scale, draw);
  map.anisotropy = 8;
  if (!LOGO.complete) waiting.push(() => {
    draw((map.image as HTMLCanvasElement).getContext('2d')!);
    map.needsUpdate = true;
  });
  return map;
}

/** Use the transparent artwork at its native aspect ratio. No shadow pass on the glass. */
function logo(g: Context, x: number, y: number, width: number) {
  if (!LOGO.complete || !LOGO.naturalWidth) return;
  // Fit inside the box the signs were laid out for (a 448×265 artwork), whatever the mark's own proportions.
  const box = { w: width, h: width * 265 / 448 };
  const s = Math.min(box.w / LOGO.naturalWidth, box.h / LOGO.naturalHeight);
  const w = LOGO.naturalWidth * s, h = LOGO.naturalHeight * s;
  g.imageSmoothingQuality = 'high';
  g.drawImage(LOGO, x - w / 2, y - h / 2, w, h);
}

// Five channel letters, in sign-artwork units, with a common cap height of 92.
// The monument uses the same outlines as the raised rooftop lettering.
function wordmark() {
  const j = new THREE.Shape();
  j.moveTo(0, 32).lineTo(20, 32).bezierCurveTo(20, 11, 51, 10, 51, 34)
    .lineTo(51, 92).lineTo(72, 92).lineTo(72, 35).bezierCurveTo(72, -13, 1, -12, 0, 32);
  const l = new THREE.Shape();
  l.moveTo(103, 92).lineTo(124, 92).lineTo(124, 18).lineTo(177, 18).lineTo(177, 0).lineTo(103, 0);
  const c = new THREE.Shape();
  c.moveTo(332, 73).bezierCurveTo(304, 111, 244, 95, 244, 46)
    .bezierCurveTo(244, -3, 304, -19, 332, 19).lineTo(317, 31)
    .bezierCurveTo(299, 7, 265, 16, 265, 46).bezierCurveTo(265, 76, 299, 85, 317, 61);
  const o = new THREE.Shape();
  o.absarc(401, 46, 48, 0, Math.PI * 2, false);
  const counter = new THREE.Path();
  counter.absellipse(401, 46, 27, 29, 0, Math.PI * 2, true, 0);
  o.holes.push(counter);
  const n = new THREE.Shape();
  n.moveTo(476, 0).lineTo(476, 92).lineTo(495, 92).lineTo(544, 34).lineTo(544, 92)
    .lineTo(564, 92).lineTo(564, 0).lineTo(546, 0).lineTo(496, 59).lineTo(496, 0);
  return [j, l, c, o, n];
}

const letters = wordmark();
const wordX = 361, baseline = 119;
function brand(g: Context, sub: string) {
  logo(g, 176, 100, 245);
  g.save();
  g.translate(wordX, baseline);
  g.scale(1, -1);
  g.beginPath();
  for (const letter of letters) {
    for (const contour of [letter, ...letter.holes]) {
      const [first, ...points] = contour.getPoints(16);
      g.moveTo(first.x, first.y);
      for (const p of points) g.lineTo(p.x, p.y);
      g.closePath();
    }
  }
  const pearl = g.createLinearGradient(0, 0, 0, 92);
  pearl.addColorStop(0, '#c7dfdf');
  pearl.addColorStop(1, '#ffffff');
  g.fillStyle = pearl;
  g.fill('evenodd');
  g.restore();
  g.textAlign = 'center';
  lettering(g, sub.toLocaleUpperCase('pt-BR'), wordX + 282, 171, 610, 33, 600, 4, '#8feae6');
}

/** Adjust the point size, never the glyph aspect ratio, then ellipsize long project titles. */
function lettering(g: Context, text: string, x: number, baseline: number, width: number, size: number,
  weight: number, tracking: number, color: string) {
  g.letterSpacing = tracking + 'px';
  g.font = `${weight} ${size}px ${FONT}`;
  const measured = g.measureText(text).width;
  if (measured > width) {
    const smaller = Math.max(size * 0.65, size * width / measured);
    g.font = `${weight} ${smaller}px ${FONT}`;
    baseline -= (size - smaller) * 0.33;
  }
  g.fillStyle = color;
  g.fillText(fit(g, text, width), x, baseline);
}

export function signTexture(text: string, sub?: string) {
  return artwork(200, (g) => {
    const reception = text === 'RECEPÇÃO';
    const project = /^(\d{2,}) · (.+)$/.exec(text);
    const glass = g.createLinearGradient(0, 0, 675, 410);
    glass.addColorStop(0, reception ? '#fcfdf9' : '#233d44');
    glass.addColorStop(0.38, reception ? '#e3eeec' : '#10252e');
    glass.addColorStop(1, reception ? '#c7d9d9' : '#09161f');
    g.fillStyle = glass;
    g.fillRect(0, 0, 1024, 200);
    g.fillStyle = 'rgba(220,255,255,.35)';
    g.fillRect(0, 0, 1024, 2);

    if (text === 'JL CON' && sub) {
      brand(g, sub);
    } else if (reception) {
      logo(g, 147, 100, 193);
      lettering(g, text, 292, 137, 685, 104, 650, 8, '#102b34');
    } else {
      // Leave the full text column for project names. A large level number and
      // a small signature replace the lobby's full-size mark on numbered floors.
      if (project) {
        g.textAlign = 'center';
        lettering(g, project[1], 127, 151, 196, 146, 600, -4, '#55e6df');
        logo(g, 934, 101, 112);
        g.textAlign = 'left';
      } else {
        logo(g, 145, 100, 201);
      }
      const x = project ? 258 : 300;
      const width = (project ? 848 : 976) - x;
      lettering(g, project?.[2] ?? text, x, sub ? 108 : 132, width, project ? 88 : 93,
        650, project ? 0 : 5, '#f6fbfa');
      if (sub) lettering(g, sub, x + 3, 165, width - 3, 41, 500, 1.2, '#a4d9da');
    }
  });
}

export function boardTexture(lines: string[], planLabel?: string) {
  return artwork(381, (g) => {
    const glass = g.createLinearGradient(0, 84, 110, 381);
    glass.addColorStop(0, '#f6faf8');
    glass.addColorStop(1, '#dfeae8');
    g.fillStyle = glass;
    g.fillRect(0, 0, 1024, 381);
    g.fillStyle = '#192e36';
    g.fillRect(0, 0, 1024, 84);
    g.fillStyle = '#b8e94b';
    g.fillRect(36, 23, 7, 37);
    lettering(g, 'PLANO DA MISSÃO', 66, 56, 455, 38, 700, 2, '#f0f9f7');
    if (planLabel) {
      g.textAlign = 'right';
      lettering(g, planLabel, 982, 53, 419, 27, 600, 0.4, '#dccbff');
      g.textAlign = 'left';
    }
    lines.slice(0, 4).forEach((line, i) => {
      const y = 148 + i * 66;
      if (i) {
        g.fillStyle = '#bfd2d0';
        g.fillRect(40, y - 44, 944, 2);
      }
      lettering(g, line, 43, y, 940, i ? 35 : 42, i ? 500 : 700, 0, i ? '#38515b' : '#132f36');
    });
  });
}

// The mission board keeps its original alloy frame and wall mounts.
function boardFrame(group: THREE.Group, w: number, h: number) {
  const depth = 0.14, rim = 0.074;
  const alloy = { metal: 0.75, rough: 0.3 };
  function panel(extra: number, thickness: number, z: number, color: string) {
    group.add(rounded(w + extra * 2, h + extra * 2, thickness, thickness * 0.45, mat(color, alloy), 0, 0, z));
  }
  panel(rim, depth * 0.53, -depth * 0.43, '#141b20');
  panel(rim * 0.72, depth * 0.2, -depth * 0.17, '#55636a');
  panel(rim * 0.28, depth * 0.1, -depth * 0.075, '#081014');
  const mount = geo('boardMount', () => new THREE.CylinderGeometry(0.065, 0.065, depth * 0.36, 12));
  for (const x of [-w * 0.4, w * 0.4]) for (const y of [-h * 0.31, h * 0.31]) {
    group.add(mesh(mount, mat('#65787e', alloy), x, y, -depth * 0.82).rotateX(Math.PI / 2));
  }
}

function signFrame(group: THREE.Group, w: number, h: number, kind: Exclude<PlateKind, 'board'>) {
  const nickel = mat('#a7bbbd', { metal: 0.72, rough: 0.35 });
  const graphite = mat('#233139', { metal: 0.53, rough: 0.39 });
  const edge = mat('#55e6df', { emissive: '#5be0e9', ei: 0.53, rough: 0.26 });
  const depth = { reception: 0.034, floor: 0.072, street: 0.29, roof: 0.18 }[kind];
  const lip = h * 0.012;
  group.add(rounded(w + lip * 2, h + lip * 2, depth, lip, kind === 'reception' ? nickel : graphite,
    0, 0, -depth / 2 - 0.002));

  if (kind === 'street') {
    // A recessed plinth sleeves over the two existing steel supports.
    group.add(box(w * 0.81, 0.68, 0.37, graphite, 0, -h / 2 - 0.32, -0.22),
      box(w * 0.82, 0.046, 0.39, nickel, 0, -h / 2 - 0.6, -0.22),
      box(w * 0.805, 0.026, 0.375, edge, 0, -h / 2 - 0.037, -0.22));
  } else if (kind === 'roof') {
    const channels = geo('roof:JL-CON', () => new THREE.ExtrudeGeometry(letters, {
      depth: 18, curveSegments: 10, bevelSegments: 1, bevelThickness: 1.2, bevelSize: 1,
    }));
    const enamel = mat('#edfafa', { rough: 0.34, emissive: '#d5ffff', ei: 0.55 });
    const title = new THREE.Mesh(channels, [enamel, nickel]);
    title.scale.set(w / 1024, h / 200, h / 200);
    title.position.set(w * (wordX / 1024 - 0.5), h * (0.5 - baseline / 200), 0.008);
    group.add(title, box(w * 0.96, 0.025, 0.12, edge, 0, -h / 2 - 0.021, -0.075));
  } else {
    // A narrow luminous return and two hidden rails give the panel a shadow gap.
    const gap = kind === 'floor' ? 0.12 : 0.021;
    group.add(box(w * 0.985, h * 0.022, depth * 0.55, edge, 0, -h * 0.519, -depth * 0.55));
    for (const y of [-h * 0.31, h * 0.31]) {
      group.add(box(w * 0.81, h * 0.072, gap, nickel, 0, y, -depth - gap / 2));
    }
  }
}

/** Local +Z faces the room. The replaceable, unlit face stays outside static batches. */
export function makePlate(w: number, h: number, kind: PlateKind, texture?: THREE.Texture) {
  const group = new THREE.Group();
  if (kind === 'board') boardFrame(group, w, h);
  else signFrame(group, w, h, kind);
  const face = new THREE.Mesh(geo(`plate:${w},${h}`, () => new THREE.PlaneGeometry(w, h)),
    new THREE.MeshBasicMaterial({ map: texture ?? null, toneMapped: false, alphaTest: 0.5 }));
  group.add(face);
  return { group, face };
}
