import * as THREE from 'three';
import type { AgentLook } from '../core/types.js';
import { batchStatic } from './hq-batch.js';
import { box, canvasTex, cyl, geo, mat, mesh, shade } from './hq-primitives.js';

type Look = Required<AgentLook>;
type Point = [number, number, number];
type Section = [height: number, widthRadius: number, depthRadius: number, z?: number];
const ink = '#182132', ivory = '#fffaf0';
const satin = { rough: 0.64 }, gloss = { rough: 0.52 };

// Closed rings, bottom to top. A broad front and a separate depth and centre at
// each level let the jaw, shoulders, tailoring and shoe last have distinct profiles.
function rings(steps: number, levels: number, point: (row: number, angle: number) => Point) {
  const g = new THREE.BufferGeometry(), vertices: number[] = [], indices: number[] = [];
  // A collapsed end ring needs just one triangle per segment.
  const same = (u: number, v: number) => vertices[3 * u] === vertices[3 * v]
    && vertices[3 * u + 1] === vertices[3 * v + 1] && vertices[3 * u + 2] === vertices[3 * v + 2];
  for (let row = 0; row < levels; row++) {
    for (let i = 0; i < steps; i++) vertices.push(...point(row, i * 2 * Math.PI / steps));
    if (!row) continue;
    for (let i = 0; i < steps; i++) {
      const a = (row - 1) * steps + i, b = (row - 1) * steps + (i + 1) % steps;
      if (!same(a, b)) indices.push(a, b, a + steps);
      if (!same(a + steps, b + steps)) indices.push(b, b + steps, a + steps);
    }
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function shape(color: string, rows: Section[], steps = 12, finish?: Parameters<typeof mat>[1]) {
  const g = geo(`tailored:${steps}:${rows}`, () => rings(steps, rows.length, (i, a) => {
    const [y, w, d, z = 0] = rows[i], s = Math.sin(a);
    return [w * s, y, z + d * Math.cos(a) * (1 + 0.23 * s * s)];
  }));
  return mesh(g, mat(color, finish));
}

// Shared face print. It follows the cheekbones and eye sockets, leaving the
// actual skin, nose and profile to the lit mesh underneath.
let portrait: THREE.MeshStandardMaterial | undefined;
function facialFeatures(skull: THREE.BufferGeometry) {
  portrait ??= new THREE.MeshStandardMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    roughness: 0.66,
    map: canvasTex(512, 512, (ctx) => {
      ctx.translate(256, 0);
      ctx.lineCap = 'round';
      function ellipse(x: number, y: number, rx: number, ry: number, color: string) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      function wash(x: number, y: number, rx: number, ry: number, rgb: string, opacity: number) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(rx, ry);
        const tint = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        tint.addColorStop(0, `rgba(${rgb},${opacity})`);
        tint.addColorStop(1, `rgba(${rgb},0)`);
        ctx.fillStyle = tint;
        ctx.fillRect(-1, -1, 2, 2);
        ctx.restore();
      }
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.scale(side, 1);
        wash(119, 321, 64, 48, '210,85,64', 0.22);
        wash(83, 250, 77, 44, '84,32,24', 0.28);
        ctx.fillStyle = '#38262a';
        ctx.fill(new Path2D('M42 217 Q44 208 54 206 Q102 193 137 220 Q117 211 96 211 L50 220 Q43 222 42 217'));
        const eye = new Path2D('M41 269 Q77 224 126 260 Q107 295 71 285 Q56 282 41 269');
        ctx.fillStyle = '#fffbef';
        ctx.fill(eye);
        ctx.save();
        ctx.clip(eye);
        ellipse(82, 262, 24, 26, '#251d21');
        ellipse(82, 265, 19, 19, '#935839');
        ellipse(82, 259, 16, 18, '#171824');
        ellipse(82 - side * 8, 253, 7, 7, '#ffffff');
        ellipse(82 + side * 10, 271, 2.5, 2.5, '#ffe6bf');
        ctx.restore();
        ctx.strokeStyle = '#39242a';
        ctx.lineWidth = 6;
        ctx.stroke(new Path2D('M42 268 Q76 224 126 259 L132 255'));
        ctx.strokeStyle = 'rgba(79,34,26,.4)';
        ctx.lineWidth = 3;
        ctx.stroke(new Path2D('M55 279 Q81 296 108 280'));
        ellipse(14, 343, 7, 3, 'rgba(86,32,26,.45)');
        ctx.restore();
      }
      wash(0, 351, 32, 10, '74,28,24', 0.27);
      wash(0, 413, 40, 12, '86,34,24', 0.24);
      ctx.fillStyle = 'rgba(175,69,54,.58)';
      ctx.fill(new Path2D('M-51 388 Q-17 381 0 386 Q15 382 51 380 Q10 427 -51 388'));
      ctx.strokeStyle = '#592832';
      ctx.lineWidth = 5;
      ctx.stroke(new Path2D('M-53 383 Q1 407 53 378'));
      ellipse(3, 399, 14, 2.5, 'rgba(255,207,168,.52)');
    }),
  });
  const front = geo('portrait', () => {
    const g = skull.clone(), p = g.getAttribute('position'), uv: number[] = [], faces: number[] = [];
    for (let i = 0; i < p.count; i++) uv.push(0.5 + p.getX(i) / 0.33, 0.03 + p.getY(i) / 0.335);
    const index = g.index!;
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
      if (p.getZ(a) + p.getZ(b) + p.getZ(c) > 0.23) faces.push(a, b, c);
    }
    g.setIndex(faces);
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return g;
  });
  return mesh(front, portrait, 0, 0, 0.0006, false);
}

function face(head: THREE.Group, skin: string) {
  // Project the chin slightly forward and pull the sockets back under the brow.
  const skull = geo('sculptedHead', () => {
    const rows: Section[] = [
      [0, 0, 0, 0.09], [0.006, 0.044, 0.05, 0.078], [0.025, 0.081, 0.086, 0.054],
      [0.062, 0.113, 0.118, 0.027], [0.105, 0.132, 0.141, 0.005],
      [0.131, 0.147, 0.15], [0.154, 0.148, 0.149], [0.182, 0.15, 0.155],
      [0.212, 0.151, 0.157], [0.25, 0.145, 0.148], [0.293, 0.119, 0.128],
      [0.321, 0.079, 0.084], [0.335, 0, 0],
    ];
    return rings(24, rows.length, (i, a) => {
      const [y, w, d, z = 0] = rows[i], x = w * Math.sin(a), front = Math.cos(a);
      const socket = front > 0 && i === 6 ? 0.006 * Math.sin(4 * a) ** 2 : 0;
      return [x, y, z + d * front * (1 + 0.24 * Math.sin(a) ** 2) - socket];
    });
  });
  head.add(mesh(skull, mat(skin, satin)), facialFeatures(skull), shape(skin, [
    [0.094, 0, 0, 0.141], [0.099, 0.017, 0.014, 0.146], [0.108, 0.019, 0.019, 0.149],
    [0.117, 0.014, 0.017, 0.15], [0.152, 0.01, 0.009, 0.147], [0.174, 0.016, 0.007, 0.14],
  ], 10, satin));
  const pinna = geo('ear', () => new THREE.SphereGeometry(1, 8, 5));
  for (const side of [-1, 1]) {
    const ear = mesh(pinna, mat(skin, satin), side * 0.146, 0.128, -0.006);
    ear.scale.set(0.025, 0.041, 0.023);
    const inner = mesh(pinna, mat(shade(skin, 0.62), satin), side * 0.157, 0.129, 0.009);
    inner.scale.set(0.012, 0.024, 0.007);
    head.add(ear.rotateZ(-side * 0.15), inner);
  }
}

// Tapered swept locks. Cross sections travel along the centreline, with the
// tip closing to a point instead of a sphere. Shared by all agents of a style.
function lock(color: string, path: Point[], width: number, taper = true) {
  const g = geo(`strand:${path}:${width}:${taper}`, () => {
    const curve = new THREE.CatmullRomCurve3(path.map(p => new THREE.Vector3(...p)));
    const sections = path.length * 2;
    const tube = new THREE.TubeGeometry(curve, sections, width, 7);
    const p = tube.attributes.position;
    for (let i = 0; i <= sections; i++) {
      const t = i / sections, centre = curve.getPointAt(t);
      const radius = taper ? Math.sin(Math.PI * Math.pow(t, 1.5)) ** 0.53 : 1;
      for (let k = i * 8; k < (i + 1) * 8; k++) {
        const v = new THREE.Vector3().fromBufferAttribute(p, k).lerp(centre, 1 - radius);
        p.setXYZ(k, v.x, v.y, v.z);
      }
    }
    tube.computeVertexNormals();
    return tube;
  });
  return mesh(g, mat(color, gloss));
}

function hair(head: THREE.Group, { hair: color, hairStyle: style, accessory }: Look) {
  if (style === 'careca') return;
  const hat = accessory === 'bone', sheen = shade(color, 1.23), low = shade(color, 0.68);
  const curly = style === 'cacheado', long = style === 'longo', bun = style === 'coque';
  if (style === 'moicano') {
    const crest = geo('sweptCrest:' + hat, () => rings(12, 16, (i, a) => {
      const t = i / 15, u = t * 3.66 - 2.6;
      const wave = Math.sin(Math.PI * t);
      const height = hat ? 0.015 : (0.043 + 0.079 * t + 0.011 * Math.cos(i * 2.6)) * wave;
      const r = 0.15 + (0.52 + 0.5 * Math.cos(a)) * height;
      return [-Math.sin(a) * wave * 0.05, 0.166 + r * Math.cos(u), r * Math.sin(u)];
    }));
    head.add(mesh(crest, mat(color, gloss)));
    if (!hat) for (const s of [-1, 1]) {
      head.add(lock(sheen, [[0, 0.25, 0.126], [s * 0.025, 0.338, 0.098],
        [s * 0.019, 0.39, 0.026], [0, 0.386, -0.088]], 0.021));
    }
    return;
  }

  // Shape the hairline, the swept part and the fluting of the crown together.
  // The cap has its own lower profile so the hair won't pierce the fabric.
  const rise = hat ? 0.181 : curly ? 0.234 : bun ? 0.19 : 0.219;
  const radius = hat ? 0.163 : bun ? 0.18 : 0.171;
  const crown = geo(`crown:${style}:${hat}`, () => rings(curly ? 36 : 28, 12, (row, a) => {
    const front = Math.cos(a), side = Math.sin(a);
    const edge = 1.8 - 0.73 * front + 0.065 * side + 0.07 * Math.cos(4 * a);
    const t = Math.max(0, row - 1) / 10, polar = edge * (1 - t);
    const sweep = a + (bun ? 0 : t * 1.75);
    const ripple = curly ? 0.012 * Math.sin(11 * a + row) * Math.cos(row * 1.54)
      : 0.004 * Math.cos(12 * sweep) + 0.002 * Math.sin(19 * sweep);
    const volume = hat ? 0 : curly ? 0.033 : bun ? 0.003 : 0.015 * (1 - side);
    const swell = (volume + ripple) * Math.sin(polar);
    const r = (row ? radius + swell : 0.128) * Math.sin(polar);
    const y = 0.165 + (polar > Math.PI / 2 ? 0.16 : rise) * Math.cos(polar) + swell * 0.48;
    return [side * r - (hat || bun ? 0 : t * 0.025), y, front * r * (1 + side * side * 0.2) - 0.004];
  }));
  head.add(mesh(crown, mat(color, gloss)));
  if (curly) {
    // Reuse a single fluted curl around the hairline. The crown supplies the bulk.
    const curl = geo('curl', () => rings(8, 7, (i, a) => {
      const t = i * Math.PI / 6, r = Math.sin(t) * (0.049 + 0.006 * Math.cos(4 * a + t * 2.5));
      return [Math.sin(a) * r, -0.056 * Math.cos(t), Math.cos(a) * r];
    }));
    for (let i = 0; i < 15; i++) {
      const a = i * 2 * Math.PI / 15, z = Math.cos(a);
      if (hat && z > 0.12) continue;
      const y = (hat ? 0.138 : 0.206) + z * 0.063 + Math.sin(5 * a) * 0.015;
      head.add(mesh(curl, mat(i % 3 ? color : sheen, gloss), Math.sin(a) * 0.162, y, z * 0.16)
        .rotateY(a).rotateZ(Math.sin(7 * a)));
    }
  } else if (long) {
    const fall = geo('layeredHair', () => rings(32, 10, (i, a) => {
      const t = i / 9, wave = Math.cos(9 * a + t * 2.7);
      const r = i === 0 || i === 9 ? 0 : 0.161 + 0.023 * Math.sin(t * Math.PI) + wave * 0.007;
      return [Math.sin(a) * r, -0.254 + 0.558 * t + (1 - t) * (0.022 * wave + 0.037 * Math.sin(a) ** 2),
        -0.166 + 0.136 * t + Math.cos(a) * r * 0.56];
    }));
    head.add(mesh(fall, mat(low, gloss)));
    for (const s of [-1, 1]) {
      head.add(lock(color, [[s * 0.073, 0.29, 0.056], [s * 0.14, 0.191, 0.043],
        [s * 0.158, 0.06, 0.026], [s * 0.147, -0.086, 0.095], [s * 0.17, -0.242, 0.124]], 0.043),
        lock(sheen, [[s * 0.133, 0.235, 0.029], [s * 0.171, 0.109, 0.049],
          [s * 0.157, -0.033, 0.104], [s * 0.172, -0.172, 0.124]], 0.016));
    }
  } else if (bun) {
    const coil = geo('hairKnot', () => rings(24, 10, (i, a) => {
      const t = i / 9, r = 0.1 * Math.sin(Math.PI * t) ** 0.66 * (1 + 0.085 * Math.cos(7 * a + t * 4));
      return [r * Math.sin(a), 0.17 * t - 0.085, r * Math.cos(a)];
    }));
    head.add(mesh(coil, mat(color, gloss), 0, hat ? 0.145 : 0.327, hat ? -0.197 : -0.119));
    if (!hat) head.add(lock(sheen, [[-0.124, 0.248, 0.07], [-0.16, 0.22, 0.082],
      [-0.161, 0.127, 0.047], [-0.142, 0.092, 0.056]], 0.012));
  }
  if (!curly && !hat && !bun) {
    head.add(lock(color, [[0.087, 0.282, 0.07], [0.043, 0.31, 0.109],
      [-0.063, 0.284, 0.145], [-0.145, 0.208, 0.067]], 0.038),
      lock(sheen, [[0.067, 0.311, 0.065], [-0.02, 0.343, 0.103],
        [-0.115, 0.294, 0.104], [-0.162, 0.215, 0.047]], 0.024),
      lock(color, [[0.046, 0.31, 0.06], [0.129, 0.26, 0.086], [0.152, 0.159, 0.035]], 0.027));
  }
}

function accessories(head: THREE.Group, look: Look, color: string) {
  const dark = '#192231';
  if (look.accessory === 'oculos') {
    // Soft rectangular frames, inset at the bridge and swept back at the temples.
    const rim = geo('spectacles', () => {
      const curve = new THREE.CatmullRomCurve3([
        [-0.035, 0.034], [0.04, 0.034], [0.048, 0.021], [0.041, -0.025],
        [0.024, -0.035], [-0.024, -0.035], [-0.042, -0.023], [-0.047, 0.023],
      ].map(([x, y]) => new THREE.Vector3(x, y, 0)), true);
      return new THREE.TubeGeometry(curve, 24, 0.0054, 6, true);
    });
    for (const s of [-1, 1]) {
      head.add(mesh(rim, mat(dark, gloss), s * 0.063, 0.165, 0.157).rotateY(s * 0.257),
        lock(dark, [[s * 0.106, 0.18, 0.147], [s * 0.128, 0.18, 0.126], [s * 0.159, 0.167, 0.018], [s * 0.154, 0.151, -0.022]], 0.0054, false),
        box(0.013, 0.006, 0.009, '#ddb780', s * 0.111, 0.179, 0.148));
    }
    head.add(lock(dark, [[-0.017, 0.166, 0.168], [0, 0.174, 0.173], [0.017, 0.166, 0.168]], 0.005, false));
  } else if (look.accessory === 'fone') {
    const band = mesh(geo('headset', () => new THREE.TorusGeometry(0.192, 0.014, 6, 24, Math.PI)), mat(dark), 0, 0.15, -0.02);
    band.scale.set(1, ['cacheado', 'moicano'].includes(look.hairStyle) ? 1.38 : 1.18, 1.8);
    head.add(band);
    for (const s of [-1, 1]) {
      for (const [x, radius, thickness, finish] of [[0.175, 0.071, 0.046, ink], [0.202, 0.063, 0.021, color],
        [0.216, 0.052, 0.012, dark], [0.224, 0.017, 0.005, color]] as const) {
        head.add(cyl(radius, radius, thickness, finish, s * x, 0.139, 0, 16).rotateZ(Math.PI / 2));
      }
    }
  } else if (look.accessory === 'bone') {
    head.add(shape(color, [[0.214, 0.167, 0.167], [0.216, 0.183, 0.183], [0.256, 0.181, 0.179],
      [0.317, 0.148, 0.149], [0.354, 0.087, 0.094], [0.368, 0, 0]], 22),
      cyl(0.017, 0.018, 0.01, shade(color, 0.6), 0, 0.368),
      shape(shade(color, 0.69), [[0.205, 0.153, 0.115, 0.154], [0.211, 0.158, 0.122, 0.154],
        [0.222, 0.153, 0.12, 0.154], [0.223, 0, 0, 0.154]], 20).rotateX(0.043),
      box(0.049, 0.047, 0.009, ivory, 0, 0.274, 0.173).rotateX(-0.47).rotateZ(Math.PI / 4));
  }
}

// Curved strips for lapels, pockets and collars. Each row follows the front
// of the garment, including the drop in depth towards the side seams.
type Seam = [y: number, centre: number, halfWidth: number, front: number];
function panel(color: string, rows: Seam[]) {
  return mesh(geo(`panel:${rows}`, () => {
    const g = new THREE.PlaneGeometry(1, 1, 4, rows.length - 1);
    rows.forEach(([y, centre, width, front], i) => {
      for (let j = 0; j <= 4; j++) {
        const x = centre + (j * 0.5 - 1) * width;
        g.attributes.position.setXYZ(i * 5 + j, x, y, front - 1.15 * x * x);
      }
    });
    g.computeVertexNormals();
    return g;
  }), mat(color));
}

function dress(torso: THREE.Group, outfit: Look['outfit'], top: string, color: string) {
  const coat = outfit === 'jaleco', jacket = outfit === 'terno', hood = outfit === 'moletom';
  const formal = coat || jacket, trim = shade(top, 0.68);
  const hem = coat ? -0.112 : jacket ? -0.061 : hood ? -0.015 : 0.019;
  const w = formal ? 0.203 : hood ? 0.199 : 0.172;
  const chest = geo('tailoring:' + outfit, () => {
    const d = formal || hood ? 0.144 : 0.119;
    const waist = hood ? 0.184 : formal ? 0.173 : 0.158;
    const rows: Section[] = [
      [hem, 0, 0], [hem, w, d], [hem + 0.024, w + 0.002, d],
      [0.071, waist + 0.016, d + 0.007], [0.091, waist + 0.01, d - 0.002],
      [0.108, waist + 0.012, d + 0.002], [0.135, waist, 0.117], [0.153, waist + 0.005, 0.12],
      [0.192, waist, 0.112], [0.242, waist + 0.009, 0.118], [0.324, 0.195, 0.134],
      [0.401, 0.214, 0.144], [0.459, 0.228, 0.136], [0.494, 0.234, 0.119],
      [0.519, 0.208, 0.105], [0.548, 0.129, 0.083], [0.563, 0.079, 0.069], [0.563, 0, 0],
    ];
    return rings(24, rows.length, (i, a) => {
      const [y, width, depth] = rows[i], s = Math.sin(a), f = Math.cos(a);
      const fold = i >= 3 && i <= 7 ? Math.sin(2 * a + i * 0.33) * (formal ? 0.006 : 0.017) : 0;
      const opening = formal && y < 0.14 ? 0.048 * Math.max(0, f) ** 48 * (0.14 - y) / (0.14 - hem) : 0;
      return [width * s, y + fold + opening, depth * f * (1 + 0.23 * s * s)];
    });
  });
  torso.add(mesh(chest, mat(top)));
  if (hood) {
    const roll = mesh(geo('hoodRoll', () => new THREE.TorusGeometry(0.115, 0.036, 7, 22)), mat(trim), 0, 0.544, -0.025);
    torso.add(roll.rotateX(1.24),
      shape(top, [[0.275, 0, 0, -0.113], [0.374, 0.134, 0.07, -0.131], [0.525, 0.177, 0.102, -0.103],
        [0.588, 0.134, 0.089, -0.074], [0.574, 0, 0, -0.047]], 16),
      panel(shade(top, 0.83), [[0.246, 0, 0.077, 0.125], [0.151, 0, 0.14, 0.138], [0.121, 0, 0.14, 0.156],
        [0.095, 0, 0.14, 0.155], [0.052, 0, 0.128, 0.156]]),
      shape(trim, [[hem - 0.003, 0.204, 0.15], [0.024, 0.206, 0.151]], 20));
    for (const s of [-1, 1]) {
      const y = 0.341 + s * 0.023;
      torso.add(lock(ivory, [[s * 0.05, 0.532, 0.104], [s * 0.047, 0.449, 0.145],
        [s * 0.053, y, 0.15]], 0.005, false), cyl(0.006, 0.006, 0.024, ink, s * 0.053, y, 0.15));
    }
    return;
  }
  if (outfit === 'camiseta') {
    torso.add(shape(trim, [[0.535, 0.106, 0.099], [0.558, 0.091, 0.084], [0.561, 0.064, 0.062]], 18),
      panel(shade(top, 0.84), [[0.422, 0.096, 0.043, 0.148], [0.354, 0.096, 0.041, 0.144],
        [0.334, 0.096, 0, 0.142]]),
      box(0.025, 0.012, 0.007, ivory, 0.121, 0.411, 0.135).rotateY(0.3));
    return;
  }

  if (formal) {
    const lapel = coat ? '#c4d5de' : '#38465d';
    torso.add(panel(coat ? color : ivory, [[0.564, 0, 0.073, 0.08], [0.503, 0, 0.079, 0.126],
      [0.443, 0, 0.06, 0.149], [0.386, 0, 0.04, 0.151], [0.28, 0, 0.002, 0.135]]));
    for (const s of [-1, 1]) {
      torso.add(panel(lapel, [[0.557, s * 0.084, 0.023, 0.091], [0.5, s * 0.113, 0.047, 0.132],
        [0.473, s * 0.092, 0.032, 0.141], [0.459, s * 0.108, 0.051, 0.15],
        [0.393, s * 0.084, 0.044, 0.156], [0.29, s * 0.037, 0.035, 0.14],
        [0.195, 0, 0, 0.121]]),
        box(0.094, 0.014, 0.008, lapel, s * 0.113, 0.1, 0.133).rotateY(s * 0.48));
    }
    for (const [y, z] of [[0.206, 0.12], [0.104, 0.151]]) {
      torso.add(cyl(0.01, 0.01, 0.006, trim, 0, y, z).rotateX(Math.PI / 2));
    }
    if (coat) {
      torso.add(box(0.079, 0.054, 0.01, '#44718b', 0.129, 0.35, 0.125).rotateY(0.39),
        box(0.05, 0.01, 0.011, ivory, 0.131, 0.354, 0.132).rotateY(0.39),
        box(0.022, 0.021, 0.012, ink, 0.128, 0.382, 0.128).rotateY(0.39));
    } else {
      torso.add(panel(color, [[0.533, 0, 0.028, 0.115], [0.494, 0, 0.013, 0.137],
        [0.451, 0, 0.018, 0.156], [0.378, 0, 0.024, 0.157], [0.319, 0, 0.018, 0.147],
        [0.276, 0, 0, 0.14]]), box(0.068, 0.012, 0.009, ivory, 0.145, 0.372, 0.119).rotateY(0.48));
    }
  } else {
    torso.add(panel(shade(top, 0.83), [[0.558, 0, 0.013, 0.084], [0.498, 0, 0.013, 0.125],
      [0.445, 0, 0.013, 0.145], [0.387, 0, 0.013, 0.149], [0.24, 0, 0.013, 0.124],
      [0.153, 0, 0.013, 0.124], [0.071, 0, 0.013, 0.13], [0.02, 0, 0.013, 0.123]]),
      panel(shade(top, 0.88), [[0.419, 0.106, 0.046, 0.149], [0.346, 0.106, 0.045, 0.144],
        [0.325, 0.106, 0.004, 0.141]]), box(0.096, 0.011, 0.006, trim, 0.105, 0.417, 0.14).rotateY(0.29));
    for (const [y, z] of [[0.498, 0.13], [0.415, 0.152], [0.33, 0.146], [0.248, 0.129], [0.165, 0.128], [0.078, 0.133]]) {
      torso.add(cyl(0.007, 0.007, 0.005, ivory, 0, y, z).rotateX(Math.PI / 2));
    }
  }
  const collar = formal ? ivory : shade(top, 1.16);
  torso.add(shape(collar, [[0.548, 0.087, 0.078], [0.584, 0.07, 0.068], [0.584, 0.06, 0.058]], 20));
  for (const s of [-1, 1]) {
    torso.add(panel(collar, [[0.579, s * 0.044, 0.027, 0.067], [0.552, s * 0.054, 0.042, 0.098],
      [0.522, s * 0.057, 0.034, 0.126], [0.471, s * 0.068, 0.001, 0.149]]));
  }
}

function joint(x: number, y: number, length: number) {
  const a = new THREE.Group(), b = new THREE.Group();
  a.position.set(x, y, 0);
  b.position.y = -length;
  a.add(b);
  return { a, b };
}

function hand(parent: THREE.Group, side: number, skin: string) {
  // The wrist, palm and knuckles are one tapered surface. +Z is the back
  // of the hand, so the fingertips curl down onto the keys in the typing pose.
  parent.add(shape(skin, [[-0.34, 0, 0], [-0.325, 0.039, 0.018], [-0.305, 0.044, 0.023],
    [-0.282, 0.04, 0.026], [-0.253, 0.031, 0.026], [-0.222, 0.036, 0.033]], 10, satin));
  const finger = geo('bentFinger', () => rings(7, 5, (i, angle) => {
    const [y, z, r] = [[-0.071, -0.023, 0], [-0.065, -0.021, 0.008], [-0.042, -0.008, 0.01],
      [-0.016, 0, 0.011], [0, 0, 0.011]][i];
    return [Math.sin(angle) * r, y, z + Math.cos(angle) * r];
  }));
  for (let i = 0; i < 4; i++) {
    const digit = mesh(finger, mat(skin, satin), side * (i - 1.5) * 0.02, -0.314, 0.002);
    digit.scale.setScalar([0.96, 1.04, 0.97, 0.79][i]);
    parent.add(digit.rotateZ(side * (i - 1.5) * 0.041));
  }
  const thumb = shape(skin, [[-0.065, 0, 0, -0.02], [-0.058, 0.011, 0.011, -0.017],
    [-0.028, 0.015, 0.017, -0.006], [0, 0.019, 0.017], [0.02, 0, 0]], 8, satin);
  thumb.position.set(-side * 0.028, -0.278, -0.003);
  parent.add(thumb.rotateZ(-side * 0.44));
}

function arm(side: number, look: Look, top: string) {
  const { skin, outfit } = look, tee = outfit === 'camiseta', hoodie = outfit === 'moletom';
  const { a, b } = joint(side * 0.218, 0.48, 0.277);
  const end = tee ? -0.145 : -0.276;
  const sleeve = shape(top, [[end - (tee ? 0 : 0.048), 0, 0], [end, 0.059, 0.061],
    [end + 0.018, 0.066, 0.069], [end + 0.032, 0.062, 0.065], [-0.084, 0.068, 0.076],
    [-0.031, 0.072, 0.08], [0.01, 0.067, 0.074], [0.036, 0.053, 0.059], [0.048, 0.031, 0.038], [0.052, 0, 0]]);
  if (hoodie) sleeve.scale.set(1.09, 1, 1.1);
  a.add(sleeve);
  if (tee) {
    a.add(shape(shade(top, 0.79), [[end, 0.062, 0.064], [end + 0.014, 0.066, 0.069]]),
      shape(skin, [[-0.335, 0, 0], [-0.321, 0.039, 0.043], [-0.286, 0.047, 0.051],
        [-0.21, 0.056, 0.057, 0.004], [-0.132, 0.054, 0.056]], 12, satin));
    b.add(shape(skin, [[-0.25, 0.032, 0.029], [-0.198, 0.035, 0.034], [-0.113, 0.047, 0.048],
      [-0.069, 0.052, 0.055], [0, 0.048, 0.052], [0.026, 0.037, 0.04], [0.041, 0, 0]], 12, satin));
  } else {
    const forearm = shape(top, [[-0.217, 0.046, 0.046], [-0.193, 0.056, 0.055],
      [-0.124, 0.059, 0.061], [-0.083, 0.066, 0.067, 0.003], [-0.063, 0.061, 0.06],
      [-0.043, 0.069, 0.068, -0.003], [0, 0.06, 0.061], [0.027, 0.049, 0.052], [0.054, 0, 0]]);
    if (hoodie) forearm.scale.set(1.1, 1, 1.1);
    const cuff = outfit === 'terno' ? ivory : shade(top, hoodie ? 0.64 : 0.84);
    b.add(forearm, shape(cuff, [[-0.251, 0.034, 0.031], [-0.249, 0.047, 0.044],
      [-0.21, 0.052, 0.052], [-0.202, 0.048, 0.05]], 12));
    if (!hoodie) b.add(box(0.011, 0.011, 0.006, outfit === 'terno' ? ink : ivory, 0, -0.228, 0.049));
  }
  hand(b, side, skin);
  return { a, b };
}

function leg(side: number, pants: string) {
  const { a, b } = joint(side * 0.094, -0.008, 0.36);
  a.add(shape(pants, [[-0.422, 0, 0], [-0.407, 0.049, 0.054], [-0.37, 0.07, 0.076],
    [-0.311, 0.068, 0.074], [-0.203, 0.079, 0.088, 0.003], [-0.098, 0.09, 0.107],
    [-0.035, 0.095, 0.111], [0.018, 0.09, 0.107], [0.059, 0, 0]], 12));
  b.add(shape(pants, [[-0.349, 0.057, 0.058], [-0.32, 0.063, 0.065], [-0.302, 0.059, 0.06],
    [-0.278, 0.062, 0.064], [-0.141, 0.071, 0.078, -0.008], [-0.078, 0.068, 0.072, -0.004],
    [-0.051, 0.072, 0.076], [-0.037, 0.068, 0.071], [-0.008, 0.069, 0.075], [0.018, 0.065, 0.07], [0.056, 0, 0]]),
    cyl(0.062, 0.062, 0.014, shade(pants, 0.75), 0, -0.34, 0, 14),
    shape('#d1d9db', [[-0.442, 0, 0, 0.054], [-0.442, 0.069, 0.131, 0.054], [-0.421, 0.072, 0.134, 0.054], [-0.417, 0.069, 0.13, 0.054]], 16),
    shape('#242f40', [[-0.421, 0.071, 0.132, 0.054], [-0.391, 0.07, 0.127, 0.05], [-0.373, 0.065, 0.114, 0.038],
      [-0.351, 0.063, 0.082, 0.008], [-0.331, 0.062, 0.067], [-0.329, 0, 0]], 16),
    box(0.074, 0.008, 0.012, '#96a4ac', 0, -0.359, 0.101).rotateX(0.38),
    box(0.069, 0.008, 0.012, '#96a4ac', 0, -0.37, 0.122).rotateX(0.38));
  return { a, b };
}

/** All origins are local to their animated parent. The hip-to-sole drop is
 * 0.81 and the elbow and knee pivots stay inside the overlapping cuffs. */
export function makeHuman(look: Look, color: string) {
  const { pants, outfit, skin } = look;
  const top = outfit === 'jaleco' ? '#edf1f4' : outfit === 'terno' ? '#273449' : color;
  const hips = new THREE.Group(), torso = new THREE.Group(), head = new THREE.Group();
  const armL = arm(-1, look, top), armR = arm(1, look, top);
  const legL = leg(-1, pants), legR = leg(1, pants);
  face(head, skin);
  hair(head, look);
  accessories(head, look, color);
  head.position.y = 0.647;
  head.scale.set(0.87, 0.95, 0.91);
  dress(torso, outfit, top, color);
  torso.position.y = 0.08;
  torso.add(head, armL.a, armR.a, shape(skin, [[0.498, 0.093, 0.075, -0.01], [0.556, 0.071, 0.064, -0.007],
    [0.597, 0.057, 0.056], [0.646, 0.054, 0.053, 0.003], [0.705, 0.066, 0.068, 0.012]], 16, satin));
  hips.add(torso, legL.a, legR.a,
    shape(pants, [[-0.065, 0, 0], [-0.042, 0.124, 0.069], [-0.005, 0.175, 0.099],
      [0.079, 0.174, 0.118], [0.104, 0, 0]], 18));
  if (outfit === 'camisa' || outfit === 'camiseta') {
    hips.add(shape(ink, [[0.069, 0.181, 0.125], [0.103, 0.178, 0.124]], 18),
      box(0.052, 0.03, 0.01, '#b9ac90', 0, 0.086, 0.126),
      box(0.036, 0.015, 0.011, ink, 0, 0.086, 0.127));
  }
  for (const node of [hips, torso, head, armL.a, armL.b, armR.a, armR.b, legL.b, legR.b]) batchStatic(node, true);
  return { hips, torso, head, armL, armR, legL, legR };
}
