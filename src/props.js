// Trees and rocks.
//
// Both come off a fixed lattice, the same trick the flowers use: a hash decides
// what stands in each cell, so nothing is stored, nothing is spawned, and a
// tree is in the same place every time you pass it. The scatter shapes drawn in
// the map decide where the lattice is allowed to grow anything, and their
// `data-density` thins it.
//
// Trees and boulders offer a soft wind bypass in game.js.
//
// The nearest trees are drawn in full. The rest of the wood, out to where the
// air hides it, is drawn with a few dozen triangles each. What is behind you is
// not drawn at all.

import * as THREE from 'three';
import { treeGeometry, farTreeGeometry } from './trees.js';
import { fieldAt, hills, hash2 } from './field.js';
import { scatterAt } from './regions.js';
import { GLSL_AIR, GLSL_DITHER, GLSL_GUST, airUniforms } from './air.js';
import {
  TREE_RING, TREE_CELL, TREE_MAX, FAR_TREES, FAR_REACH, ROCK_CELL, ROCK_RING, ROCK_MAX,
} from './config.js';

/* ------------------------------- geometry -------------------------------- */

// Vertex colours ride in aCol and the bend weight in aBend, both declared here
// rather than borrowed from three's built-ins, so the shader below is the whole
// story.
function buildGeometry(pos, nrm, col, bend, idx) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aNrm', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('aCol', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aBend', new THREE.Float32BufferAttribute(bend, 1));
  if (idx) g.setIndex(idx);
  return g;
}

// Closed, shared rings give the rock a weathered shoulder and broken crown.
// Vertices are expanded per face for faceted lighting, but adjoining faces
// share the exact same positions (the old per-face jitter left cracks).
function rockGeometry() {
  const pos = [], nrm = [], col = [], bend = [];
  const rings = [], sides = 10;
  const profile = [[-0.65,0.72],[-0.08,1.04],[0.43,0.91],[0.91,0.69],[1.18,0.40]];
  for (let r=0; r<profile.length; r++) {
    const [y,radius] = profile[r], ring = [];
    for (let i=0; i<sides; i++) {
      const a = i/sides*Math.PI*2;
      const wear = 1 + Math.sin(a*3+0.7)*0.13 + Math.cos(a*5+r*0.6)*0.06;
      ring.push(new THREE.Vector3(
        Math.cos(a)*radius*wear + y*0.18,
        y + Math.sin(a*2+0.4)*0.10*Math.max(y,0),
        Math.sin(a)*radius*wear*0.83));
    }
    rings.push(ring);
  }
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), normal = new THREE.Vector3();
  function face(a,b,c) {
    normal.crossVectors(ab.subVectors(b,a),ac.subVectors(c,a)).normalize();
    for (const v of [a,b,c]) {
      pos.push(v.x,v.y,v.z); nrm.push(normal.x,normal.y,normal.z);
      col.push(0.150,0.143,0.128); bend.push(0);
    }
  }
  for (let r=0; r<rings.length-1; r++) {
    for (let i=0; i<sides; i++) {
      const j=(i+1)%sides;
      face(rings[r][i],rings[r+1][i],rings[r][j]);
      face(rings[r][j],rings[r+1][i],rings[r+1][j]);
    }
  }
  const top = new THREE.Vector3(0.24,1.22,0), bottom = new THREE.Vector3(0,-0.65,0);
  for (let i=0; i<sides; i++) {
    const j=(i+1)%sides;
    face(rings[4][i],top,rings[4][j]);
    face(rings[0][j],bottom,rings[0][i]);
  }
  return buildGeometry(pos,nrm,col,bend,null);
}

/* -------------------------------- drawing -------------------------------- */

// aPlace: x, ground height, z, seed.  aShape: scale, yaw, lean, tint.
// Shared by the material and by the shadow the same thing casts.
const GLSL_PLACE = `
attribute vec3 aNrm, aCol; attribute float aBend;
attribute vec4 aPlace, aShape; attribute float aLand;

// lean about x, then turn about y — a tree that only spins looks stamped
vec3 turned(vec3 p){
  float cl = cos(aShape.z), sl = sin(aShape.z), cy = cos(aShape.y), sy = sin(aShape.y);
  p = vec3(p.x, p.y*cl - p.z*sl, p.y*sl + p.z*cl);
  return vec3(p.x*cy - p.z*sy, p.y, p.x*sy + p.z*cy);
}
// Seeded slab / pillar proportions for desert rock, without extra geometry.
vec3 stretched(){
#ifdef ROCK
  return mix(vec3(1.0), vec3(1.1 + aPlace.w*0.7,
    0.85 + fract(aPlace.w*7.3)*0.85, 0.9 + fract(aPlace.w*3.7)*0.4), aLand);
#else
  return vec3(1.0);
#endif
}
`;

function makeMaterial(rock, eye, force) {
  return new THREE.ShaderMaterial({
    defines: rock ? { ROCK: 1 } : {},
    uniforms: airUniforms({ uEye: eye, uForce: force }),
    vertexShader: GLSL_AIR + GLSL_GUST + GLSL_PLACE + `
      uniform vec3 uEye; uniform float uForce;
      varying vec3 vCol;
#ifdef ROCK
      varying vec3 vN, vRock; varying vec4 vInfo; varying vec3 vAir;
#endif
      void main(){
        float sc = aShape.x;
        vec3 stretch = stretched();
        vec3 p = turned(position*stretch*sc);
        vec3 n = normalize(turned(aNrm/stretch));
        vec3 base = aPlace.xyz;

#ifndef ROCK
        // the gusts crossing the field, and then your own shoving it over
        if (aBend > 0.0) {
          float t = uTime*0.9 + aPlace.w*6.2832;
          float gust = gustAt(base.xz)*uGust.y;
          vec2 bend = uWind*(gust*0.26 + sin(t)*0.05)
                    + vec2(-uWind.y, uWind.x)*sin(t*0.63)*0.05;
          vec2 d = base.xz - uEye.xz;
          float dl = max(length(d), 0.001), alt = max(uEye.y - base.y, 0.0);
          bend += d/dl*exp(-dl*0.045 - alt*0.10)*(0.5 + uForce*1.6)*0.75;
          // leaves shake on their own, faster, and mostly in a gust
          p += n*sin(uTime*4.3 + position.x*9.0 + position.z*7.0 + t)*aBend*sc*(0.008 + gust*0.018);
          float bl = length(bend);
          bend *= min(bl, 0.85)/max(bl, 0.0001);
          p.xz += bend*aBend*sc;
          p.y -= length(bend)*aBend*sc*0.22;
        }
#endif
        vec3 w = base + p;
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        float shade = cloudShade(base.xz);
        vec3 view = normalize(cameraPosition - w);
#ifdef ROCK
        vN = n; vRock = position*stretch*sc;
        vInfo = vec4(aLand, distance(base.xz, uEye.xz), shade*shadowTap(w + n*0.35), airAmount(w));
        vCol = aCol*mix(vec3(1.0), vec3(1.07,1.02,0.90), aShape.w);
        vAir = airColour(-view);
#else
        shade *= shadowTap(w + uKey*0.9 + n*0.35);
        // no two quite the same green, and the odd one turning
        float turning = smoothstep(0.90, 0.97, fract(aPlace.w*17.3));
        vec3 albedo = aCol*mix(vec3(0.82,0.94,0.90), vec3(1.22,1.06,0.80), aShape.w);
        albedo = mix(albedo, albedo.g*vec3(1.75,0.95,0.22), turning*step(aCol.r, aCol.g)*0.8);
        float lying = uGround.y*smoothstep(0.10, 0.75, n.y);
        albedo = mix(albedo, vec3(0.70,0.76,0.84), lying*0.85)*(1.0 - uGround.x*0.22);
        float lam = max(dot(n, uKey)*0.68 + 0.32, 0.0);
        float back = pow(max(dot(-view, uKey), 0.0), 5.0);
        vec3 c = albedo*(uKeyCol*lam*shade + ambient(n));
        c += aCol*vec3(1.3,1.35,0.4)*uKeyCol*back*(0.35 + shade)*0.9*min(aBend*2.0, 1.0);
        vCol = grade(mix(c, airColour(-view), airAmount(w)));
#endif
      }`,
    fragmentShader: rock ? GLSL_AIR + GLSL_DITHER + `
      varying vec3 vCol, vN, vRock, vAir; varying vec4 vInfo;
      void main(){
        vec3 n = normalize(vN), colour = vCol;
        vec4 grain = texture2D(uNoise, vRock.xz*0.11 + vRock.y*vec2(0.13, 0.07));
        colour *= 0.62 + grain.g*0.80;
        // lichen, on what is damp enough for it
        colour = mix(colour, vec3(0.095,0.110,0.050), smoothstep(0.55, 0.75, grain.r)*0.5*max(n.y, 0.0));
        if (vInfo.x > 0.001) {
          float bed = vRock.y + sin(vRock.x*1.3 + vRock.z*0.7)*0.13 + grain.r*0.12;
          float detail = 1.0 - smoothstep(12.0, 55.0, vInfo.y);
          float seam = pow(0.5 + 0.5*sin(bed*17.0), 12.0)*detail;
          vec3 sand = mix(vec3(0.155,0.040,0.012), vec3(0.480,0.200,0.060), (sin(bed*8.0)*0.5 + 0.5)*0.40 + 0.35);
          sand *= (1.0 - seam*0.35)*(0.75 + grain.g*0.5);
          sand = mix(sand, vec3(0.64,0.40,0.15), smoothstep(0.25, 0.85, n.y)*0.55);
          sand *= mix(0.60, 1.0, smoothstep(-0.2, 0.9, vRock.y));
          colour = mix(colour, sand, vInfo.x);
        }
        colour *= 1.0 - uGround.x*0.40;
        colour = mix(colour, vec3(0.70,0.76,0.84), uGround.y*smoothstep(0.35, 0.75, n.y + grain.r*0.2)*0.92);
        float foot = smoothstep(-0.4, 0.7, vRock.y)*0.5 + 0.5;
        vec3 c = colour*(uKeyCol*max(dot(n, uKey), 0.0)*vInfo.z + ambient(n)*foot);
        gl_FragColor = vec4(dither(grade(mix(c, vAir, vInfo.w))), 1.0);
      }` : 'varying vec3 vCol; void main(){ gl_FragColor = vec4(vCol, 1.0); }',
  });
}

const shadowMaterial = (rock) => new THREE.ShaderMaterial({
  defines: rock ? { ROCK: 1 } : {}, side: THREE.DoubleSide, colorWrite: false,
  vertexShader: GLSL_PLACE + `
    void main(){
      vec3 w = aPlace.xyz + turned(position*stretched()*aShape.x);
      gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
    }`,
  fragmentShader: 'void main(){ gl_FragColor = vec4(1.0); }',
});

function makeField(scene, geo, max, material) {
  const geometry = new THREE.InstancedBufferGeometry();
  for (const name of ['position', 'aNrm', 'aCol', 'aBend']) {
    geometry.setAttribute(name, geo.getAttribute(name));
  }
  if (geo.getIndex()) geometry.setIndex(geo.getIndex());
  const make = (name, size) => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(max * size), size);
    a.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, a);
    return a;
  };
  const aLand = make('aLand', 1), aPlace = make('aPlace', 4), aShape = make('aShape', 4);
  geometry.instanceCount = 0;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;          // before the ground they hide
  scene.add(mesh);
  return { geometry, material, mesh, aPlace, aShape, aLand };
}

// Put a list of things into a field's buffers.
function write(d, list, count) {
  for (let n = 0; n < count; n++) {
    d.aPlace.array.set(list[n].place, n * 4);
    d.aShape.array.set(list[n].shape, n * 4);
    d.aLand.array[n] = list[n].desert;
  }
  d.geometry.instanceCount = count;
  d.mesh.visible = count > 0;
  d.aPlace.updateRange.count = d.aShape.updateRange.count = count * 4;
  d.aLand.updateRange.count = count;
  d.aPlace.needsUpdate = d.aShape.needsUpdate = d.aLand.needsUpdate = count > 0;
}

function smooth(a,b,x) { const t=Math.max(0,Math.min(1,(x-a)/(b-a))); return t*t*(3-2*t); }
function groveNoise(x,z) {
  const i=Math.floor(x),j=Math.floor(z),u=smooth(0,1,x-i),v=smooth(0,1,z-j);
  return (hash2(i,j)*(1-u)+hash2(i+1,j)*u)*(1-v)
    +(hash2(i,j+1)*(1-u)+hash2(i+1,j+1)*u)*v;
}

export function createProps(scene, world, shadowScene = null) {
  const eye = { value: new THREE.Vector3() }, force = { value: 0 };
  const treeMat = makeMaterial(false, eye, force), rockMat = makeMaterial(true, eye, force);
  const treeModels = [0, 1, 2].map((type) => {
    const geo = treeGeometry(type), box = geo.boundingBox;
    const radius = Math.hypot(Math.max(Math.abs(box.min.x), Math.abs(box.max.x)),
      Math.max(Math.abs(box.min.z), Math.abs(box.max.z)));
    return { draw: makeField(scene, geo, TREE_MAX, treeMat), radius, height: box.max.y };
  });
  const kinds = [
    { draws: treeModels.map((m) => m.draw), kind: 0,
      cell: 11, ring: Math.ceil(TREE_CELL * TREE_RING / 11), max: TREE_MAX, lo: 1.25, hi: 2.4 },
    { draws: [makeField(scene, rockGeometry(), ROCK_MAX, rockMat)], kind: 1,
      cell: ROCK_CELL, ring: ROCK_RING, max: ROCK_MAX, lo: 0.5, hi: 1.7 },
  ];
  for (const k of kinds) Object.assign(k, { lastI: 1e9, lastJ: 1e9, cells: new Map(), near: k.draws.map(() => []) });
  const farDraws = [0, 1, 2].map((type) => makeField(scene, farTreeGeometry(type), FAR_TREES, treeMat));
  const farTrees = [[], [], []];

  // Shadows are cast by the simple trees whichever kind you are looking at.
  const shade = { tree: shadowMaterial(false), rock: shadowMaterial(true) };
  const casters = shadowScene ? [
    ...[0, 1, 2].map((type) => makeField(shadowScene, farTreeGeometry(type), TREE_MAX * 3, shade.tree)),
    makeField(shadowScene, rockGeometry(), ROCK_MAX, shade.rock),
  ] : null;

  // Nothing of this kind anywhere on the map — then never walk the lattice
  // looking for it.
  const wanted = kinds.map((k) => world.scatters.some((s) => s.kind === k.kind));
  let budget = 1.0, farBudget = 1.0;
  const obstaclesByKind = [[], []];
  let obstacles = [], obstaclesDirty = true, moved = true;

  // What stands in one cell, if anything. Worked out once and kept: it is the
  // same every time, and most of the cost was asking the outlines.
  function cellAt(k, i, j) {
    const key = (i + 32768) * 65536 + (j + 32768);
    let c = k.cells.get(key);
    if (c !== undefined) return c;
    c = plant(k, i, j);
    if (k.cells.size > 60000) k.cells.clear();
    k.cells.set(key, c);
    return c;
  }

  function plant(k, i, j) {
    const keep = hash2(i * 1.7 + k.kind * 31.3, j * 2.3 - k.kind * 17.1);
    const jx = (hash2(i + 0.31 + k.kind, j + 5.7) - 0.5) * k.cell * 0.86;
    const jz = (hash2(i - 3.9, j + 1.13 + k.kind) - 0.5) * k.cell * 0.86;
    const x = i * k.cell + jx, z = j * k.cell + jz;

    let density = scatterAt(world, k.kind, x, z);
    if (density <= 0) return null;
    // Smooth world-space patches leave clearings between uneven groves.
    if (k.kind === 0) density *= 0.12 + 0.88 * smooth(0.28, 0.70, groveNoise(x / 42, z / 42));
    if (keep > density) return null;

    const f = fieldAt(x, z);
    if (f[7] > 0.15) return null;                    // not standing in a lake
    const y = f[0] + f[1] * hills(x, z);
    const s = hash2(i * 5.1 + k.kind, j * 7.3);
    const t = hash2(i + 11.3, j - 2.9 + k.kind);
    const desert = f[5] / Math.max(f[4] + f[5] + f[6], 0.001);
    const type = k.kind === 0
      ? Math.min(2, Math.floor((groveNoise(x / 65 + 31, z / 65 - 17) * 0.72 + s * 0.28) * 3)) : 0;
    const scale = (k.lo + s * (k.hi - k.lo)) * (k.kind === 1 ? 1 + desert * (0.65 + s * 0.65) : 1);

    let radius, height;
    if (k.kind === 0) {
      const model = treeModels[type];
      radius = scale * (model.radius + model.height * 0.1 + 0.85) + 0.6;
      height = scale * (model.height + model.radius * 0.1);
    } else {
      // Conservative envelope of the mesh, including its seeded stretch and
      // lean. Keep these stretch factors aligned with stretched() above.
      const sx = 1 + desert * (0.1 + s * 0.7);
      const sy = 1 + desert * (-0.15 + (s * 7.3 % 1) * 0.85);
      const sz = 1 + desert * (-0.1 + (s * 3.7 % 1) * 0.4);
      radius = scale * (1.4 * Math.max(sx, sz) + 0.14 * sy) + 0.6;
      height = scale * (1.35 * sy + 0.15 * Math.max(sx, sz));
    }
    return {
      type, desert, x, y, z, distance: 0,
      place: [x, y, z, s], shape: [scale, t * 6.2832, (t - 0.5) * 0.20, s],
      obstacle: { id: (k.kind === 0 ? 'tree:' : 'rock:') + i + ',' + j, x, y, z, radius, height },
    };
  }

  const closer = (a, b) => a.distance - b.distance;

  function rebuild(k, px, pz) {
    const ci = Math.round(px / k.cell), cj = Math.round(pz / k.cell);
    if (ci === k.lastI && cj === k.lastJ) return;
    k.lastI = ci; k.lastJ = cj;
    moved = obstaclesDirty = true;

    const cap = Math.min(k.max, Math.max(0, Math.round(k.max * budget)));
    const reach = k.kind === 0 ? Math.ceil(FAR_REACH / k.cell) : k.ring;
    const near = [], far = [];
    for (let i = ci - reach; i <= ci + reach; i++) {
      for (let j = cj - reach; j <= cj + reach; j++) {
        const c = cellAt(k, i, j);
        if (!c) continue;
        // Measured from the middle of the cell you are in, so the order holds
        // until the next rebuild.
        c.distance = Math.hypot(c.x - ci * k.cell, c.z - cj * k.cell);
        (Math.max(Math.abs(i - ci), Math.abs(j - cj)) <= k.ring ? near : far).push(c);
      }
    }
    // Nearest first across all species, under one shared budget.
    near.sort(closer);
    k.near = k.draws.map(() => []);
    const chosen = near.slice(0, cap);
    for (const c of chosen) k.near[c.type].push(c);
    obstaclesByKind[k.kind] = chosen.map((c) => c.obstacle);
    k.draws.forEach((d, type) => write(d, k.near[type], k.near[type].length));

    if (k.kind === 0) {
      const rest = near.slice(cap).concat(far).sort(closer);
      for (const list of farTrees) list.length = 0;
      if (budget > 0) {
        const most = Math.round(FAR_TREES * farBudget);
        for (let n = 0; n < rest.length && n < most; n++) farTrees[rest[n].type].push(rest[n]);
      }
      if (casters) {
        for (let type = 0; type < 3; type++) {
          const list = k.near[type].concat(farTrees[type].filter((c) => c.distance < 130));
          write(casters[type], list, Math.min(list.length, TREE_MAX * 3));
        }
      }
    } else if (casters) write(casters[3], k.near[0], k.near[0].length);
  }

  const ball = new THREE.Sphere(), seen = [];
  function visible(list, frustum) {
    seen.length = 0;
    for (const c of list) {
      const s = c.shape[0];
      ball.center.set(c.x, c.y + s * 1.9, c.z);
      ball.radius = s * 3.4;
      if (frustum.intersectsSphere(ball)) seen.push(c);
    }
    return seen;
  }

  // Leave out whatever cannot be seen this frame.
  function cull(frustum) {
    kinds.forEach((k) => {
      if (!wanted[k.kind]) return;
      k.draws.forEach((d, type) => { const v = visible(k.near[type], frustum); write(d, v, v.length); });
    });
    if (wanted[0]) farDraws.forEach((d, type) => { const v = visible(farTrees[type], frustum); write(d, v, v.length); });
  }

  function update(camPos, playerPos, elapsed, f) {
    eye.value.copy(camPos);
    force.value = f;
    for (const k of kinds) if (wanted[k.kind]) rebuild(k, playerPos.x, playerPos.z);
  }

  // The quality tier thins the props the same way it thins the grass.
  function setBudget(b, distant = b) {
    budget = Math.max(0, Math.min(1, b));
    farBudget = Math.max(0, Math.min(1, distant));
    for (const k of kinds) { k.lastI = 1e9; k.lastJ = 1e9; }
  }

  function counts() {
    return kinds.map((k) => k.near.reduce((sum, list) => sum + list.length, 0));
  }

  // Rebuild before sampling so quality changes and cell crossings use exactly
  // the same obstacle set as this frame's rendered instances.
  function nearbyObstacles(playerPos) {
    for (const k of kinds) if (wanted[k.kind]) rebuild(k, playerPos.x, playerPos.z);
    if (obstaclesDirty) {
      obstacles = obstaclesByKind[0].concat(obstaclesByKind[1]);
      obstaclesDirty = false;
    }
    return obstacles;
  }

  return {
    update, cull, setBudget, counts, nearbyObstacles,
    distant: () => (budget > 0 ? farTrees.reduce((n, l) => n + l.length, 0) : 0),
    // true once after anything that casts a shadow has changed
    takeMoved() { const m = moved; moved = false; return m; },
  };
}
