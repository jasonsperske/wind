import * as THREE from 'three';
import { GLSL_FIELD, fieldUniforms } from './field.js';
import { GLSL_MEADOW } from './meadow.js';
import { GLSL_AIR, GLSL_CLOUDS, GLSL_DITHER, GLSL_GUST, skyUniforms } from './air.js';
import { GRASS_R } from './config.js';

// The ground: fine squares near you, coarser ones further out, each ring twice
// the size of the one inside it. It reaches four times as far as one even grid
// did, for fewer triangles.
//
// It follows you on multiples of its own largest square, so every vertex always
// lands on the same world lattice and the hills hold still. Toward the outside
// of a ring the odd vertices slide onto their even neighbours, so by the time
// two rings meet they are the same mesh: no cracks, and nothing pops.
const LEVELS = [
  { step: 2.5, reach: 80 },
  { step: 5, reach: 160 },
  { step: 10, reach: 320 },
  { step: 20, reach: 640 },
];
export const TERRAIN_STEP = 20;

export function terrainGeometry() {
  const pos = [], lod = [], idx = [];
  LEVELS.forEach(({ step, reach }, l) => {
    const inner = l ? LEVELS[l - 1].reach : 0, n = reach / step, at = new Map();
    // [spacing, where it starts turning into the next ring, where it has]
    const from = l < LEVELS.length - 1 ? reach * 0.62 : 1e6;
    const to = l < LEVELS.length - 1 ? reach - 11 : 2e6;
    const vertex = (i, j) => {
      const k = (i + n) * 10000 + j + n;
      if (!at.has(k)) {
        at.set(k, pos.length / 3);
        pos.push(i * step, 0, j * step); lod.push(step, from, to);
      }
      return at.get(k);
    };
    for (let i = -n; i < n; i++) for (let j = -n; j < n; j++) {
      const x = (i + 0.5) * step, z = (j + 0.5) * step;
      if (Math.max(Math.abs(x), Math.abs(z)) < inner) continue;
      const a = vertex(i, j), b = vertex(i, j + 1), c = vertex(i + 1, j), d = vertex(i + 1, j + 1);
      idx.push(a, b, c, b, d, c);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aLod', new THREE.Float32BufferAttribute(lod, 3));
  g.setIndex(idx);
  return g;
}

// What the ground is made of. The grass takes the colour of its roots from
// turf(), which is why the last blades vanish into the field they stand in.
export const GLSL_TURF = `
vec3 turf(vec2 p, float patchy){
  float broad = texture2D(uNoise, p*0.0031).r;
  vec3 c = mix(vec3(0.022,0.062,0.010), vec3(0.066,0.118,0.018), broad*0.65 + patchy*0.35);
  return mix(c, vec3(0.135,0.128,0.036), smoothstep(0.56, 0.95, broad*0.55 + patchy*0.5)*0.8);
}
`;

export function createTerrain(meadow) {
  const material = new THREE.ShaderMaterial({
    uniforms: skyUniforms(Object.assign({
      uEye: { value: new THREE.Vector3() },
      // how far real blades reach, and how high you are above them
      uBlades: { value: new THREE.Vector2(GRASS_R, 0) },
    }, fieldUniforms(), meadow.uniforms)),
    vertexShader: GLSL_AIR + GLSL_FIELD + GLSL_MEADOW + `
      attribute vec3 aLod;
      uniform vec3 uEye;
      varying vec3 vW, vN; varying vec4 vLand, vAir; varying vec3 vPlace;
      void main(){
        vec2 p = (modelMatrix * vec4(position, 1.0)).xz;
        vec2 away = abs(p - uEye.xz);
        float k = smoothstep(aLod.y, aLod.z, max(away.x, away.y));
        p -= fract(p/(2.0*aLod.x) + 0.001) * 2.0*aLod.x * k;

        vec4 f = fieldA(p), b = fieldB(p);
        float y = heightOf(f, b.a, p);
        float e = max(1.6, aLod.x*0.7);
        float hx = terrainH(p + vec2(e,0.0)) - terrainH(p - vec2(e,0.0));
        float hz = terrainH(p + vec2(0.0,e)) - terrainH(p - vec2(0.0,e));
        vN = normalize(vec3(-hx, 2.0*e, -hz));
        vLand = b;
        // height over this region's own floor, metres to the edge of the world,
        // and whether a flower has cleared the grass here
        vPlace = vec3(y - f.x, f.z, flowerClearing(p));
        // Past the edge the ground falls away under the mist. The collision copy
        // in field.js does not follow it down: the headwind has you by then.
        float fall = clamp((-f.z - 22.0)/70.0, 0.0, 1.0);
        vW = vec3(p.x, y - fall*fall*46.0, p.y);
        // haze changes slowly enough to work out here and not at every pixel
        vAir = vec4(airColour(normalize(vW - cameraPosition)), airAmount(vW));
        gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
      }`,
    fragmentShader: GLSL_AIR + GLSL_CLOUDS + GLSL_DITHER + GLSL_GUST + GLSL_TURF + `
      uniform vec2 uBlades;
      varying vec3 vW, vN; varying vec4 vLand, vAir; varying vec3 vPlace;

      // Rings where drops land, one to a cell, each on its own clock.
      vec2 ripples(vec2 p){
        vec2 i = floor(p), f = fract(p) - 0.5;
        float h = hash21(i), age = fract(uTime*1.1 + h*7.0);
        vec2 d = f - (vec2(hash21(i + 3.1), hash21(i + 7.7)) - 0.5)*0.5;
        float r = max(length(d), 0.01), off = r - age*0.36;
        return d/r * sin(off*70.0) * smoothstep(0.07, 0.0, abs(off)) * (1.0 - age);
      }

      vec3 water(vec3 eye, float dist, float shade){
        float near = 1.0 - smoothstep(20.0, 160.0, dist);
        vec2 q = vW.xz, blow = uWind*uTime;
        vec2 a = texture2D(uNoise, q*0.021 - blow*0.013).rg;
        vec2 b = texture2D(uNoise, q.yx*0.047 + blow.yx*0.019 + 0.3).rg;
        vec2 c = texture2D(uNoise, q*0.170 - blow*0.060).gr;
        float gust = gustAt(q);
        vec2 tilt = (a + b - 1.0)*(0.10 + gust*0.09)*uGust.y + (c - 0.5)*0.11*near;
        if (uGround.z > 0.02 && dist < 45.0)
          tilt += (ripples(q*1.7) + ripples(q*2.9 + 5.0))*0.16*uGround.z*(1.0 - dist/45.0);
        vec3 n = normalize(vec3(tilt.x, 1.0, tilt.y));

        float fres = 0.025 + 0.975*pow(1.0 - max(dot(n, eye), 0.0), 5.0);
        vec3 r = reflect(-eye, n); r.y = abs(r.y);
        vec3 sky = skyBase(r);
        vec4 k = clouds(r);
        sky = mix(sky, k.rgb, k.a*0.9);
        // the ranges, upside down
        vec3 h = rangeHeights(r);
        float land = 1.0 - smoothstep(-0.006, 0.006, r.y - max(h.x, max(h.y, h.z)));
        sky = mix(sky, airColour(r)*0.72, land*0.75);

        float deep = smoothstep(0.80, 1.0, vLand.a);
        vec3 body = mix(vec3(0.050,0.110,0.085), vec3(0.006,0.034,0.046), deep);
        vec3 col = body*(uKeyCol*max(uKey.y, 0.1)*shade + uAmbSky);
        col = mix(col, sky, fres);

        // the sun's road, broken up by the waves
        vec3 hv = normalize(eye + uKey);
        float s = max(dot(n, hv), 0.0);
        col += uKeyCol*shade*(pow(s, 380.0)*7.0*near + pow(s, 70.0)*0.55);
        // a line of foam where it meets the ground
        float lap = sin(uTime*0.9 + a.x*9.0)*0.05;
        float foam = smoothstep(0.985 + lap*0.2, 0.86 + lap, vLand.a);
        col += (uKeyCol*0.30*shade + uAmbSky)*foam*smoothstep(0.50, 0.85, c.x + a.y*0.3)*0.26;
        return col;
      }

      void main(){
        vec3 toEye = cameraPosition - vW;
        float dist = length(toEye); vec3 eye = toEye/dist;
        float haze = clamp(vAir.a, 0.0, 1.0);
        // past the last of the ground there is only a sea of mist
        float lost = 1.0 - smoothstep(-34.0, 3.0, vPlace.y);
        vec3 c = vec3(0.0);

        if (max(haze, lost) < 0.995) {
          vec3 n = normalize(vN);
          vec3 lw = vLand.rgb / max(vLand.r + vLand.g + vLand.b, 1e-3);
          float near = 1.0 - smoothstep(15.0, 110.0, dist);
          float dry = 1.0 - clamp(vLand.a*2.0, 0.0, 1.0);
          vec4 grain = near > 0.0 ? texture2D(uNoise, vW.xz*0.061) : vec4(0.5);

          float shade = cloudShade(vW.xz);
          if (uShadowP.z > 0.01 && dist < 150.0)
            shade *= shadowSoft(vW + n*0.28);

          if (vLand.a < 0.87) {
            /* ---- grass, far enough off to be a surface rather than blades ----
               Where real blades stand they do this themselves, so the painted
               version comes up as they go: with distance, and with height. */
            float blades = (1.0 - smoothstep(uBlades.x*0.45, uBlades.x, dist))
                         * (1.0 - smoothstep(14.0, 34.0, uBlades.y));
            float grassy = (lw.x + lw.z*0.15)*dry;
            float gust = gustAt(vW.xz)*uGust.y;
            float show = grassy*mix(1.0, 0.25, blades);
            float rise = smoothstep(2.0, 11.0, vPlace.x);

            vec3 field = turf(vW.xz, texture2D(uNoise, vW.xz*0.0173 + 0.4).g);
            field = mix(field, vec3(0.120,0.135,0.035), rise*0.45);
            // under standing blades you are looking down between them
            field *= mix(1.35 + (grain.g - 0.5)*0.8*near, 0.31, blades*(1.0 - vPlace.z*0.25));

            float along = dot(vW.xz, uWind), across = dot(vW.xz, vec2(-uWind.y, uWind.x));
            float ripple = 0.0;
            vec3 sand = vec3(0.0), ice = vec3(0.0);
            // Most ground is only one thing, so only pay for what is here.
            if (lw.y > 0.004) {
              /* ---- sand: ripples close to, long pale crests further off ---- */
              float swell = texture2D(uNoise, vW.xz*0.006).r;
              sand = mix(vec3(0.46,0.285,0.130), vec3(0.70,0.50,0.275), rise*0.55 + swell*0.45);
              float rip = along*5.2 + (grain.r + swell*3.0)*9.0;
              ripple = cos(rip)*(1.0 - smoothstep(6.0, 42.0, dist));
              // grains lifted off the surface and carried low across it
              float blown = texture2D(uNoise, vec2(along*0.010 - uGust.x*0.030, across*0.085)).g;
              sand += vec3(0.20,0.15,0.09)*smoothstep(0.60, 0.95, blown)*uGust.y*(0.35 + rise*0.65);
            }
            if (lw.z > 0.004) {
              /* ---- snow: wind-packed, with old ice showing where it is scoured ---- */
              float scour = smoothstep(0.52, 0.80, texture2D(uNoise, vec2(along*0.006, across*0.017)).g);
              ice = mix(vec3(0.66,0.73,0.82), vec3(0.40,0.55,0.68), scour*0.55*(1.0 - rise*0.6));
            }

            vec3 base = field*lw.x + sand*lw.y + ice*lw.z;
            // what has fallen today lies on all of it, thickest on the flat
            float lying = uGround.y*smoothstep(0.55, 0.92, n.y + (grain.r - 0.5)*0.35)*(1.0 - lw.z)*dry;
            base = mix(base, vec3(0.70,0.76,0.84), lying*0.88);
            float snowy = clamp(lw.z + lying, 0.0, 1.0);
            base *= 1.0 - 0.45*blades*lying;
            // and rain darkens it, everything but the snow
            float wet = uGround.x*(1.0 - snowy);
            base *= 1.0 - wet*mix(0.28, 0.45, lw.y);
            // the bank: bare damp earth, darker toward the water
            float bank = smoothstep(0.12, 0.42, vLand.a)*(1.0 - snowy);
            base = mix(base, vec3(0.105,0.080,0.048)*(0.7 + grain.g*0.6)*(1.25 - vLand.a), bank*(1.0 - lw.y*0.6));

            // bend the surface with what is on it
            n = normalize(n + vec3(uWind.x, 0.0, uWind.y)*(ripple*0.20*lw.y - gust*show*0.30)
                            + vec3(grain.r - 0.5, 0.0, grain.g - 0.5)*near*(0.35*lw.x + 0.16*lw.z));
            float lam = dot(n, uKey);
            // grass and snow both let light through, so neither goes dark at once
            float wrap = max(mix(lam, lam*0.72 + 0.28, clamp(grassy + snowy*0.6, 0.0, 1.0)), 0.0);
            c = base*(uKeyCol*wrap*shade + ambient(n));

            // a gust lays a strip of field over and it flashes its pale side
            float back = pow(max(dot(-eye, uKey), 0.0), 3.0);
            c += field*(uKeyCol*shade*(0.55 + back*1.6) + uAmbSky*0.4)*gust*show*lw.x*0.95;

            // sparkle: single crystals catching the light as you pass
            if (dist < 60.0 && lw.x < 0.98) {
              float s = texture2D(uNoise, vW.xz*0.13 + eye.xz*0.02).a;
              c += uKeyCol*shade*step(0.992, s)*(1.0 - dist/60.0)*(snowy*0.9 + lw.y*0.25);
            }
            // wet ground takes the sky at a grazing angle
            if (wet > 0.01) {
              float sheen = pow(1.0 - max(dot(n, eye), 0.0), 4.0);
              c = mix(c, airColour(reflect(-eye, n)), sheen*wet*0.30*(1.0 - blades));
            }
          }
          if (vLand.a > 0.76)
            c = mix(c, water(eye, dist, shade), smoothstep(0.78, 0.86, vLand.a));
        }

        vec3 air = vAir.rgb;
        // billows on the mist sea, lit like cloud because that is what it is
        vec3 sea = air;
        if (lost > 0.0) {
          vec2 q = vW.xz*0.0042 - uWind*uTime*0.0011;
          float b = texture2D(uNoise, q).r, b2 = texture2D(uNoise, q + uKey.xz*0.03).r;
          float lit = clamp(0.5 + (b - b2)*4.0 + (b - 0.5)*0.9, 0.0, 1.0);
          sea = mix(air, mix(mix(uCloudDark, air, 0.35), uCloudLit, lit), 0.75*(1.0 - 0.8*haze*haze*haze*haze));
        }
        c = mix(c, air, haze);
        c = mix(c, sea, lost*(0.93 + 0.07*lost));
        gl_FragColor = vec4(dither(grade(c)), 1.0);
      }`,
  });

  const mesh = new THREE.Mesh(terrainGeometry(), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;       // after everything that stands on it
  return { mesh, material };
}

// The same ground, plainly, for the sun to draw its shadow map with.
export function terrainShadow() {
  const geo = new THREE.PlaneGeometry(240, 240, 96, 96);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    side: THREE.DoubleSide, colorWrite: false, uniforms: fieldUniforms(),
    vertexShader: GLSL_FIELD + `
      void main(){
        vec2 p = (modelMatrix * vec4(position, 1.0)).xz;
        gl_Position = projectionMatrix * viewMatrix * vec4(p.x, terrainH(p), p.y, 1.0);
      }`,
    fragmentShader: 'void main(){ gl_FragColor = vec4(1.0); }',
  }));
  mesh.frustumCulled = false;
  return mesh;
}
