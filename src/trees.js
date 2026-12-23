import * as THREE from 'three';

// Three trees: a spreading oak, a silver birch, and a layered pine. Crowns are a
// dark core wearing a coat of loose leaf triangles, each lit as though it were
// part of the round mass behind it — soft light, ragged outline, and no
// transparent cards, which a headset would pay for in overdraw.

function builder() {
  const positions = [], normals = [], colours = [], bends = [];
  const up = new THREE.Vector3(0, 1, 0);
  function push(p, n, colour, bend) {
    positions.push(p.x, p.y, p.z); normals.push(n.x, n.y, n.z);
    colours.push(...colour); bends.push(bend);
  }
  const lean = (y, leafy) => Math.min(1, Math.max(0, y / 4)) * (leafy ? 1 : 0.35);

  function add(geo, colourAt, leafy) {
    const flat = geo.index ? geo.toNonIndexed() : geo;
    const p = flat.attributes.position, n = flat.attributes.normal;
    const v = new THREE.Vector3(), m = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i); m.fromBufferAttribute(n, i);
      push(v, m, colourAt(v, m), lean(v.y, leafy));
    }
    geo.dispose(); flat.dispose();
  }
  function branch(a, b, r, bark, sides = 5) {
    const from = new THREE.Vector3(...a), to = new THREE.Vector3(...b), d = to.clone().sub(from);
    const geo = new THREE.CylinderGeometry(r * 0.42, r, d.length(), sides, 1, true);
    geo.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(
      new THREE.Quaternion().setFromUnitVectors(up, d.clone().normalize())));
    geo.translate(...from.add(to).multiplyScalar(0.5).toArray());
    add(geo, bark, false);
  }
  // seeded, so a wood looks the same every time you come back to it
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

  // `inside` is how deep in the tree a point is, 0 at the skin: it is what makes
  // the underside and the middle of a crown dark.
  function crown(c, s, leaf, leaves, size, core = [7, 5]) {
    const geo = new THREE.SphereGeometry(1, core[0], core[1]);
    const p = geo.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      v.multiplyScalar(leaves ? 0.86 : 1 + 0.10 * Math.sin(v.x * 5 + v.y * 4 + v.z * 6));
      p.setXYZ(i, v.x * s[0] + c[0], v.y * s[1] + c[1], v.z * s[2] + c[2]);
    }
    geo.computeVertexNormals();
    const shade = leaves ? 0.52 : 0.85;
    add(geo, (q) => {
      const h = (q.y - c[1]) / s[1];
      return leaf.map((k) => k * (shade + 0.28 * h));
    }, true);
    const centre = new THREE.Vector3(...c), n = new THREE.Vector3();
    const t1 = new THREE.Vector3(), t2 = new THREE.Vector3(), q = new THREE.Vector3();
    for (let i = 0; i < leaves; i++) {
      // evenly round the ball, with the bottom left bare
      const y = 1 - (i + 0.5) / leaves * 1.72, r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = i * 2.39996 + rnd() * 0.7;
      n.set(Math.cos(a) * r, y, Math.sin(a) * r);
      t1.set(-Math.sin(a), rnd() - 0.5, Math.cos(a)).normalize();
      t2.crossVectors(n, t1).normalize().addScaledVector(n, 0.35 + rnd() * 0.5);
      const spin = rnd() * 6.28, big = size * (0.75 + rnd() * 0.6), out = 0.88 + rnd() * 0.20;
      const tone = 0.78 + rnd() * 0.34 + y * 0.20;
      for (let k = 0; k < 3; k++) {
        const b = spin + k * 2.094;
        q.set(n.x * s[0], n.y * s[1], n.z * s[2]).multiplyScalar(out).add(centre)
          .addScaledVector(t1, Math.cos(b) * big).addScaledVector(t2, Math.sin(b) * big);
        push(q, n, leaf.map((x) => x * tone), lean(q.y, true));
      }
    }
  }
  function skirt(y, r, h, sides, leaf, ragged) {
    // One layer of a pine: a cone whose hem hangs in points.
    const tip = new THREE.Vector3(0, y + h, 0), at = (i) => {
      const a = i / sides * Math.PI * 2 + y * 2.1, k = i % 2 ? 1 : ragged;
      return new THREE.Vector3(Math.cos(a) * r * k, y - (i % 2 ? h * 0.16 : 0), Math.sin(a) * r * k);
    };
    // light on the points, dark in the notches between them
    const points = (i) => (i % 2 ? 1.45 : 0.62) * (0.82 + 0.36 * ((i % sides) * 0.618 % 1));
    const n = new THREE.Vector3();
    for (let i = 0; i < sides; i++) {
      const a = at(i), b = at((i + 1) % sides);
      for (const v of [tip, b, a]) {
        n.set(v.x, r * 0.75, v.z);
        if (v === tip) n.set(a.x + b.x, r * 1.5, a.z + b.z);
        push(v, n.normalize(), leaf.map((x) => x * (v === tip ? 0.30 : points(v === a ? i : i + 1))), lean(v.y, true));
      }
    }
  }
  function done() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('aNrm', new THREE.Float32BufferAttribute(normals, 3));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(colours, 3));
    g.setAttribute('aBend', new THREE.Float32BufferAttribute(bends, 1));
    g.computeBoundingBox();
    return g;
  }
  return { branch, crown, skirt, done };
}

const OAK = [0.060, 0.115, 0.022], OAK_TOP = [0.085, 0.150, 0.028];
const BIRCH = [0.125, 0.190, 0.040], PINE = [0.022, 0.058, 0.030];
const oakBark = (v) => [0.070, 0.048, 0.030].map((c) => c * (0.6 + Math.min(1, v.y) * 0.4));
const birchBark = (v) => {
  const k = Math.sin(v.y * 31 + Math.sin(v.x * 13) * 2) > 0.72 ? 0.25 : 1;
  return [0.52, 0.50, 0.43].map((c) => c * k);
};
const pineBark = () => [0.075, 0.045, 0.028];

export function treeGeometry(type) {
  const t = builder();
  if (type === 0) {
    t.branch([0, -0.25, 0], [0.08, 2.7, 0], 0.20, oakBark, 7);
    for (let i = 0; i < 5; i++) {
      const a = i * 2.399, x = Math.cos(a) * 0.86, z = Math.sin(a) * 0.86, y = 2.0 + (i % 3) * 0.30;
      t.branch([0, 1.1, 0], [x, y, z], 0.085, oakBark, 4);
      t.crown([x, y + 0.36, z], [0.86, 0.68, 0.80], OAK, 64, 0.21);
    }
    t.crown([0.03, 3.0, 0.05], [0.98, 0.78, 0.92], OAK_TOP, 80, 0.21);
  } else if (type === 1) {
    t.branch([0, -0.25, 0], [0.10, 3.6, 0], 0.095, birchBark, 6);
    t.branch([0, 1.0, 0], [-0.43, 3.1, 0.18], 0.055, birchBark);
    for (let i = 0; i < 5; i++) {
      const a = i * 2.399, x = Math.cos(a) * 0.40, z = Math.sin(a) * 0.38, y = 2.1 + i * 0.34;
      t.branch([0, y - 0.65, 0], [x, y, z], 0.03, birchBark, 3);
      t.crown([x, y, z], [0.50, 0.66, 0.46], BIRCH, 58, 0.135, [6, 4]);
    }
    t.crown([0.09, 3.9, 0], [0.42, 0.62, 0.40], BIRCH, 52, 0.13, [6, 4]);
  } else {
    t.branch([0, -0.25, 0], [0, 3.9, 0], 0.13, pineBark, 6);
    for (let i = 0; i < 11; i++) {
      const k = i / 10;
      t.skirt(0.75 + k * 3.35, 1.18 * (1 - k * 0.86), 0.95 - k * 0.30, 18,
        PINE.map((c) => c * (0.80 + k * 0.65)), 0.70);
    }
  }
  return t.done();
}

// The same three from far enough away that they are a shape and a colour. Also
// what casts their shadows, close to: nobody counts the leaves in a shadow.
export function farTreeGeometry(type) {
  const t = builder();
  if (type === 0) {
    t.branch([0, -0.3, 0], [0.05, 1.9, 0], 0.17, oakBark, 3);
    t.crown([0, 2.55, 0], [1.50, 0.92, 1.42], OAK, 0, 0, [7, 4]);
    t.crown([0.05, 3.15, 0.05], [0.95, 0.70, 0.90], OAK_TOP, 0, 0, [6, 3]);
  } else if (type === 1) {
    t.branch([0, -0.3, 0], [0.05, 2.2, 0], 0.085, birchBark, 3);
    t.crown([0, 2.55, 0], [0.80, 0.95, 0.76], BIRCH, 0, 0, [6, 3]);
    t.crown([0.05, 3.70, 0], [0.50, 0.85, 0.48], BIRCH, 0, 0, [5, 3]);
  } else {
    t.branch([0, -0.3, 0], [0, 1.2, 0], 0.12, pineBark, 3);
    for (let i = 0; i < 4; i++) {
      const k = i / 3;
      t.skirt(0.75 + k * 2.9, 1.10 * (1 - k * 0.72), 1.55 - k * 0.45, 8, PINE.map((c) => c * (0.80 + k * 0.6)), 0.80);
    }
  }
  return t.done();
}
