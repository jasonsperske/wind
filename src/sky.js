import * as THREE from 'three';
import { GLSL_AIR, GLSL_CLOUDS, GLSL_DITHER, skyUniforms } from './air.js';

// One dome holds everything out of reach: the gradient, clouds, sun, moon,
// stars, aurora, rainbow, and three mountain ranges.
//
// It is drawn last, pinned to the far plane, so the depth test throws away every
// pixel the ground, trees and grass already covered before any of this is
// computed. Skimming the grass that is more than half the screen.

export function createSky() {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: skyUniforms(),
    vertexShader: `
      varying vec3 vD;
      void main(){
        vD = position;
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = vec4(p.xy, p.w*0.999999, p.w);
      }`,
    fragmentShader: GLSL_AIR + GLSL_CLOUDS + GLSL_DITHER + `
      varying vec3 vD;

      float hash31(vec3 p){
        p = fract(p*0.1031); p += dot(p, p.zyx + 31.32);
        return fract((p.x + p.y)*p.z);
      }
      // One star per cell of a grid over the direction, somewhere inside its own
      // cell, most cells empty.
      vec3 stars(vec3 d){
        vec3 p = d*150.0, g = floor(p), f = fract(p);
        float h = hash31(g);
        // the milky way: a band of dust, and many more small stars in it
        float lane = dot(d, normalize(vec3(0.62, 0.42, -0.66)));
        float dust = exp(-lane*lane*16.0)
                   * (0.35 + texture2D(uNoise, d.xz*0.55 + d.y*0.3).r*1.1);
        vec3 c = vec3(0.040, 0.046, 0.070)*dust*dust;
        if (h > 0.985 - dust*0.018) {
          vec3 o = vec3(hash31(g + 1.7), hash31(g + 3.3), hash31(g + 5.9))*0.6 + 0.2;
          float size = hash31(g + 9.1); size *= size; size *= size;
          float m = smoothstep(0.13 + size*0.12, 0.0, length(f - o));
          float twinkle = 0.75 + 0.25*sin(uTime*2.1 + h*900.0);
          c += mix(vec3(0.72,0.82,1.0), vec3(1.0,0.86,0.70), hash31(g + 2.2))
             * m * (0.35 + size*3.2) * twinkle;
        }
        return c;
      }
      vec3 aurora(vec3 d){
        vec2 p = d.xz/(d.y + 0.35);
        float bend = texture2D(uNoise, p*0.05 + uTime*0.0011).b;
        float fold = texture2D(uNoise, vec2(p.x*0.07 + bend*0.35, p.y*0.045 - uTime*0.0016)).b;
        float curtain = smoothstep(0.13, 0.0, abs(fold - 0.5));
        float rays = 0.55 + 0.9*texture2D(uNoise, vec2(p.x*0.8 + bend*2.0, p.y*0.10 + uTime*0.006)).r;
        vec3 c = mix(vec3(0.05,0.62,0.30), vec3(0.34,0.12,0.56), smoothstep(0.22, 0.75, d.y));
        return c * curtain*curtain * rays * smoothstep(0.05, 0.25, d.y) * 0.55;
      }

      void main(){
        vec3 d = normalize(vD);
        vec3 c = skyBase(d);
        float mu = dot(d, uSun);

        // Which range is in the way, if any. Worked out first, because then
        // there is no need to look for stars behind a mountain.
        vec3 h = rangeHeights(d);
        float aa = max(fwidth(d.y), 0.0008);
        vec3 hit = smoothstep(h + aa, h - aa, vec3(d.y));
        float solid = max(hit.x, max(hit.y, hit.z));

        if (solid < 0.999) {
          if (uStars.x > 0.004) c += stars(d) * uStars.x * smoothstep(0.0, 0.22, d.y);
          if (uStars.y > 0.004) c += aurora(d) * uStars.y;

          if (uMoon.w > 0.004) {
            float md = dot(d, uMoon.xyz);
            float disc = smoothstep(0.99958, 0.99968, md);
            vec2 face = vec2(dot(d, normalize(vec3(uMoon.z, 0.0, -uMoon.x))), d.y - uMoon.y);
            float maria = smoothstep(0.35, 0.75, texture2D(uNoise, face*5.0 + 0.37).r);
            float halo = pow(max(md, 0.0), 900.0)*0.30 + pow(max(md, 0.0), 40.0)*0.030;
            c += vec3(0.62,0.74,1.0)*halo*uMoon.w;
            c = mix(c, vec3(1.5,1.46,1.34)*(1.0 - maria*0.45), disc*uMoon.w);
          }
          float sunDisc = smoothstep(0.99974, 0.99990, mu);
          c += (uKeyCol*7.0 + uGlow*3.0) * sunDisc * uStars.w;

          vec4 k = clouds(d);
          c = mix(c, k.rgb, k.a*0.94);

          if (uStars.z > 0.004) {
            // 42 degrees out from the point opposite the sun, red outermost;
            // a fainter one at 51 the other way about
            float a = degrees(acos(clamp(-mu, -1.0, 1.0)));
            float b1 = (a - 40.4)/2.6, b2 = (53.5 - a)/3.6;
            vec3 bow = max(1.0 - 9.0*pow(vec3(b1) - vec3(0.80,0.50,0.22), vec3(2.0)), 0.0)
                     + max(1.0 - 9.0*pow(vec3(b2) - vec3(0.80,0.50,0.22), vec3(2.0)), 0.0)*0.28;
            c += bow * uStars.z * 0.30 * (uKeyCol*0.2 + 0.25) * smoothstep(0.0, 0.10, d.y);
            c *= 1.0 + 0.06*uStars.z*(1.0 - smoothstep(39.0, 41.0, a));
          }
        }

        if (solid > 0.001) {
          // the nearest range that covers this pixel, and how near it is
          float l = hit.z > 0.5 ? 2.0 : hit.y > 0.5 ? 1.0 : 0.0;
          float top = l > 1.5 ? h.z : l > 0.5 ? h.y : h.x;
          float az = atan(d.z, d.x);
          // Relief from the difference between the rock here and the rock a
          // little toward the light, which is all a hillside is from this far.
          // A whole number of tiles goes round the circle, and the mip level is
          // given, because the bearing jumps where the circle closes.
          float turn = az*0.15915494;
          vec2 p = vec2(turn*9.0 + l*0.37, d.y*0.95 + l*0.21);
          vec2 q = vec2(turn*26.0 + d.y*1.3, d.y*3.2 + l*0.4);
          float side = clamp((uKey.z*d.x - uKey.x*d.z)*2.5, -1.0, 1.0);
          float r = texture2DLodEXT(uNoise, p, 0.5).r + texture2DLodEXT(uNoise, q, 1.0).g*0.30;
          float r2 = texture2DLodEXT(uNoise, p + vec2(0.017*side, 0.007), 0.5).r
                   + texture2DLodEXT(uNoise, q + vec2(0.022*side, 0.012), 1.0).g*0.30;
          float face = clamp(0.46 + (r - r2)*4.2, 0.0, 1.0);
          vec3 rock = mix(vec3(0.075,0.085,0.10), vec3(0.15,0.145,0.14), r*0.7);
          rock = mix(rock, vec3(0.050,0.082,0.040), l > 1.5 ? 0.85 : 0.0);
          // snow holds on the high shoulders and slides off the steep dark faces
          float line = mix(0.085, 0.030, uGround.y) + (r - 0.7)*0.06;
          float snow = smoothstep(line, line + 0.05, d.y)*smoothstep(0.24, 0.52, face + 0.12);
          rock = mix(rock, vec3(0.70,0.76,0.84), snow*(l > 1.5 ? uGround.y : 1.0));
          vec3 m = rock*(uKeyCol*face*face*1.15 + uAmbSky*0.9);
          // the air in front of them: more for the far ones, more at their feet,
          // and all of it when the weather has closed in
          float feet = exp(-max(d.y, 0.0)*(20.0 - l*4.0));
          float air = mix(0.70 - l*0.15, 1.0, feet);
          air = mix(air, 1.0, clamp(uHaze.x*150.0 - 0.23, 0.0, 1.0));
          m = mix(m, airColour(d), air);
          c = mix(c, m, solid);
        }
        // Thick weather is overhead as well as in front of you.
        float close = clamp(uHaze.x*130.0 - 0.21, 0.0, 1.0);
        c = mix(c, airColour(d), close*exp(-max(d.y, 0.0)*mix(9.0, 0.7, close)));
        gl_FragColor = vec4(dither(grade(c)), 1.0);
      }`,
  });
  material.extensions.derivatives = true;

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(10, 24, 16), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 100;
  return { mesh, material };
}
