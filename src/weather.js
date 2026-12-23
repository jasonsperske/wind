// What is in the air close to you: rain, snow, the splashes rain makes, and on
// a fine day or a still night, pollen and fireflies.
//
// Every one is an instanced quad at a fixed offset inside a box that is wrapped
// around you by `mod` in the shader. Nothing is simulated on the CPU, nothing is
// allocated while you fly, and a drop that leaves the bottom of the box is
// already back at the top.
//
// Fog is not drawn here at all; see air.js.

import * as THREE from 'three';
import { GLSL_AIR, airUniforms } from './air.js';
import { GLSL_FIELD, fieldUniforms } from './field.js';
import { DROPS_MAX, SPLASH_MAX } from './config.js';

// Tight enough that a few thousand drops read as weather rather than as a
// scattering of dots — everything past it is the fog's job, not the drops'.
const BOX = new THREE.Vector3(44, 30, 44);
const MOTES = 420;

function quads(count) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(
    [-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0], 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  const seed = new Float32Array(count * 4);
  for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
  g.instanceCount = 0;
  return g;
}

export function createWeather(scene) {
  const eye = { value: new THREE.Vector3() }, vel = { value: new THREE.Vector3() };
  function layer(count, options, order) {
    const geometry = quads(count);
    const material = new THREE.ShaderMaterial(Object.assign({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }, options));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;       // over the world, under the huds
    mesh.visible = false;
    scene.add(mesh);
    return { geometry, material, mesh, count,
      show(n) {
        geometry.instanceCount = Math.max(0, Math.min(count, Math.round(n)));
        mesh.visible = geometry.instanceCount > 0;
      } };
  }

  /* ------------------------------- falling ------------------------------- */
  // The distance fallen is added up on the CPU rather than worked out from the
  // clock, so the wind can change without every drop in the sky jumping.
  const falling = (snow) => layer(DROPS_MAX, {
    defines: snow ? { SNOW: 1 } : {},
    uniforms: airUniforms({
      uEye: eye, uVel: vel, uBox: { value: BOX },
      uFallen: { value: new THREE.Vector3() }, uSpeed: { value: new THREE.Vector3(0, -1, 0) },
      uAlpha: { value: 0 },
    }),
    vertexShader: GLSL_AIR + `
      attribute vec4 aSeed;
      uniform vec3 uEye, uVel, uBox, uFallen, uSpeed;
      varying vec3 vCol; varying float vFade; varying vec2 vUv;
      void main(){
        vec3 o = aSeed.xyz*uBox + uFallen*(0.80 + aSeed.w*0.40);
#ifdef SNOW
        o.x += sin(uTime*0.9 + aSeed.w*31.0)*0.7 + sin(uTime*2.3 + aSeed.x*47.0)*0.16;
        o.z += cos(uTime*0.7 + aSeed.x*27.0)*0.7;
#endif
        vec3 rel = mod(o - uEye + uBox*0.5, uBox) - uBox*0.5;
        vec3 w = uEye + rel;
        float dist = length(rel);

        vec3 view = normalize(w - cameraPosition);
#ifdef SNOW
        // A flake is a flake, until you are moving fast enough to smear it.
        vec3 going = uSpeed - uVel*0.6;
        float size = (0.022 + aSeed.w*0.038)*(1.0 + dist*0.045);
        vec3 U = normalize(going), R = normalize(cross(U, view));
        U = mix(normalize(cross(view, R)), U, 0.6);
        float len = size*(1.0 + length(going)*0.09), wid = size;
#else
        // A raindrop is a streak along the way it is going *past you*, so rain
        // comes down when you hover and straight at you when you do not.
        vec3 going = uSpeed - uVel*0.75;
        vec3 U = normalize(going), R = normalize(cross(U, view));
        float len = length(going)*(0.016 + aSeed.w*0.014);
        float wid = max(0.0055, dist*0.0011);     // never thinner than a pixel
#endif
        w += R*position.x*wid*2.0 + U*position.y*len*2.0;
        // gone at the walls of the box, and gone before it is in your eye
        vFade = (1.0 - smoothstep(0.60, 1.0, length(rel.xz)/(uBox.x*0.5)))
              * smoothstep(0.8, 3.2, dist);
        vUv = position.xy;
#ifdef SNOW
        vCol = grade((uAmbSky*0.95 + uAmbGnd*0.2 + uKeyCol*0.35)*0.95);
#else
        // water: mostly the sky behind it, and bright against the light
        float back = pow(max(dot(view, uKey), 0.0), 6.0);
        vCol = grade(skyBase(vec3(view.x, abs(view.y)*0.5 + 0.35, view.z))*0.75
                   + uAmbSky*0.65 + uKeyCol*(0.10 + back*0.9));
#endif
        gl_Position = projectionMatrix*viewMatrix*vec4(w, 1.0);
      }`,
    fragmentShader: `
      uniform float uAlpha; varying vec3 vCol; varying float vFade; varying vec2 vUv;
      void main(){
#ifdef SNOW
        float shape = smoothstep(0.5, 0.10, length(vUv));
#else
        float shape = smoothstep(0.5, 0.05, abs(vUv.y))*(1.0 - abs(vUv.x)*1.2);
#endif
        gl_FragColor = vec4(vCol, uAlpha*vFade*shape);
      }`,
  }, 8000);
  const rain = falling(false), snow = falling(true);

  /* ------------------------------- landing ------------------------------- */
  const splashes = layer(SPLASH_MAX, {
    uniforms: airUniforms(Object.assign({ uEye: eye }, fieldUniforms())),
    vertexShader: GLSL_AIR + GLSL_FIELD + `
      attribute vec4 aSeed; uniform vec3 uEye;
      varying vec3 vCol; varying vec2 vUv; varying float vAge, vFlat;
      void main(){
        float clock = uTime*(2.2 + aSeed.z*1.4) + aSeed.w*9.0, life = floor(clock);
        vAge = clock - life;
        // somewhere new each time, in a square that follows you
        vec2 o = vec2(hash21(vec2(life, aSeed.x*917.0)), hash21(vec2(aSeed.y*613.0, life)))*26.0;
        vec2 at = uEye.xz + mod(o - uEye.xz + 13.0, 26.0) - 13.0;
        vec4 b = fieldB(at);
        float wet = clamp(b.a, 0.0, 1.0);
        vec3 w = vec3(at.x, terrainH(at) + 0.02, at.y);
        vec3 R = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vFlat = step(0.5, wet);
        // a ring on water, a little crown anywhere else
        float s = mix(0.05 + vAge*0.09, 0.04 + vAge*0.34, vFlat);
        w += mix(R*position.x*s*1.7 + vec3(0.0, (position.y + 0.5)*s*1.2, 0.0),
                 vec3(position.x, 0.0, position.y)*s*2.0, vFlat);
        // in the grass it lands on the blades, which are up to here
        w.y += (1.0 - vFlat)*b.r*0.30*aSeed.z;
        vUv = position.xy*2.0;
        vCol = grade(uAmbSky*1.3 + uHor*0.5 + uKeyCol*0.12);
        float d = distance(at, uEye.xz);
        vAge = mix(vAge, 1.0, smoothstep(9.0, 13.0, d));
        gl_Position = projectionMatrix*viewMatrix*vec4(w, 1.0);
      }`,
    fragmentShader: `
      varying vec3 vCol; varying vec2 vUv; varying float vAge, vFlat;
      void main(){
        float r = length(vUv);
        float ring = smoothstep(0.30, 0.0, abs(r - 0.78));
        vec2 q = vec2(vUv.x, vUv.y*0.5 + 0.5);
        float crown = smoothstep(0.20, 0.0, abs(abs(q.x) - 0.15 - q.y*0.55))*(1.0 - q.y);
        gl_FragColor = vec4(vCol, mix(crown*0.65, ring*0.5, vFlat)*(1.0 - vAge));
      }`,
  }, 7999);

  /* ------------------------------ drifting ------------------------------- */
  // Pollen by day, fireflies after dark: the same specks, lit from outside or
  // from inside. They keep to the meadow and below the tops of the flowers.
  const motes = layer(MOTES, {
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    uniforms: airUniforms(Object.assign({ uEye: eye, uNight: { value: 0 }, uShow: { value: 0 } }, fieldUniforms())),
    vertexShader: GLSL_AIR + GLSL_FIELD + `
      attribute vec4 aSeed; uniform vec3 uEye; uniform float uNight, uShow;
      varying vec3 vCol; varying vec2 vUv;
      void main(){
        float t = uTime*(0.25 + aSeed.w*0.3) + aSeed.z*40.0;
        vec2 o = aSeed.xy*56.0 + vec2(sin(t) + sin(t*0.37)*2.0, cos(t*0.83) + cos(t*0.29)*2.0)
               + uWind*uTime*(1.0 - uNight)*(0.6 + aSeed.w);
        vec2 at = uEye.xz + mod(o - uEye.xz + 28.0, 56.0) - 28.0;
        vec4 f = fieldA(at), b = fieldB(at);
        float lift = mix(0.4 + aSeed.z*3.6, 0.35 + aSeed.z*aSeed.z*1.9, uNight) + sin(t*1.7)*0.25;
        vec3 w = vec3(at.x, heightOf(f, b.a, at) + lift, at.y);
        vec3 rel = w - uEye; float dist = length(rel);
        float here = b.r*step(b.a, 0.2 + uNight)*smoothstep(-6.0, 4.0, f.z)
                   * (1.0 - smoothstep(20.0, 27.0, dist))*smoothstep(0.7, 2.2, dist);

        float blink = pow(0.5 + 0.5*sin(uTime*(0.9 + aSeed.w*0.9) + aSeed.x*60.0), 5.0);
        vec3 view = normalize(w - cameraPosition);
        float back = pow(max(dot(view, uKey), 0.0), 6.0);
        vec3 fly = vec3(0.72, 1.00, 0.18)*blink*1.15;
        vec3 dust = min(uKeyCol, vec3(1.6))*(0.05 + back*0.40)*cloudShade(at)*shadowTap(w);
        vCol = mix(dust, fly, uNight)*here*uShow;

        float size = mix(0.008 + aSeed.w*0.010, 0.085 + blink*0.11, uNight)*(1.0 + dist*0.035);
        vec3 R = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 U = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        w += (R*position.x + U*position.y)*size*2.0*step(0.004, here);
        vUv = position.xy*2.0;
        gl_Position = projectionMatrix*viewMatrix*vec4(w, 1.0);
      }`,
    fragmentShader: `
      uniform float uNight; varying vec3 vCol; varying vec2 vUv;
      void main(){
        float r = length(vUv), core = smoothstep(0.24, 0.05, r), halo = max(1.0 - r, 0.0);
        gl_FragColor = vec4(vCol*mix(halo, core + halo*halo*halo*0.42, uNight), 1.0);
      }`,
  }, 7998);

  let share = 1, moteShare = 1;
  const speed = new THREE.Vector3();

  return {
    // how much of each the quality tier lets us draw
    setShare(drops, specks) { share = drops; moteShare = specks; },
    // w is the blended weather out of daylight.js; night runs 0..1
    update(dt, camPos, velocity, w, wind, night) {
      eye.value.copy(camPos); vel.value.copy(velocity);
      const blow = 1.2 + w.wind * 2.6;
      if (w.rain > 0.02) {
        speed.set(wind.x * blow, -(15 + w.rain * 7), wind.y * blow);
        const u = rain.material.uniforms;
        u.uSpeed.value.copy(speed); u.uFallen.value.addScaledVector(speed, dt);
        u.uAlpha.value = 0.30 + w.rain * 0.28;
      }
      if (w.snow > 0.02) {
        const s = w.wind * w.wind * 2.0;
        speed.set(wind.x * s, -(1.0 + w.snow * 1.2), wind.y * s);
        const u = snow.material.uniforms;
        u.uSpeed.value.copy(speed); u.uFallen.value.addScaledVector(speed, dt);
        u.uAlpha.value = 0.85;
      }
      rain.show(w.rain > 0.02 ? DROPS_MAX * share * w.rain : 0);
      snow.show(w.snow > 0.02 ? DROPS_MAX * share * Math.min(1, w.snow * 1.3) : 0);
      splashes.show(w.rain > 0.05 ? SPLASH_MAX * share * w.rain : 0);
      const fine = Math.max(0, 1 - w.rain * 6 - w.snow * 6) * Math.max(0, 1 - w.over * 0.9)
        * Math.max(0, 1 - Math.max(0, w.wind - 1.2)) * (1 - w.white);
      motes.material.uniforms.uShow.value = fine;
      motes.material.uniforms.uNight.value = night;
      motes.show(fine > 0.03 ? MOTES * moteShare * (night > 0.5 ? 0.55 : 1) : 0);
    },
    count: () => rain.geometry.instanceCount + snow.geometry.instanceCount,
  };
}
