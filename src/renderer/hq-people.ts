import * as THREE from 'three';
import type { AgentLook } from '../core/types.js';
import { batchStatic } from './hq-batch.js';
import { box, canvasTex, cyl, geo, mat, mesh, oval, shade } from './hq-primitives.js';

type Look = Required<AgentLook>;
type Point = [number, number, number];
type Section = [height: number, widthRadius: number, depthRadius: number, z?: number];
const ink = '#182132', ivory = '#fffaf0';
const satin = { rough: 0.58 }, gloss = { rough: 0.44 };

// Closed rings, bottom to top. A broad front and a separate depth and centre at
// each level let the jaw, shoulders, tailoring and shoe last have distinct profiles.
function rings(steps: number, levels: number, point: (row: number, angle: number) => Point) {
  const g = new THREE.BufferGeometry(), vertices: number[] = [], indices: number[] = [];
  for (let row = 0; row < levels; row++) for (let i = 0; i < steps; i++) {
    vertices.push(...point(row, i * 2 * Math.PI / steps));
    if (row === 0) continue;
    const a = (row - 1) * steps + i, b = (row - 1) * steps + (i + 1) % steps;
    indices.push(a, b, a + steps, b, b + steps, a + steps);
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

// A single transparent print shared by every skin tone. The UVs follow the
// front of the face so the upper lids, irises and catchlights stay registered.
let portrait: THREE.MeshStandardMaterial | undefined;
function facialFeatures(skull: THREE.BufferGeometry) {
  portrait ??= new THREE.MeshStandardMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    roughness: 0.5,
    map: canvasTex(512, 512, (ctx) => {
      ctx.translate(256, 0);
      ctx.lineCap = 'round';
      function ellipse(x: number, y: number, rx: number, ry: number, color: string) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.scale(side, 1);
        const blush = ctx.createRadialGradient(125, 331, 2, 125, 331, 55);
        blush.addColorStop(0, 'rgba(230,101,74,.31)');
        blush.addColorStop(1, 'rgba(230,101,74,0)');
        ctx.fillStyle = blush;
        ctx.fillRect(68, 276, 112, 112);
        ctx.fillStyle = '#382529';
        ctx.fill(new Path2D('M42 219 Q78 189 129 215 Q137 224 128 225 Q84 211 51 232 Q38 236 42 219'));
        const eye = new Path2D('M44 274 Q45 242 87 241 Q122 240 131 268 Q127 298 87 300 Q50 299 44 274');
        ctx.fillStyle = '#fffdfa';
        ctx.fill(eye);
        ctx.save();
        ctx.clip(eye);
        ellipse(84, 270, 29, 33, '#24202a');
        ellipse(84, 274, 25, 27, '#855442');
        ellipse(84, 268, 21, 24, '#201c28');
        ellipse(84 - side * 11, 257, 8, 8, '#ffffff');
        ellipse(84 + side * 13, 281, 3, 3, '#ffefd7');
        ctx.restore();
        ctx.strokeStyle = '#2d1d26';
        ctx.lineWidth = 7;
        ctx.stroke(new Path2D('M44 272 Q50 238 90 241 Q120 242 131 265 L137 261'));
        ctx.restore();
      }
      ctx.fillStyle = '#582e33';
      ctx.fill(new Path2D('M-51 392 Q-11 402 16 397 Q37 396 51 384 Q25 429 -26 412 Q-42 407 -51 392'));
      ctx.fillStyle = '#fff9ee';
      ctx.fill(new Path2D('M-36 397 Q12 405 39 393 Q13 411 -20 404Z'));
      ellipse(-3, 425, 17, 3, 'rgba(102,36,30,.18)');
    }),
  });
  const front = geo('portrait', () => {
    const g = skull.clone(), p = g.getAttribute('position'), uv: number[] = [], faces: number[] = [];
    for (let i = 0; i < p.count; i++) uv.push(0.5 + p.getX(i) / 0.33, 0.03 + p.getY(i) / 0.335);
    const index = g.index!;
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
      if (p.getZ(a) + p.getZ(b) + p.getZ(c) > 0.07) faces.push(a, b, c);
    }
    g.setIndex(faces);
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return g;
  });
  return mesh(front, portrait, 0, 0, 0.0006, false);
}

function face(head: THREE.Group, skin: string) {
  const skull = shape(skin, [
    [0, 0, 0, 0.045], [0.004, 0.042, 0.053, 0.049], [0.018, 0.081, 0.09, 0.034],
    [0.047, 0.112, 0.116, 0.019], [0.088, 0.139, 0.138, 0.008], [0.132, 0.153, 0.149, 0.003],
    [0.163, 0.156, 0.15], [0.204, 0.156, 0.156], [0.244, 0.149, 0.151],
    [0.286, 0.129, 0.128], [0.316, 0.086, 0.092], [0.331, 0.041, 0.048], [0.336, 0, 0],
  ], 24, satin);
  head.add(skull, facialFeatures(skull.geometry), shape(skin, [
    [0.094, 0, 0, 0.14], [0.105, 0.016, 0.013, 0.152], [0.115, 0.019, 0.018, 0.155],
    [0.128, 0.014, 0.012, 0.153], [0.165, 0.009, 0.008, 0.146],
  ], 10, satin));
  for (const side of [-1, 1]) {
    const outer = oval(skin, side * 0.151, 0.131, -0.004, 0.026, 0.041, 0.025);
    outer.material = mat(skin, satin);
    const inner = oval(skin, side * 0.163, 0.13, 0.013, 0.012, 0.023, 0.007);
    inner.material = mat(shade(skin, 0.67), satin);
    head.add(outer, inner);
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
  const hat = accessory === 'bone', sheen = shade(color, 1.22), low = shade(color, 0.72);
  if (style === 'moicano') {
    head.add(lock(color, [[0, 0.06, -0.133], [0, 0.218, -0.144], [0, 0.338, -0.05], [0, 0.342, 0.063], [0, 0.24, 0.133]], hat ? 0.02 : 0.048));
    if (!hat) head.add(lock(sheen, [[0.017, 0.346, -0.08], [0.019, 0.391, 0.036], [0.013, 0.405, 0.103]], 0.023));
    return;
  }
  // Turn the hairline back into the head at the temples so it has a finished
  // edge, including when seen in profile or from below the fringe.
  const crown = geo('sweptScalp', () => rings(32, 12, (row, a) => {
    const front = Math.cos(a), side = Math.sin(a);
    const edge = 1.82 - 0.79 * front + 0.11 * side + 0.09 * Math.cos(4 * a);
    const polar = edge * (1 - Math.max(0, row - 1) / 10);
    const r = (row ? 0.176 : 0.136) * Math.sin(polar);
    return [side * r, 0.168 + 0.193 * Math.cos(polar), front * r * (1 + side * side * 0.23) - 0.002];
  }));
  head.add(mesh(crown, mat(color, gloss)));
  if (style === 'cacheado') {
    for (let i = 0; i < 13; i++) {
      const a = 2 * Math.PI * i / 13, x = Math.sin(a), z = Math.cos(a);
      if (hat && z > 0.1) continue;
      const y = (hat ? 0.167 : 0.231) + z * 0.065 + 0.014 * Math.sin(a * 5);
      const chunk = lock(i % 3 ? color : sheen, [
        [0, 0.018, -0.042], [-0.028, 0.043, 0], [0.023, 0.03, 0.017], [0.03, -0.012, 0.019], [-0.01, -0.027, 0.026], [-0.024, 0.006, 0.022],
      ], 0.035);
      chunk.position.set(x * 0.142, y, z * 0.139);
      chunk.rotation.y = a;
      head.add(chunk);
    }
    if (!hat) for (let i = 0; i < 6; i++) {
      head.add(lock(i % 2 ? sheen : color, [[0, 0.31, 0], [-0.03, 0.339, 0.077], [0.022, 0.332, 0.102], [0.042, 0.263, 0.111]], 0.047).rotateY(i * Math.PI / 3));
    }
  } else if (style === 'longo') {
    head.add(shape(low, [[-0.193, 0, 0, -0.134], [-0.173, 0.132, 0.055, -0.139], [-0.116, 0.178, 0.072, -0.12],
      [0.055, 0.173, 0.102, -0.088], [0.199, 0.16, 0.128, -0.05], [0.309, 0.08, 0.071, -0.05]], 18, gloss));
    for (const s of [-1, 1]) {
      head.add(lock(color, [[s * 0.073, 0.29, 0.056], [s * 0.14, 0.191, 0.043], [s * 0.161, 0.06, 0.022], [s * 0.144, -0.081, 0.063], [s * 0.158, -0.171, 0.096]], 0.041),
        lock(sheen, [[s * 0.15, 0.231, -0.008], [s * 0.176, 0.093, -0.006], [s * 0.162, -0.035, 0.04], [s * 0.177, -0.138, 0.069]], 0.018));
    }
  } else if (style === 'coque') {
    const bun = new THREE.Group();
    bun.position.set(0, hat ? 0.147 : 0.313, hat ? -0.201 : -0.13);
    bun.add(shape(color, [[-0.085, 0, 0], [-0.057, 0.081, 0.074], [0.01, 0.097, 0.093], [0.06, 0.073, 0.077], [0.076, 0.026, 0.03], [0.057, 0, 0]], 16, gloss));
    for (let i = 0; i < 6; i++) bun.add(lock(i % 2 ? sheen : low, [[-0.023, -0.056, 0.045], [0, 0.004, 0.089], [0.034, 0.053, 0.06], [0, 0.072, 0.016]], 0.017).rotateY(i * Math.PI / 3));
    for (const part of [...bun.children]) head.attach(part);
  }
  if (style !== 'cacheado' && !hat) {
    head.add(lock(color, [[0.088, 0.299, 0.035], [0.033, 0.312, 0.085], [-0.064, 0.266, 0.121], [-0.143, 0.213, 0.07]], 0.043),
      lock(sheen, [[0.069, 0.318, 0.039], [-0.015, 0.337, 0.083], [-0.113, 0.283, 0.093], [-0.127, 0.226, 0.047]], 0.021),
      lock(color, [[0.054, 0.314, 0.06], [0.129, 0.262, 0.08], [0.154, 0.158, 0.041]], 0.027));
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

// Clothing panels follow the depth of the chest. Rows run from top to bottom.
function panel(color: string, rows: [y: number, centre: number, halfWidth: number, z: number][]) {
  return mesh(geo(`panel:${rows}`, () => {
    const g = new THREE.PlaneGeometry(1, 1, 1, rows.length - 1);
    rows.forEach(([y, x, width, z], i) => {
      g.attributes.position.setXYZ(i * 2, x - width, y, z);
      g.attributes.position.setXYZ(i * 2 + 1, x + width, y, z);
    });
    g.computeVertexNormals();
    return g;
  }), mat(color));
}

function dress(torso: THREE.Group, outfit: Look['outfit'], top: string, color: string) {
  const coat = outfit === 'jaleco', jacket = outfit === 'terno', hood = outfit === 'moletom';
  const trim = shade(top, 0.63);
  const hem = coat ? -0.117 : jacket ? -0.06 : hood ? -0.025 : 0.027;
  const w = coat ? 0.207 : hood ? 0.19 : 0.175;
  const chest = shape(top, [[hem, 0, 0], [hem, w, 0.126], [hem + 0.035, w, 0.127],
    [0.159, 0.171, 0.112], [0.231, 0.179, 0.123], [0.386, 0.202, 0.142],
    [0.471, 0.223, 0.141], [0.514, 0.231, 0.13], [0.548, 0.201, 0.108],
    [0.579, 0.123, 0.088], [0.591, 0.075, 0.071], [0.591, 0, 0]], 24);
  torso.add(chest);
  if (hood) {
    chest.scale.x = 1.06;
    const roll = mesh(geo('hoodRoll', () => new THREE.TorusGeometry(0.123, 0.039, 7, 22)), mat(trim), 0, 0.573, -0.03);
    torso.add(roll.rotateX(1.25),
      shape(top, [[0.282, 0, 0, -0.113], [0.374, 0.134, 0.07, -0.131], [0.551, 0.177, 0.102, -0.103],
        [0.611, 0.134, 0.089, -0.074], [0.606, 0, 0, -0.047]], 16),
      panel(shade(top, 0.78), [[0.249, 0, 0.076, 0.131], [0.138, 0, 0.135, 0.124], [0.064, 0, 0.13, 0.128]]),
      shape(trim, [[-0.028, 0.199, 0.128], [0.012, 0.203, 0.13]], 20));
    for (const s of [-1, 1]) {
      const y = 0.38 + s * 0.024;
      torso.add(cyl(0.006, 0.006, 0.56 - y, ivory, s * 0.048, (y + 0.56) / 2, 0.148).rotateX(-0.09),
        cyl(0.008, 0.008, 0.025, ink, s * 0.048, y, 0.157));
    }
    return;
  }
  if (outfit === 'camiseta') {
    torso.add(shape(trim, [[0.568, 0.102, 0.096], [0.596, 0.085, 0.081], [0.597, 0.061, 0.057]], 18),
      panel(trim, [[0.441, 0.091, 0.041, 0.141], [0.375, 0.091, 0.039, 0.141], [0.349, 0.091, 0, 0.137]]).rotateY(0.17),
      box(0.022, 0.012, 0.009, ivory, 0.127, 0.43, 0.128).rotateY(0.24));
    return;
  }
  if (coat || jacket) {
    const lapel = coat ? '#b3c8d4' : '#485470';
    torso.add(panel(lapel, [[0.58, 0, 0.104, 0.094], [0.51, 0, 0.142, 0.134], [0.482, 0, 0.106, 0.143],
      [0.463, 0, 0.132, 0.146], [0.348, 0, 0.065, 0.144], [0.225, 0, 0.003, 0.13]]),
      panel(coat ? color : ivory, [[0.586, 0, 0.067, 0.093], [0.512, 0, 0.079, 0.14], [0.45, 0, 0.058, 0.151], [0.308, 0, 0.001, 0.144]]));
    if (coat) {
      torso.add(box(0.088, 0.069, 0.01, '#44718b', 0.124, 0.375, 0.133).rotateY(0.39),
        box(0.055, 0.014, 0.011, ivory, 0.124, 0.382, 0.14).rotateY(0.39),
        box(0.026, 0.025, 0.012, ink, 0.12, 0.418, 0.134).rotateY(0.39));
    } else torso.add(panel(color, [[0.56, 0, 0.027, 0.123], [0.524, 0, 0.014, 0.145],
      [0.445, 0, 0.021, 0.157], [0.342, 0, 0.026, 0.152], [0.299, 0, 0.002, 0.15]]));
  } else {
    // The button placket and pocket turn under at their stitched edges.
    torso.add(panel(trim, [[0.588, 0, 0.014, 0.092], [0.516, 0, 0.014, 0.134],
      [0.446, 0, 0.014, 0.146], [0.381, 0, 0.014, 0.146], [0.157, 0, 0.014, 0.118], [0.026, 0, 0.014, 0.132]]),
      panel(shade(top, 0.92), [[0.587, 0, 0.011, 0.093], [0.516, 0, 0.011, 0.135],
        [0.446, 0, 0.011, 0.147], [0.381, 0, 0.011, 0.147], [0.157, 0, 0.011, 0.119], [0.026, 0, 0.011, 0.133]]));
    const pocket = panel(shade(top, 0.85), [[0.433, 0, 0.05, 0], [0.352, 0, 0.049, -0.006], [0.332, 0, 0.002, -0.009]]);
    pocket.position.set(0.103, 0, 0.136);
    torso.add(pocket.rotateY(0.27), box(0.101, 0.012, 0.005, shade(top, 0.7), 0.103, 0.434, 0.137).rotateY(0.27),
      box(0.098, 0.008, 0.005, shade(top, 1.08), 0.103, 0.432, 0.14).rotateY(0.27));
    for (const [y, z] of [[0.53, 0.13], [0.443, 0.15], [0.347, 0.146], [0.243, 0.133], [0.14, 0.123]]) {
      torso.add(cyl(0.009, 0.009, 0.005, trim, 0, y - 0.002, z - 0.002).rotateX(Math.PI / 2),
        cyl(0.007, 0.007, 0.005, ivory, 0, y, z + 0.001).rotateX(Math.PI / 2));
    }
  }
  torso.add(shape('#e7e8e4', [[0.578, 0.091, 0.09], [0.611, 0.077, 0.075], [0.611, 0.061, 0.059]], 20));
  for (const s of [-1, 1]) {
    torso.add(panel(shade(top, 0.58), [[0.582, s * 0.062, 0.04, 0.1], [0.543, s * 0.061, 0.048, 0.132],
      [0.485, s * 0.073, 0.002, 0.142]]),
      panel('#f8f8f2', [[0.61, s * 0.039, 0.031, 0.068], [0.582, s * 0.057, 0.044, 0.103],
        [0.552, s * 0.061, 0.044, 0.13], [0.493, s * 0.073, 0.001, 0.148]]));
  }
}

function joint(x: number, y: number, length: number) {
  const a = new THREE.Group(), b = new THREE.Group();
  a.position.set(x, y, 0);
  b.position.y = -length;
  a.add(b);
  return { a, b };
}

function arm(side: number, look: Look, top: string) {
  const { skin, outfit } = look, tee = outfit === 'camiseta';
  const { a, b } = joint(side * 0.207, 0.496, 0.277);
  const end = tee ? -0.143 : -0.28;
  a.add(shape(top, [[tee ? end : -0.33, 0, 0], [end, 0.068, 0.067], [end + 0.024, 0.069, 0.069],
    [-0.046, 0.073, 0.077], [0, 0.075, 0.08], [0.043, 0.058, 0.067], [0.059, 0.029, 0.04], [0.064, 0, 0]]));
  if (tee) {
    a.add(cyl(0.07, 0.069, 0.017, shade(top, 0.78), 0, end + 0.008, 0, 12),
      shape(skin, [[-0.326, 0, 0], [-0.313, 0.04, 0.041], [-0.278, 0.053, 0.054], [-0.113, 0.06, 0.061]], 12, satin));
  }
  const r = tee ? 0.04 : 0.052;
  b.add(shape(tee ? skin : top, [[-0.231, r, r], [-0.113, r + 0.011, r + 0.012],
    [-0.052, r + 0.018, r + 0.018], [0, r + 0.013, r + 0.012], [0.035, 0.04, 0.04], [0.049, 0, 0]], 12, tee ? satin : undefined));
  if (!tee) {
    b.add(cyl(0.057, 0.055, 0.046, outfit === 'terno' ? ivory : shade(top, 0.73), 0, -0.214, 0, 14),
      box(0.015, 0.014, 0.008, ivory, 0, -0.218, 0.055));
  }
  b.add(shape(skin, [[-0.333, 0, 0, 0.005], [-0.318, 0.036, 0.019, 0.004], [-0.286, 0.046, 0.029],
    [-0.25, 0.043, 0.03], [-0.224, 0.034, 0.03], [-0.205, 0.037, 0.035]], 12, satin));
  const thumb = oval(skin, -side * 0.043, -0.262, 0.014, 0.016, 0.037, 0.018).rotateZ(-side * 0.46);
  thumb.material = mat(skin, satin);
  b.add(thumb);
  return { a, b };
}

function leg(side: number, pants: string) {
  const { a, b } = joint(side * 0.094, -0.008, 0.36);
  a.add(shape(pants, [[-0.421, 0, 0], [-0.408, 0.045, 0.046], [-0.36, 0.074, 0.075], [-0.2, 0.079, 0.081],
    [-0.066, 0.091, 0.095], [0.006, 0.09, 0.094], [0.049, 0.044, 0.054], [0.055, 0, 0]]));
  b.add(shape(pants, [[-0.346, 0.058, 0.06], [-0.317, 0.064, 0.065], [-0.3, 0.061, 0.061],
    [-0.131, 0.073, 0.075], [-0.03, 0.069, 0.074], [0.007, 0.073, 0.076], [0.046, 0, 0]]),
    cyl(0.064, 0.065, 0.024, shade(pants, 0.72), 0, -0.33, 0, 14),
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
  head.position.y = 0.625;
  head.scale.setScalar(1.13); // a touch larger than life: friendlier and readable from the overview camera
  dress(torso, outfit, top, color);
  torso.position.y = 0.08;
  torso.add(head, armL.a, armR.a, shape(skin, [[0.553, 0.083, 0.076], [0.598, 0.066, 0.067],
    [0.658, 0.058, 0.058], [0.686, 0.069, 0.067]], 16, satin));
  hips.add(torso, legL.a, legR.a,
    shape(pants, [[-0.087, 0, 0], [-0.056, 0.15, 0.092], [0, 0.183, 0.127], [0.092, 0.177, 0.122], [0.103, 0, 0]], 18),
    shape(ink, [[0.063, 0.185, 0.128], [0.101, 0.182, 0.126]], 18),
    box(0.059, 0.032, 0.012, '#b9ac90', 0, 0.083, 0.129),
    box(0.039, 0.017, 0.014, ink, 0, 0.083, 0.13));
  for (const node of [hips, torso, head, armL.a, armL.b, armR.a, armR.b, legL.b, legR.b]) batchStatic(node, true);
  return { hips, torso, head, armL, armR, legL, legR };
}
