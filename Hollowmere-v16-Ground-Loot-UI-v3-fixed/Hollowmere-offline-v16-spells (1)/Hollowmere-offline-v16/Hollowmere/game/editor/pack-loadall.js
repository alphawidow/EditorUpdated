// "Load all" for the Mesh reader's Game packs tab. Every packed model goes into Objects, set up the way
// the world map already uses it, so a placed one is saved just like the ones already there.
import { listPackedSliceModels, registerCustomMesh, unregisterCustomMesh } from './mesh-reader.js';
import { ensureLookModelsFor, resolveLookName } from './look-models.js';
import { BY_MODEL, CATEGORIES } from './catalog.js';

const KEY = 'hollowmere-editor-packset';
const UNUSED = 'Not on your map yet';
const TREE_ROCK = /(tree|pine|willow|poplar|boulder|cliff|stump|rock)/i;
const clone = (v) => JSON.parse(JSON.stringify(v));
const pretty = (n) => { const s = n.replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };
let loaded = [];

export const packSetCount = () => loaded.length;

export function newPackObject(cat, id, x, z, rot, vary) {
  const o = { id, ...clone(cat.place), x, z, rot };
  if (vary && TREE_ROCK.test(cat.packName)) {
    o.rot = Math.round(Math.random() * Math.PI * 2000) / 1000;
    if (typeof o.scale === 'number') o.scale = Math.round(o.scale * (0.9 + Math.random() * 0.2) * 1000) / 1000;
  }
  return o;
}
export function ghostPackObject(cat, plain) {
  return cat.place ? { ...plain, ...clone(cat.place), x: plain.x, z: plain.z, rot: plain.rot } : plain;
}

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url.replace('../', '') + ' not found (' + r.status + '). Run the editor from inside the game folder.');
  return r.json();
}

// How the map (and the game's model list) use each packed model.
async function readSetup(say) {
  const index = await getJSON('../world/full/index.json');
  const uses = new Map(); // pack name -> objects in the map that show it
  let n = 0;
  for (const p of index.pieces) {
    say('Reading your map… ' + (++n) + ' of ' + index.pieces.length);
    const piece = await getJSON('../world/full/pieces/p_' + p.cx + '_' + p.cz + '.json');
    for (const o of piece.objects || []) {
      const name = resolveLookName(o);
      if (!name) continue;
      if (!uses.has(name)) uses.set(name, []);
      uses.get(name).push(o);
    }
  }
  // Models the map does not use yet, but the game already has a look name for.
  const looks = new Map();
  try {
    const manifest = await getJSON('../slice/models/manifest.json');
    for (const [look, e] of Object.entries(manifest.mapLooks || {})) {
      if (look.startsWith('_')) continue;
      const m = typeof e === 'string' || Array.isArray(e) ? e : e.model;
      // Only looks that always draw this one model.
      if (typeof m === 'string' && (look === m || !looks.has(m))) looks.set(m, look);
    }
  } catch (err) { console.warn(err); }
  return { uses, looks };
}

// The settings to copy onto a new one: taken from the most common way the map places this model.
function templateFrom(list) {
  const groups = new Map();
  for (const o of list) { const k = o.look + '|' + o.model; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o); }
  const best = [...groups.values()].sort((a, b) => b.length - a.length)[0];
  const size = (o) => (Array.isArray(o.scale) ? o.scale[0] : o.scale ?? 1);
  const mid = [...best].sort((a, b) => size(a) - size(b))[best.length >> 1];
  const t = { model: mid.model, look: mid.look, scale: mid.scale ?? 1 };
  for (const k of ['block', 'walkAround', 'yOffset', 'skill', 'station']) if (mid[k] !== undefined) t[k] = clone(mid[k]);
  // Names and examine text only when every copy shares them (a named landmark keeps its own).
  for (const k of ['name', 'examine']) if (best.length > 1 && mid[k] && best.every((o) => o[k] === mid[k])) t[k] = mid[k];
  if (mid.look === 'dungeon_entrance') t.dungeon = mid.dungeon;
  return t;
}

async function register(world, records, say) {
  await ensureLookModelsFor(world, records.map((r) => ({ look: r.packName, model: '' })), (d, tot) => say('Loading models… ' + d + ' of ' + tot));
  const ids = [];
  for (const rec of records) {
    const root = world.M['__look:' + rec.packName];
    if (!root) continue;
    registerCustomMesh(world, rec, root);
    ids.push(rec.model);
  }
  return ids;
}

export async function loadAllPackMeshes(world, say = () => {}) {
  const all = listPackedSliceModels().filter((m) => !/_far$/.test(m.name)); // _far = low-detail copies
  const { uses, looks } = await readSetup(say);
  const records = all.map((m) => {
    let place = null;
    if (uses.has(m.name)) place = templateFrom(uses.get(m.name));
    else if (looks.has(m.name)) {
      place = { model: 'Rock_1', look: looks.get(m.name), scale: /tree|pine|willow|poplar|stump/i.test(m.name) ? 1.72 : /rock|boulder|cliff/i.test(m.name) ? 2.4 : 1, block: 'tile' };
    }
    const taken = BY_MODEL[m.name] && !BY_MODEL[m.name].packName;
    const rec = {
      model: taken ? 'pack_' + m.name : m.name, packName: m.name, label: pretty(m.name),
      cat: place ? 'Game ' + (m.folder || 'models') : UNUSED,
      scale: 1, block: (place && place.block) || 'box', custom: true,
    };
    if (place) rec.place = place;
    return rec;
  });
  removeAllPackMeshes();
  const ids = await register(world, records, say);
  loaded = records.filter((r) => ids.includes(r.model));
  try { localStorage.setItem(KEY, JSON.stringify(loaded)); } catch (e) { console.warn('Could not remember the loaded set', e); }
  const inGame = loaded.filter((r) => r.place).length;
  return { ids, inGame, unused: ids.length - inGame, failed: records.length - ids.length };
}

export async function restorePackMeshes(world, say = () => {}) {
  let records = [];
  try { records = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return; }
  if (!records.length) return;
  for (const r of records) if (r.cat === 'Not in game yet') r.cat = UNUSED; // old name: the game does draw these
  try {
    const ids = await register(world, records, say);
    loaded = records.filter((r) => ids.includes(r.model));
  } catch (e) { console.warn('Could not restore the pack models', e); }
}

export function removeAllPackMeshes() {
  const ids = loaded.map((r) => r.model);
  for (const r of loaded) {
    unregisterCustomMesh(r.model);
    const i = CATEGORIES.indexOf(r.cat);
    if (i >= 0 && !Object.values(BY_MODEL).some((m) => m.cat === r.cat)) CATEGORIES.splice(i, 1);
  }
  loaded = [];
  try { localStorage.removeItem(KEY); } catch { /* storage off */ }
  return ids;
}
