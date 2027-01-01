// Loads real Meshopt-compressed slice/models/*.glb "look" overrides from ../packs/*.bin
// so Hollowmere world pieces render actual wheat fields, hedges, snowy pines, charred trees,
// ore rocks, dungeon entrances, windmills, star altar, etc. — WITHOUT mutating o.model or o.scale in saved JSON.
import * as THREE from 'three';
import { GLTFLoader } from './addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from './meshopt_decoder.module.js';
import { getPackIndex } from './packs-loader.js';
import { tagTextureFiles } from './world.js';

// Friendly look-name aliases -> exact slice/models/<folder>/<file>.glb basename
const LOOK_ALIASES = {
  snowy_pine: 'tree_pine_snow',
  ship_wreck: 'wreck_hull',
  altar_stone: 'star_altar',
  grave: 'open_grave',
  beached_boat: 'rowboat',
  moored_boat: 'fishing_boat',
  tent: 'camp_tent',
  iron_rock: 'rock_iron',
  coal_rock: 'rock_coal',
  silver_rock: 'rock_silver',
  gold_rock: 'rock_gold',
  copper_rock: 'rock_copper',
  tin_rock: 'rock_tin',
  cobalt_rock: 'rock_cobalt',
  gem_rock: 'rock_gem',
  starmetal_rock: 'rock_starmetal',
  clay_rock: 'clay_pit',
  aether_rock: 'rock_aether',
  aether_rock_enhanced: 'rock_aether_enhanced',
  aether_rock_pure: 'rock_aether_pure',
  aether_rock_overcharged: 'rock_aether_overcharged',
  ash_rock: 'boulder_ash',
  snow_rock: 'boulder_snow',
  shrine: 'wayside_shrine',
  bridge_wood: 'bridge_wood_deck',
  bridge_stone: 'bridge_stone_deck',
  bridge_scar: 'bridge_scar_deck',
  causeway: 'bridge_causeway_deck',
  pier: 'bridge_pier_deck',
  ash_tree: 'tree_ash',
  bare_tree: 'tree_dead',
  dead_tree: 'tree_dead',
  charred_tree: 'tree_burnt',
  apple_tree: 'tree_apple',
  oak_tree: 'tree_oak',
  willow_tree: 'tree_willow',
  swamp_tree: 'tree_bogwillow',
  silverbark_tree: 'tree_silverbark',
  ironwood_tree: 'tree_ironwood',
  poplar: 'tree_poplar',
  crop: 'crop_barley',
  flax: 'crop_flax',
  potters_wheel: 'potter_wheel',
  tanning_rack: 'tannery_rack',
  coins: 'coins_pile',
  shorn_sheep: 'sheep_shorn',
};

const DUNGEON_ENTRANCES = {
  'smugglers-grotto': 'entrance_cave',
  'old-barrow': 'entrance_barrow',
  'sunken-shrine': 'entrance_shrine',
  'deepdelve': 'entrance_mine',
  'cinder-keep': 'entrance_keep',
};

// Looks that represent natural trees/boulders where slight per-instance scale variation looks great.
const TREE_ROCK_RE = /(tree|pine|willow|poplar|ash_rock|snow_rock|boulder|cliff|stump)/i;

// Keep exact real-world dimensions baked into slice/models GLBs, with subtle variation for trees & boulders.
const NORM_SCALE_BASE = new Map([
  ['tree', 1.72],
  ['rock', 2.4],
]);

let byBase = null;
let loader = null;
const pending = new Map();
const loadedKeys = new Set();
const failedKeys = new Set();

function ensureIndex() {
  if (byBase) return byBase;
  byBase = new Map();
  const ix = getPackIndex();
  if (!ix) return byBase;
  for (const rel of Object.keys(ix)) {
    if (!rel.startsWith('slice/models/')) continue;
    const base = rel.split('/').pop().replace(/\.gl(b|tf)$/i, '');
    // Prefer non-_far versions if duplicates ever exist
    if (!byBase.has(base)) byBase.set(base, rel);
  }
  return byBase;
}

async function ensureLoader() {
  if (loader) return loader;
  await MeshoptDecoder.ready;
  const gl = new GLTFLoader();
  gl.setMeshoptDecoder(MeshoptDecoder);
  loader = gl;
  return gl;
}

// Resolve the basename (e.g. "wheat_field", "entrance_barrow") for a map object's real visual look, or null.
export function resolveLookName(o) {
  if (!o) return null;
  const map = ensureIndex();
  if (!map.size) return null;
  if (o.look === 'dungeon_entrance') {
    const ent = (o.dungeon && DUNGEON_ENTRANCES[o.dungeon]) || 'entrance_cave';
    if (map.has(ent)) return ent;
  }
  if (o.look) {
    if (map.has(o.look)) return o.look;
    const alias = LOOK_ALIASES[o.look];
    if (alias && map.has(alias)) return alias;
  }
  // Direct slice/models object (e.g. model: "star_altar") when not already in base editor catalog
  if (o.model && o.model === 'star_altar' && map.has('star_altar')) return 'star_altar';
  return null;
}

export function getLookKey(o) {
  const name = resolveLookName(o);
  return name ? '__look:' + name : null;
}

export function isLookKey(key) {
  return typeof key === 'string' && key.startsWith('__look:');
}

export function getLookScale(o, lookKey) {
  const raw = lookKey.slice('__look:'.length);
  // Real slice/models GLBs already have their exact real-world meter scale baked in.
  // Never multiply them by fallback Crate scales (e.g. [12.3, 6.3, 12.3] for wheat_field!).
  if (typeof o.scale === 'number' && TREE_ROCK_RE.test(raw)) {
    const base = /rock|boulder|cliff/i.test(raw) ? NORM_SCALE_BASE.get('rock') : NORM_SCALE_BASE.get('tree');
    const factor = Math.max(0.75, Math.min(1.45, o.scale / base));
    return [factor, factor, factor];
  }
  return [1, 1, 1];
}

function groundAndPrepModel(world, key, gltf, relPath) {
  const root = gltf.scene;
  const dir = relPath.replace(/[^/]*$/, '');
  tagTextureFiles(gltf, dir);
  // These models carry their colours on the vertices: keep them (they showed up white without this).
  root.traverse((o) => { if (o.isMesh) o.material.userData.hmVC = true; });
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (isFinite(box.min.y) && Math.abs(box.min.y) > 0.002) {
    const wrapper = new THREE.Group();
    root.position.y -= box.min.y;
    wrapper.add(root);
    world.M[key] = wrapper;
  } else {
    world.M[key] = root;
  }
  world.prepModel(key);
  loadedKeys.add(key);
}

// Ensure all unique look models referenced by a map (or list of maps) are decoded & prepped into world.M / world.parts.
export async function ensureLookModelsFor(world, objects, onProgress = null) {
  const map = ensureIndex();
  if (!map.size || !objects || !objects.length) return 0;

  const needed = new Set();
  for (const o of objects) {
    const name = resolveLookName(o);
    if (!name) continue;
    const key = '__look:' + name;
    if (loadedKeys.has(key) || failedKeys.has(key)) continue;
    needed.add(name);
  }
  if (!needed.size) return 0;

  const gl = await ensureLoader();
  const rootUrl = new URL('../', document.baseURI).href;
  const list = [...needed];
  let done = 0;

  await Promise.all(
    list.map((name) => {
      const key = '__look:' + name;
      if (pending.has(key)) return pending.get(key);
      const rel = map.get(name);
      if (!rel) return Promise.resolve();
      const url = rootUrl + rel;
      const p = new Promise((resolve) => {
        gl.load(
          url,
          (gltf) => {
            try {
              groundAndPrepModel(world, key, gltf, rel);
            } catch (err) {
              console.warn('Could not prep look model', name, err);
              failedKeys.add(key);
            }
            done++;
            if (onProgress) onProgress(done, list.length, name);
            resolve();
          },
          undefined,
          (err) => {
            console.warn('Could not load look model', rel, err);
            failedKeys.add(key);
            done++;
            if (onProgress) onProgress(done, list.length, name);
            resolve();
          }
        );
      }).finally(() => pending.delete(key));
      pending.set(key, p);
      return p;
    })
  );

  return list.length;
}

// Installs transparent instance overrides on a World object so map.objects render using their
// real slice/models/*.glb looks while keeping o.model, o.scale, and saved JSON completely untouched.
export function installLookHooks(world) {
  if (world._lookHooksInstalled) return;
  world._lookHooksInstalled = true;

  const origObjMatrix = world.objMatrix.bind(world);
  const origAddObject = world.addObject.bind(world);
  const origUpdateObject = world.updateObject.bind(world);

  const visualKeyFor = (o) => {
    const lk = getLookKey(o);
    if (lk && world.M[lk] && world.parts[lk] && world.parts[lk].length) return lk;
    return o.model;
  };

  world.visualKeyFor = visualKeyFor;

  world.objMatrix = function (o, m = new THREE.Matrix4()) {
    const vk = visualKeyFor(o);
    if (!isLookKey(vk)) return origObjMatrix(o, m);
    const cat = this.catalog[o.model] || {};
    const base = _objectBaseY ? _objectBaseY(this.map, o, cat, this.grid) : 0;
    const fy = base + (o.yOffset ?? 0) - (cat.surface ? 0 : 0.02);
    const s = getLookScale(o, vk);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(o.tiltX || 0, o.rot || 0, o.tiltZ || 0, 'YXZ'));
    return m.compose(
      new THREE.Vector3(o.x, fy, o.z),
      q,
      new THREE.Vector3(s[0], s[1], s[2])
    );
  };

  world.addObject = function (o, defer = false) {
    const vk = visualKeyFor(o);
    if (!isLookKey(vk)) return origAddObject(o, defer);
    if (!this.M[vk]) return origAddObject(o, defer);
    const g = this.groupFor(vk);
    o._g = g;
    o._slot = g.objs.length;
    g.objs.push(o);
    g.dirty = true;
    if (!defer) this.commitGroup(g);
  };

  world.updateObject = function (o) {
    const vk = visualKeyFor(o);
    if (!isLookKey(vk)) return origUpdateObject(o);
    if (!o._g || o._g.model !== vk) {
      if (o._g) this.removeObject(o);
      return this.addObject(o);
    }
    this.setInst(o._g, o._slot, this.objMatrix(o));
    this.flagGroup(o._g);
  };
}

let _objectBaseY = null;
export function setBaseYHelper(fn) {
  _objectBaseY = fn;
}
