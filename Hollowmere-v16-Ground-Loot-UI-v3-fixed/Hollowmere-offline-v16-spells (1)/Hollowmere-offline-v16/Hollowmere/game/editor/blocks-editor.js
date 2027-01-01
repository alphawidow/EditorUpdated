// The editor side of building blocks: keeping your textures and objects, making them usable, and saving them.
import * as THREE from 'three';
import * as B from './blocks.js';
import { BY_MODEL, MODELS, CATEGORIES } from './catalog.js';
import { ensureLookModelsFor } from './look-models.js';
import { registerCustomMesh, loadAllStoredMeshes } from './mesh-reader.js';

export const MY_OBJECTS = 'My objects';
const DB = 'hollowmere-blocks';
let fileText = null, fileModels = null; // what the game folder has right now

function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('lib');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idb(mode, fn) {
  const d = await db();
  try {
    return await new Promise((res, rej) => { const tx = d.transaction('lib', mode), q = fn(tx.objectStore('lib')); tx.oncomplete = () => res(q && q.result); tx.onerror = () => rej(tx.error); });
  } finally { d.close(); }
}
export const libraryText = () => JSON.stringify({ ...B.library, models: undefined });
export const modelsText = () => JSON.stringify(B.library.models);
export const persist = () => idb('readwrite', (s) => s.put(libraryText(), 'library'));
async function readFile(name = 'blocks.json') {
  const r = await fetch('../world/full/' + name, { cache: 'no-store' });
  return r.ok ? r.text() : null;
}
export async function loadLibrary() {
  try { fileText = await readFile(); if (fileText) B.setLibrary(JSON.parse(fileText)); } catch (e) { console.warn('Could not read blocks.json', e); }
  try { const mine = await idb('readonly', (s) => s.get('library')); if (mine) B.setLibrary(JSON.parse(mine)); } catch (e) { console.warn('Could not read your blocks', e); }
}
export async function refreshFile() { try { fileText = await readFile(); fileModels = await readFile('models.json'); } catch { /* keep the old answer */ } }
// Models imported with the Mesh reader: copy them into the form the game reads.
export async function syncModels(world) {
  for (const rec of await loadAllStoredMeshes()) {
    const parts = world.M[rec.model] && world.prepModel(rec.model);
    if (parts && parts.length) B.library.models[rec.model] = { entry: world.catalog[rec.model] || rec.entry, parts: B.packModel(parts) };
  }
}
export const forgetModel = (id) => { delete B.library.models[id]; };
// Models that came with the game folder but were not imported in this browser.
export async function loadModels(world) {
  try {
    fileModels = await readFile('models.json');
    if (fileModels) B.library.models = { ...JSON.parse(fileModels), ...B.library.models };
    for (const [id, m] of Object.entries(B.library.models)) if (!world.M[id]) registerCustomMesh(world, m.entry, await B.unpackModel(m.parts));
    await syncModels(world);
  } catch (e) { console.warn('Could not read your imported models', e); }
}
export function filesToSave() {
  const out = [];
  if (libraryNeedsBlocks()) out.push(['blocks.json', libraryText()]);
  if (modelsChanged()) out.push(['models.json', modelsText()]);
  return out;
}
const libraryNeedsBlocks = () => {
  const L = B.library, empty = !Object.keys(L.objects).length && !Object.keys(L.textures).length && !Object.keys(L.blocks).length && !B.hasGround();
  return !empty && libraryText() !== fileText;
};
const modelsChanged = () => (Object.keys(B.library.models).length > 0 || fileModels !== null) && modelsText() !== (fileModels ?? '{}');
export const libraryNeedsSaving = () => libraryNeedsBlocks() || modelsChanged();

function register(world, id, entry, root) {
  BY_MODEL[id] = entry; world.catalog[id] = entry; world.M[id] = root;
  if (entry.cat === MY_OBJECTS) {
    if (!CATEGORIES.includes(MY_OBJECTS)) CATEGORIES.push(MY_OBJECTS);
    const i = MODELS.findIndex((m) => m.model === id);
    if (i >= 0) MODELS[i] = entry; else MODELS.push(entry);
  }
  delete world.parts[id]; world.prepModel(id);
  const g = world.groups && world.groups.get(id); // redraw copies already on the map
  if (g) {
    g.parts = world.parts[id] || [];
    for (const im of g.ims) { world.root.remove(im); const p = world.pickables.indexOf(im); if (p >= 0) world.pickables.splice(p, 1); im.dispose(); }
    g.ims = []; g.cap = 0; world.commitGroup(g);
  }
}
// The ground each part stands on, for blocking: a flat rectangle plus how low and high it reaches.
function solidOf(x, z, rot, w, d, y0, y1) { return { x, z, rot, w, d, y0, y1 }; }

export async function ensureBlock(world, id) {
  if (BY_MODEL[id] && world.M[id]) return true;
  const b = B.parseBlock(id);
  const label = b.shape === 'brick' ? 'Brick' : (B.SHAPES.find((s) => s[0] === b.shape) || [0, 'Block'])[1];
  const solids = b.corners || b.cuts ? B.footprint(b) : b.shape === 'arch'
    ? [-1, 1].map((s) => solidOf(s * (b.w / 2 - Math.min(0.4, b.w * 0.18) / 2), 0, 0, Math.min(0.4, b.w * 0.18), b.d, 0, b.h))
    : [solidOf(0, 0, 0, b.w, b.d, 0, b.h)];
  register(world, id, { model: id, label: label + ' ' + b.w + ' × ' + b.h + ' × ' + b.d, cat: 'Blocks', scale: 1, block: 'box', solids }, await B.buildBlock(id, world.T));
  return true;
}

const lookName = (m) => (m.startsWith('look:') ? m.slice(5) : null);
export async function ensureObject(world, id, force = false) {
  const def = B.library.objects[id.slice(4)];
  if (!def) return false;
  if (!force && BY_MODEL[id] && world.M[id]) return true;
  for (const p of def.parts) if (B.isBlockId(p.m)) await ensureBlock(world, p.m);
  const looks = def.parts.map((p) => lookName(p.m)).filter(Boolean);
  if (looks.length) await ensureLookModelsFor(world, looks.map((look) => ({ look, model: '' })));
  const root = B.assemble(def, (m) => world.prepModel(lookName(m) ? '__look:' + lookName(m) : m));
  register(world, id, { model: id, label: def.label, cat: MY_OBJECTS, scale: 1, block: 'box', solids: def.solids }, root);
  return true;
}
export async function ensureAllObjects(world) {
  for (const slug of Object.keys(B.library.objects)) await ensureObject(world, 'obj:' + slug).catch((e) => console.warn('Object skipped', slug, e));
}
// Everything a list of map objects needs before it can be shown.
export async function ensureBlockModels(world, objects) {
  for (const o of objects || []) {
    try {
      if (B.isBlockId(o.model)) await ensureBlock(world, o.model);
      else if (B.isObjectId(o.model)) await ensureObject(world, o.model);
    } catch (e) { console.warn('Block model skipped', o.model, e); }
  }
}

// ---------- your own textures
export async function addTexture(file) {
  const img = await createImageBitmap(file);
  const size = 256, c = document.createElement('canvas'); // small and square: easy on weaker computers
  c.width = c.height = size;
  c.getContext('2d').drawImage(img, 0, 0, size, size);
  const data = c.toDataURL('image/jpeg', 0.85);
  let h = 5381; for (let i = 0; i < data.length; i++) h = ((h * 33) ^ data.charCodeAt(i)) >>> 0;
  const id = 'u' + h.toString(36);
  B.library.textures[id] = { name: file.name.replace(/\.[^.]+$/, ''), data };
  await persist();
  return id;
}

// ---------- turn selected map objects into one reusable object
export function slugify(name) { return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'object'; }
export function buildDefinition(world, map, selected, label) {
  const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), e = new THREE.Euler();
  const pieces = [];
  for (const o of selected) {
    world.objMatrix(o, m).decompose(p, q, s);
    const key = world.visualKeyFor ? world.visualKeyFor(o) : o.model;
    const base = { x: p.x, y: p.y + 0.02, z: p.z };
    if (B.isObjectId(key)) { // an object inside an object is unpacked, so nothing refers to itself
      const def = B.library.objects[key.slice(4)];
      for (const part of def.parts) {
        const pm = new THREE.Matrix4().compose(new THREE.Vector3(part.x, part.y, part.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(part.tiltX || 0, part.rot || 0, part.tiltZ || 0, 'YXZ')), new THREE.Vector3(...(part.s || [1, 1, 1])));
        const pp = new THREE.Vector3(), pq = new THREE.Quaternion(), ps = new THREE.Vector3();
        new THREE.Matrix4().multiplyMatrices(m, pm).decompose(pp, pq, ps);
        pieces.push({ m: part.m, pos: { x: pp.x, y: pp.y + 0.02, z: pp.z }, q: pq, s: ps });
      }
    } else pieces.push({ m: key.startsWith('__look:') ? 'look:' + key.slice(7) : key, pos: base, q: q.clone(), s: s.clone() });
  }
  const xs = pieces.map((c) => c.pos.x), zs = pieces.map((c) => c.pos.z);
  const ax = Math.round((Math.min(...xs) + Math.max(...xs)) * 2) / 4, az = Math.round((Math.min(...zs) + Math.max(...zs)) * 2) / 4;
  const ay = Math.min(...pieces.map((c) => c.pos.y));
  const r = (v) => Math.round(v * 1000) / 1000;
  const parts = [], solids = [];
  for (const c of pieces) {
    e.setFromQuaternion(c.q, 'YXZ');
    const part = { m: c.m, x: r(c.pos.x - ax), y: r(c.pos.y - ay), z: r(c.pos.z - az), rot: r(e.y), tiltX: r(e.x), tiltZ: r(e.z), s: [r(c.s.x), r(c.s.y), r(c.s.z)] };
    parts.push(part);
    const name = c.m.startsWith('look:') ? '__look:' + c.m.slice(5) : c.m, cat = BY_MODEL[c.m];
    if (cat && cat.solids) {
      for (const so of cat.solids) {
        const cs = Math.cos(part.rot), sn = Math.sin(part.rot), lx = so.x * part.s[0], lz = so.z * part.s[2];
        solids.push(solidOf(r(part.x + lx * cs + lz * sn), r(part.z - lx * sn + lz * cs), r(part.rot + so.rot), r(so.w * part.s[0]), r(so.d * part.s[2]), r(part.y + so.y0 * part.s[1]), r(part.y + so.y1 * part.s[1])));
      }
    } else if (!(cat && cat.block === 'none')) {
      world.prepModel(name);
      const z = world.sizes[name];
      if (z) {
        const cs = Math.cos(part.rot), sn = Math.sin(part.rot), lx = ((z.x0 + z.x1) / 2) * part.s[0], lz = ((z.z0 + z.z1) / 2) * part.s[2];
        solids.push(solidOf(r(part.x + lx * cs + lz * sn), r(part.z - lx * sn + lz * cs), part.rot, r((z.x1 - z.x0) * part.s[0]), r((z.z1 - z.z0) * part.s[2]), r(part.y + z.y0 * part.s[1]), r(part.y + z.h * part.s[1])));
      }
    }
  }
  return { def: { label, parts, solids }, x: ax, y: ay, z: az };
}
// The other way round: the separate pieces of a placed object, as map objects.
export function breakApart(world, map, o, newId, heightAt) {
  const def = B.library.objects[o.model.slice(4)], m = new THREE.Matrix4(), out = [];
  if (!def) return out;
  world.objMatrix(o, m);
  const r = (v) => Math.round(v * 1000) / 1000, e = new THREE.Euler();
  for (const part of def.parts) {
    const pm = new THREE.Matrix4().compose(new THREE.Vector3(part.x, part.y, part.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(part.tiltX || 0, part.rot || 0, part.tiltZ || 0, 'YXZ')), new THREE.Vector3(...(part.s || [1, 1, 1])));
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    new THREE.Matrix4().multiplyMatrices(m, pm).decompose(p, q, s);
    e.setFromQuaternion(q, 'YXZ');
    const look = lookName(part.m);
    const c = { id: newId('o'), model: look ? 'Rock_1' : part.m, x: r(p.x), z: r(p.z), rot: r(e.y), scale: s.x === 1 && s.y === 1 && s.z === 1 ? 1 : [r(s.x), r(s.y), r(s.z)] };
    if (look) { c.look = look; c.scale = 1; }
    if (Math.abs(e.x) > 0.001) c.tiltX = r(e.x);
    if (Math.abs(e.z) > 0.001) c.tiltZ = r(e.z);
    const lift = p.y + 0.02 - heightAt(c.x, c.z);
    if (Math.abs(lift) > 0.01) c.yOffset = r(lift);
    out.push(c);
  }
  return out;
}

// ---------- your own ground textures
export async function addGround(file, slot) {
  const img = await createImageBitmap(file), c = document.createElement('canvas');
  c.width = c.height = 512;
  c.getContext('2d').drawImage(img, 0, 0, 512, 512);
  const old = B.library.ground[slot];
  B.library.ground[slot] = { name: file.name.replace(/\.[^.]+$/, ''), data: c.toDataURL('image/jpeg', 0.88), size: (old && old.size) || 2.2 };
  await B.loadGround();
  await persist();
}
