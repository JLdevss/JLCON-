import * as THREE from 'three';
import { canvasTex, fit, FONT, geo, mat, mesh, rounded, rr } from './hq-primitives.js';

type Context = CanvasRenderingContext2D;
type PlateKind = 'floor' | 'street' | 'roof' | 'reception' | 'board';

// The real JL Devs logo (green glass "JL."), cut out of build/jl-logo.jpg with a transparent background.
const LOGO = new Image();
LOGO.src = 'jl-logo-sign.png';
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

/** The JL Devs logo, centred on (x, y) and `width` wide, with a soft green bloom behind the glass. */
function logo(g: Context, x: number, y: number, width: number) {
  const height = width * 265 / 448;
  const bloom = g.createRadialGradient(x, y, 0, x, y, width * 0.62);
  bloom.addColorStop(0, 'rgba(150,230,40,.22)');
  bloom.addColorStop(1, 'rgba(150,230,40,0)');
  g.fillStyle = bloom;
  g.fillRect(x - width, y - width, width * 2, width * 2);
  if (LOGO.complete && LOGO.naturalWidth) g.drawImage(LOGO, x - width / 2, y - height / 2, width, height);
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
    const glass = g.createLinearGradient(0, 0, 0, 200);
    glass.addColorStop(0, '#16232a');
    glass.addColorStop(0.55, '#0c151a');
    glass.addColorStop(1, '#070d11');
    g.fillStyle = glass;
    g.fillRect(0, 0, 1024, 200);
    // A faint diagonal reflection across the smoked glass, and a crisp bevel on the top edge.
    const sheen = g.createLinearGradient(0, 0, 1024, 200);
    sheen.addColorStop(0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.42, 'rgba(255,255,255,.045)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0)');
    g.fillStyle = sheen;
    g.fillRect(0, 0, 1024, 200);
    g.fillStyle = 'rgba(255,255,255,.16)';
    g.fillRect(0, 0, 1024, 2);
    // Backlit lime strip along the bottom edge.
    const strip = g.createLinearGradient(0, 0, 1024, 0);
    strip.addColorStop(0, 'rgba(184,233,75,0)');
    strip.addColorStop(0.2, 'rgba(184,233,75,.9)');
    strip.addColorStop(0.8, 'rgba(184,233,75,.9)');
    strip.addColorStop(1, 'rgba(184,233,75,0)');
    g.fillStyle = strip;
    g.fillRect(0, 194, 1024, 6);

    const project = /^(\d{2}) · (.+)$/.exec(text);
    const brand = text === 'JL CON';
    const reception = text === 'RECEPÇÃO';
    if (project) {
      g.textAlign = 'center';
      g.shadowColor = 'rgba(184,233,75,.55)';
      g.shadowBlur = 18;
      lettering(g, project[1], 128, 146, 200, 128, 800, -3, '#c9f76a');
      g.shadowBlur = 0;
      g.textAlign = 'left';
    } else logo(g, 128, 100, 196);
    g.fillStyle = 'rgba(255,255,255,.12)';
    g.fillRect(250, 40, 2, 120);

    g.shadowColor = 'rgba(210,250,255,.35)';
    g.shadowBlur = 10;
    const title = project?.[2] ?? text;
    if (reception || !sub) {
      lettering(g, title, 290, 132, 690, 100, 800, 6, '#f4fbfb');
    } else {
      lettering(g, title, 288, 112, 700, brand ? 112 : 90, 800, brand ? 10 : project ? 0 : 5, '#f4fbfb');
      g.shadowBlur = 0;
      lettering(g, brand ? sub.toLocaleUpperCase('pt-BR') : sub, 292, 166, 690, brand ? 30 : 36, 600, brand ? 4 : 0.5, '#a9c97a');
    }
    g.shadowBlur = 0;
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

/** Local +Z faces the room. The face is at z=0, with recessed mounting
 * hardware behind it. Keep the illuminated graphics out of the static batch. */
export function makePlate(w: number, h: number, kind: PlateKind, texture?: THREE.Texture) {
  const group = new THREE.Group();
  const small = kind === 'reception';
  const depth = small ? 0.05 : 0.14;
  const rim = small ? 0.025 : kind === 'board' ? 0.074 : 0.052;
  const alloy = { metal: 0.75, rough: 0.3 };
  function panel(extra: number, thickness: number, z: number, color: string) {
    const layer = rounded(w + extra * 2, h + extra * 2, thickness, thickness * 0.45, color, 0, 0, z);
    layer.material = mat(color, alloy);
    group.add(layer);
  }
  panel(rim, depth * 0.53, -depth * 0.43, '#141b20');
  panel(rim * 0.72, depth * 0.2, -depth * 0.17, '#55636a');
  panel(rim * 0.28, depth * 0.1, -depth * 0.075, '#081014');
  for (const x of [-w * 0.4, w * 0.4]) for (const y of [-h * 0.31, h * 0.31]) {
    const r = small ? 0.035 : 0.065;
    const mount = geo('plateMount:' + depth, () => new THREE.CylinderGeometry(r, r, depth * 0.36, 12));
    group.add(mesh(mount, mat('#65787e', alloy), x, y, -depth * 0.82).rotateX(Math.PI / 2));
  }
  const face = new THREE.Mesh(geo(`plate:${w},${h}`, () => new THREE.PlaneGeometry(w, h)),
    new THREE.MeshBasicMaterial({ map: texture ?? null, toneMapped: false, alphaTest: 0.5 }));
  group.add(face);
  return { group, face };
}
