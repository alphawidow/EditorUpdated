// Water and lava on the tiles that dip under the water line. Shared by the editor and the game.
// Each tile has a kind: 0 water, 1 lava, 2 pit (dry, can't walk), 3 dry floor (you can walk there).
import * as THREE from 'three';

export const WATER = 0, LAVA = 1, PIT = 2, DRY = 3;

const uTime = { value: 0 };
let lava = null, water = null;

const VERT = `
uniform float uTime;
varying vec3 vPos;
#include <fog_pars_vertex>
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  // slow, heavy swell
  wp.y += 0.035 * sin(wp.x * 1.3 + uTime * 0.7) * sin(wp.z * 1.1 - uTime * 0.55) + 0.02 * sin((wp.x + wp.z) * 2.3 + uTime * 0.9);
  vPos = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = `
uniform float uTime;
varying vec3 vPos;
#include <fog_pars_fragment>
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; } return s; }
void main() {
  vec2 p = vPos.xz * 0.52;
  float t = uTime * 0.07;
  // the flow folds over itself, which is what makes it read as thick liquid and not a sliding picture
  vec2 q = vec2(fbm(p + vec2(t, t * 0.6)), fbm(p + vec2(5.2, 1.3) - vec2(t * 0.7, t)));
  vec2 r = vec2(fbm(p + 2.6 * q + vec2(1.7, 9.2) + t * 0.9), fbm(p + 2.6 * q + vec2(8.3, 2.8) - t * 0.8));
  float n = fbm(p + 2.4 * r);
  float crust = smoothstep(0.38, 0.55, n);                          // cooling skin floating on top
  float rim = 1.0 - smoothstep(0.0, 0.09, abs(n - 0.43));            // bright edge round each plate
  float heat = smoothstep(0.25, 0.75, r.x);
  vec3 hot = mix(vec3(0.78, 0.13, 0.01), vec3(1.0, 0.44, 0.02), heat);
  vec3 skin = mix(vec3(0.16, 0.035, 0.015), vec3(0.34, 0.06, 0.015), fbm(p * 3.0 + r));
  vec3 col = mix(hot, skin, crust);
  col = mix(col, vec3(1.0, 0.6, 0.1), rim * 0.65);
  // slow bubbles
  vec2 c = floor(vPos.xz * 0.8), f = fract(vPos.xz * 0.8) - 0.5;
  float h = hash(c), life = fract(uTime * (0.09 + 0.08 * h) + h * 7.0);
  float d = length(f - (vec2(hash(c + 3.1), hash(c + 7.7)) - 0.5) * 0.5);
  float ring = (1.0 - smoothstep(0.0, 0.035, abs(d - life * 0.2))) * step(0.72, h) * (1.0 - life);
  col += vec3(0.9, 0.5, 0.12) * ring;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

export function lavaMaterial() {
  if (lava) return lava;
  lava = new THREE.ShaderMaterial({ uniforms: THREE.UniformsUtils.clone(THREE.UniformsLib.fog), vertexShader: VERT, fragmentShader: FRAG, fog: true });
  lava.uniforms.uTime = uTime;
  return lava;
}
export function waterMaterial() {
  return water || (water = new THREE.MeshPhongMaterial({ color: '#3d5f6a', specular: '#ffcf9a', shininess: 60, transparent: true, opacity: 0.86 }));
}
export function tick() { uTime.value = performance.now() / 1000; }

// Rectangles of tiles, each [x0, x1, z0, z1]. Lava is cut into half-metre steps so it can swell.
export function liquidMesh(rects, y, kind) {
  const step = kind === LAVA ? 0.5 : Infinity, pos = [], nor = [], idx = [];
  for (const [a, b, z, e] of rects) {
    const nx = step === Infinity ? 1 : Math.round((b - a) / step), nz = step === Infinity ? 1 : Math.round((e - z) / step), base = pos.length / 3;
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) { pos.push(a + (b - a) * i / nx, y, z + (e - z) * j / nz); nor.push(0, 1, 0); }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const o = base + j * (nx + 1) + i, u = o + nx + 1; idx.push(o, u, o + 1, u, u + 1, o + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, kind === LAVA ? lavaMaterial() : waterMaterial());
  if (kind === LAVA) m.onBeforeRender = tick;
  return m;
}

// All the water and lava of one map.
export function buildLiquids(map, liquid) {
  const out = new THREE.Group(), W = map.width, D = map.depth, W1 = W + 1, H = map.heights, wl = map.waterLevel;
  const L = liquid === undefined ? map.liquid : liquid;
  for (const kind of [WATER, LAVA]) {
    if (kind === LAVA && !L) continue;
    const rects = [];
    for (let z = 0; z < D; z++) {
      let start = -1;
      for (let x = 0; x <= W; x++) {
        const i = z * W1 + x;
        const wet = x < W && (L ? L[z * W + x] : 0) === kind && Math.min(H[i], H[i + 1], H[i + W1], H[i + W1 + 1]) < wl;
        if (wet && start < 0) start = x;
        if (!wet && start >= 0) { rects.push([start, x, z, z + 1]); start = -1; }
      }
    }
    if (rects.length) out.add(liquidMesh(rects, wl, kind));
  }
  return out;
}

// A flat frame round the map (the open sea past the edge, and the dark land under it).
export function frameMesh(W, D, y, pad, mat) {
  const pos = [], quad = (a, b, z, e) => pos.push(a, y, z, a, y, e, b, y, z, a, y, e, b, y, e, b, y, z);
  quad(-pad, W + pad, -pad, 0); quad(-pad, W + pad, D, D + pad); quad(-pad, 0, 0, D); quad(W, W + pad, 0, D);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}
