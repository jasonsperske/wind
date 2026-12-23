// The air: one sky, one light, one fog, shared by everything that is drawn.
//
// AIR is a set of uniform objects, and every material is given these very
// objects rather than copies of them. daylight.js writes the hour and the
// weather into them once a frame and the whole world follows.
//
// Two ideas do most of the work here:
//
//  - Fog is not a colour. It is the sky, looked at along the horizon in the
//    direction of whatever it is hiding — so a hill dissolves into the glow when
//    it stands in front of the sun and into blue when it does not, and there is
//    never a line where the ground stops and the sky starts.
//
//  - Colours are lit in linear light and graded once, at the end, by grade().
//    There is no post pass: the headset would have to resolve a second
//    full-size buffer per eye for it, and this gives most of the look for free.

import * as THREE from 'three';
import { WIND_DIR } from './config.js';
import { noiseTexture, rangeTexture } from './noise.js';

const v3 = () => ({ value: new THREE.Vector3() });
const v4 = () => ({ value: new THREE.Vector4() });
const rgb = () => ({ value: new THREE.Color(0, 0, 0) });

export const AIR = {
  uTime: { value: 0 },
  uNoise: { value: null },
  uWind: { value: WIND_DIR },
  // x = how far the gusts have blown, y = how strong they are
  uGust: { value: new THREE.Vector2(0, 1) },

  uKey: v3(), uKeyCol: rgb(),         // whatever casts the shadows: sun, or moon
  uSun: v3(), uMoon: v4(),            // where they are; moon.w is how full it is
  uAmbSky: rgb(), uAmbGnd: rgb(),     // light from above, and back off the ground
  uZen: rgb(), uHor: rgb(), uGlow: rgb(),
  uCloudLit: rgb(), uCloudDark: rgb(),
  uCloud: v4(),                       // cover, shadow strength, drift x, drift z
  uHaze: v4(),                        // 1/reach, ground mist, its falloff, its floor
  uGround: v4(),                      // wetness, snow lying, rain falling, lightning
  uStars: v4(),                       // stars, aurora, rainbow, sun disc
  uExposure: { value: 1 },

  uShadow: { value: null },
  uShadowM: { value: new THREE.Matrix4() },
  uShadowP: v4(),                     // size in texels, bias, strength, unused
};

// Every material's uniforms start here. The textures are made on first use, so
// importing this file costs nothing.
export function airUniforms(extra) {
  if (!AIR.uNoise.value) AIR.uNoise.value = noiseTexture();
  return Object.assign({}, AIR, extra);
}

export function skyUniforms(extra) {
  return airUniforms(Object.assign({ uRange: { value: rangeTexture() } }, extra));
}

export const GLSL_AIR = `
uniform float uTime, uExposure;
uniform sampler2D uNoise, uShadow;
uniform vec2 uWind, uGust;
uniform vec3 uKey, uKeyCol, uSun, uAmbSky, uAmbGnd, uZen, uHor, uGlow, uCloudLit, uCloudDark;
uniform vec4 uMoon, uCloud, uHaze, uGround, uStars, uShadowP;
uniform mat4 uShadowM;

float hash21(vec2 p){
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

/* ---- the sky with nothing in it, and the fog made out of it ---- */
vec3 skyBase(vec3 d){
  float band = exp(-max(d.y, 0.0) * 4.6);
  float mu = max(dot(d, uSun)*0.5 + 0.5, 0.0);
  float m8 = mu*mu; m8 *= m8; m8 *= m8;
  float m32 = m8*m8; m32 *= m32;
  return mix(uZen, uHor, band)
       + uGlow * (m8*band*band*0.62 + m32*(0.10 + band*0.62));
}
vec3 airColour(vec3 d){
  return skyBase(normalize(vec3(d.x, max(d.y, 0.0)*0.6 + 0.015, d.z)));
}
// How much of what is at w the air has hidden: distance, plus a layer of mist
// lying on the ground, integrated along the ray so hollows fill and hilltops
// stand clear of it.
float airAmount(vec3 w){
  vec3 v = w - cameraPosition;
  float dist = length(v);
  float far = dist * uHaze.x;
  float tau = far*far*3.4;
  float k = uHaze.z, t = clamp(k*v.y, -6.0, 6.0);
  float along = abs(t) > 0.02 ? (1.0 - exp(-t))/t : 1.0 - t*0.5;
  tau += uHaze.y * dist * exp(-k*max(cameraPosition.y - uHaze.w, -4.0)) * along;
  return 1.0 - exp(-tau);
}

/* ---- shade ---- */
// Clouds are at one height and the light comes in at an angle, but nobody can
// check: what reads is soft shade crossing the hills the way the wind blows.
float cloudShade(vec2 p){
  float n = texture2D(uNoise, p*0.00125 + uCloud.zw*2.2).r;
  return 1.0 - uCloud.y * smoothstep(0.42, 0.66, n);
}
vec3 shadowCoord(vec3 w){ return (uShadowM * vec4(w, 1.0)).xyz; }
float shadowRim(vec3 s){
  vec2 e = abs(s.xy - 0.5);
  return smoothstep(0.42, 0.49, max(e.x, e.y));
}
// One tap for things shaded per vertex.
float shadowTap(vec3 w){
  vec3 s = shadowCoord(w);
  float lit = step(s.z - uShadowP.y, texture2D(uShadow, s.xy).r);
  return mix(1.0, max(lit, shadowRim(s)), uShadowP.z);
}
// Four, weighted, for the ground, where a shadow's edge is there to be seen.
float shadowSoft(vec3 w){
  vec3 s = shadowCoord(w);
  vec2 g = s.xy*uShadowP.x - 0.5, i = floor(g), f = fract(g);
  vec2 a = (i + 0.5)/uShadowP.x; float px = 1.0/uShadowP.x, z = s.z - uShadowP.y;
  float lit = mix(
    mix(step(z, texture2D(uShadow, a).r), step(z, texture2D(uShadow, a + vec2(px,0.0)).r), f.x),
    mix(step(z, texture2D(uShadow, a + vec2(0.0,px)).r), step(z, texture2D(uShadow, a + px).r), f.x), f.y);
  return mix(1.0, max(lit, shadowRim(s)), uShadowP.z);
}

/* ---- light, and the finished picture ---- */
vec3 ambient(vec3 n){ return mix(uAmbGnd, uAmbSky, n.y*0.5 + 0.5); }
// Light on something small and thin enough to have no particular facing.
vec3 softLight(){ return uKeyCol*0.42 + uAmbSky*0.85 + uAmbGnd*0.15; }

// A filmic shoulder, so the sun can be far brighter than white and still land
// somewhere, then display gamma.
vec3 grade(vec3 c){
  c = max(c, 0.0) * uExposure;
  c = (c*(2.51*c + 0.03)) / (c*(2.43*c + 0.59) + 0.14);
  return pow(clamp(c, 0.0, 1.0), vec3(0.4545));
}
`;

// Half a level of noise under the last bit, for skies and for night, where eight
// bits would otherwise show their steps.
export const GLSL_DITHER = `
vec3 dither(vec3 c){
  float n = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  return c + (n - 0.5)/255.0;
}
`;

// A gust front crossing the field. The blades, the far hills, the trees and the
// water all read this one, so a gust is one thing wherever you look at it.
export const GLSL_GUST = `
float gustAt(vec2 p){
  float along = dot(p, uWind) - uGust.x, across = dot(p, vec2(-uWind.y, uWind.x));
  return smoothstep(0.30, 0.85, texture2D(uNoise, vec2(along*0.0078, across*0.0036)).b);
}
`;

// What stands in the sky far away: used by the dome, and by the lake to have
// something to reflect.
export const GLSL_CLOUDS = `
uniform sampler2D uRange;
vec4 clouds(vec3 d){
  float up = smoothstep(0.012, 0.15, d.y);
  if (up <= 0.0) return vec4(0.0);
  vec2 p = d.xz/(d.y + 0.16)*0.085 + uCloud.zw;
  vec2 toward = uKey.xz * 0.016;
  float fine = texture2D(uNoise, p*3.3 + 0.31 + uCloud.zw*0.6).g*0.7
             + texture2D(uNoise, p*9.1 + 0.17).g*0.3;
  float n  = texture2D(uNoise, p).r*0.66 + fine*0.34;
  float n2 = texture2D(uNoise, p + toward).r*0.66 + fine*0.34;
  float lo = 0.90 - uCloud.x*0.84;
  float body = smoothstep(lo, lo + 0.19, n);
  // thinner toward the light means this side is the lit one
  float lit = clamp(0.56 + (n - n2)*5.5 - body*0.30, 0.0, 1.0);
  // under a closed lid it is only thick and thin that show
  lit = clamp(lit + smoothstep(0.80, 1.0, uCloud.x)*(0.52 - n)*2.6, 0.0, 1.0);
  float mu = max(dot(d, uSun), 0.0);
  float mu8 = mu*mu; mu8 *= mu8; mu8 *= mu8;
  vec3 c = mix(uCloudDark, uCloudLit, lit);
  c += uGlow * mu8 * (1.15 - body) * 0.9;
  c *= 0.90 + 0.22*fine;
  return vec4(c, max(body, smoothstep(0.93, 1.0, uCloud.x)) * up);
}
vec3 rangeHeights(vec3 d){
  return texture2D(uRange, vec2(atan(d.z, d.x)*0.15915494, 0.5)).rgb;
}
`;
