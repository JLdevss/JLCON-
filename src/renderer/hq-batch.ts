import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const finishes = new Map<string, THREE.MeshStandardMaterial>();
const batches = new WeakSet<THREE.BufferGeometry>();

/** Bake fixed pieces into their parent's coordinate system. Repeated surfaces
 * retain UVs. Leave stateful lights, displays and transparent layers independent. */
export function batchStatic(root: THREE.Group, directOnly = false) {
  const groups = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]>();
  const collect = (part: THREE.Object3D) => {
    if (!(part instanceof THREE.Mesh)) return;
    const m = part.material;
    if (!(m instanceof THREE.MeshStandardMaterial) || m.emissiveMap || m.transparent || m.vertexColors) return;
    const surface = m.map || m.bumpMap || m.normalMap || m.roughnessMap;
    if (surface && !part.geometry.hasAttribute('uv')) return;
    // Merge tints of the same veneer or stone. Emissive strips can only
    // share a draw if they use the very same material (LEDs are independent).
    const finish = [m.roughness, m.metalness, m.side, m.map?.id, m.bumpMap?.id, m.bumpScale,
      m.normalMap?.id, m.roughnessMap?.id, m.emissive.getHex() ? m.id : ''].join('|');
    const key = [finish, part.castShadow, part.receiveShadow].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(part);
  };
  if (directOnly) root.children.forEach(collect);
  else root.traverse(collect);

  root.updateWorldMatrix(true, !directOnly);
  const inverse = root.matrixWorld.clone().invert();
  for (const [key, parts] of groups) {
    if (parts.length < 2) continue;
    const first = parts[0];
    const m = first.material;
    const textured = m.map || m.bumpMap || m.normalMap || m.roughnessMap;
    let finish = finishes.get(key);
    if (!finish) {
      finish = first.material.clone();
      finish.color.set(0xffffff);
      finish.vertexColors = true;
      finishes.set(key, finish);
    }
    const pieces = parts.map((part) => {
      if (directOnly) part.updateMatrix();
      const transform = directOnly ? part.matrix : new THREE.Matrix4().multiplyMatrices(inverse, part.matrixWorld);
      // Copy only the attributes used by this finish. Source geometry stays cached.
      const g = new THREE.BufferGeometry();
      for (const name of ['position', 'normal']) g.setAttribute(name, part.geometry.getAttribute(name).clone());
      const count = g.attributes.position.count;
      g.setIndex(part.geometry.index ?? Array.from({ length: count }, (_, i) => i));
      if (textured) g.setAttribute('uv', part.geometry.getAttribute('uv'));
      const color = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
      const { r, g: green, b } = part.material.color;
      for (let i = 0; i < count; i++) color.setXYZ(i, r, green, b);
      g.setAttribute('color', color);
      return g.applyMatrix4(transform);
    });
    const combined = mergeGeometries(pieces);
    if (!combined) continue;
    const model = new THREE.Mesh(combined, finish);
    model.castShadow = first.castShadow;
    model.receiveShadow = first.receiveShadow;
    batches.add(combined);
    for (const part of parts) part.removeFromParent();
    root.add(model);
  }
}

/** Only the baked buffers belong to the model. Primitive buffers and finishes are shared. */
export function disposeBatches(root: THREE.Object3D) {
  root.traverse((part) => {
    if (part instanceof THREE.Mesh && batches.has(part.geometry)) part.geometry.dispose();
  });
}
