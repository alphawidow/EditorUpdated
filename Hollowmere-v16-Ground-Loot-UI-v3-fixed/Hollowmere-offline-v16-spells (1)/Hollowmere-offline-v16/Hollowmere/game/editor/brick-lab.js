// "Brick it": turn blocks into bricks, knock them about with real physics, and freeze the result as one object.
import * as THREE from 'three';
import * as B from './blocks.js';
import { slugify, addTexture } from './blocks-editor.js';

const MAX = 5000;

// Bricks filed by where they are, so big walls do not compare every brick with every other one.
function grid() {
  const cells = new Map();
  const each = (box, fn) => {
    for (let i = Math.floor(box.min.x); i <= Math.floor(box.max.x); i++) for (let j = Math.floor(box.min.y); j <= Math.floor(box.max.y); j++) for (let k = Math.floor(box.min.z); k <= Math.floor(box.max.z); k++) fn(i + ',' + j + ',' + k);
  };
  return {
    add(item, box) { each(box, (key) => { let l = cells.get(key); if (!l) cells.set(key, (l = [])); l.push(item); }); },
    near(box) { const out = new Set(); each(box, (key) => { const l = cells.get(key); if (l) for (const it of l) out.add(it); }); return out; },
  };
}
let open = false;

// The solid blocks behind a selection: loose blocks, and saved objects that are made only of blocks.
function partsOfObject(o) {
  if (B.isBlockId(o.model)) return [{ id: o.model, m: null }];
  if (!B.isObjectId(o.model)) return null;
  const def = B.library.objects[o.model.slice(4)];
  if (!def || !def.parts.length || !def.parts.every((p) => B.isBlockId(p.m))) return null;
  return def.parts.map((p) => ({ id: p.m, m: new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y, p.z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(p.tiltX || 0, p.rot || 0, p.tiltZ || 0, 'YXZ')), new THREE.Vector3(...(p.s || [1, 1, 1]))) }));
}
export const canBrick = (sel) => sel.length > 0 && sel.every((o) => partsOfObject(o));

function collectSolids(world, targets) {
  const out = [];
  for (const o of targets) {
    const om = world.objMatrix(o).clone();
    om.elements[13] += 0.02; // objects sit a touch into the ground
    for (const part of partsOfObject(o)) {
      const m = part.m ? om.clone().multiply(part.m) : om.clone();
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      m.decompose(pos, q, s);
      const b = B.parseBlock(part.id), v = B.blockPositions(b).slice();
      for (let i = 0; i < v.length; i += 3) { v[i] *= s.x; v[i + 1] *= s.y; v[i + 2] *= s.z; }
      const tris = [];
      for (let i = 0; i < v.length; i += 9) tris.push([0, 3, 6].map((k) => new THREE.Vector3(v[i + k], v[i + k + 1], v[i + k + 2])));
      const box = new THREE.Box3().setFromArray(v), hollow = (b.cuts || []).find((c) => c.hollow);
      if (hollow && b.shape !== 'cylinder' && b.shape !== 'door' && !b.corners) { // one slab for each wall
        const tx = hollow.hollow * s.x, tz = hollow.hollow * s.z, ty = hollow.hollow * s.y, { min: a, max: z } = box;
        const slab = (x0, y0, z0, x1, y1, z1) => out.push({ b, pos, q, s, tris, box: new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)) });
        slab(a.x, a.y, a.z, z.x, z.y, a.z + tz); slab(a.x, a.y, z.z - tz, z.x, z.y, z.z);
        slab(a.x, a.y, a.z + tz, a.x + tx, z.y, z.z - tz); slab(z.x - tx, a.y, a.z + tz, z.x, z.y, z.z - tz);
        slab(a.x + tx, a.y, a.z + tz, z.x - tx, a.y + ty, z.z - tz);
        if (!hollow.open) slab(a.x + tx, z.y - ty, a.z + tz, z.x - tx, z.y, z.z - tz);
      } else out.push({ b, pos, q, s, tris, box });
    }
  }
  return out;
}
const rayUp = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0.0137, 1, 0.0071).normalize()), hitAt = new THREE.Vector3();
function inside(solid, p) {
  rayUp.origin.copy(p);
  const d = [];
  for (const t of solid.tris) if (rayUp.intersectTriangle(t[0], t[1], t[2], false, hitAt)) d.push(hitAt.distanceTo(p));
  d.sort((a, b) => a - b);
  return d.filter((v, i) => !i || v - d[i - 1] > 1e-5).length % 2 === 1;
}
// Lay staggered courses through each block and keep the bricks whose middle is inside it (so holes stay holes).
const probeAt = new THREE.Vector3();
function volume(p) {
  let v = 0;
  for (let i = 0; i + 8 < p.length; i += 9) v += p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7]) - p[i + 1] * (p[i + 3] * p[i + 8] - p[i + 5] * p[i + 6]) + p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6]);
  return Math.abs(v) / 6;
}
function layBricks(solids, len) {
  const out = [], filed = grid(), probe = new THREE.Box3();
  let count = 0;
  for (const so of solids) {
    const size = so.box.getSize(new THREE.Vector3()), min = so.box.min, alongX = size.x >= size.z;
    const L = alongX ? size.x : size.z, T = alongX ? size.z : size.x;
    const nr = Math.max(1, Math.round(size.y / (len / 2))), H = size.y / nr;
    const nd = Math.max(1, Math.round(T / (len / 2))), D = T / nd;
    const nl = Math.max(1, Math.round(L / len)), W = L / nl;
    count += nr * nd * (nl + 1);
    if (count > MAX * 3) return null;
    for (let r = 0; r < nr; r++) for (let k = 0; k < nd; k++) {
      const cuts = [0];
      for (let x = (r + k) % 2 && L > W * 0.75 ? W / 2 : W; x < L - 0.01; x += W) cuts.push(x);
      cuts.push(L);
      for (let i = 0; i + 1 < cuts.length; i++) {
        const l = cuts[i + 1] - cuts[i], a = cuts[i] + l / 2, t = D * (k + 0.5);
        const local = new THREE.Vector3(min.x + (alongX ? a : t), min.y + H * (r + 0.5), min.z + (alongX ? t : a));
        const sz = alongX ? [l, H, D] : [D, H, l];
        let filled = 0;
        for (const fx of [-0.47, 0, 0.47]) for (const fy of [-0.47, 0, 0.47]) for (const fz of [-0.47, 0, 0.47]) if (inside(so, probeAt.set(local.x + fx * sz[0], local.y + fy * sz[1], local.z + fz * sz[2]))) filled++;
        if (!filled) continue;
        let clip = null, points = null;
        if (filled < 27) { // on the edge of a round or sloping shape: trim the brick to fit
          const m = [so.s.x, 0, 0, 0, 0, so.s.y, 0, 0, 0, 0, so.s.z, 0, -local.x, -(local.y - H / 2), -local.z, 1].map((v) => Math.round(v * 1000) / 1000);
          clip = { shape: so.b.shape, w: so.b.w, h: so.b.h, d: so.b.d, corners: so.b.corners, cuts: so.b.cuts, m };
          points = B.blockPositions({ shape: 'brick', w: sz[0], h: sz[1], d: sz[2], clip });
          if (volume(points) < sz[0] * sz[1] * sz[2] * 0.12) continue; // only a crumb
        }
        const c = local.clone().applyQuaternion(so.q).add(so.pos);
        let taken = false;
        for (const o of filed.near(probe.set(c, c))) if (o.from !== so && insideBrick(o, c)) { taken = true; break; }
        if (taken) continue; // two blocks overlapping: one lot of bricks
        const br = { c, q: so.q.clone(), size: sz, off: [local.x, local.y - H / 2, local.z], block: so.b, from: so, clip, points: points && points.map((v, i) => (i % 3 === 1 ? v - H / 2 : v)) };
        out.push(br); filed.add(br, boxOf(br));
        if (out.length > MAX) return null;
      }
    }
  }
  return out;
}
const tmp = new THREE.Vector3(), tmpQ = new THREE.Quaternion();
function insideBrick(o, p) {
  tmp.copy(p).sub(o.c).applyQuaternion(tmpQ.copy(o.q).invert());
  return Math.abs(tmp.x) < o.size[0] / 2 - 0.01 && Math.abs(tmp.y) < o.size[1] / 2 - 0.01 && Math.abs(tmp.z) < o.size[2] / 2 - 0.01;
}
const SHADES = [1, 0.91, 0.83];
function brickId(br, mode, tex) {
  const [w, h, d] = br.size.map((v) => Math.round(v * 100) / 100);
  if (mode === 'cut') {
    const f = br.block.faces || {};
    return B.blockId({ shape: 'brick', tex: f.front || br.block.tex, color: br.block.color, w, h, d, off: br.off, clip: br.clip });
  }
  const shade = SHADES[Math.abs(Math.round(br.c.x * 37 + br.c.y * 91 + br.c.z * 53)) % 3];
  const color = '#' + new THREE.Color(br.block.color).multiplyScalar(shade).getHexString();
  return B.blockId({ shape: 'brick', tex, color, w, h, d, clip: br.clip });
}
function boxOf(br) {
  if (br.points) { // a trimmed brick: measure what is really there
    const box = new THREE.Box3(), v = new THREE.Vector3();
    for (let i = 0; i < br.points.length; i += 3) box.expandByPoint(v.fromArray(br.points, i).applyQuaternion(br.q).add(br.c));
    return box;
  }
  const m = new THREE.Matrix4().makeRotationFromQuaternion(br.q), e = m.elements, h = br.size.map((v) => v / 2);
  const r = [0, 1, 2].map((i) => Math.abs(e[i]) * h[0] + Math.abs(e[4 + i]) * h[1] + Math.abs(e[8 + i]) * h[2]);
  return new THREE.Box3(new THREE.Vector3(br.c.x - r[0], br.c.y - r[1], br.c.z - r[2]), new THREE.Vector3(br.c.x + r[0], br.c.y + r[1], br.c.z + r[2]));
}

// Which of the bricks still in place are held up? `rest` = ones that never had anything under them (over a doorway).
function supported(bricks, groundY, rest) {
  const list = bricks.filter((b) => !b.loose).sort((a, b) => a.box.min.y - b.box.min.y), held = new Set(), filed = grid(), probe = new THREE.Box3();
  const floor = bricks.reduce((m, b) => Math.min(m, b.box.min.y), 1e9);
  const hold = (b) => { held.add(b); filed.add(b, b.box); };
  for (const b of list) {
    const bx = b.box;
    if (bx.min.y <= floor + 0.04 || bx.min.y <= groundY(b.c.x, b.c.z) + 0.1) { hold(b); continue; }
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    probe.copy(bx); probe.min.y -= 0.1; probe.max.y = bx.min.y;
    for (const u of filed.near(probe)) {
      const q = u.box;
      if (Math.abs(q.max.y - bx.min.y) > 0.07 || q.max.x <= bx.min.x + 0.02 || q.min.x >= bx.max.x - 0.02 || q.max.z <= bx.min.z + 0.02 || q.min.z >= bx.max.z - 0.02) continue;
      x0 = Math.min(x0, q.min.x); x1 = Math.max(x1, q.max.x); z0 = Math.min(z0, q.min.z); z1 = Math.max(z1, q.max.z);
    }
    if (x1 > x0 && b.c.x >= x0 - 0.02 && b.c.x <= x1 + 0.02 && b.c.z >= z0 - 0.02 && b.c.z <= z1 + 0.02) hold(b);
  }
  // bricks that were built hanging stay while a neighbour holds them
  if (rest) {
    const waiting = grid();
    for (const b of list) if (!held.has(b) && rest.has(b)) waiting.add(b, b.box);
    const queue = [...held];
    for (let i = 0; i < queue.length; i++) {
      const near = queue[i].box.clone().expandByScalar(0.04);
      for (const b of waiting.near(near)) if (!held.has(b) && near.intersectsBox(b.box)) { held.add(b); queue.push(b); }
    }
  }
  return held;
}

// Everything else standing nearby, as triangles, so falling bricks land on it and bounce off it.
function obstacles(world, map, targets, area) {
  const out = [], v = new THREE.Vector3(), box = new THREE.Box3(), m = new THREE.Matrix4();
  const addMesh = (geo, matrix) => {
    const pos = geo.attributes.position;
    if (!geo.boundingBox) geo.computeBoundingBox();
    if (!box.copy(geo.boundingBox).applyMatrix4(matrix).intersectsBox(area)) return;
    const points = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(matrix); v.toArray(points, i * 3); }
    const index = geo.index ? Uint32Array.from(geo.index.array) : Uint32Array.from({ length: pos.count }, (_, i) => i);
    out.push({ points, index });
  };
  for (const o of map.objects) {
    if (targets.includes(o)) continue;
    if (o.x < area.min.x - 8 || o.x > area.max.x + 8 || o.z < area.min.z - 8 || o.z > area.max.z + 8) continue;
    const key = world.visualKeyFor ? world.visualKeyFor(o) : o.model, cat = world.catalog[o.model];
    if (/grass|flower|fern|reed|mushroom|clover|petal/i.test(key) || (cat && cat.block === 'none' && !B.isOurs(o.model))) continue;
    const om = world.objMatrix(o).clone();
    if (/tree|pine|oak|willow|birch|bush/i.test(key)) { // only the trunk, or bricks would sit on the leaves
      const trunk = new THREE.CylinderGeometry(0.3, 0.3, 2, 8).translate(0, 1, 0), at = new THREE.Vector3().setFromMatrixPosition(om);
      addMesh(trunk, m.makeTranslation(at.x, at.y, at.z));
      continue;
    }
    for (const part of world.prepModel(key) || []) if (part.mat.visible !== false) addMesh(part.geo, m.multiplyMatrices(om, part.local));
  }
  for (const mesh of world.pickables) { // houses and their walls
    if (!mesh.userData.building) continue;
    mesh.updateWorldMatrix(true, false);
    addMesh(mesh.geometry, mesh.matrixWorld);
  }
  return out;
}

let RAPIER = null;
async function physics() {
  if (!RAPIER) { const mod = await import('./rapier.module.js'); RAPIER = mod.default || mod; await RAPIER.init(); }
  return RAPIER;
}

export async function openBrickLab(ctx) {
  if (open) return;
  open = true;
  const { world, map, scene, camera, cvs, toast, need, targets, heightAt } = ctx;
  const solids = collectSolids(world, targets);
  for (const o of targets) world.removeObject(o);
  const group = new THREE.Group();
  scene.add(group);
  const models = new Map();
  const at = new THREE.Matrix4(), down0 = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1);
  // Bricks that look alike are drawn together, so thousands of them stay quick.
  const place = (br) => {
    at.compose(br.c, br.q, one).multiply(down0.makeTranslation(0, -br.size[1] / 2, 0));
    for (const im of br.ims) { im.setMatrixAt(br.n, at); im.instanceMatrix.needsUpdate = true; }
  };
  const emptyGroup = () => { for (const im of group.children) im.dispose(); group.clear(); };
  let len = 0.6, mode = 'one', tex = 'stone_grey', power = 5;
  let bricks = [], sim = null, raf = 0, job = 0, busy = false, hits = 0, rest = null;

  const panel = document.createElement('div');
  panel.id = 'bricklab';
  panel.style.cssText = 'position:fixed;right:0;top:46px;bottom:28px;width:300px;overflow:auto;padding:14px;box-sizing:border-box;background:#2e2019;border-left:2px solid #6b5236;z-index:40;';
  const names = Object.fromEntries(B.BUILTIN_TEXTURES);
  const choices = [...B.BRICK_TEXTURES.map((t) => [t, names[t]]), ...Object.entries(B.library.textures).map(([id, t]) => [id, t.name])];
  const opt = (v, label, cur) => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + String(label).replace(/[<&]/g, '') + '</option>';
  panel.innerHTML = '<h2>Brick it</h2><p class="hint">Pick the bricks, then <b>left-click the wall</b> to hit it. Right-drag still turns the camera.</p>' +
    '<p>Brick length: <b id="bk_lenv"></b></p><input type="range" id="bk_len" min="0.3" max="1.4" step="0.05" value="' + len + '" style="width:100%">' +
    '<p class="hint" id="bk_count"></p>' +
    '<p>Picture</p><select id="bk_mode" style="width:100%">' + opt('one', 'One whole picture on each brick', mode) + opt('cut', 'Keep the wall’s own picture', mode) + '</select>' +
    '<select id="bk_tex" style="width:100%;margin-top:6px">' + choices.map(([v, n]) => opt(v, n, tex)).join('') + '</select>' +
    '<button class="btn sm" id="bk_add" style="margin-top:6px">Add your own brick picture…</button><input type="file" id="bk_file" accept="image/*" hidden>' +
    '<p>Hit strength: <b id="bk_powv">' + power + '</b></p><input type="range" id="bk_pow" min="1" max="30" step="1" value="' + power + '" style="width:100%">' +
    '<button class="btn sm" id="bk_all" style="margin-top:8px">Bring it all down</button>' +
    '<div class="row" style="margin-top:14px"><button class="btn sm" id="bk_reset">Rebuild wall</button><button class="btn sm gold" id="bk_freeze">Freeze as object</button><button class="btn sm" id="bk_cancel">Cancel</button></div>' +
    '<p class="hint" id="bk_state"></p>';
  document.body.appendChild(panel);
  const q = (id) => panel.querySelector('#' + id);
  const say = (t) => { q('bk_state').textContent = t; };

  async function model(id) {
    if (!models.has(id)) models.set(id, B.buildBlock(id, world.T));
    return models.get(id);
  }
  function stop() { cancelAnimationFrame(raf); raf = 0; if (sim) { sim.free(); sim = null; } }
  async function rebuild() {
    const mine = ++job;
    stop(); hits = 0; say('');
    q('bk_lenv').textContent = len.toFixed(2) + ' m';
    q('bk_tex').style.display = mode === 'one' ? '' : 'none';
    const list = layBricks(solids, len);
    if (!list || !list.length) {
      emptyGroup(); bricks = []; need();
      q('bk_count').textContent = list ? 'No bricks fit inside. Try smaller ones.' : 'More than ' + MAX + ' bricks. Make them longer.';
      return;
    }
    const roots = [];
    for (const br of list) { br.id = brickId(br, mode, tex); br.box = boxOf(br); roots.push(await model(br.id)); }
    if (mine !== job || !open) return;
    emptyGroup();
    const same = new Map();
    list.forEach((br, i) => { if (!same.has(br.id)) same.set(br.id, { root: roots[i], list: [] }); same.get(br.id).list.push(br); });
    for (const kind of same.values()) {
      const ims = [];
      kind.root.traverse((o) => {
        if (!o.isMesh) return;
        const im = new THREE.InstancedMesh(o.geometry, o.material, kind.list.length);
        im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false; im.userData.bricks = kind.list;
        ims.push(im); group.add(im);
      });
      kind.list.forEach((br, n) => { br.ims = ims; br.n = n; place(br); });
    }
    bricks = list;
    const held = supported(bricks, heightAt, null);
    rest = new Set(bricks.filter((b) => !held.has(b)));
    q('bk_count').textContent = bricks.length + ' bricks' + (bricks.length > 2000 ? ' — a lot: falling and saving may be slow' : '');
    need();
  }

  async function startSim() {
    const R = await physics();
    if (sim) return;
    sim = new R.World({ x: 0, y: -9.81, z: 0 });
    // the ground under and around the wall, as it really slopes
    const box = new THREE.Box3(); for (const b of bricks) box.union(b.box);
    box.expandByScalar(10);
    const nx = Math.min(120, Math.ceil((box.max.x - box.min.x) * 2)), nz = Math.min(120, Math.ceil((box.max.z - box.min.z) * 2)), v = [], idx = [];
    for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) { const x = box.min.x + ((box.max.x - box.min.x) * i) / nx, z = box.min.z + ((box.max.z - box.min.z) * k) / nz; v.push(x, heightAt(x, z) - 0.02, z); }
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { const a = k * (nx + 1) + i, c = a + nx + 1; idx.push(a, c, a + 1, a + 1, c, c + 1); }
    sim.createCollider(R.ColliderDesc.trimesh(new Float32Array(v), new Uint32Array(idx)).setFriction(0.9));
    for (const o of obstacles(world, map, targets, box)) sim.createCollider(R.ColliderDesc.trimesh(o.points, o.index).setFriction(0.8));
    for (const br of bricks) addBody(br, false);
  }
  function addBody(br, loose) {
    const R = RAPIER;
    if (br.body) sim.removeRigidBody(br.body);
    const d = (loose ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.fixed()).setTranslation(br.c.x, br.c.y, br.c.z).setRotation({ x: br.q.x, y: br.q.y, z: br.q.z, w: br.q.w });
    if (loose) d.setCcdEnabled(true); // fast bricks must not slip through thin things
    br.body = sim.createRigidBody(d);
    const shape = (br.points && R.ColliderDesc.convexHull(new Float32Array(br.points.map((v) => v * 0.98)))) || R.ColliderDesc.cuboid(...br.size.map((s) => Math.max(0.01, s / 2 - 0.006)));
    sim.createCollider(shape.setFriction(0.8).setRestitution(0.05).setDensity(2), br.body);
  }
  function run() {
    cancelAnimationFrame(raf);
    let steps = 0;
    const tick = () => {
      if (!sim) return;
      sim.step(); steps++;
      if (bricks.length < 1500) { sim.step(); steps++; }
      let moving = 0;
      for (const br of bricks) {
        if (!br.loose) continue;
        const t = br.body.translation(), r = br.body.rotation();
        br.c.set(t.x, t.y, t.z); br.q.set(r.x, r.y, r.z, r.w);
        place(br);
        if (!br.body.isSleeping()) moving++;
      }
      need();
      if (moving && steps < 1200) { say('Falling… ' + moving + ' bricks moving'); raf = requestAnimationFrame(tick); return; }
      raf = 0;
      for (const br of bricks) br.box = boxOf(br);
      say(bricks.filter((b) => b.loose).length + ' bricks knocked loose. Hit again, rebuild, or freeze it.');
    };
    raf = requestAnimationFrame(tick);
  }
  const rnd = () => Math.random() - 0.5;
  function push(br, dir, speed, k) {
    br.loose = true; addBody(br, true);
    br.body.setLinvel({ x: dir.x * speed * k + rnd() * k, y: dir.y * speed * k + Math.random() * 0.6 * k, z: dir.z * speed * k + rnd() * k }, true);
    br.body.setAngvel({ x: rnd() * 5 * k, y: rnd() * 3 * k, z: rnd() * 5 * k }, true);
  }
  // whatever lost its footing comes down too
  function settle() {
    const held = supported(bricks, heightAt, rest), still = new THREE.Vector3();
    for (const br of bricks) if (!br.loose && !held.has(br)) push(br, still, 0, 0.08);
    for (const br of bricks) if (br.loose) br.body.wakeUp();
    hits++;
    run();
  }
  async function hit(e) {
    if (busy || !bricks.length) return;
    const ray = ctx.setRay(e);
    for (const im of group.children) im.computeBoundingSphere();
    const h = ray.intersectObjects(group.children, false)[0];
    if (!h) return;
    busy = true;
    try {
      const line = ray.ray.direction.clone(), dir = line.clone(); dir.y *= 0.3; dir.normalize();
      const point = h.point.clone(), first = h.object.userData.bricks[h.instanceId];
      await startSim();
      const reach = 0.2 + power * 0.2, speed = Math.min(7, 1.5 + power * 0.22), rel = new THREE.Vector3();
      for (const br of bricks) {
        // measured across the line of the blow, so it punches through the whole thickness, not just the face
        const along = rel.copy(br.c).sub(point).dot(line);
        let d = br === first ? 0 : along > -0.8 && along < Math.max(1.8, reach) ? rel.addScaledVector(line, -along).length() : 1e9;
        // a heavy blow also takes out what stands over the hole, so tall walls really come down
        if (power > 10 && d < 1e9 && br.c.y > point.y && Math.hypot(rel.x, rel.z) < reach * 0.8) d = Math.min(d, reach * 0.8);
        if (d > reach * (0.7 + Math.random() * 0.6)) continue;
        const k = Math.max(0.15, 1 - d / (reach * 1.4));
        if (br.loose) br.body.applyImpulse({ x: dir.x * speed * k * br.body.mass(), y: br.body.mass() * k, z: dir.z * speed * k * br.body.mass() }, true);
        else push(br, dir, speed, k);
      }
      settle();
    } finally { busy = false; }
  }
  async function collapse() {
    if (busy || !bricks.length) return;
    busy = true;
    try {
      await startSim();
      const still = new THREE.Vector3();
      for (const br of bricks) if (!br.loose) push(br, still, 0, 0.5);
      settle();
    } finally { busy = false; }
  }

  function freezeData(label) {
    const live = bricks.filter((b) => b.c.y > heightAt(b.c.x, b.c.z) - 1.5);
    const all = new THREE.Box3(); for (const b of solidsBoxes) all.union(b);
    const mid = all.getCenter(new THREE.Vector3()), r = (v) => Math.round(v * 1000) / 1000;
    const ax = Math.round(mid.x * 4) / 4, az = Math.round(mid.z * 4) / 4;
    const bases = live.map((b) => new THREE.Vector3(0, -b.size[1] / 2, 0).applyQuaternion(b.q).add(b.c));
    const ay = Math.min(all.min.y, ...bases.map((p) => p.y));
    const e = new THREE.Euler();
    const parts = live.map((b, i) => {
      e.setFromQuaternion(b.q, 'YXZ');
      return { m: b.id, x: r(bases[i].x - ax), y: r(bases[i].y - ay), z: r(bases[i].z - az), rot: r(e.y), tiltX: r(e.x), tiltZ: r(e.z), s: [1, 1, 1] };
    });
    return { def: { label, parts, solids: walkSolids(live, ax, ay, az) }, anchor: { x: ax, y: ay, z: az } };
  }
  // Standing wall and big heaps block walking; a few scattered bricks do not.
  function walkSolids(live, ax, ay, az) {
    const step = 0.25, cells = new Map(), p = new THREE.Vector3();
    for (const b of live) {
      const bx = boxOf(b), g = heightAt(b.c.x, b.c.z);
      if (bx.max.y - g <= 0.5 || bx.min.y - g >= 1.6) continue;
      for (let i = Math.floor(bx.min.x / step); i <= Math.floor(bx.max.x / step); i++) for (let k = Math.floor(bx.min.z / step); k <= Math.floor(bx.max.z / step); k++) {
        p.set((i + 0.5) * step, b.c.y, (k + 0.5) * step);
        tmp.copy(p).sub(b.c).applyQuaternion(tmpQ.copy(b.q).invert());
        if (Math.abs(tmp.x) <= b.size[0] / 2 && Math.abs(tmp.y) <= b.size[1] / 2 + 0.05 && Math.abs(tmp.z) <= b.size[2] / 2) cells.set(i + ',' + k, [i, k]);
      }
    }
    const rows = [...cells.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]), out = [];
    for (const [i, k] of rows) {
      const last = out[out.length - 1];
      if (last && last.k === k && last.b === i - 1) last.b = i; else out.push({ a: i, b: i, k });
    }
    return out.map((s) => ({ x: Math.round((((s.a + s.b + 1) / 2) * step - ax) * 1000) / 1000, z: Math.round(((s.k + 0.5) * step - az) * 1000) / 1000, rot: 0,
      w: Math.max(0.05, (s.b - s.a + 1) * step - 0.24), d: step, y0: 0, y1: 1.5 }));
  }
  const solidsBoxes = solids.map((so) => {
    const b = new THREE.Box3(), v = new THREE.Vector3();
    for (const t of so.tris) for (const p of t) b.expandByPoint(v.copy(p).applyQuaternion(so.q).add(so.pos));
    return b;
  });

  function close(restore) {
    open = false; job++; stop();
    scene.remove(group); emptyGroup(); panel.remove();
    removeEventListener('pointerdown', down, true); removeEventListener('click', block, true); removeEventListener('keydown', keys, true);
    if (restore) { for (const o of targets) world.addObject(o); ctx.cancel(); }
    need();
  }
  // While this is open, a left click hits the wall and the rest of the editor waits.
  const camDrag = (e) => e.button !== 0 || e.ctrlKey || spaceDown;
  let spaceDown = false;
  const down = (e) => {
    if (e.target !== cvs || camDrag(e)) return;
    e.stopImmediatePropagation(); e.preventDefault(); hit(e);
  };
  const block = (e) => {
    if (e.target === cvs || panel.contains(e.target)) return;
    e.stopImmediatePropagation(); e.preventDefault(); toast('Freeze or cancel the bricks first.', 'warn');
  };
  const keys = (e) => {
    if (e.code === 'Space') spaceDown = true;
    if (e.key === 'Escape') { close(true); e.stopImmediatePropagation(); return; }
    if (/^(Key[WASDQE]|Arrow|Space)/.test(e.code) && !e.ctrlKey && !e.metaKey) return;
    e.stopImmediatePropagation(); e.preventDefault();
  };
  addEventListener('keyup', (e) => { if (e.code === 'Space') spaceDown = false; });
  addEventListener('pointerdown', down, true); addEventListener('click', block, true); addEventListener('keydown', keys, true);

  q('bk_len').oninput = (e) => { len = +e.target.value; rebuild(); };
  q('bk_mode').onchange = (e) => { mode = e.target.value; rebuild(); };
  q('bk_tex').onchange = (e) => { tex = e.target.value; rebuild(); };
  q('bk_add').onclick = () => q('bk_file').click();
  q('bk_file').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      tex = await addTexture(f); mode = 'one'; q('bk_mode').value = 'one';
      if (![...q('bk_tex').options].some((o) => o.value === tex)) q('bk_tex').add(new Option(B.library.textures[tex].name, tex));
      q('bk_tex').value = tex;
      await rebuild();
    } catch (err) { toast('Could not use that picture: ' + err.message, 'warn', 6000); }
    e.target.value = '';
  };
  q('bk_pow').oninput = (e) => { power = +e.target.value; q('bk_powv').textContent = power; };
  q('bk_reset').onclick = () => rebuild();
  q('bk_all').onclick = collapse;
  q('bk_cancel').onclick = () => close(true);
  q('bk_freeze').onclick = async () => {
    if (!bricks.length || busy) return;
    const label = (prompt('Name this object', hits ? 'Broken wall' : 'Brick wall') || '').trim();
    if (!label) return;
    const slug = slugify(label);
    if (B.library.objects[slug] && !confirm('Replace your object "' + B.library.objects[slug].label + '"? Every copy of it changes too.')) return;
    const made = freezeData(label);
    busy = true;
    try { await ctx.freeze(label, made.def, made.anchor); close(false); toast('Made "' + label + '". It is under My objects.', 'ok', 5000); }
    catch (err) { busy = false; toast('Could not save it: ' + err.message, 'warn', 6000); }
  };
  await rebuild();
}
