// Building blocks, shared by the editor and the game.
// A loose block is named by what it is:  blk:<shape>:<texture>:<tint>:<w>:<h>:<d>
// A saved object is named obj:<slug> and is described in world/full/blocks.json.
import * as THREE from 'three';
import { mergeGeometries } from './addons/utils/BufferGeometryUtils.js';

export const SHAPES = [['cube', 'Block'], ['cylinder', 'Pillar'], ['wedge', 'Ramp'], ['stairs', 'Stairs'], ['arch', 'Arch'], ['cone', 'Spike'], ['rubble', 'Rubble'], ['door', 'Round-top']];
export const FACES = [['all', 'All faces'], ['top', 'Top'], ['bottom', 'Bottom'], ['sides', 'All sides'], ['front', 'Front'], ['back', 'Back'], ['left', 'Left'], ['right', 'Right']];
export const BUILTIN_TEXTURES = [['plain', 'Plain'], ['cobble', 'Cobblestone'], ['dirt', 'Dirt'], ['planks', 'Planks'], ['grass', 'Grass'], ['moss', 'Roof tiles'],
  ['brick_red', 'Single red brick'], ['stone_grey', 'Single grey stone'], ['sandstone', 'Single sandstone'], ['stone_mossy', 'Single mossy stone'], ['basalt', 'Single basalt']];
// Pictures of one whole brick or stone. They live in the textures folder next to this file.
export const BRICK_TEXTURES = ['brick_red', 'stone_grey', 'sandstone', 'stone_mossy', 'basalt'];
export const library = { version: 1, textures: {}, objects: {}, blocks: {}, ground: [null, null, null, null], models: {} };
export function setLibrary(data) {
  library.textures = { ...library.textures, ...((data && data.textures) || {}) };
  library.objects = { ...library.objects, ...((data && data.objects) || {}) };
  library.blocks = { ...library.blocks, ...((data && data.blocks) || {}) };
  ((data && data.ground) || []).forEach((g, i) => { if (g && i < 4) library.ground[i] = g; });
}

export const isBlockId = (n) => typeof n === 'string' && n.startsWith('blk:');
export const isObjectId = (n) => typeof n === 'string' && n.startsWith('obj:');
export const isOurs = (n) => isBlockId(n) || isObjectId(n) || Object.prototype.hasOwnProperty.call(library.models, n);
const clean = (v) => Math.round(Math.min(20, Math.max(0.05, Number(v) || 1)) * 100) / 100;
// A plain block is described by its name. One with face textures, pulled corners or holes is kept in the library.
export function blockId(b) {
  const plain = [clean(b.w), clean(b.h), clean(b.d)], color = String(b.color || '#ffffff').replace('#', '');
  const faces = b.faces && Object.keys(b.faces).length ? b.faces : null;
  const corners = b.corners && b.corners.some((c) => c.some((v) => v)) ? b.corners : null;
  const cuts = b.cuts && b.cuts.length ? b.cuts : null;
  // a brick cut out of a wall remembers where it sat, so it keeps its bit of the wall's picture
  const off = b.shape === 'brick' && b.off ? b.off.map((v) => Math.round((((v % 2) + 2) % 2) * 100) / 100) : null;
  const clip = b.clip || null; // a brick trimmed to the shape it was part of
  if (!faces && !corners && !cuts && !clip) return ['blk', b.shape, b.tex, color, ...plain, ...(off || [])].join(':');
  const def = { shape: b.shape, tex: b.tex, color: '#' + color, w: plain[0], h: plain[1], d: plain[2] };
  if (faces) def.faces = faces;
  if (corners) def.corners = corners;
  if (cuts) def.cuts = cuts;
  if (off) def.off = off;
  if (clip) def.clip = clip;
  const text = JSON.stringify(def);
  let h = 5381; for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  const key = h.toString(36) + text.length.toString(36);
  library.blocks[key] = def;
  return 'blk:x:' + key;
}
export function parseBlock(id) {
  const [, shape, tex, color, w, h, d, ox, oy, oz] = id.split(':');
  if (shape === 'x') {
    const def = library.blocks[tex];
    if (!def) throw new Error('this block is not in blocks.json');
    return structuredClone(def);
  }
  return { shape, tex, color: '#' + color, w: +w, h: +h, d: +d, ...(ox !== undefined ? { off: [+ox, +oy, +oz] } : {}) };
}

// ---------- shapes, standing on y = 0, centred on x and z
function extrude(points, depth, holes = []) {
  const s = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const h of holes) s.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false });
  g.translate(0, 0, -depth / 2);
  return g;
}
function shapeGeometry({ shape, w, h, d }) {
  let g;
  if (shape === 'cylinder') { g = new THREE.CylinderGeometry(0.5, 0.5, 1, 12); g.scale(w, h, d); g.translate(0, h / 2, 0); }
  else if (shape === 'cone') { g = new THREE.ConeGeometry(0.5, 1, 8); g.scale(w, h, d); g.translate(0, h / 2, 0); }
  else if (shape === 'wedge') g = extrude([[-w / 2, 0], [w / 2, 0], [w / 2, h]], d);
  else if (shape === 'stairs') {
    const n = Math.max(2, Math.round(h / 0.25)), pts = [[-w / 2, 0], [w / 2, 0], [w / 2, h]];
    for (let i = n - 1; i >= 0; i--) { pts.push([-w / 2 + (w * i) / n, (h * (i + 1)) / n]); if (i) pts.push([-w / 2 + (w * i) / n, (h * i) / n]); }
    g = extrude(pts, d);
  } else if (shape === 'arch') {
    // one outline: up a leg, over the opening, down the other leg
    const r = Math.max(0.05, w / 2 - Math.min(0.4, w * 0.18)), spring = Math.max(0.05, h - r - Math.min(0.35, h * 0.14)), rise = Math.min(r, h - spring - 0.05);
    const pts = [[-w / 2, 0], [-r, 0], [-r, spring]];
    for (let i = 1; i < 10; i++) { const a = Math.PI - (Math.PI * i) / 10; pts.push([Math.cos(a) * r, spring + Math.sin(a) * rise]); }
    pts.push([r, spring], [r, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]);
    g = extrude(pts, d);
  } else if (shape === 'door') g = extrude(doorOutline(w, h), d);
  else if (shape === 'rubble') {
    g = new THREE.DodecahedronGeometry(0.5, 0);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { // same corner always moves the same way, so there are no gaps
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), n = Math.sin(x * 91.3 + y * 47.7 + z * 13.1) * 43758.5453, k = 0.75 + (n - Math.floor(n)) * 0.4;
      p.setXYZ(i, x * k, y * k, z * k);
    }
    g.computeBoundingBox();
    const b = g.boundingBox, size = b.getSize(new THREE.Vector3()), mid = b.getCenter(new THREE.Vector3());
    g.translate(-mid.x, -b.min.y, -mid.z); g.scale(w / size.x, h / size.y, d / size.z);
  } else { g = new THREE.BoxGeometry(w, h, d); g.translate(0, h / 2, 0); }
  if (g.index) g = g.toNonIndexed();
  const pos = Array.from(g.attributes.position.array);
  g.dispose();
  return pos;
}
function doorOutline(w, h) {
  const r = w / 2, rise = Math.min(r, h * 0.45), spring = h - rise, pts = [[-r, 0], [r, 0], [r, spring]];
  for (let i = 1; i < 10; i++) { const a = (Math.PI * i) / 10; pts.push([Math.cos(a) * r, spring + Math.sin(a) * rise]); }
  pts.push([-r, spring]);
  return pts;
}

// Pulled corners: the eight corners of the block's box move, and everything inside follows.
// Corner number = 1 if right, + 2 if top, + 4 if front.
function distort(pos, { w, h, d, corners }) {
  if (!corners) return pos;
  for (let i = 0; i < pos.length; i += 3) {
    const u = pos[i] / w + 0.5, v = pos[i + 1] / h, t = pos[i + 2] / d + 0.5, move = [0, 0, 0];
    for (let c = 0; c < 8; c++) {
      const k = (c & 1 ? u : 1 - u) * (c & 2 ? v : 1 - v) * (c & 4 ? t : 1 - t);
      for (let a = 0; a < 3; a++) move[a] += corners[c][a] * k;
    }
    for (let a = 0; a < 3; a++) pos[i + a] += move[a];
  }
  return pos;
}

// ---------- cutting one solid out of another (the usual split-by-planes method)
const EPS = 1e-5;
const poly = (vs) => {
  const n = new THREE.Vector3().subVectors(vs[1], vs[0]).cross(new THREE.Vector3().subVectors(vs[2], vs[0]));
  if (n.lengthSq() < 1e-14) return null;
  n.normalize();
  return { vs, n, w: n.dot(vs[0]) };
};
const flip = (p) => ({ vs: p.vs.slice().reverse(), n: p.n.clone().negate(), w: -p.w });
function split(plane, p, coFront, coBack, front, back) {
  let type = 0;
  const types = p.vs.map((v) => { const t = plane.n.dot(v) - plane.w, k = t < -EPS ? 2 : t > EPS ? 1 : 0; type |= k; return k; });
  if (type === 0) (plane.n.dot(p.n) > 0 ? coFront : coBack).push(p);
  else if (type === 1) front.push(p);
  else if (type === 2) back.push(p);
  else {
    const f = [], b = [];
    for (let i = 0; i < p.vs.length; i++) {
      const j = (i + 1) % p.vs.length, ti = types[i], tj = types[j], vi = p.vs[i], vj = p.vs[j];
      if (ti !== 2) f.push(vi);
      if (ti !== 1) b.push(vi);
      if ((ti | tj) === 3) {
        const v = vi.clone().lerp(vj, (plane.w - plane.n.dot(vi)) / plane.n.dot(new THREE.Vector3().subVectors(vj, vi)));
        f.push(v); b.push(v);
      }
    }
    if (f.length > 2) front.push({ ...p, vs: f });
    if (b.length > 2) back.push({ ...p, vs: b });
  }
}
class Node {
  constructor(list) { this.plane = null; this.front = null; this.back = null; this.polys = []; if (list) this.build(list); }
  invert() {
    this.polys = this.polys.map(flip);
    if (this.plane) this.plane = { n: this.plane.n.clone().negate(), w: -this.plane.w };
    if (this.front) this.front.invert();
    if (this.back) this.back.invert();
    [this.front, this.back] = [this.back, this.front];
  }
  clip(list) {
    if (!this.plane) return list.slice();
    let f = [], b = [];
    for (const p of list) split(this.plane, p, f, b, f, b);
    if (this.front) f = this.front.clip(f);
    b = this.back ? this.back.clip(b) : [];
    return f.concat(b);
  }
  clipTo(other) { this.polys = other.clip(this.polys); if (this.front) this.front.clipTo(other); if (this.back) this.back.clipTo(other); }
  all() { return this.polys.concat(this.front ? this.front.all() : [], this.back ? this.back.all() : []); }
  build(list) {
    if (!list.length) return;
    if (!this.plane) this.plane = { n: list[0].n.clone(), w: list[0].w };
    const f = [], b = [];
    for (const p of list) split(this.plane, p, this.polys, this.polys, f, b);
    if (f.length) (this.front || (this.front = new Node())).build(f);
    if (b.length) (this.back || (this.back = new Node())).build(b);
  }
}
function toPolys(pos) {
  const out = [];
  for (let i = 0; i < pos.length; i += 9) {
    const p = poly([0, 3, 6].map((k) => new THREE.Vector3(pos[i + k], pos[i + k + 1], pos[i + k + 2])));
    if (p) out.push(p);
  }
  return out;
}
function subtract(pos, cutter) {
  const a = new Node(toPolys(pos)), b = new Node(toPolys(cutter));
  a.invert(); a.clipTo(b); b.clipTo(a); b.invert(); b.clipTo(a); b.invert(); a.build(b.all()); a.invert();
  const out = [];
  for (const p of a.all()) for (let i = 2; i < p.vs.length; i++) for (const v of [p.vs[0], p.vs[i - 1], p.vs[i]]) out.push(v.x, v.y, v.z);
  return out;
}
// The part two solids share.
function intersect(pos, other) {
  const a = new Node(toPolys(pos)), b = new Node(toPolys(other));
  a.invert(); b.clipTo(a); b.invert(); a.clipTo(b); b.clipTo(a); a.build(b.all()); a.invert();
  const out = [];
  for (const p of a.all()) for (let i = 2; i < p.vs.length; i++) for (const v of [p.vs[0], p.vs[i - 1], p.vs[i]]) out.push(v.x, v.y, v.z);
  return out;
}
export function blockPositions(b) {
  let pos = distort(shapeGeometry(b), b);
  for (const c of b.cuts || []) {
    const tool = distort(shapeGeometry(c), c), m = new THREE.Matrix4().fromArray(c.m), v = new THREE.Vector3();
    // a hair bigger than drawn, so a doorway that stops exactly at the floor really goes through
    for (let i = 0; i < tool.length; i += 3) {
      v.set(tool[i] * 1.004, (tool[i + 1] - c.h / 2) * 1.004 + c.h / 2, tool[i + 2] * 1.004).applyMatrix4(m);
      tool[i] = v.x; tool[i + 1] = v.y; tool[i + 2] = v.z;
    }
    pos = subtract(pos, tool);
  }
  if (b.clip) {
    const shape = blockPositions(b.clip), m = new THREE.Matrix4().fromArray(b.clip.m), v = new THREE.Vector3(), h = b.clip.h;
    for (let i = 0; i < shape.length; i += 3) { // a hair bigger, so faces that line up do not fight
      v.set(shape[i] * 1.002, (shape[i + 1] - h / 2) * 1.002 + h / 2, shape[i + 2] * 1.002).applyMatrix4(m);
      shape[i] = v.x; shape[i + 1] = v.y; shape[i + 2] = v.z;
    }
    pos = intersect(pos, shape);
  }
  return pos;
}

const textures = new Map(), materials = new Map();
async function textureFor(tex, builtins) {
  if (tex === 'plain') return null;
  if (textures.has(tex)) return textures.get(tex);
  if (builtins[tex]) return builtins[tex];
  const own = BRICK_TEXTURES.includes(tex) ? new URL('./textures/' + tex + '.jpg', import.meta.url).href : library.textures[tex] && library.textures[tex].data;
  if (!own) return null;
  const loading = new THREE.TextureLoader().loadAsync(own).then((t) => { t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; return t; });
  textures.set(tex, loading);
  return loading;
}
async function materialFor(tex, color, builtins) {
  const key = tex + '|' + color;
  if (!materials.has(key)) {
    materials.set(key, textureFor(tex, builtins).then((map) => {
      const m = new THREE.MeshLambertMaterial({ map, color: new THREE.Color(color), side: THREE.DoubleSide });
      m.userData.hm = true;
      return m;
    }));
  }
  return materials.get(key);
}

export async function buildBlock(id, builtins) {
  const b = parseBlock(id), pos = blockPositions(b), group = new THREE.Group(), faces = b.faces || {};
  // Sort the triangles by which way they face, so each side can have its own picture.
  const byTex = new Map(), A = new THREE.Vector3(), B_ = new THREE.Vector3(), C = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < pos.length; i += 9) {
    A.fromArray(pos, i); B_.fromArray(pos, i + 3); C.fromArray(pos, i + 6);
    n.subVectors(C, B_).cross(A.clone().sub(B_)).normalize();
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    const up = ay >= ax - 1e-4 && ay >= az - 1e-4, side = up ? (n.y > 0 ? 'top' : 'bottom') : ax >= az ? (n.x > 0 ? 'right' : 'left') : n.z > 0 ? 'front' : 'back';
    const tex = faces[side] || b.tex;
    if (!byTex.has(tex)) byTex.set(tex, { p: [], n: [], uv: [] });
    const out = byTex.get(tex);
    for (const v of [A, B_, C]) {
      out.p.push(v.x, v.y, v.z); out.n.push(n.x, n.y, n.z);
      let [u, w] = up ? [v.x, v.z] : ax >= az ? [v.z, v.y] : [v.x, v.y];
      if (b.shape === 'brick' && !b.off) { // one whole picture on every face of a brick
        if (up && b.d > b.w) [u, w] = [w, u];
        const across = up ? Math.max(b.w, b.d) : ax >= az ? b.d : b.w;
        out.uv.push(u / across + 0.5, up ? w / Math.min(b.w, b.d) + 0.5 : w / b.h);
        continue;
      }
      // pictures repeat every 2 metres, so big blocks don't look stretched
      if (b.off) [u, w] = up ? [v.x + b.off[0], v.z + b.off[2]] : ax >= az ? [v.z + b.off[2], v.y + b.off[1]] : [v.x + b.off[0], v.y + b.off[1]];
      out.uv.push(u / 2, w / 2);
    }
  }
  for (const [tex, out] of byTex) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(out.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(out.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(out.uv, 2));
    group.add(new THREE.Mesh(g, await materialFor(tex, b.color, builtins)));
  }
  return group;
}

// Which ground a cut or pulled block really stands on, as a few flat rectangles (so doorways stay open).
export function footprint(b) {
  const pos = blockPositions(b), tris = toPolys(pos);
  if (!tris.length) return [];
  const box = new THREE.Box3().setFromArray(pos), step = 0.125;
  const nx = Math.min(200, Math.ceil((box.max.x - box.min.x) / step)), nz = Math.min(200, Math.ceil((box.max.z - box.min.z) / step));
  const sx = (box.max.x - box.min.x) / nx, sz = (box.max.z - box.min.z) / nz;
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, 1, 0)), hit = new THREE.Vector3(), rows = [], done = [];
  for (let k = 0; k < nz; k++) {
    let run = null;
    for (let i = 0; i <= nx; i++) {
      let span = null;
      if (i < nx) {
        ray.origin.set(box.min.x + (i + 0.503) * sx, box.min.y - 1, box.min.z + (k + 0.497) * sz);
        const ys = [];
        for (const t of tris) if (ray.intersectTriangle(t.vs[0], t.vs[1], t.vs[2], false, hit)) ys.push(hit.y);
        ys.sort((p, q) => p - q);
        // solid stretches between going in and coming out; keep the part a person would bump into
        for (let j = 0; j + 1 < ys.length; j += 2) {
          const y0 = ys[j], y1 = ys[j + 1];
          if (y1 - y0 < 0.01 || y1 <= 0.45 || y0 >= 1.6) continue;
          span = span ? [Math.min(span[0], y0), Math.max(span[1], y1)] : [y0, y1];
        }
      }
      const key = span ? 1 : null;
      if (run && run.key !== key) { rows.push(run); run = null; }
      if (span) { if (!run) run = { key, a: i, b: i, k, y0: span[0], y1: span[1] }; else { run.b = i; run.y0 = Math.min(run.y0, span[0]); run.y1 = Math.max(run.y1, span[1]); } }
    }
  }
  for (const r of rows) {
    const same = done.find((q) => q.a === r.a && q.b === r.b && q.key === r.key && q.k1 === r.k - 1);
    if (same) { same.k1 = r.k; same.y0 = Math.min(same.y0, r.y0); same.y1 = Math.max(same.y1, r.y1); }
    else done.push({ ...r, k0: r.k, k1: r.k });
  }
  return done.map((q) => ({ x: box.min.x + ((q.a + q.b + 1) / 2) * sx, z: box.min.z + ((q.k0 + q.k1 + 1) / 2) * sz, rot: 0, // trimmed a little, so a doorway a person fits through also lets them through on the tile map
    w: Math.max(0.05, (q.b - q.a + 1) * sx - 0.24), d: (q.k1 - q.k0 + 1) * sz, y0: q.y0, y1: q.y1 }));
}

// Plain float copy of an attribute (game models are stored in a packed form that can't be moved directly).
function floats(attr, size, count, fill) {
  const out = new Float32Array(count * size);
  for (let i = 0; i < count; i++) for (let k = 0; k < size; k++) out[i * size + k] = attr ? attr.getComponent(i, k) : fill;
  return new THREE.BufferAttribute(out, size);
}
// Glue the parts of a saved object into one mesh per material, so a 100-block wall draws like one thing.
// partsOf(name) gives [{ geo, mat, local }] for a model that is already loaded.
export function assemble(def, partsOf) {
  const byMat = new Map(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (const part of def.parts) {
    m.compose(new THREE.Vector3(part.x, part.y, part.z), q.setFromEuler(e.set(part.tiltX || 0, part.rot || 0, part.tiltZ || 0, 'YXZ')), new THREE.Vector3(...(part.s || [1, 1, 1])));
    for (const { geo, mat, local } of partsOf(part.m) || []) {
      if (mat.visible === false) continue;
      const src = geo.index ? geo.toNonIndexed() : geo, n = src.attributes.position.count, g = new THREE.BufferGeometry();
      g.setAttribute('position', floats(src.attributes.position, 3, n, 0));
      g.setAttribute('normal', floats(src.attributes.normal, 3, n, 0));
      g.setAttribute('uv', floats(src.attributes.uv, 2, n, 0));
      if (mat.vertexColors) g.setAttribute('color', floats(src.attributes.color, 3, n, 1));
      g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(m, local));
      if (!byMat.has(mat)) byMat.set(mat, []);
      byMat.get(mat).push(g);
    }
  }
  const group = new THREE.Group();
  for (const [mat, list] of byMat) { mat.userData.hm = true; group.add(new THREE.Mesh(mergeGeometries(list, false), mat)); }
  return group;
}

// ---------- your own ground textures: four slots, each painted as its own blend layer
const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
white.needsUpdate = true;
const groundUniforms = [0, 1, 2, 3].map(() => ({ tex: { value: white }, per: { value: 1 }, data: null }));
export const hasGround = () => library.ground.some(Boolean);
export async function loadGround() {
  await Promise.all(library.ground.map(async (g, i) => {
    const u = groundUniforms[i];
    if (!g) return;
    u.per.value = 2.2 / Math.max(0.25, g.size || 2.2); // the ground's own picture coordinates repeat every 2.2 m
    if (u.data === g.data) return;
    u.data = g.data;
    const t = await new THREE.TextureLoader().loadAsync(g.data);
    t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
    u.tex.value = t;
  }));
}
// Adds the four layers to a ground shader. The shader needs an attribute "cust" with one weight per slot.
export function groundShader(sh) {
  let head = 'varying vec4 vCust;\n', body = '';
  groundUniforms.forEach((u, i) => {
    sh.uniforms['custMap' + i] = u.tex; sh.uniforms['custPer' + i] = u.per;
    head += 'uniform sampler2D custMap' + i + ';\nuniform float custPer' + i + ';\n';
    body += 'groundC = mix(groundC, texture2D(custMap' + i + ', vMapUv * custPer' + i + ').rgb, vCust[' + i + ']);\n';
  });
  sh.vertexShader = 'attribute vec4 cust;\nvarying vec4 vCust;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvCust = cust;');
  sh.fragmentShader = head + sh.fragmentShader.replace('diffuseColor.rgb *= groundC;', body + 'diffuseColor.rgb *= groundC;');
}

// ---------- models you imported, written in a form the game can read
const toB64 = (arr) => { const u = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); };
const fromB64 = (s) => { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Float32Array(u.buffer); };
function packTexture(t) {
  const img = t && t.image;
  if (!img || !img.width || img.data) return null;
  const k = Math.min(1, 512 / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return { data: c.toDataURL('image/webp', 0.9), flipY: t.flipY, wrapS: t.wrapS, wrapT: t.wrapT, repeat: t.repeat.toArray(), offset: t.offset.toArray() };
}
export function packModel(parts) {
  return parts.map(({ geo, mat, local }) => {
    const g = geo.index ? geo.toNonIndexed() : geo.clone(), n = g.attributes.position.count;
    const out = { pos: null, nrm: null, color: '#' + (mat.color ? mat.color.getHexString() : 'ffffff'), side: mat.side };
    const world = new THREE.BufferGeometry();
    world.setAttribute('position', floats(g.attributes.position, 3, n, 0));
    world.setAttribute('normal', floats(g.attributes.normal, 3, n, 0));
    world.applyMatrix4(local);
    out.pos = toB64(world.attributes.position.array); out.nrm = toB64(world.attributes.normal.array);
    if (g.attributes.uv) out.uv = toB64(floats(g.attributes.uv, 2, n, 0).array);
    if (mat.vertexColors && g.attributes.color) out.col = toB64(floats(g.attributes.color, 3, n, 1).array);
    const map = packTexture(mat.map), glow = packTexture(mat.emissiveMap);
    if (map) out.map = map;
    if (mat.emissive && mat.emissive.getHex()) { out.emissive = '#' + mat.emissive.getHexString(); if (glow) out.glow = glow; }
    if (mat.transparent) { out.transparent = true; out.opacity = mat.opacity; }
    if (mat.alphaTest) out.alphaTest = mat.alphaTest;
    return out;
  });
}
async function unpackTexture(p) {
  const t = await new THREE.TextureLoader().loadAsync(p.data);
  t.colorSpace = THREE.SRGBColorSpace; t.flipY = p.flipY; t.wrapS = p.wrapS; t.wrapT = p.wrapT; t.repeat.fromArray(p.repeat); t.offset.fromArray(p.offset);
  return t;
}
export async function unpackModel(parts) {
  const group = new THREE.Group();
  for (const p of parts) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(fromB64(p.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(fromB64(p.nrm), 3));
    if (p.uv) g.setAttribute('uv', new THREE.BufferAttribute(fromB64(p.uv), 2));
    if (p.col) g.setAttribute('color', new THREE.BufferAttribute(fromB64(p.col), 3));
    const m = new THREE.MeshLambertMaterial({ color: p.color, side: p.side, vertexColors: !!p.col, transparent: !!p.transparent, opacity: p.opacity ?? 1, alphaTest: p.alphaTest || 0 });
    if (p.map) m.map = await unpackTexture(p.map);
    if (p.emissive) { m.emissive.set(p.emissive); if (p.glow) m.emissiveMap = await unpackTexture(p.glow); }
    m.userData.hm = true;
    group.add(new THREE.Mesh(g, m));
  }
  return group;
}
