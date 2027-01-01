// Hollowmere map editor. Edits a map (solo-rpg/world/map-format.md) and draws it with world.js.
import { World, eveningLights, THREE } from './world.js';
import * as MD from './mapdata.js';
import { buildLiquids } from './liquid.js';
import { MODELS, CATEGORIES, CHARACTERS, BY_MODEL, CHAR_BY_MODEL } from './catalog.js';
import { openPacks } from './packs-loader.js';
import { decodeOfflineMap, encodeOfflineMap, getSaveFilename, isWorldPiece, getPieceOrigin } from './piece-io.js';
import { ensureLookModelsFor, installLookHooks, setBaseYHelper, getLookScale, isLookKey } from './look-models.js';
import { buildGrassMesh, setGrassTintColor } from './grass-layer.js';
import {
  CUSTOM_CATEGORY, SUPPORTED_EXTS, slugifyModelId, prettyLabelFromName, getFileExt,
  readMeshBuffer, inspectMeshRoot, normalizeMeshRoot, registerCustomMesh, unregisterCustomMesh,
  buildCatalogSnippet, exportMeshToJSON, listPackedSliceModels, loadPackedModelBuffer,
  saveStoredMesh, deleteStoredMesh, loadAllStoredMeshes
} from './mesh-reader.js';
import { loadAllPackMeshes, restorePackMeshes, removeAllPackMeshes, packSetCount, newPackObject, ghostPackObject } from './pack-loadall.js';
import { loadDrafts, getDraft, putDraft, dropDraft, listDrafts, draftCount, pruneSaved, canPickFolder, saveToFolder, downloadZip } from './drafts.js';
import * as BL from './blocks.js';
import * as BK from './brick-lab.js';
import * as FT from './free-transform.js';
import * as BE from './blocks-editor.js';

const $ = (id) => document.getElementById(id);
const AUTOSAVE = 'hollowmere-offline-editor-v16';
let worldViewMode = 'single'; // 'single' | 'ring' | 'full'
let _worldIndexCache = null;
let hasLocalChanges = false;
function postStatus(extra = {}) { try { if (window.parent && window.parent !== window) { window.parent.postMessage({ type: 'hm:status', name: map ? map.name : '', filename: map ? getSaveFilename(map) : '', isPiece: map ? isWorldPiece(map) : false, piece: map && map._meta ? map._meta.piece : null, origin: map ? getPieceOrigin(map) : [0,0], width: map ? map.width : 0, depth: map ? map.depth : 0, buildings: map ? map.buildings.length : 0, objects: map ? map.objects.length : 0, spawns: map ? map.spawns.length : 0, warnings: S.problemCount || 0, dirty: hasLocalChanges, ...extra }, '*'); } } catch (e) {} }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r3 = (v) => Math.round(v * 1000) / 1000;
const deg = (r) => Math.round(((r * 180 / Math.PI) % 360 + 360) % 360);
const signedDeg = (r) => { let d = Math.round(r * 180 / Math.PI); d = ((d + 180) % 360 + 360) % 360 - 180; return d === -180 && r > 0 ? 180 : d; };
const degToRad = (d) => r3(clamp(d, -180, 180) * Math.PI / 180);

// ---------- renderer and scene
const view = $('view');
const GPU = (() => { try { const c = document.createElement('canvas'), gl = c.getContext('webgl2') || c.getContext('webgl'); const ext = gl.getExtension('WEBGL_debug_renderer_info'); const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)); gl.getExtension('WEBGL_lose_context')?.loseContext(); return { name, soft: /swiftshader|basic render|llvmpipe|software/i.test(name) }; } catch (e) { return { name: '?', soft: false }; } })();
const renderer = new THREE.WebGLRenderer({ antialias: !GPU.soft, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, GPU.soft ? 0.75 : 1.25));
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 600);
const lights = eveningLights(scene, renderer);
const world = new World({ scene, renderer, assetBase: './', onProgress: (d, t) => { $('loadbar').style.width = Math.round(d / t * 100) + '%'; $('loadtext').textContent = 'Loading models and textures… ' + d + ' of ' + t; } });
setBaseYHelper(MD.objectBaseY);
installLookHooks(world);
const cam = { target: new THREE.Vector3(37, 0, 38), yaw: 0.35, pitch: 0.95, dist: 34 };
let map = null, dirty = true, overlayDirty = true;
const need = () => { dirty = true; };

// ---------- edit state
const S = {
  tool: 'select', sel: [], selType: null, // selType: object | building | spawn | area
  brush: { size: 3, strength: 0.5 }, paintLayer: 'cobble', heightMode: 'raise', waterMode: 'dig', liquidKind: 0, digDepth: 0.75, walkMode: 1,
  placeModel: null, placeCat: 'Trees & plants', vary: true, snap: 0.25, placeRot: 0, placeTiltX: 0, placeTiltZ: 0, placeSearch: '',
  buildPreset: { w: 6, d: 6, style: 'stone', floors: 1, upper: 'timber' },
  spawnModel: 'skeleton', areaDraft: null, settingStart: false,
  view: { grid: false, tiles: false, areas: true, top: false, bright: false, shadows: !GPU.soft, roofs: false },
  hover: null, flash: null, problems: []
};
const undoStack = [], redoStack = [];
let idCounter = 1;
const newId = (p) => { const used = new Set([...map.objects, ...map.spawns, ...map.areas, ...map.buildings].map((x) => x.id)); while (used.has(p + idCounter)) idCounter++; return p + idCounter++; };

// ---------- tools
const ICON = {
  select: '<path d="M5 3l12 8-5 1 3 6-2 1-3-6-4 4z" fill="currentColor"/>',
  paint: '<path d="M4 16c3 0 3 4 7 3 3-1 2-5-1-6l8-9 2 2-8 9c3 1 4 5 1 7-4 2-10-1-9-6z" fill="currentColor"/>',
  height: '<path d="M2 19l6-9 4 5 3-4 7 8z" fill="currentColor"/>',
  water: '<path d="M12 3c4 5 6 8 6 11a6 6 0 01-12 0c0-3 2-6 6-11z" fill="currentColor"/>',
  build: '<path d="M3 11l9-7 9 7v9h-6v-6h-6v6H3z" fill="currentColor"/>',
  place: '<path d="M12 2l5 8h-3l4 6h-5v5h-2v-5H6l4-6H7z" fill="currentColor"/>',
  spawn: '<circle cx="12" cy="6" r="3.5" fill="currentColor"/><path d="M5 21c0-6 3-9 7-9s7 3 7 9z" fill="currentColor"/>',
  area: '<path d="M4 6l7-3 9 4-2 11-9 3-5-6z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-dasharray="3 2"/>',
  blocks: '<path d="M3 12h8v8H3zM13 12h8v8h-8zM8 3h8v8H8z" fill="currentColor"/>',
  walk: '<path d="M3 3h8v8H3zM13 13h8v8h-8z" fill="currentColor"/><path d="M13 3h8v8h-8zM3 13h8v8H3z" fill="none" stroke="currentColor" stroke-width="2"/>'
};
const TOOLS = [['select', 'Select', '1'], ['paint', 'Ground', '2'], ['height', 'Height', '3'], ['water', 'Water', '4'], ['build', 'Houses', '5'], ['place', 'Objects', '6'], ['spawn', 'People', '7'], ['area', 'Areas', '8'], ['walk', 'Walkable', '9'], ['blocks', 'Blocks', '0']];
$('rail').innerHTML = TOOLS.map(([id, name, k]) => '<button class="tool" data-tool="' + id + '" title="' + name + ' (' + k + ')" aria-pressed="false"><svg viewBox="0 0 24 24">' + ICON[id] + '</svg>' + name + '</button>').join('');
$('rail').addEventListener('click', (e) => { const b = e.target.closest('[data-tool]'); if (b) setTool(b.dataset.tool); });
function setTool(t) {
  if (S.areaDraft && t !== 'area') S.areaDraft = null;
  S.tool = t; S.settingStart = false;
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === t));
  if (t !== 'select') clearSel(false);
  if (t !== 'place' && t !== 'blocks') hideGhost();
  if (t === 'blocks') { S.placeModel = null; hideGhost(); useBlock(); }
  else if (BL.isBlockId(S.placeModel)) S.placeModel = null;
  if (t === 'walk' && !S.view.tiles) toggleView('tiles', true);
  renderSide(); overlayDirty = true; need();
}

// ---------- undo / redo
const strip = (k, v) => (k.startsWith('_') ? undefined : v);
function snapshot() { return { h: map.heights.slice(), c: map.custom ? map.custom.slice() : null, p: map.paint.slice(), t: map.tiles.slice(), l: map.liquid ? map.liquid.slice() : null, j: JSON.stringify({ buildings: map.buildings, objects: map.objects, spawns: map.spawns, areas: map.areas, start: map.start, name: map.name, waterLevel: map.waterLevel, notes: map.notes }, strip) }; }
function pushUndo() { store.edited = true; hasLocalChanges = true; undoStack.push(snapshot()); if (undoStack.length > 80) undoStack.shift(); redoStack.length = 0; changed(); }
function restore(s) {
  map.custom = s.c ? s.c.slice() : null; map.heights.set(s.h); map.paint.set(s.p); map.tiles.set(s.t); map.liquid = s.l ? s.l.slice() : null; Object.assign(map, JSON.parse(s.j));
  clearSel(false); buildLand(); rebuildGrass(); applyRoofView(); overlayDirty = true; need(); renderSide(); changed();
}
function undo() { if (!undoStack.length) return; redoStack.push(snapshot()); restore(undoStack.pop()); toast('Undone'); }
function redo() { if (!redoStack.length) return; undoStack.push(snapshot()); restore(redoStack.pop()); toast('Redone'); }
let saveTimer = 0;
// ---------- area drafts: every changed area is kept until it is saved into the game
const pieceIdOf = (m) => (m && isWorldPiece(m) && Array.isArray(m._meta.piece) ? 'p_' + m._meta.piece[0] + '_' + m._meta.piece[1] : null);
function updateSaveAll() { const b = $('saveallbtn'), n = draftCount() + (BE.libraryNeedsSaving() ? 1 : 0); if (b) b.textContent = 'Save all' + (n ? ' (' + n + ')' : ''); }
// Keeps the open area if it has changes. Encodes right away, so it is safe to switch maps straight after.
async function stashDraft() {
  const id = pieceIdOf(map);
  if (!id || !hasLocalChanges) return true;
  try {
    const json = JSON.stringify(encodeOfflineMap(map, MD.computeBlocked(map, world)));
    const done = putDraft({ id, json, name: map.name, savedAt: Date.now(), diskWas: map._meta.diskText || null });
    pieceRawCache.delete(id); updateSaveAll();
    await done;
    return true;
  } catch (e) {
    console.warn('Could not keep this area', e);
    toast('Could not keep your changes to ' + id + '. Use Save file before leaving it.', 'warn', 8000);
    return false;
  }
}
const store = { edited: false };
function changed() {
  $('undo').disabled = !undoStack.length; $('redo').disabled = !redoStack.length;
  clearTimeout(saveTimer); $('stSave').textContent = hasLocalChanges ? 'Unsaved changes…' : 'Ready';
  postStatus();
  saveTimer = setTimeout(saveNow, 1200);
}
function saveNow() {
  let local = false;
  if (pieceIdOf(map)) {
    stashDraft().then(() => {
      $('stSave').textContent = getDraft(pieceIdOf(map)) ? 'Changes kept in editor · Save all to update the game' : 'Offline world ready';
      postStatus();
    });
    return;
  }
  try {
    const encoded = encodeOfflineMap(map, world.grid);
    const json = JSON.stringify(encoded);
    localStorage.setItem(AUTOSAVE, json);
    localStorage.setItem(AUTOSAVE + '-at', String(Date.now()));
    local = true;
  } catch (e) { /* storage full (128x128 pieces can exceed 5MB localStorage quota) */ }
  $('stSave').textContent = hasLocalChanges
    ? (local ? 'Draft saved in browser · export to update game' : 'Unsaved · use Save to update game')
    : 'Offline world ready';
  postStatus();
}

// ---------- camera
function placeCamera() {
  const p = S.view.top ? 1.5 : cam.pitch;
  camera.position.set(cam.target.x + Math.sin(cam.yaw) * Math.cos(p) * cam.dist, cam.target.y + Math.sin(p) * cam.dist, cam.target.z + Math.cos(cam.yaw) * Math.cos(p) * cam.dist);
  camera.lookAt(cam.target);
  camera.far = worldViewMode === 'full' ? Math.max(2400, cam.dist * 4 + 400) : cam.dist * 4 + 200; camera.updateProjectionMatrix();
  if (worldViewMode === 'full') { scene.fog.near = Math.max(420, cam.dist * 1.5); scene.fog.far = Math.max(1250, cam.dist * 3.8); }
  else { scene.fog.near = cam.dist * 1.1 + 12; scene.fog.far = cam.dist * 2.6 + 50; }
  lights.follow(cam.target, clamp(cam.dist * 0.9, 18, 70));
}
function resize() { const r = view.getBoundingClientRect(); renderer.setSize(r.width, r.height); camera.aspect = r.width / Math.max(1, r.height); camera.updateProjectionMatrix(); need(); }
window.addEventListener('resize', resize);
const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
function setRay(ev) { const r = renderer.domElement.getBoundingClientRect(); mouse.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(mouse, camera); }
function groundPoint(ev) { setRay(ev); const h = ray.intersectObject(world.ground, false)[0]; if (h) return h.point; const t = (0 - ray.ray.origin.y) / ray.ray.direction.y; return t > 0 ? ray.ray.origin.clone().addScaledVector(ray.ray.direction, t) : null; }
// Where the thing being dragged should have moved to, measured at the height it was grabbed (not on the ground behind it).
function dragDelta(ev, d) {
  if (d.plane) {
    setRay(ev); const q = ray.ray.intersectPlane(d.plane, new THREE.Vector3());
    return q && ray.ray.direction.y < -0.08 ? [q.x - d.start.x, q.z - d.start.z] : null;
  }
  const sx = (ev.clientX - d.sx) * d.perPx, sy = (ev.clientY - d.sy) * d.perPx / 0.3, c = Math.cos(cam.yaw), s = Math.sin(cam.yaw);
  return [sx * c + sy * s, -sx * s + sy * c];
}
function dragAnchor(ev, point) {
  setRay(ev);
  // looking almost level at something tall, a flat plane would fling it far away, so follow the screen instead
  if (ray.ray.direction.y < -0.25) return { start: point.clone(), plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -point.y) };
  const h = renderer.domElement.getBoundingClientRect().height;
  return { sx: ev.clientX, sy: ev.clientY, perPx: 2 * camera.position.distanceTo(point) * Math.tan(camera.fov * Math.PI / 360) / h };
}
function toScreen(x, y, z) { const v = new THREE.Vector3(x, y, z).project(camera), r = renderer.domElement.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height, v.z < 1 && v.z > -1]; }

// ---------- overlay drawn on the ground (grid, walkable tiles, areas, warnings, selection)
let ovCanvas, ovCtx, ovTex, ovMesh, PX = 16;
function buildOverlay() {
  if (ovMesh) { scene.remove(ovMesh); ovTex.dispose(); }
  PX = clamp(Math.floor(2048 / Math.max(map.width, map.depth)), 4, 16);
  ovCanvas = document.createElement('canvas'); ovCanvas.width = map.width * PX; ovCanvas.height = map.depth * PX; ovCtx = ovCanvas.getContext('2d');
  ovTex = new THREE.CanvasTexture(ovCanvas); ovTex.colorSpace = THREE.SRGBColorSpace; ovTex.anisotropy = 4;
  const g = new THREE.BufferGeometry(), gg = world.ground.geometry;
  g.setIndex(gg.index); g.setAttribute('position', gg.attributes.position); g.setAttribute('uv', world.overlayUV);
  ovMesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: ovTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, fog: false, toneMapped: false }));
  ovMesh.frustumCulled = false; ovMesh.renderOrder = 2; scene.add(ovMesh);
  overlayDirty = true;
}
function tileRect(g, tx, tz, inset = 0) { g.fillRect(tx * PX + inset, tz * PX + inset, PX - inset * 2, PX - inset * 2); }
function drawOverlay() {
  overlayDirty = false;
  const g = ovCtx, W = map.width, D = map.depth, grid = world.grid;
  g.clearRect(0, 0, ovCanvas.width, ovCanvas.height);
  if (S.view.areas || S.tool === 'area') for (const a of map.areas) {
    if (!a.points || a.points.length < 2) continue;
    g.beginPath(); a.points.forEach(([x, z], i) => (i ? g.lineTo(x * PX, z * PX) : g.moveTo(x * PX, z * PX))); g.closePath();
    const sel = S.selType === 'area' && S.sel.includes(a);
    g.fillStyle = (a.color || '#e0b050') + (sel ? '44' : '24'); g.fill();
    g.lineWidth = Math.max(2, PX / 5); g.setLineDash([PX * 0.6, PX * 0.4]); g.strokeStyle = (a.color || '#e0b050') + (sel ? 'ff' : 'b0'); g.stroke(); g.setLineDash([]);
  }
  if (S.view.tiles || S.tool === 'walk') {
    for (let tz = 0; tz < D; tz++) for (let tx = 0; tx < W; tx++) {
      const i = tz * W + tx, man = map.tiles[i];
      if (man === 1) { g.fillStyle = '#ff2a1ab0'; tileRect(g, tx, tz, 1); }
      else if (man === 2) { g.fillStyle = '#3cff5a90'; tileRect(g, tx, tz, 1); }
      else if (grid.blocked[i]) { const w = grid.owner[i] && grid.owner[i].kind === 'water'; g.fillStyle = w ? '#2050ff40' : '#ff3a2a66'; tileRect(g, tx, tz, 1); }
    }
    g.strokeStyle = '#7ac8ff'; g.lineWidth = Math.max(1.5, PX / 8);
    for (const B of map.buildings) for (const [tx, tz] of MD.doorApron(B)) g.strokeRect(tx * PX + 2, tz * PX + 2, PX - 4, PX - 4);
  }
  if (S.view.grid || S.tool === 'walk' || S.tool === 'build') {
    g.strokeStyle = '#00000038'; g.lineWidth = 1; g.beginPath();
    for (let x = 0; x <= W; x++) { g.moveTo(x * PX + 0.5, 0); g.lineTo(x * PX + 0.5, D * PX); }
    for (let z = 0; z <= D; z++) { g.moveTo(0, z * PX + 0.5); g.lineTo(W * PX, z * PX + 0.5); }
    g.stroke();
  }
  // start tile
  g.fillStyle = '#ffd76a'; g.strokeStyle = '#000'; g.lineWidth = 2;
  { const [sx, sz] = map.start, c = PX / 2; g.beginPath(); for (let k = 0; k < 10; k++) { const r = k % 2 ? c * 0.4 : c * 0.9, a = k / 10 * Math.PI * 2 - Math.PI / 2; g.lineTo(sx * PX + c + Math.cos(a) * r, sz * PX + c + Math.sin(a) * r); } g.closePath(); g.fill(); g.stroke(); }
  // monster wander ranges
  for (const s of map.spawns) if (s.kind === 'monster' && s.wander) { g.strokeStyle = '#ff6a5a99'; g.lineWidth = 2; g.strokeRect((s.x - s.wander) * PX, (s.z - s.wander) * PX, (s.wander * 2 + 1) * PX, (s.wander * 2 + 1) * PX); }
  // selection
  g.lineWidth = Math.max(2, PX / 6); g.strokeStyle = '#ffd76a';
  if (S.selType === 'building') for (const B of S.sel) { g.strokeRect(B.a * PX, B.b * PX, (B.w + 1) * PX, (B.d + 1) * PX); g.fillStyle = '#7ac8ff99'; for (const [tx, tz] of MD.doorApron(B)) tileRect(g, tx, tz, 3); }
  if (S.selType === 'object') for (const o of S.sel) { g.fillStyle = '#ffd76a55'; for (const [tx, tz] of MD.objectTiles(o, BY_MODEL[o.model], world.sizes[o.model])) tileRect(g, tx, tz, 1); const [cx, cz] = [o.x * PX, o.z * PX]; g.beginPath(); g.arc(cx, cz, PX * 0.25, 0, 7); g.stroke(); }
  if (S.selType === 'spawn') for (const s of S.sel) g.strokeRect(s.x * PX + 1, s.z * PX + 1, PX - 2, PX - 2);
  // ghost footprint (placing a building or object)
  if (S.ghostTiles) { g.fillStyle = S.ghostBad ? '#ff4a3a88' : '#8aff6a66'; for (const [tx, tz] of S.ghostTiles) tileRect(g, tx, tz, 1); }
  // area being drawn
  if (S.areaDraft && S.areaDraft.length) {
    g.strokeStyle = '#fff'; g.lineWidth = Math.max(2, PX / 5); g.beginPath();
    S.areaDraft.forEach(([x, z], i) => (i ? g.lineTo(x * PX, z * PX) : g.moveTo(x * PX, z * PX)));
    if (S.hover && S.hover.snapPt) g.lineTo(S.hover.snapPt[0] * PX, S.hover.snapPt[1] * PX);
    g.stroke(); g.fillStyle = '#fff'; for (const [x, z] of S.areaDraft) { g.beginPath(); g.arc(x * PX, z * PX, PX * 0.25, 0, 7); g.fill(); }
  }
  // warnings
  const fl = S.flash && performance.now() < S.flash.until ? S.flash.tiles : [];
  for (const [tx, tz] of fl) { g.fillStyle = '#ff3a1acc'; tileRect(g, tx, tz, 1); g.strokeStyle = '#fff'; g.lineWidth = 2; g.strokeRect(tx * PX + 1, tz * PX + 1, PX - 2, PX - 2); }
  ovTex.needsUpdate = true;
}

// ---------- brush ring
const ringGeo = new THREE.BufferGeometry(); ringGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(65 * 3), 3));
const ring = new THREE.Line(ringGeo, new THREE.LineBasicMaterial({ color: '#ffe9a8', depthTest: false, transparent: true, opacity: 0.9, fog: false, toneMapped: false }));
ring.renderOrder = 5; ring.frustumCulled = false; ring.visible = false; scene.add(ring);
function placeRing(x, z, r, square) {
  const p = ringGeo.attributes.position;
  for (let i = 0; i <= 64; i++) {
    let px, pz;
    if (square) { const t = i / 64 * 4, s = Math.floor(t) % 4, f = t - Math.floor(t); const c = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]]; px = x + r * lerp(c[s][0], c[s + 1][0], f); pz = z + r * lerp(c[s][1], c[s + 1][1], f); }
    else { const a = i / 64 * Math.PI * 2; px = x + Math.cos(a) * r; pz = z + Math.sin(a) * r; }
    p.setXYZ(i, px, MD.heightAt(map, px, pz) + 0.08, pz);
  }
  p.needsUpdate = true; ring.visible = true;
}

// ---------- ghost (object being placed)
let ghost = null, ghostModel = null;
function showGhost(model) {
  if (ghostModel === model && ghost) return;
  hideGhost(); ghostModel = model;
  const src = world.M[model]; if (!src) return;
  ghost = src.clone(true); ghost.traverse((o) => { if (o.isMesh) { o.material = world.lambertOf(o.material); o.castShadow = false; } });
  scene.add(ghost);
}
function hideGhost() { if (ghost) scene.remove(ghost); ghost = null; ghostModel = null; S.ghostTiles = null; overlayDirty = true; need(); }
const snapV = (v, s) => (s ? Math.round(v / s) * s : v);
function snapFor(model) { const c = BY_MODEL[model]; return c && c.snap ? c.snap : S.snap; }
function snapPos(p, model, ev) {
  const s = ev && ev.altKey ? 0 : snapFor(model);
  if (s === 1) return [Math.floor(p.x) + 0.5, Math.floor(p.z) + 0.5];
  return [r3(snapV(p.x, s)), r3(snapV(p.z, s))];
}

// Blocks and your own objects pull flush against each other when they come close, so walls join with no gap.
// Works with pieces turned the same way or by quarter turns, and not tilted. Returns how far to move.
// How far a model reaches to each side, judged by its big flat end face, so a ledge or a top stone that
// sticks out a little does not hold two walls apart. Falls back to the outermost point.
const faceCache = new Map();
function faceExtents(model) {
  const parts = world.prepModel(model), z = world.sizes[model];
  if (!z) return null;
  const hit = faceCache.get(model);
  if (hit && hit.parts === parts) return hit.ext;
  const planes = [new Map(), new Map(), new Map(), new Map()]; // facing -x, +x, -z, +z
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), e = new THREE.Vector3();
  for (const part of parts || []) {
    const pos = part.geo.attributes.position, ix = part.geo.index, count = ix ? ix.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      [a, b, c].forEach((v, k) => v.fromBufferAttribute(pos, ix ? ix.getX(i + k) : i + k).applyMatrix4(part.local));
      n.subVectors(b, a).cross(e.subVectors(c, a));
      const area = n.length() / 2;
      if (area < 1e-6) continue;
      n.normalize();
      for (const [side, axis] of [[0, 'x'], [2, 'z']]) {
        if (Math.abs(n[axis]) < 0.97) continue;
        const at = Math.round(a[axis] * 100) / 100, lo = axis === 'x' ? z.x0 : z.z0, hi = axis === 'x' ? z.x1 : z.z1;
        const s = at < (lo + hi) / 2 ? side : side + 1; // by where it is: cut blocks have faces wound either way
        if (Math.abs(at - (s === side ? lo : hi)) <= Math.min(0.6, (hi - lo) * 0.3)) planes[s].set(at, (planes[s].get(at) || 0) + area);
      }
    }
  }
  const ext = [z.x0, z.x1, z.z0, z.z1].map((edge, s) => {
    const across = s < 2 ? z.z1 - z.z0 : z.x1 - z.x0;
    let best = null;
    for (const [at, area] of planes[s]) if (!best || area > best.area) best = { at, area };
    return best && best.area > across * (z.h - z.y0) * 0.3 ? best.at : edge;
  });
  faceCache.set(model, { parts, ext });
  return ext;
}
const baseOf = (o) => world.objMatrix(o).elements[13];
// Which things join up edge to edge: your blocks and objects, imported models, and wall-like pieces.
const joins = (o) => !o.tiltX && !o.tiltZ && !!world.sizes[o.model] && (BL.isOurs(o.model) || /wall|fence|gate|tower|floor|stair|bridge|palisade|rampart|battlement/i.test(o.model));
// Returns [dx, dz, level]: the small move that puts these flush against a neighbour, and the height to stand at (or null).
function magnet(moving) {
  const none = [0, 0, null];
  if (!moving.length || !moving.every(joins)) return none;
  const scaleOf = (o) => (Array.isArray(o.scale) ? o.scale : [o.scale ?? 1, o.scale ?? 1, o.scale ?? 1]);
  const corners = (o) => {
    const x = faceExtents(o.model), sc = scaleOf(o), c = Math.cos(o.rot || 0), sn = Math.sin(o.rot || 0);
    return [[x[0], x[2]], [x[1], x[2]], [x[0], x[3]], [x[1], x[3]]].map(([px, pz]) => [o.x + px * sc[0] * c + pz * sc[2] * sn, o.z - px * sc[0] * sn + pz * sc[2] * c]);
  };
  const REACH = 0.6, base = Math.min(...moving.map(baseOf));
  let best = null;
  for (const n of map.objects) {
    if (moving.includes(n) || !joins(n) || Math.hypot(n.x - moving[0].x, n.z - moving[0].z) > 30) continue;
    const quarter = ((moving[0].rot || 0) - (n.rot || 0)) / (Math.PI / 2);
    if (Math.abs(quarter - Math.round(quarter)) > 0.02) continue;
    const c = Math.cos(n.rot || 0), sn = Math.sin(n.rot || 0), sz = faceExtents(n.model), sc = scaleOf(n);
    const nb = [sz[0] * sc[0], sz[1] * sc[0], sz[2] * sc[2], sz[3] * sc[2]];
    const pts = moving.flatMap(corners).map(([x, z]) => [(x - n.x) * c - (z - n.z) * sn, (x - n.x) * sn + (z - n.z) * c]);
    const xs = pts.map((q) => q[0]), zs = pts.map((q) => q[1]);
    const a = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    // how far apart the two are along each way (below zero means they overlap there)
    const apartX = Math.max(nb[0] - a[1], a[0] - nb[1]), apartZ = Math.max(nb[2] - a[3], a[2] - nb[3]);
    if (apartX > REACH || apartZ > REACH) continue;
    const pick = (lo, hi, nlo, nhi, otherApart) => {
      // end to end first; otherwise line the faces up
      const butt = [nhi - lo, nlo - hi].filter((d) => Math.abs(d) <= REACH && otherApart < -0.05);
      const flush = [nlo - lo, nhi - hi].filter((d) => Math.abs(d) <= REACH);
      const list = butt.length ? butt : flush;
      return list.length ? { d: list.sort((p, q) => Math.abs(p) - Math.abs(q))[0], butt: !!butt.length } : null;
    };
    const px = pick(a[0], a[1], nb[0], nb[1], apartZ), pz = pick(a[2], a[3], nb[2], nb[3], apartX);
    if (!(px && px.butt) && !(pz && pz.butt)) continue;
    const dx = px ? px.d : 0, dz = pz ? pz.d : 0, score = Math.hypot(dx, dz);
    const dy = baseOf(n) - base;
    if (!best || score < best.score) best = { score, move: [dx * c + dz * sn, -dx * sn + dz * c, Math.abs(dy) < 1.5 ? baseOf(n) : null] };
  }
  return best ? best.move : none;
}
// Done after the sideways move, because the ground under the new spot may be higher or lower.
function levelTo(list, level) {
  if (level === null) return;
  const dy = level - Math.min(...list.map(baseOf));
  for (const o of list) raise(o, dy);
}
function raise(o, dy) {
  if (Math.abs(dy) < 0.005) return;
  const usual = (!o.look && BY_MODEL[o.model] && BY_MODEL[o.model].yOffset) || 0, v = r3((o.yOffset ?? usual) + dy);
  if (Math.abs(v - usual) > 0.001) o.yOffset = v; else delete o.yOffset;
}
function stick(o, ev) {
  if (ev && ev.altKey) return o;
  const [dx, dz, level] = magnet([o]);
  o.x = r3(o.x + dx); o.z = r3(o.z + dz); levelTo([o], level);
  return o;
}

// ---------- selection
function clearSel(render = true) { S.sel = []; S.selType = null; overlayDirty = true; need(); if (render) renderSide(); syncHandles(); }
function select(items, type, add = false) {
  if (add && S.selType === type) { for (const it of items) { const i = S.sel.indexOf(it); if (i >= 0) S.sel.splice(i, 1); else S.sel.push(it); } }
  else { S.sel = [...items]; S.selType = items.length ? type : null; }
  if (!S.sel.length) S.selType = null;
  overlayDirty = true; need(); renderSide(); syncHandles();
}

// ---------- after a change: recompute walkable tiles, warnings, glow
function afterEdit({ objects = [], glow = true } = {}) {
  world.recomputeBlocked();
  if (objects.some((o) => BY_MODEL[o.model] && BY_MODEL[o.model].surface)) world.refreshAllObjects();
  if (glow) world.refreshGlow();
  overlayDirty = true; need(); updateWarnCount();
}
function warnFor(objs) {
  const out = [];
  for (const o of objs) for (const p of MD.checkObject(map, world.grid, o, world)) out.push(p);
  for (const B of map.buildings) for (const p of doorwayProblems(B)) if (objs.includes(p.ref) && !out.some((q) => q.text.includes('doorway of ' + B.name))) out.push(p);
  if (out.length) { toast(out[0].text + (out.length > 1 ? ' (+' + (out.length - 1) + ' more)' : ''), 'warn', 5000); flash(out.flatMap((p) => p.tiles)); }
  return out;
}
function flash(tiles, ms = 4000) { S.flash = { tiles, until: performance.now() + ms }; overlayDirty = true; need(); setTimeout(() => { overlayDirty = true; need(); }, ms + 50); }
let warnTimer = 0;
function updateWarnCount() {
  clearTimeout(warnTimer);
  warnTimer = setTimeout(() => { let n = 0; for (const o of map.objects) n += MD.checkObject(map, world.grid, o, world).length; for (const B of map.buildings) n += doorwayProblems(B).length; S.problemCount = n; $('stWarn').innerHTML = n ? '<span class="warn">' + n + ' path warning' + (n > 1 ? 's' : '') + '</span> (Check map)' : 'No path warnings'; postStatus(); }, 400);
}

// ---------- toasts
function toast(text, cls = '', ms = 2200) { const el = document.createElement('div'); el.className = 'toast ' + cls; el.textContent = text; $('toasts').appendChild(el); setTimeout(() => el.remove(), ms); while ($('toasts').children.length > 4) $('toasts').firstChild.remove(); }

// ---------- terrain brushes
function brushVerts(p, r, fn) {
  const W1 = map.width + 1, x0 = Math.max(0, Math.floor(p.x - r)), x1 = Math.min(map.width, Math.ceil(p.x + r)), z0 = Math.max(0, Math.floor(p.z - r)), z1 = Math.min(map.depth, Math.ceil(p.z + r));
  for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
    const d = Math.hypot(x - p.x, z - p.z); if (d > r) continue;
    const f = 1 - Math.pow(d / r, 2.2); // soft falloff
    fn(z * W1 + x, Math.max(0, f), x, z);
  }
  return [x0, z0, x1, z1];
}
const LAYERS = { grass: -1, sand: 2, dirt: 0, cobble: 1 };
const ABOVE = { [-1]: [2, 0, 1], 2: [0, 1], 0: [1], 1: [] };
function paintAt(p, dt) {
  const slot = /^c[0-3]$/.test(S.paintLayer) ? +S.paintLayer[1] : -1;
  if (slot >= 0 && !BL.library.ground[slot]) return;
  if (slot >= 0 && !map.custom) map.custom = new Uint8Array((map.width + 1) * (map.depth + 1) * 4);
  if (slot >= 0) { // your own texture goes on top; the others on this spot fade out
    const amt2 = S.brush.strength * dt * 600, C = map.custom;
    const box = brushVerts(p, S.brush.size, (i, f) => {
      for (let k = 0; k < 4; k++) C[i * 4 + k] = k === slot ? Math.min(255, C[i * 4 + k] + amt2 * f) : Math.max(0, C[i * 4 + k] - amt2 * f);
    });
    world.updateGround(box[0], box[1], box[2], box[3]);
    scheduleGrassRebuild();
    return;
  }
  const L = LAYERS[S.paintLayer], r = S.brush.size, amt = S.brush.strength * dt * 600, P = map.paint;
  const box = brushVerts(p, r, (i, f) => {
    const a = amt * f;
    if (L >= 0) P[i * 3 + L] = Math.min(255, P[i * 3 + L] + a);
    for (const k of ABOVE[L]) P[i * 3 + k] = Math.max(0, P[i * 3 + k] - a);
    if (map.custom) for (let k = 0; k < 4; k++) map.custom[i * 4 + k] = Math.max(0, map.custom[i * 4 + k] - a); // painting over your own texture covers it
  });
  world.updateGround(box[0], box[1], box[2], box[3]);
  scheduleGrassRebuild();
}
// What the low ground holds, tile by tile (0 water, 1 lava, 2 pit, 3 dry floor)
function liquidPaint(p, r, kind) {
  if (!map.liquid) { if (kind === 0) return false; map.liquid = new Uint8Array(map.width * map.depth); }
  let changedAny = false;
  for (let z = Math.max(0, Math.floor(p.z - r)); z <= Math.min(map.depth - 1, Math.ceil(p.z + r)); z++) for (let x = Math.max(0, Math.floor(p.x - r)); x <= Math.min(map.width - 1, Math.ceil(p.x + r)); x++) {
    const i = z * map.width + x;
    if (map.liquid[i] !== kind && Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) <= r) { map.liquid[i] = kind; changedAny = true; }
  }
  return changedAny;
}
function heightAtBrush(p, dt, mode) {
  if (mode === 'liquid') { if (liquidPaint(p, S.brush.size, S.liquidKind)) world.updateLiquid(); return; }
  // the slope round a hole is part of it, so it takes the same kind
  if (mode === 'dig') {
    liquidPaint(p, S.brush.size + 1, S.liquidKind);
    // a hole full of lava or nothing has bare earth sides, not lawn (repaint with the Ground tool if you like)
    if (S.liquidKind !== 0) brushVerts(p, S.brush.size + 1.5, (i) => { const P = map.paint; P[i * 3] = Math.max(P[i * 3], 235); if (map.custom) for (let c = 0; c < 4; c++) map.custom[i * 4 + c] = 0; });
  }
  const r = S.brush.size, H = map.heights, W1 = map.width + 1, k = S.brush.strength * dt;
  const src = mode === 'smooth' ? H.slice() : null;
  const box = brushVerts(p, r, (i, f, x, z) => {
    if (mode === 'raise') H[i] += k * 2.2 * f;
    else if (mode === 'lower') H[i] -= k * 2.2 * f;
    else if (mode === 'flatten') H[i] = lerp(H[i], S.flatTo, clamp(k * 8 * f, 0, 1));
    else if (mode === 'smooth') { let s = 0, n = 0; for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, zz = z + dz; if (xx < 0 || zz < 0 || xx > map.width || zz > map.depth) continue; s += src[zz * W1 + xx]; n++; } H[i] = lerp(H[i], s / n, clamp(k * 10 * f, 0, 1)); }
    else if (mode === 'dig') H[i] = lerp(H[i], Math.min(H[i], map.waterLevel - S.digDepth), clamp(k * 6 * f, 0, 1));
    else if (mode === 'fill') H[i] = lerp(H[i], Math.max(H[i], map.waterLevel + 0.22), clamp(k * 6 * f, 0, 1));
    H[i] = clamp(H[i], -300, 300);
  });
  world.updateGround(box[0], box[1], box[2], box[3]);
  // things standing on changed ground follow it
  for (const o of map.objects) if (o.x >= box[0] - 1 && o.x <= box[2] + 1 && o.z >= box[1] - 1 && o.z <= box[3] + 1) world.updateObject(o);
  for (const s of map.spawns) if (s.x >= box[0] - 1 && s.x <= box[2] + 1 && s.z >= box[1] - 1 && s.z <= box[3] + 1) world.updateSpawn(s);
  scheduleGrassRebuild();
}
function walkPaint(p) {
  const n = Math.max(0, Math.round(S.brush.size) - 1), cx = Math.floor(p.x), cz = Math.floor(p.z); let ch = false;
  for (let z = cz - n; z <= cz + n; z++) for (let x = cx - n; x <= cx + n; x++) { if (x < 0 || z < 0 || x >= map.width || z >= map.depth) continue; const i = z * map.width + x; if (map.tiles[i] !== S.walkMode) { map.tiles[i] = S.walkMode; ch = true; } }
  if (ch) { world.recomputeBlocked(); overlayDirty = true; need(); }
}
// Flatten the ground under a building (and blend a ring around it)
function flattenFor(B) {
  const fy = MD.floorY(B) - 0.03, W1 = map.width + 1, H = map.heights;
  const x0 = B.a - 1, x1 = B.a + B.w + 2, z0 = B.b - 1, z1 = B.b + B.d + 2;
  for (let z = z0 - 3; z <= z1 + 3; z++) for (let x = x0 - 3; x <= x1 + 3; x++) {
    if (x < 0 || z < 0 || x > map.width || z > map.depth) continue;
    const dx = Math.max(x0 - x, 0, x - x1), dz = Math.max(z0 - z, 0, z - z1), d = Math.hypot(dx, dz);
    const t = d <= 0 ? 1 : d >= 3.5 ? 0 : 1 - d / 3.5;
    H[z * W1 + x] = lerp(H[z * W1 + x], fy, t * t * (3 - 2 * t));
  }
  world.updateGround(x0 - 4, z0 - 4, x1 + 4, z1 + 4);
  for (const o of map.objects) if (o.x > x0 - 5 && o.x < x1 + 5 && o.z > z0 - 5 && o.z < z1 + 5) world.updateObject(o);
}

// ---------- buildings
function buildingObjects(B) { return map.objects.filter((o) => { const tx = Math.floor(o.x), tz = Math.floor(o.z); return tx >= B.a && tx <= B.a + B.w && tz >= B.b && tz <= B.b + B.d; }); }
function buildingSpawns(B) { return map.spawns.filter((s) => s.x >= B.a && s.x <= B.a + B.w && s.z >= B.b && s.z <= B.b + B.d); }
function moveBuilding(B, dx, dz, carry) {
  carry = carry || { objs: buildingObjects(B), sps: buildingSpawns(B) };
  for (const o of carry.objs) { o.x = r3(o.x + dx); o.z = r3(o.z + dz); }
  for (const s of carry.sps) { s.x += dx; s.z += dz; }
  B.a += dx; B.b += dz;
}
// Trees, plants and rocks under a building (or in its doorway) are cleared away. Returns how many.
function clearNatureUnder(B, keep = []) {
  const apron = MD.doorApron(B);
  const gone = map.objects.filter((o) => {
    if (keep.includes(o)) return false;
    const c = BY_MODEL[o.model]; if (!c || !(c.cat === 'Trees & plants' || c.cat === 'Rocks') || /PropVine/.test(o.model)) return false;
    const tx = Math.floor(o.x), tz = Math.floor(o.z);
    return (tx >= B.a - 1 && tx <= B.a + B.w + 1 && tz >= B.b - 1 && tz <= B.b + B.d + 1) || apron.some(([x, z]) => x === tx && z === tz);
  });
  for (const o of gone) { world.removeObject(o); map.objects.splice(map.objects.indexOf(o), 1); }
  return gone.length;
}
function rotateBuilding(B) {
  const cx = B.a + 0.5 + B.w / 2, cz = B.b + 0.5 + B.d / 2;
  const inObjs = buildingObjects(B), inSp = buildingSpawns(B);
  const turn = (side, k) => { const n = MD.modulesOn(B, side); return side === 'N' ? ['E', k] : side === 'E' ? ['S', n - 1 - k] : side === 'S' ? ['W', k] : ['N', n - 1 - k]; };
  B.door = turn(...B.door); B.windows = (B.windows || []).map(([s, k]) => turn(s, k));
  if (B.chimney) B.chimney = [-B.chimney[1], B.chimney[0]];
  const w = B.w; B.w = B.d; B.d = w; B.a = Math.round(cx - 0.5 - B.w / 2); B.b = Math.round(cz - 0.5 - B.d / 2);
  // (x, z) around the centre turns to (-z, x): clockwise seen from above
  for (const o of inObjs) { const dx = o.x - cx, dz = o.z - cz; o.x = r3(cx - dz); o.z = r3(cz + dx); o.rot = (o.rot || 0) - Math.PI / 2; }
  for (const s of inSp) { const dx = s.x + 0.5 - cx, dz = s.z + 0.5 - cz; s.x = Math.floor(cx - dz); s.z = Math.floor(cz + dx); s.facing = (s.facing || 0) - Math.PI / 2; }
}
function rebuildBuilding(B, { flatten = false } = {}) {
  if (flatten) flattenFor(B);
  world.addBuilding(B);
  for (const o of buildingObjects(B)) world.updateObject(o);
  for (const s of buildingSpawns(B)) world.updateSpawn(s);
  applyRoofView();
}
function applyRoofView() {
  const inB = testState && testState.inB;
  for (const [B, rec] of world.bmeshes) for (const m of rec.upper) m.visible = !S.view.roofs && B !== inB;
  need();
}
function newBuilding(a, b) {
  const p = S.buildPreset, n = map.buildings.length + 1;
  return { id: newId('b'), name: (p.style === 'stone' ? 'Stone house ' : 'House ') + n, a, b, w: p.w, d: p.d, style: p.style, floors: p.floors, upper: p.floors > 1 ? p.upper : undefined, jetty: p.floors > 1 && p.upper === 'timber', quoins: p.style === 'stone', door: ['S', Math.max(0, Math.floor(p.w / 4))], windows: [['N', 0], ['E', 0], ['W', 0]].filter(([s, k]) => k < MD.modulesOn(p, s)), floor: p.style === 'stone' ? 'FloorBrick' : 'FloorWoodDark', chimney: [1, -1], floorY: 0.06 };
}
const PIECE_WORDS = (n) => (/PropSupport/.test(n) ? 'A wooden brace' : /WallBottomCover/.test(n) ? 'A timber beam' : /Corner/.test(n) ? 'A corner post' : /Roof/.test(n) ? 'Part of the roof' : /Chimney/.test(n) ? 'The chimney' : /Window|Shutter/.test(n) ? 'A window' : /Wall/.test(n) ? 'A wall' : 'Part of the building');
// Anything inside a door opening: the door's width and head height, 1 m deep on both sides of the wall.
function doorwayProblems(B) {
  const out = [], rec = world.bmeshes.get(B); if (!rec) return out;
  const tiles = (() => { const t = MD.doorTile(B), [dx, dz] = MD.OUT[B.door[0]]; return [t, [t[0] + dx, t[1] + dz], [t[0] - dx, t[1] - dz]]; })();
  for (const n of rec.doorHits || []) out.push({ text: PIECE_WORDS(n) + ' sticks into the doorway of ' + (B.name || 'a building') + '.', tiles, kind: 'building', ref: B });
  for (const o of world.doorObjectHits(B)) out.push({ text: (o.name || BY_MODEL[o.model]?.label || o.model) + ' sticks into the doorway of ' + (B.name || 'a building') + '.', tiles, kind: 'object', ref: o });
  return out;
}
function buildingProblems(B) {
  const out = map.buildings.includes(B) ? doorwayProblems(B) : [];
  for (const O of map.buildings) if (O !== B && B.a <= O.a + O.w && O.a <= B.a + B.w && B.b <= O.b + O.d && O.b <= B.b + B.d) out.push({ text: 'Overlaps ' + (O.name || 'another building') + '.', tiles: [] });
  for (const o of map.objects) { const c = BY_MODEL[o.model]; if (c && (c.cat === 'Trees & plants' || c.cat === 'Rocks')) continue; const tx = Math.floor(o.x), tz = Math.floor(o.z); if (MD.onWallRing(B, tx, tz) && MD.objectTiles(o, c, world.sizes[o.model]).length) out.push({ text: (c?.label || o.model) + ' is in the way of a wall of ' + B.name + '.', tiles: [[tx, tz]] }); }
  const ap = MD.doorApron(B), apron = [ap[1], ap[4]];
  for (const o of map.objects) { if (MD.objectTiles(o, BY_MODEL[o.model], world.sizes[o.model]).some(([x, z]) => apron.some(([ax, az]) => ax === x && az === z))) out.push({ text: (BY_MODEL[o.model]?.label || o.model) + ' blocks the doorway of ' + B.name + '.', tiles: apron }); }
  if (map.buildings.includes(B)) for (const o of map.objects) for (const p of MD.checkObject(map, world.grid, o, world)) if (/crowds the doorway/.test(p.text) && p.text.includes(B.name)) out.push(p);
  if (B.a < 0 || B.b < 0 || B.a + B.w >= map.width || B.b + B.d >= map.depth) out.push({ text: 'Part of the building is off the map.', tiles: [] });
  return out;
}

// ---------- input
const cvs = renderer.domElement;
cvs.addEventListener('contextmenu', (e) => e.preventDefault());
let drag = null, painting = null, spaceDown = false;
cvs.addEventListener('pointerdown', (e) => {
  cvs.focus(); cvs.setPointerCapture?.(e.pointerId);
  if (e.button === 2 || (e.button === 0 && e.ctrlKey && !testState)) { drag = { kind: 'orbit', x: e.clientX, y: e.clientY, yaw: cam.yaw, pitch: cam.pitch }; return; }
  if (e.button === 1 || (e.button === 0 && spaceDown)) { drag = { kind: 'pan', x: e.clientX, y: e.clientY, start: cam.target.clone() }; return; }
  if (e.button !== 0) return;
  if (testState) { testClick(e); return; }
  toolDown(e);
});
cvs.addEventListener('pointermove', (e) => {
  if (drag && drag.kind === 'orbit') { cam.yaw = drag.yaw - (e.clientX - drag.x) * 0.008; cam.pitch = clamp(drag.pitch + (e.clientY - drag.y) * 0.005, 0.3, 1.5); need(); return; }
  if (drag && drag.kind === 'pan') {
    const k = cam.dist * 0.0016, dx = (e.clientX - drag.x) * k, dz = (e.clientY - drag.y) * k, c = Math.cos(cam.yaw), s = Math.sin(cam.yaw);
    cam.target.set(clamp(drag.start.x - dx * c - dz * s, -10, map.width + 10), drag.start.y, clamp(drag.start.z + dx * s - dz * c, -10, map.depth + 10)); need(); return;
  }
  if (testState) return;
  toolMove(e);
});
cvs.addEventListener('pointerup', (e) => { if (drag && (drag.kind === 'orbit' || drag.kind === 'pan')) { drag = null; return; } toolUp(e); });
cvs.addEventListener('pointerleave', () => { ring.visible = false; if (ghost) ghost.visible = false; need(); });
cvs.addEventListener('wheel', (e) => { e.preventDefault(); if ((S.tool === 'place' || S.tool === 'blocks') && e.shiftKey && !testState) { S.placeRot += Math.sign(e.deltaY) * Math.PI / 12; toolMove(e); return; } const maxD = worldViewMode === 'full' ? 920 : worldViewMode === 'ring' ? 360 : Math.max(120, Math.max(map.width, map.depth) * 1.6); cam.dist = clamp(cam.dist * (1 + Math.sign(e.deltaY) * 0.12), 4, maxD); need(); }, { passive: false });
cvs.addEventListener('dblclick', () => { if (S.tool === 'area' && S.areaDraft) finishArea(); });
cvs.tabIndex = 0;

function toolDown(e) {
  const p = groundPoint(e);
  if (S.settingStart && p) { pushUndo(); map.start = [clamp(Math.floor(p.x), 0, map.width - 1), clamp(Math.floor(p.z), 0, map.depth - 1)]; S.settingStart = false; toast('Start tile set'); overlayDirty = true; renderSide(); return; }
  const t = S.tool;
  if (t === 'select') {
    setRay(e); const hit = world.pick(ray, { roofsAsGround: false });
    if (hit && (hit.object || hit.building || hit.spawn)) {
      const type = hit.object ? 'object' : hit.building ? 'building' : 'spawn', item = hit.object || hit.building || hit.spawn;
      if (e.shiftKey) { select([item], type, true); return; }
      if (!(S.selType === type && S.sel.includes(item))) select([item], type);
      drag = { kind: 'move', type, ...dragAnchor(e, hit.point), moved: false, orig: S.sel.map((it) => (type === 'object' ? [it.x, it.z] : type === 'building' ? [it.a, it.b] : [it.x, it.z])) };
      if (type === 'building') drag.carry = { objs: buildingObjects(item), sps: buildingSpawns(item) };
      return;
    }
    drag = { kind: 'box', x: e.clientX, y: e.clientY, add: e.shiftKey };
    return;
  }
  if (!p) return;
  if (t === 'paint' || t === 'height' || t === 'water') {
    pushUndo(); S.flatTo = MD.heightAt(map, p.x, p.z);
    painting = { tool: t, p, last: performance.now() }; return;
  }
  if (t === 'walk') { pushUndo(); painting = { tool: t, p }; walkPaint(p); return; }
  if (t === 'blocks') { placeBlock(e, p); return; }
  if (t === 'place' && S.placeModel) {
    const cat = BY_MODEL[S.placeModel], [x, z] = snapPos(p, S.placeModel, e);
    pushUndo();
    const o = cat.place ? newPackObject(cat, newId('o'), x, z, r3(S.placeRot), S.vary) : { id: newId('o'), model: S.placeModel, x, z, rot: r3(S.placeRot), scale: Array.isArray(cat.scale) ? [...cat.scale] : cat.scale };
    if (S.placeTiltX) o.tiltX = r3(S.placeTiltX);
    if (S.placeTiltZ) o.tiltZ = r3(S.placeTiltZ);
    stick(o, e);
    if (!cat.place && S.vary && cat.vary) { o.rot = r3(Math.random() * Math.PI * 2); if (!Array.isArray(o.scale)) o.scale = r3(cat.scale * (0.88 + Math.random() * 0.26)); }
    if (cat.skill) o.skill = { ...cat.skill };
    map.objects.push(o); world.addObject(o); afterEdit({ objects: [o] }); warnFor([o]);
    return;
  }
  if (t === 'build') {
    const B = newBuilding(Math.floor(p.x - S.buildPreset.w / 2), Math.floor(p.z - S.buildPreset.d / 2));
    const probs = buildingProblems(B);
    if (probs.some((q) => /Overlaps|off the map/.test(q.text))) { toast(probs[0].text + ' Pick another spot.', 'warn', 3500); return; }
    pushUndo(); map.buildings.push(B); const cleared = clearNatureUnder(B); rebuildBuilding(B, { flatten: true }); afterEdit(); if (cleared) toast('Cleared ' + cleared + ' tree' + (cleared > 1 ? 's, plants or rocks' : ', plant or rock') + ' out of the way.', 'ok', 4000);
    S.tool = 'select'; for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === 'select'));
    S.ghostTiles = null; select([B], 'building'); toast(B.name + ' placed. Set its door and windows on the right.', 'ok', 3500);
    for (const q of probs) { toast(q.text, 'warn', 5000); flash(q.tiles); }
    return;
  }
  if (t === 'spawn') {
    const info = CHAR_BY_MODEL[S.spawnModel], tx = Math.floor(p.x), tz = Math.floor(p.z);
    pushUndo();
    const s = info.kind === 'monster' ? { id: newId('s'), kind: 'monster', model: info.model, name: info.label, level: info.level || 1, x: tx, z: tz, count: 1, wander: 3, respawnTicks: 30 }
      : { id: newId('s'), kind: 'npc', model: info.model, name: info.label, role: info.role, x: tx, z: tz, facing: 0, says: '' };
    map.spawns.push(s); afterEdit(); world.addSpawn(s); select([s], 'spawn'); setToolKeep('spawn');
    return;
  }
  if (t === 'area') {
    const pt = e.altKey ? [r3(p.x), r3(p.z)] : [Math.round(p.x), Math.round(p.z)];
    if (!S.areaDraft) S.areaDraft = [];
    const f = S.areaDraft[0];
    if (f && S.areaDraft.length >= 3 && Math.hypot(pt[0] - f[0], pt[1] - f[1]) < 1.2) { finishArea(); return; }
    S.areaDraft.push(pt); overlayDirty = true; need(); renderSide();
  }
}
function setToolKeep(t) { S.tool = t; for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === t)); renderSide(); }
function toolMove(e) {
  const p = groundPoint(e); need();
  if (drag && drag.kind === 'box') { const bs = $('boxsel'); Object.assign(bs.style, { display: 'block', left: Math.min(e.clientX, drag.x) + 'px', top: Math.min(e.clientY, drag.y) + 'px', width: Math.abs(e.clientX - drag.x) + 'px', height: Math.abs(e.clientY - drag.y) + 'px' }); return; }
  if (drag && drag.kind === 'move') {
    const moved = dragDelta(e, drag);
    if (!moved) return;
    let [dx, dz] = moved;
    if (!drag.moved && Math.hypot(dx, dz) < 0.15) return;
    if (!drag.moved) { pushUndo(); drag.moved = true; }
    if (drag.type === 'object') {
      const s = e.altKey ? 0 : (S.sel.length === 1 ? snapFor(S.sel[0].model) : S.snap);
      if (s === 1) { dx = Math.floor(drag.orig[0][0] + dx) + 0.5 - drag.orig[0][0]; dz = Math.floor(drag.orig[0][1] + dz) + 0.5 - drag.orig[0][1]; } else if (s) { dx = snapV(drag.orig[0][0] + dx, s) - drag.orig[0][0]; dz = snapV(drag.orig[0][1] + dz, s) - drag.orig[0][1]; }
      drag.lift ||= S.sel.map((o) => o.yOffset);
      S.sel.forEach((o, i) => { o.x = r3(clamp(drag.orig[i][0] + dx, 0, map.width - 0.01)); o.z = r3(clamp(drag.orig[i][1] + dz, 0, map.depth - 0.01)); if (drag.lift[i] === undefined) delete o.yOffset; else o.yOffset = drag.lift[i]; });
      const [mx, mz, level] = e.altKey ? [0, 0, null] : magnet(S.sel);
      for (const o of S.sel) { o.x = r3(o.x + mx); o.z = r3(o.z + mz); }
      levelTo(S.sel, level);
      for (const o of S.sel) world.updateObject(o);
      S.ghostTiles = null; overlayDirty = true;
    } else if (drag.type === 'building') {
      const B = S.sel[0], nx = drag.orig[0][0] + Math.round(dx), nz = drag.orig[0][1] + Math.round(dz);
      if (nx !== B.a || nz !== B.b) { moveBuilding(B, nx - B.a, nz - B.b, drag.carry); world.addBuilding(B); for (const o of drag.carry.objs) world.updateObject(o); for (const s of drag.carry.sps) world.updateSpawn(s); applyRoofView(); overlayDirty = true; }
    } else if (drag.type === 'spawn') {
      S.sel.forEach((s, i) => { s.x = clamp(drag.orig[i][0] + Math.round(dx), 0, map.width - 1); s.z = clamp(drag.orig[i][1] + Math.round(dz), 0, map.depth - 1); world.updateSpawn(s); });
      overlayDirty = true;
    }
    return;
  }
  if (!p) { ring.visible = false; return; }
  const tx = Math.floor(p.x), tz = Math.floor(p.z);
  S.hover = { tx, tz, p, snapPt: [Math.round(p.x), Math.round(p.z)] };
  hoverStatus(tx, tz, p);
  const t = S.tool;
  if (t === 'paint' || t === 'height' || t === 'water') placeRing(p.x, p.z, S.brush.size, false);
  else if (t === 'walk') { const n = Math.max(0, Math.round(S.brush.size) - 1); placeRing(tx + 0.5, tz + 0.5, n + 0.5, true); }
  else ring.visible = false;
  if (painting) painting.p = p;
  if (painting && painting.tool === 'walk') walkPaint(p);
  if (t === 'blocks' && S.placeModel && BY_MODEL[S.placeModel]) {
    showGhost(S.placeModel);
    if (ghost) { const at = blockSpot(e, p); ghost.visible = true; world.objMatrix(at).decompose(ghost.position, ghost.quaternion, ghost.scale); need(); }
  }
  if (t === 'place' && S.placeModel) {
    showGhost(S.placeModel);
    if (ghost) {
      const cat = BY_MODEL[S.placeModel], [x, z] = snapPos(p, S.placeModel, e);
      const o = ghostPackObject(cat, { model: S.placeModel, x, z, rot: S.placeRot, tiltX: S.placeTiltX || 0, tiltZ: S.placeTiltZ || 0, scale: cat.scale });
      stick(o, e);
      ghost.visible = true; world.objMatrix(o).decompose(ghost.position, ghost.quaternion, ghost.scale);
      if (!S._gt || performance.now() - S._gt > 90) {
        S._gt = performance.now(); S.ghostTiles = MD.objectTiles(o, cat, world.sizes[o.model]);
        map.objects.push(o); const g2 = MD.computeBlocked(map, world); const probs = MD.checkObject(map, g2, o, world); map.objects.pop();
        S.ghostBad = probs.length > 0; $('stInfo').innerHTML = probs.length ? '<span class="warn">' + esc(probs[0].text) + '</span>' : esc(cat.label) + (cat.walkAround ? ' (fine in open space)' : '');
        overlayDirty = true;
      }
    }
  }
  if (t === 'build') {
    const B = newBuilding(Math.floor(p.x - S.buildPreset.w / 2), Math.floor(p.z - S.buildPreset.d / 2)), tiles = [];
    for (let z = B.b; z <= B.b + B.d; z++) for (let x = B.a; x <= B.a + B.w; x++) tiles.push([x, z]);
    const probs = buildingProblems(B);
    S.ghostTiles = [...tiles, ...MD.doorApron(B)]; S.ghostBad = probs.length > 0; overlayDirty = true;
    $('stInfo').innerHTML = probs.length ? '<span class="warn">' + esc(probs[0].text) + '</span>' : 'Click to build here. Door faces south; change it after.';
  }
  if (t === 'area' && S.areaDraft) overlayDirty = true;
}
function toolUp(e) {
  if (painting) {
    const t = painting.tool; painting = null;
    if (t === 'height' || t === 'water') { afterEdit({ glow: true }); for (const B of map.buildings) world.addBuilding(B); applyRoofView(); }
    else if (t === 'walk') afterEdit({ glow: false });
    else { world.recomputeBlocked(); updateWarnCount(); }
    changed(); return;
  }
  if (!drag) return;
  const d = drag; drag = null;
  if (d.kind === 'box') {
    $('boxsel').style.display = 'none';
    const x0 = Math.min(e.clientX, d.x), x1 = Math.max(e.clientX, d.x), y0 = Math.min(e.clientY, d.y), y1 = Math.max(e.clientY, d.y);
    if (x1 - x0 < 5 && y1 - y0 < 5) { if (!d.add) clearSel(); return; }
    const inside = map.objects.filter((o) => { const [sx, sy, vis] = toScreen(o.x, MD.heightAt(map, o.x, o.z), o.z); return vis && sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1; });
    if (inside.length) select(inside, 'object', d.add); else if (!d.add) clearSel();
    return;
  }
  if (d.kind === 'move' && d.moved) {
    if (d.type === 'building') { const B = S.sel[0]; const n = clearNatureUnder(B, d.carry.objs); rebuildBuilding(B, { flatten: true }); afterEdit(); if (n) toast('Cleared ' + n + ' tree' + (n > 1 ? 's, plants or rocks' : ', plant or rock') + ' out of the way. Ctrl+Z puts them back.', 'ok', 4000); for (const q of buildingProblems(B)) { toast(q.text, 'warn', 5000); flash(q.tiles); } }
    else if (d.type === 'object') { afterEdit({ objects: S.sel }); warnFor(S.sel); }
    else afterEdit();
    renderSide();
  }
}
function finishArea() {
  const pts = S.areaDraft; S.areaDraft = null;
  if (!pts || pts.length < 3) { toast('An area needs at least 3 points.', 'warn'); overlayDirty = true; renderSide(); return; }
  pushUndo();
  const colors = ['#e0b050', '#c0504a', '#5aa04a', '#4f8fb0', '#a070c0', '#d08040'];
  const a = { id: newId('a'), name: 'New area', kind: 'other', minLevel: 0, maxLevel: 0, color: colors[map.areas.length % colors.length], points: pts, notes: '' };
  map.areas.push(a); S.tool = 'select'; for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === 'select'));
  select([a], 'area'); toast('Area made. Give it a name on the right.', 'ok'); setTimeout(() => $('f_name')?.select(), 50);
}

// keyboard
const held = new Set();
window.addEventListener('keydown', (e) => {
  const inField = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '') && document.activeElement.type !== 'range' && document.activeElement.type !== 'checkbox';
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveFile(); return; }
  if (inField) return;
  if ($('dlg').open) return;
  const k = e.key;
  if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'd') { e.preventDefault(); duplicateSel(); return; }
  if (k === ' ') { spaceDown = true; e.preventDefault(); return; }
  if (k === 'Escape') { if (testState) return stopTest(); if (S.areaDraft) { S.areaDraft = null; overlayDirty = true; renderSide(); return; } if (S.tool === 'place' && S.placeModel) { S.placeModel = null; hideGhost(); renderSide(); return; } clearSel(); return; }
  if (testState) { if (k.toLowerCase() === 't') stopTest(); return; }
  if (k === 'Enter' && S.areaDraft) { finishArea(); return; }
  if (k === 'Delete' || k === 'Backspace') { deleteSel(); e.preventDefault(); return; }
  if (k.toLowerCase() === 'r' && !e.ctrlKey) { rotateSel(e.shiftKey ? -1 : 1); return; }
  if (k.toLowerCase() === 'x' && !e.ctrlKey && !e.metaKey) { tiltSel('x', e.shiftKey ? -1 : 1); return; }
  if (k.toLowerCase() === 'z' && !e.ctrlKey && !e.metaKey) { tiltSel('z', e.shiftKey ? -1 : 1); return; }
  if (k === 'PageUp' || k === 'PageDown') { e.preventDefault(); liftSel(k === 'PageUp' ? 1 : -1); return; }
  if (k === '0' && !e.ctrlKey && !e.metaKey) { setTool('blocks'); return; }
  if (k.toLowerCase() === 'u' && !e.ctrlKey && !e.metaKey) { resetTiltSel(); return; }
  if (k.toLowerCase() === 'f') { focusSel(); return; }
  if (k.toLowerCase() === 'g') { toggleView('grid'); return; }
  if (k.toLowerCase() === 't') { startTest(); return; }
  if (k === '[') { S.brush.size = Math.max(1, S.brush.size - 1); renderSide(); return; }
  if (k === ']') { S.brush.size = Math.min(16, S.brush.size + 1); renderSide(); return; }
  const tool = TOOLS.find((t) => t[2] === k); if (tool && !e.ctrlKey) { setTool(tool[0]); return; }
  held.add(k.toLowerCase());
});
window.addEventListener('keyup', (e) => { held.delete(e.key.toLowerCase()); if (e.key === ' ') spaceDown = false; });
window.addEventListener('blur', () => { held.clear(); spaceDown = false; });

function tiltSel(axis, dir) {
  const step = Math.PI / 12; // 15 deg
  const prop = axis === 'x' ? 'tiltX' : 'tiltZ';
  if ((S.tool === 'place' || S.tool === 'blocks') && S.placeModel) {
    if (axis === 'x') S.placeTiltX = degToRad(signedDeg((S.placeTiltX || 0) + dir * step));
    else S.placeTiltZ = degToRad(signedDeg((S.placeTiltZ || 0) + dir * step));
    renderSide(); need(); return;
  }
  if (S.selType !== 'object' || !S.sel.length) return;
  pushUndo();
  for (const o of S.sel) {
    const next = degToRad(signedDeg((o[prop] || 0) + dir * step));
    if (Math.abs(next) < 0.001) delete o[prop]; else o[prop] = next;
    world.updateObject(o);
  }
  afterEdit({ objects: S.sel }); warnFor(S.sel); renderSide();
}
function resetTiltSel() {
  if (S.tool === 'place') {
    if (!S.placeTiltX && !S.placeTiltZ) return;
    S.placeTiltX = 0; S.placeTiltZ = 0; renderSide(); need(); toast('Placement tilt reset'); return;
  }
  if (S.selType !== 'object' || !S.sel.length) return;
  pushUndo();
  for (const o of S.sel) { delete o.tiltX; delete o.tiltZ; world.updateObject(o); }
  afterEdit({ objects: S.sel }); warnFor(S.sel); renderSide(); toast('Tilt reset to 0°');
}
function matchSlopeSel() {
  if (S.selType !== 'object' || !S.sel.length) return;
  pushUndo();
  for (const o of S.sel) {
    const st = MD.slopeTilt(map, o.x, o.z, o.rot || 0);
    if (Math.abs(st.tiltX) < 0.001) delete o.tiltX; else o.tiltX = st.tiltX;
    if (Math.abs(st.tiltZ) < 0.001) delete o.tiltZ; else o.tiltZ = st.tiltZ;
    world.updateObject(o);
  }
  afterEdit({ objects: S.sel }); warnFor(S.sel); renderSide(); toast('Matched terrain slope');
}

function rotateSel(dir) {
  if ((S.tool === 'place' || S.tool === 'blocks') && S.placeModel) { S.placeRot += dir * Math.PI / 4; need(); return; }
  if (!S.sel.length) return;
  pushUndo();
  if (S.selType === 'object') {
    if (S.sel.length === 1) { const o = S.sel[0]; o.rot = r3((o.rot || 0) + dir * Math.PI / 4); world.updateObject(o); }
    else { const cx = S.sel.reduce((a, o) => a + o.x, 0) / S.sel.length, cz = S.sel.reduce((a, o) => a + o.z, 0) / S.sel.length, a = -dir * Math.PI / 2; for (const o of S.sel) { const dx = o.x - cx, dz = o.z - cz; o.x = r3(cx + dx * Math.cos(a) - dz * Math.sin(a)); o.z = r3(cz + dx * Math.sin(a) + dz * Math.cos(a)); o.rot = r3((o.rot || 0) - a); world.updateObject(o); } }
    afterEdit({ objects: S.sel }); warnFor(S.sel);
  } else if (S.selType === 'building') { for (const B of S.sel) { const keep = buildingObjects(B); rotateBuilding(B); clearNatureUnder(B, keep); rebuildBuilding(B, { flatten: true }); } afterEdit(); }
  else if (S.selType === 'spawn') { for (const s of S.sel) { s.facing = r3((s.facing || 0) + dir * Math.PI / 4); world.updateSpawn(s); } }
  renderSide();
}
function deleteSel() {
  if (!S.sel.length) return;
  pushUndo();
  if (S.selType === 'object') { for (const o of S.sel) { world.removeObject(o); map.objects.splice(map.objects.indexOf(o), 1); } }
  if (S.selType === 'building') for (const B of S.sel) { world.removeBuilding(B); map.buildings.splice(map.buildings.indexOf(B), 1); }
  if (S.selType === 'spawn') for (const s of S.sel) { world.removeSpawn(s); map.spawns.splice(map.spawns.indexOf(s), 1); }
  if (S.selType === 'area') for (const a of S.sel) map.areas.splice(map.areas.indexOf(a), 1);
  toast('Deleted ' + (S.sel.length > 1 ? S.sel.length + ' items' : 'it') + '. Ctrl+Z brings it back.');
  clearSel(); afterEdit();
}
function duplicateSel() {
  if (S.selType !== 'object' || !S.sel.length) return;
  pushUndo();
  const copies = S.sel.map((o) => { const c = JSON.parse(JSON.stringify(o, strip)); c.id = newId('o'); c.x = r3(Math.min(map.width - 0.01, o.x + 1)); c.z = r3(Math.min(map.depth - 0.01, o.z + 1)); map.objects.push(c); world.addObject(c); return c; });
  afterEdit({ objects: copies }); select(copies, 'object'); toast('Copied. Drag the copy where you want it.');
}
function focusSel() {
  const it = S.sel[0]; if (!it) return;
  const [x, z] = S.selType === 'building' ? [it.a + it.w / 2, it.b + it.d / 2] : S.selType === 'area' ? [it.points.reduce((a, p) => a + p[0], 0) / it.points.length, it.points.reduce((a, p) => a + p[1], 0) / it.points.length] : [it.x + (S.selType === 'spawn' ? 0.5 : 0), it.z + (S.selType === 'spawn' ? 0.5 : 0)];
  goTo(x, z);
}
function goTo(x, z, dist) { cam.target.set(x, MD.heightAt(map, x, z), z); if (dist) cam.dist = dist; need(); }

// ---------- view toggles
function toggleView(k, v) {
  S.view[k] = v ?? !S.view[k];
  const id = { grid: 'vGrid', tiles: 'vTiles', areas: 'vAreas', top: 'vTop', bright: 'vBright', shadows: 'vShadows', roofs: 'vRoofs' }[k];
  $(id).setAttribute('aria-pressed', String(S.view[k]));
  if (k === 'bright') lights.setBright(S.view.bright);
  if (k === 'shadows') { lights.sun.castShadow = S.view.shadows; scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; }); }
  if (k === 'roofs') applyRoofView();
  overlayDirty = true; need();
}
for (const [id, k] of [['vGrid', 'grid'], ['vTiles', 'tiles'], ['vAreas', 'areas'], ['vTop', 'top'], ['vBright', 'bright'], ['vShadows', 'shadows'], ['vRoofs', 'roofs']]) $(id).addEventListener('click', () => toggleView(k));

// ---------- status line
function hoverStatus(tx, tz, p) {
  if (tx < 0 || tz < 0 || tx >= map.width || tz >= map.depth) { $('stTile').textContent = 'Off the map'; return; }
  const i = tz * map.width + tx, a = MD.areaAt(map, tx, tz), own = world.grid.owner[i];
  const ground = MD.heightAt(map, p.x, p.z) < map.waterLevel ? 'water' : MD.tilePaint(map, tx, tz, 1) > 0.5 ? 'cobblestone' : MD.tilePaint(map, tx, tz, 0) > 0.5 ? 'dirt' : MD.tilePaint(map, tx, tz, 2) > 0.5 ? 'sand' : 'grass';
  const why = map.tiles[i] === 1 ? 'blocked by hand' : map.tiles[i] === 2 ? 'walkable by hand' : world.grid.blocked[i] ? 'blocked (' + (own ? (own.kind === 'object' ? (BY_MODEL[own.ref.model]?.label || own.ref.model).toLowerCase() : own.kind === 'building' ? 'wall' : own.kind === 'spawn' ? 'person' : own.kind) : '?') + ')' : 'walkable';
  const _orig = getPieceOrigin(map); const _gx = tx + _orig[0], _gz = tz + _orig[1]; const _coordTxt = isWorldPiece(map) ? 'World <b>' + _gx + ', ' + _gz + '</b> (local ' + tx + ',' + tz + ')' : 'Tile <b>' + tx + ', ' + tz + '</b>'; $('stTile').innerHTML = _coordTxt + ' · height ' + MD.heightAt(map, p.x, p.z).toFixed(2) + ' m · ' + ground + ' · ' + why + (a ? ' · <b>' + esc(a.name) + '</b>' + (a.maxLevel ? ' (levels ' + a.minLevel + '-' + a.maxLevel + ')' : '') : '');
  if (S.tool !== 'place' && S.tool !== 'build') $('stInfo').textContent = '';
}

// ---------- side panel
const field = (id, label, input) => '<div class="field"><label for="' + id + '">' + label + '</label>' + input + '</div>';
const txt = (id, v, ph = '') => '<input type="text" id="' + id + '" value="' + esc(v) + '" placeholder="' + esc(ph) + '">';
const num = (id, v, step = 1, min = '', max = '') => '<input type="number" id="' + id + '" value="' + esc(v) + '" step="' + step + '" min="' + min + '" max="' + max + '">';
const sel = (id, v, opts) => '<select id="' + id + '">' + opts.map((o) => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return '<option value="' + esc(val) + '"' + (String(val) === String(v) ? ' selected' : '') + '>' + esc(lab) + '</option>'; }).join('') + '</select>';
const rng = (id, v, min, max, step) => '<input type="range" id="' + id + '" value="' + v + '" min="' + min + '" max="' + max + '" step="' + step + '">';
const segBtns = (name, cur, opts) => '<div class="seg">' + opts.map(([v, l]) => '<button class="btn sm" data-' + name + '="' + v + '" aria-pressed="' + (v === cur) + '">' + l + '</button>').join('') + '</div>';
function brushHTML(square) { return field('f_bsize', square ? 'Brush tiles' : 'Brush size', rng('f_bsize', S.brush.size, 1, square ? 6 : 16, 1)) + (square ? '' : field('f_bstr', 'Strength', rng('f_bstr', S.brush.strength, 0.05, 1, 0.05))) + '<p class="hint">Keys <kbd>[</kbd> and <kbd>]</kbd> change the brush size.</p>'; }

function waterPanel() {
  const K = [['0', 'Water'], ['1', 'Lava'], ['3', 'Dry floor'], ['2', 'Bottomless pit']];
  const about = { 0: 'Lakes and rivers. You can\'t walk into water.', 1: 'Flowing lava. You can\'t walk into it.', 3: 'Nothing in the hole: canyons, mines, trenches. You can walk along the bottom.', 2: 'Nothing in the hole, and you can\'t walk into it.' };
  return '<h2>Water, lava and canyons</h2><p class="hint">Anything dug below the water line (' + map.waterLevel.toFixed(2) + ' m) is filled with what you choose here.</p>' +
    segBtns('lkind', String(S.liquidKind), K) + '<p class="hint">' + about[S.liquidKind] + '</p>' +
    segBtns('wmode', S.waterMode, [['dig', 'Dig'], ['liquid', 'Change contents'], ['fill', 'Fill with land']]) +
    (S.waterMode === 'dig' ? field('f_depth', 'Dig depth <b id="depthv">' + S.digDepth + ' m</b>', rng('f_depth', S.digDepth, 0.75, 20, 0.25)) : '') + brushHTML() +
    '<p class="hint">"Change contents" swaps water for lava or dry ground without moving the land. Canyon walls are too steep to walk: use Height, Smooth or Flatten to make a ramp down. Use dock planks to cross water or lava.</p>';
}
function renderSide() {
  const t = S.tool, el = $('side');
  let h = '';
  if (t === 'select') h = selectPanel();
  else if (t === 'paint') h = '<h2>Paint the ground</h2><p class="hint">Hold the left button and drag. Edges blend softly; nothing looks like tiles.</p>' + segBtns('layer', S.paintLayer, [['grass', 'Grass'], ['dirt', 'Dirt'], ['cobble', 'Cobblestone'], ['sand', 'Sand']]) + groundPanel() + brushHTML() + '<p class="hint">Dirt, cobblestone and sand count as roads for the path checks.</p>';
  else if (t === 'height') h = '<h2>Shape the land</h2><p class="hint">Hold the left button and drag.</p>' + segBtns('hmode', S.heightMode, [['raise', 'Raise'], ['lower', 'Lower'], ['smooth', 'Smooth'], ['flatten', 'Flatten']]) + brushHTML() + '<p class="hint">Flatten levels the land to the height where you first press.</p>';
  else if (t === 'water') h = waterPanel();
  else if (t === 'walk') h = '<h2>Walkable tiles</h2><p class="hint">Red tiles are blocked, blue ones are water. Most blocking is automatic: walls, water and solid objects. Paint here only to change that by hand.</p>' + segBtns('walk', String(S.walkMode), [['1', 'Always blocked'], ['2', 'Always walkable'], ['0', 'Automatic']]) + brushHTML(true) + '<p class="hint">Blue squares in front of doors are the doorway spaces that must stay clear.</p>';
  else if (t === 'build') h = buildPanel();
  else if (t === 'place') h = placePanel();
  else if (t === 'blocks') h = blocksPanel();
  else if (t === 'spawn') h = '<h2>People and monsters</h2><p class="hint">Pick one, then click a tile to place it. Click it later with Select to set its name, level and what it does.</p>' + '<div class="seg">' + CHARACTERS.map((c) => '<button class="btn sm" data-spawnm="' + c.model + '" aria-pressed="' + (c.model === S.spawnModel) + '">' + esc(c.label) + '</button>').join('') + '</div>' + '<p class="hint">Monsters wander inside the red square. Bankers and shopkeepers stand still and block their tile.</p>';
  else if (t === 'area') h = areaPanel();
  el.innerHTML = h;
  bindSide();
  bindBlocks();
  if (t === 'place') queueThumbs();
}
function mapPanel() {
  const n = map.objects.length;
  return '<h2>Map</h2>' + field('f_mname', 'Name', txt('f_mname', map.name)) +
    '<p>' + map.width + ' x ' + map.depth + ' tiles (1 tile = 1 metre). ' + map.buildings.length + ' buildings, ' + n + ' objects, ' + map.spawns.length + ' people, ' + map.areas.length + ' areas.</p>' +
    field('f_water', 'Water line', num('f_water', map.waterLevel, 0.05)) +
    '<div class="row"><button class="btn sm" id="f_start">' + (S.settingStart ? 'Click a tile…' : 'Set start tile') + '</button><span style="align-self:center;color:var(--dim)">Start: ' + map.start.join(', ') + '</span></div>' +
    field('f_notes', 'Notes', '<textarea id="f_notes">' + esc(map.notes) + '</textarea>') +
    '<h3>Selecting</h3><p class="hint">Click a building, object or person to select it, then drag to move. <kbd>Shift</kbd>-click adds to the selection; drag on empty ground to box-select objects.</p>' +
    '<h3>Areas</h3>' + areaList() +
    '<h3>Camera</h3><p class="hint">Right-drag (or <kbd>Ctrl</kbd>-drag) turns. Middle-drag or <kbd>Space</kbd>-drag moves. Wheel zooms. <kbd>W A S D</kbd> or arrows move, <kbd>Q</kbd> <kbd>E</kbd> turn.</p>';
}
function areaList() { return map.areas.length ? '<div class="lst">' + map.areas.map((a, i) => '<button data-area="' + i + '" aria-pressed="' + (S.selType === 'area' && S.sel.includes(a)) + '"><span class="swatch" style="background:' + esc(a.color) + '"></span>' + esc(a.name) + (a.maxLevel ? ' · ' + a.minLevel + '-' + a.maxLevel : '') + '</button>').join('') + '</div>' : '<p class="hint">No areas yet. Use the Areas tool to draw one.</p>'; }
const angField = (id, label, v, min, max) => field(id, label, '<div class="angrow"><input type="range" id="' + id + '" value="' + v + '" min="' + min + '" max="' + max + '" step="1"><input type="number" id="' + id + '_n" value="' + v + '" min="' + min + '" max="' + max + '" step="1" title="Degrees"></div>');
function selectPanel() {
  if (!S.sel.length) return mapPanel();
  const it = S.sel[0];
  if (S.selType === 'object' && S.sel.length > 1) return '<h2>' + S.sel.length + ' objects</h2><p class="hint">Drag any of them to move them all. <kbd>R</kbd> turns, <kbd>X</kbd>/<kbd>Z</kbd> tilt, <kbd>U</kbd> resets tilt, <kbd>Ctrl+D</kbd> copies, <kbd>Delete</kbd> removes.</p><div class="row"><button class="btn sm" id="f_rotl">Turn left</button><button class="btn sm" id="f_rotr">Turn right</button><button class="btn sm" id="f_slope">Match slope</button><button class="btn sm" id="f_resettilt">Reset tilt</button><button class="btn sm" id="f_dup">Copy</button><button class="btn sm red" id="f_del">Delete</button></div>' + blockSelPanel();
  if (S.selType === 'object') {
    const cat = BY_MODEL[it.model] || {}, arr = Array.isArray(it.scale);
    const sk = it.skill;
    return blockSelPanel() + '<h2>' + esc(it.name || cat.label || it.model) + '</h2><p class="hint">' + esc(cat.label || it.model) + ' · ' + esc(cat.cat || '') + '. Drag to move, <kbd>R</kbd> turns, <kbd>X</kbd>/<kbd>Z</kbd> tilt, <kbd>U</kbd> levels, <kbd>Alt</kbd> free drag.</p>' +
      angField('f_rot', 'Turn (Y)', deg(it.rot || 0), 0, 359) +
      angField('f_tx', 'Tilt X', signedDeg(it.tiltX || 0), -180, 180) +
      angField('f_tz', 'Tilt Z', signedDeg(it.tiltZ || 0), -180, 180) +
      '<div class="row" style="margin:3px 0 6px"><button class="btn sm" id="f_slope" title="Tilt to align with the ground slope underneath">Match slope</button><button class="btn sm" id="f_resettilt" title="Set Tilt X and Tilt Z back to 0° (U)">Reset tilt</button></div>' +
      (arr ? field('f_sx', 'Size X', num('f_sx', it.scale[0], 0.05)) + field('f_sy', 'Size Y', num('f_sy', it.scale[1], 0.05)) + field('f_sz', 'Size Z', num('f_sz', it.scale[2], 0.05))
        : field('f_scale', 'Size', rng('f_scale', Math.round((it.scale ?? 1) / (cat.scale || 1) * 100), 30, 250, 1))) +
      field('f_yoff', 'Lift (m)', num('f_yoff', it.yOffset ?? ((!it.look && BY_MODEL[it.model] && BY_MODEL[it.model].yOffset) || 0), 0.05)) +
      field('f_block', 'Blocks', sel('f_block', it.block || 'auto', [['auto', 'Normal (' + (cat.block === 'box' ? 'its footprint' : cat.block === 'tile' ? 'one tile' : 'nothing') + ')'], ['box', 'Its footprint'], ['tile', 'One tile'], ['none', 'Nothing']])) +
      field('f_walk', 'Walk around', sel('f_walk', it.walkAround === undefined ? 'auto' : String(it.walkAround), [['auto', 'Normal (' + (cat.walkAround ? 'yes' : 'no') + ')'], ['true', 'Yes, fine in open space'], ['false', 'No, keep near walls']])) +
      field('f_oname', 'Name', txt('f_oname', it.name || '', cat.label)) + field('f_exam', 'Examine', txt('f_exam', it.examine || '', 'Text when looked at')) +
      '<h3>Skill spot</h3>' + field('f_skon', 'Skill spot', '<input type="checkbox" id="f_skon"' + (sk ? ' checked' : '') + '>') +
      (sk ? field('f_sktype', 'Skill', sel('f_sktype', sk.type, ['woodcutting', 'mining', 'fishing', 'cooking', 'smithing', 'crafting', 'fletching', 'thieving', 'agility', 'other'])) + field('f_skres', 'Gives', txt('f_skres', sk.resource || '')) + field('f_sklv', 'Level needed', num('f_sklv', sk.level ?? 1, 1, 1, 99)) + field('f_skxp', 'XP each', num('f_skxp', sk.xp ?? 10, 1, 0)) + field('f_skre', 'Respawn ticks', num('f_skre', sk.respawnTicks ?? 0, 1, 0)) : '') +
      '<div class="row"><button class="btn sm" id="f_dup">Copy</button><button class="btn sm red" id="f_del">Delete</button></div>' + problemsHTML(MD.checkObject(map, world.grid, it, world));
  }
  if (S.selType === 'building') return buildingProps(it);
  if (S.selType === 'spawn') {
    const isM = it.kind === 'monster';
    return '<h2>' + esc(it.name || it.model) + '</h2><p class="hint">Tile ' + it.x + ', ' + it.z + '. Drag to move, <kbd>R</kbd> to turn.</p>' +
      field('f_sname', 'Name', txt('f_sname', it.name || '')) + field('f_smodel', 'Looks like', sel('f_smodel', it.model, CHARACTERS.map((c) => [c.model, c.label]))) + field('f_skind', 'Kind', sel('f_skind', it.kind, [['monster', 'Monster'], ['npc', 'Person (NPC)']])) +
      (isM ? field('f_slv', 'Level', num('f_slv', it.level ?? 1, 1, 1, 99)) + field('f_scount', 'How many', num('f_scount', it.count ?? 1, 1, 1, 20)) + field('f_swander', 'Wander tiles', num('f_swander', it.wander ?? 2, 1, 0, 20)) + field('f_sresp', 'Respawn ticks', num('f_sresp', it.respawnTicks ?? 30, 1, 0))
        : field('f_srole', 'Job', sel('f_srole', it.role || 'talk', [['bank', 'Banker'], ['shop', 'Shopkeeper'], ['talk', 'Talks'], ['quest', 'Quest giver'], ['other', 'Other']])) + field('f_ssays', 'Says', txt('f_ssays', it.says || ''))) +
      field('f_sface', 'Facing', rng('f_sface', deg(it.facing || 0), 0, 359, 1)) +
      '<div class="row"><button class="btn sm red" id="f_del">Delete</button></div>';
  }
  if (S.selType === 'area') return areaProps(it);
  return '';
}
function problemsHTML(list) { return list.length ? '<h3>Path warnings</h3>' + list.map((p) => '<p class="warn" style="color:#ffb4a0">' + esc(p.text) + '</p>').join('') : ''; }
function wallGrid(B) {
  const cw = B.w / 2, cd = B.d / 2, cells = [];
  const kind = (side, k) => (B.door[0] === side && B.door[1] === k ? 'door' : (B.windows || []).some(([s, kk]) => s === side && kk === k) ? 'win' : 'w');
  const lab = { w: 'wall', win: 'win', door: 'door' };
  for (let r = 0; r < cd + 2; r++) for (let c = 0; c < cw + 2; c++) {
    let side = null, k = 0;
    if (r === 0 && c > 0 && c <= cw) { side = 'N'; k = c - 1; } else if (r === cd + 1 && c > 0 && c <= cw) { side = 'S'; k = c - 1; } else if (c === 0 && r > 0 && r <= cd) { side = 'W'; k = r - 1; } else if (c === cw + 1 && r > 0 && r <= cd) { side = 'E'; k = r - 1; }
    if (side) { const kd = kind(side, k); cells.push('<button class="' + kd + '" data-wall="' + side + k + '" title="' + side + ' side, part ' + (k + 1) + '">' + lab[kd] + '</button>'); }
    else cells.push('<span class="' + ((r === 0 || r === cd + 1) && (c === 0 || c === cw + 1) ? 'cn' : 'in') + '" style="width:34px;height:26px;display:block;border-radius:4px"></span>');
  }
  return '<div id="walls" style="grid-template-columns:repeat(' + (cw + 2) + ',34px)">' + cells.join('') + '</div>';
}
const SIZES = [[4, 4], [4, 6], [6, 4], [6, 6], [6, 8], [8, 6], [8, 8]];
function buildingProps(B) {
  return '<h2>' + esc(B.name) + '</h2><p class="hint">Drag to move (things inside move with it). <kbd>R</kbd> turns it. North is at the top of the plan below.</p>' +
    field('f_bname', 'Name', txt('f_bname', B.name)) +
    field('f_bsz', 'Size (m)', sel('f_bsz', B.w + 'x' + B.d, SIZES.map(([w, d]) => [w + 'x' + d, w + ' x ' + d]))) +
    field('f_bstyle', 'Walls', sel('f_bstyle', B.style, [['stone', 'Stone'], ['plaster', 'Plaster'], ['timber', 'Timber frame']])) +
    field('f_bfloors', 'Storeys', sel('f_bfloors', B.floors || 1, [[1, '1'], [2, '2'], [3, '3']])) +
    ((B.floors || 1) > 1 ? field('f_bupper', 'Upper walls', sel('f_bupper', B.upper || B.style, [['stone', 'Stone'], ['plaster', 'Plaster'], ['timber', 'Timber frame']])) + field('f_bjetty', 'Upper juts out', '<input type="checkbox" id="f_bjetty"' + (B.jetty ? ' checked' : '') + '>') : '') +
    field('f_bquoin', 'Stone corners', '<input type="checkbox" id="f_bquoin"' + (B.quoins ? ' checked' : '') + '>') +
    field('f_bchim', 'Chimney', sel('f_bchim', B.chimney ? B.chimney.join(',') : 'none', [['none', 'None'], ['-1,-1', 'North-west'], ['1,-1', 'North-east'], ['-1,1', 'South-west'], ['1,1', 'South-east']])) +
    field('f_bfloor', 'Floor', sel('f_bfloor', B.floor, [['FloorWoodDark', 'Dark wood'], ['FloorWoodLight', 'Light wood'], ['FloorBrick', 'Brick'], ['FloorUnevenBrick', 'Old stone']])) +
    '<h3>Door and windows</h3><p class="hint">Click a wall part to switch it between wall and window. <kbd>Shift</kbd>-click puts the door there.</p>' + wallGrid(B) +
    '<div class="row"><button class="btn sm" id="f_brot">Turn</button><button class="btn sm red" id="f_del">Delete</button></div>' + problemsHTML(buildingProblems(B));
}
function buildPanel() {
  const p = S.buildPreset;
  return '<h2>Houses</h2><p class="hint">Choose a size and look, then click on the map. The ground under it is levelled for you. Afterwards, click it with Select to set the door, windows and name.</p>' +
    '<div class="seg">' + SIZES.map(([w, d]) => '<button class="btn sm" data-bsize="' + w + 'x' + d + '" aria-pressed="' + (p.w === w && p.d === d) + '">' + w + ' x ' + d + '</button>').join('') + '</div>' +
    field('f_pstyle', 'Walls', sel('f_pstyle', p.style, [['stone', 'Stone'], ['plaster', 'Plaster'], ['timber', 'Timber frame']])) +
    field('f_pfloors', 'Storeys', sel('f_pfloors', p.floors, [[1, '1'], [2, '2'], [3, '3']])) +
    (p.floors > 1 ? field('f_pupper', 'Upper walls', sel('f_pupper', p.upper, [['timber', 'Timber frame'], ['stone', 'Stone'], ['plaster', 'Plaster']])) : '') +
    '<p class="hint">Green shows the walls and the doorway space in front of the door. Red means it overlaps something.</p>';
}
const KINDS = [['town', 'Town'], ['forest', 'Forest'], ['wilderness', 'Wilderness'], ['dungeon-entrance', 'Dungeon entrance'], ['dungeon', 'Dungeon'], ['boss', 'Boss'], ['skilling', 'Skilling spot'], ['water', 'Water'], ['other', 'Other']];
function areaPanel() {
  return '<h2>Areas</h2><p class="hint">Click points on the map to outline an area (towns, forests, dungeon entrances, level ranges). Finish by clicking the first point, double-clicking, or pressing <kbd>Enter</kbd>. <kbd>Esc</kbd> cancels. Points snap to whole metres; hold <kbd>Alt</kbd> for free points.</p>' +
    (S.areaDraft ? '<p><b>' + S.areaDraft.length + ' points so far.</b></p><div class="row"><button class="btn sm gold" id="f_afin">Finish area</button><button class="btn sm" id="f_acan">Cancel</button></div>' : '') +
    '<h3>All areas</h3>' + areaList();
}
function areaProps(a) {
  return '<h2>' + esc(a.name) + '</h2><p class="hint">Drag the white dots on the map to reshape it. Right-click a dot to remove it; <kbd>Shift</kbd>-click a dot to add one after it.</p>' +
    field('f_name', 'Name', txt('f_name', a.name)) + field('f_akind', 'Kind', sel('f_akind', a.kind, KINDS)) +
    field('f_amin', 'Lowest level', num('f_amin', a.minLevel ?? 0, 1, 0, 99)) + field('f_amax', 'Highest level', num('f_amax', a.maxLevel ?? 0, 1, 0, 99)) +
    field('f_acol', 'Colour', '<input type="color" id="f_acol" value="' + esc(a.color || '#e0b050') + '">') +
    field('f_anotes', 'Notes', '<textarea id="f_anotes">' + esc(a.notes || '') + '</textarea>') +
    '<div class="row"><button class="btn sm" id="f_afocus">Show on map</button><button class="btn sm red" id="f_del">Delete</button></div><h3>All areas</h3>' + areaList();
}
function placePanel() {
  const q = S.placeSearch.trim().toLowerCase();
  const list = MODELS.filter((m) => (q ? (m.label + ' ' + m.cat + ' ' + m.model).toLowerCase().includes(q) : m.cat === S.placeCat));
  return '<h2>Objects</h2><p class="hint">Pick something, then click to place it. <kbd>R</kbd> or <kbd>Shift</kbd>+wheel turns, <kbd>X</kbd>/<kbd>Z</kbd> tilt, <kbd>U</kbd> resets tilt, <kbd>Esc</kbd> stops.</p>' +
    '<div class="row" style="margin:4px 0"><button class="btn sm gold" id="f_openmesh" style="flex:1">Mesh reader / import…</button></div>' +
    '<input id="search" type="search" placeholder="Search: tree, barrel, bed…" value="' + esc(S.placeSearch) + '">' +
    (q ? '' : '<div id="cats">' + CATEGORIES.map((c) => '<button data-cat="' + esc(c) + '" aria-pressed="' + (c === S.placeCat) + '">' + esc(c) + '</button>').join('') + '</div>') +
    '<div class="row" style="align-items:center"><label style="color:var(--dim)"><input type="checkbox" id="f_vary"' + (S.vary ? ' checked' : '') + '> Vary turn and size</label></div>' +
    field('f_snap', 'Snap to', sel('f_snap', S.snap, [[0, 'Free'], [0.25, 'Quarter metre'], [0.5, 'Half metre'], [1, 'Whole tiles']])) +
    angField('f_ptx', 'Tilt X', signedDeg(S.placeTiltX || 0), -180, 180) +
    angField('f_ptz', 'Tilt Z', signedDeg(S.placeTiltZ || 0), -180, 180) +
    (S.placeTiltX || S.placeTiltZ ? '<div class="row" style="margin:2px 0"><button class="btn sm" id="f_preset">Reset placement tilt</button></div>' : '') +
    '<div id="models">' + list.map((m) => '<button class="mcard" data-model="' + m.model + '" aria-pressed="' + (m.model === S.placeModel) + '" title="' + esc(m.label) + '">' + (thumbs[m.model] ? '<img alt="" src="' + thumbs[m.model] + '">' : '<span class="ph" data-ph="' + m.model + '"></span>') + esc(m.label) + '</button>').join('') + (list.length ? '' : '<p class="hint">Nothing matches.</p>') + '</div>';
}
function bindSide() {
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  const bindAngle = (id, min, max, setter) => {
    const r = $(id), n = $(id + '_n');
    if (!r && !n) return;
    if (r) r.addEventListener('input', (e) => { const v = clamp(Math.round(+e.target.value || 0), min, max); if (n) n.value = v; setter(v); });
    if (n) n.addEventListener('input', (e) => { const v = clamp(Math.round(+e.target.value || 0), min, max); if (r) r.value = v; setter(v); });
  };
  for (const b of document.querySelectorAll('[data-layer]')) b.onclick = () => { S.paintLayer = b.dataset.layer; renderSide(); };
  for (const b of document.querySelectorAll('[data-hmode]')) b.onclick = () => { S.heightMode = b.dataset.hmode; renderSide(); };
  for (const b of document.querySelectorAll('[data-lkind]')) b.onclick = () => { S.liquidKind = +b.dataset.lkind; renderSide(); };
  if ($('f_depth')) $('f_depth').oninput = (e) => { S.digDepth = +e.target.value; $('depthv').textContent = S.digDepth + ' m'; };
  for (const b of document.querySelectorAll('[data-wmode]')) b.onclick = () => { S.waterMode = b.dataset.wmode; renderSide(); };
  for (const b of document.querySelectorAll('[data-walk]')) b.onclick = () => { S.walkMode = +b.dataset.walk; renderSide(); };
  for (const b of document.querySelectorAll('[data-spawnm]')) b.onclick = () => { S.spawnModel = b.dataset.spawnm; renderSide(); };
  for (const b of document.querySelectorAll('[data-bsize]')) b.onclick = () => { const [w, d] = b.dataset.bsize.split('x').map(Number); S.buildPreset.w = w; S.buildPreset.d = d; renderSide(); };
  for (const b of document.querySelectorAll('[data-cat]')) b.onclick = () => { S.placeCat = b.dataset.cat; renderSide(); queueThumbs(); };
  for (const b of document.querySelectorAll('[data-model]')) b.onclick = () => { S.placeModel = S.placeModel === b.dataset.model ? null : b.dataset.model; S.placeRot = 0; if (!S.placeModel) hideGhost(); renderSide(); };
  for (const b of document.querySelectorAll('[data-area]')) b.onclick = () => { const a = map.areas[+b.dataset.area]; if (S.tool !== 'select') setToolKeep('select'); select([a], 'area'); focusSel(); };
  on('f_openmesh', 'click', () => openMeshReaderDialog());
  on('f_bsize', 'input', (e) => { S.brush.size = +e.target.value; need(); });
  on('f_bstr', 'input', (e) => { S.brush.strength = +e.target.value; });
  on('search', 'input', (e) => { S.placeSearch = e.target.value; const pos = e.target.selectionStart; renderSide(); const s = $('search'); s.focus(); s.setSelectionRange(pos, pos); queueThumbs(); });
  on('f_vary', 'change', (e) => { S.vary = e.target.checked; });
  on('f_snap', 'change', (e) => { S.snap = +e.target.value; });
  bindAngle('f_ptx', -180, 180, (v) => { S.placeTiltX = degToRad(v); need(); });
  bindAngle('f_ptz', -180, 180, (v) => { S.placeTiltZ = degToRad(v); need(); });
  on('f_preset', 'click', resetTiltSel);
  on('f_pstyle', 'change', (e) => { S.buildPreset.style = e.target.value; });
  on('f_pfloors', 'change', (e) => { S.buildPreset.floors = +e.target.value; renderSide(); });
  on('f_pupper', 'change', (e) => { S.buildPreset.upper = e.target.value; });
  on('f_afin', 'click', finishArea);
  on('f_acan', 'click', () => { S.areaDraft = null; overlayDirty = true; need(); renderSide(); });
  // map
  on('f_mname', 'change', (e) => { pushUndo(); map.name = e.target.value || 'Untitled'; $('mapname').value = map.name; });
  on('f_water', 'change', (e) => { pushUndo(); map.waterLevel = clamp(+e.target.value || 0, -50, 50); world.updateLiquid(); afterEdit(); world.refreshAllObjects(); renderSide(); });
  on('f_start', 'click', () => { S.settingStart = !S.settingStart; renderSide(); });
  on('f_notes', 'change', (e) => { pushUndo(); map.notes = e.target.value; });
  on('f_del', 'click', deleteSel); on('f_dup', 'click', duplicateSel);
  on('f_rotl', 'click', () => rotateSel(-1)); on('f_rotr', 'click', () => rotateSel(1));
  on('f_slope', 'click', matchSlopeSel); on('f_resettilt', 'click', resetTiltSel);
  const it = S.sel[0];
  // shared helpers for property edits: one undo step per field focus
  let editing = false; const begin = () => { if (!editing) { pushUndo(); editing = true; } };
  for (const el of $('side').querySelectorAll('input,select,textarea')) el.addEventListener('blur', () => { editing = false; });
  if (S.selType === 'object' && it && S.sel.length === 1) {
    const cat = BY_MODEL[it.model] || {}; const upd = (warn) => { world.updateObject(it); afterEdit({ objects: [it] }); if (warn) warnFor([it]); };
    bindAngle('f_rot', 0, 359, (v) => { begin(); it.rot = r3(v * Math.PI / 180); upd(); });
    bindAngle('f_tx', -180, 180, (v) => { begin(); const rad = degToRad(v); if (Math.abs(rad) < 0.001) delete it.tiltX; else it.tiltX = rad; upd(); });
    bindAngle('f_tz', -180, 180, (v) => { begin(); const rad = degToRad(v); if (Math.abs(rad) < 0.001) delete it.tiltZ; else it.tiltZ = rad; upd(); });
    on('f_scale', 'input', (e) => { begin(); it.scale = r3((cat.scale || 1) * +e.target.value / 100); upd(); });
    for (const [id, i] of [['f_sx', 0], ['f_sy', 1], ['f_sz', 2]]) on(id, 'change', (e) => { begin(); it.scale[i] = r3(+e.target.value || 1); upd(true); });
    on('f_yoff', 'change', (e) => { begin(); const v = +e.target.value || 0, d = (!it.look && BY_MODEL[it.model] && BY_MODEL[it.model].yOffset) || 0; if (v !== d) it.yOffset = r3(v); else delete it.yOffset; upd(); });
    on('f_block', 'change', (e) => { begin(); if (e.target.value === 'auto') delete it.block; else it.block = e.target.value; upd(true); renderSide(); });
    on('f_walk', 'change', (e) => { begin(); if (e.target.value === 'auto') delete it.walkAround; else it.walkAround = e.target.value === 'true'; upd(true); renderSide(); });
    on('f_oname', 'change', (e) => { begin(); if (e.target.value) it.name = e.target.value; else delete it.name; renderSide(); });
    on('f_exam', 'change', (e) => { begin(); if (e.target.value) it.examine = e.target.value; else delete it.examine; });
    on('f_skon', 'change', (e) => { begin(); if (e.target.checked) it.skill = { ...(cat.skill || { type: 'woodcutting', resource: '', level: 1, xp: 10, respawnTicks: 10 }) }; else delete it.skill; renderSide(); });
    on('f_sktype', 'change', (e) => { begin(); it.skill.type = e.target.value; });
    on('f_skres', 'change', (e) => { begin(); it.skill.resource = e.target.value; });
    on('f_sklv', 'change', (e) => { begin(); it.skill.level = +e.target.value || 1; });
    on('f_skxp', 'change', (e) => { begin(); it.skill.xp = +e.target.value || 0; });
    on('f_skre', 'change', (e) => { begin(); it.skill.respawnTicks = +e.target.value || 0; });
  }
  if (S.selType === 'building' && it) {
    const B = it, rb = (flatten) => { rebuildBuilding(B, { flatten }); afterEdit(); };
    on('f_bname', 'change', (e) => { pushUndo(); B.name = e.target.value || 'Building'; renderSide(); });
    on('f_bsz', 'change', (e) => {
      pushUndo(); const [w, d] = e.target.value.split('x').map(Number); B.w = w; B.d = d;
      const fix = ([s, k]) => [s, Math.min(k, MD.modulesOn(B, s) - 1)];
      B.door = fix(B.door); B.windows = (B.windows || []).map(fix).filter((wnd, i, arr) => arr.findIndex((x) => x[0] === wnd[0] && x[1] === wnd[1]) === i && !(wnd[0] === B.door[0] && wnd[1] === B.door[1]));
      rb(true); renderSide(); for (const q of buildingProblems(B)) toast(q.text, 'warn', 4000);
    });
    on('f_bstyle', 'change', (e) => { pushUndo(); B.style = e.target.value; rb(); });
    on('f_bfloors', 'change', (e) => { pushUndo(); B.floors = +e.target.value; if (B.floors > 1 && !B.upper) B.upper = 'timber'; rb(); renderSide(); });
    on('f_bupper', 'change', (e) => { pushUndo(); B.upper = e.target.value; rb(); });
    on('f_bjetty', 'change', (e) => { pushUndo(); B.jetty = e.target.checked; rb(); });
    on('f_bquoin', 'change', (e) => { pushUndo(); B.quoins = e.target.checked; rb(); });
    on('f_bchim', 'change', (e) => { pushUndo(); B.chimney = e.target.value === 'none' ? null : e.target.value.split(',').map(Number); rb(); });
    on('f_bfloor', 'change', (e) => { pushUndo(); B.floor = e.target.value; rb(); });
    on('f_brot', 'click', () => rotateSel(1));
    for (const b of document.querySelectorAll('[data-wall]')) b.onclick = (e) => {
      const side = b.dataset.wall[0], k = +b.dataset.wall.slice(1); pushUndo();
      const isWin = (B.windows || []).findIndex(([s, kk]) => s === side && kk === k);
      if (e.shiftKey) { if (isWin >= 0) B.windows.splice(isWin, 1); B.door = [side, k]; }
      else if (B.door[0] === side && B.door[1] === k) { toast('Every building needs a door. Shift-click another wall part to move it.', 'warn'); return; }
      else if (isWin >= 0) B.windows.splice(isWin, 1); else (B.windows = B.windows || []).push([side, k]);
      rb(); renderSide(); for (const q of buildingProblems(B)) { toast(q.text, 'warn', 4000); flash(q.tiles); }
    };
  }
  if (S.selType === 'spawn' && it) {
    const s = it, up = () => { world.addSpawn(s); afterEdit({ glow: false }); };
    on('f_sname', 'change', (e) => { pushUndo(); s.name = e.target.value; renderSide(); });
    on('f_smodel', 'change', (e) => { pushUndo(); s.model = e.target.value; up(); });
    on('f_skind', 'change', (e) => { pushUndo(); s.kind = e.target.value; if (s.kind === 'monster') { s.level = s.level || 1; s.count = s.count || 1; s.wander = s.wander ?? 2; s.respawnTicks = s.respawnTicks ?? 30; delete s.role; } else { s.role = s.role || 'talk'; } up(); renderSide(); });
    on('f_slv', 'change', (e) => { pushUndo(); s.level = +e.target.value || 1; });
    on('f_scount', 'change', (e) => { pushUndo(); s.count = +e.target.value || 1; });
    on('f_swander', 'change', (e) => { pushUndo(); s.wander = +e.target.value || 0; overlayDirty = true; need(); });
    on('f_sresp', 'change', (e) => { pushUndo(); s.respawnTicks = +e.target.value || 0; });
    on('f_srole', 'change', (e) => { pushUndo(); s.role = e.target.value; });
    on('f_ssays', 'change', (e) => { pushUndo(); s.says = e.target.value; });
    on('f_sface', 'input', (e) => { begin(); s.facing = r3(+e.target.value * Math.PI / 180); world.updateSpawn(s); need(); });
  }
  if (S.selType === 'area' && it) {
    const a = it;
    on('f_name', 'change', (e) => { pushUndo(); a.name = e.target.value || 'Area'; renderSide(); syncHandles(); });
    on('f_akind', 'change', (e) => { pushUndo(); a.kind = e.target.value; });
    on('f_amin', 'change', (e) => { pushUndo(); a.minLevel = +e.target.value || 0; renderSide(); });
    on('f_amax', 'change', (e) => { pushUndo(); a.maxLevel = +e.target.value || 0; renderSide(); });
    on('f_acol', 'input', (e) => { begin(); a.color = e.target.value; overlayDirty = true; need(); });
    on('f_anotes', 'change', (e) => { pushUndo(); a.notes = e.target.value; });
    on('f_afocus', 'click', focusSel);
  }
}

// ---------- area labels and reshaping handles
const labelEls = new Map();
let handles = [];
function syncHandles() {
  for (const h of handles) h.remove(); handles = [];
  if (S.selType !== 'area' || S.sel.length !== 1 || testState) return;
  const a = S.sel[0];
  a.points.forEach((pt, i) => {
    const el = document.createElement('div'); el.className = 'handle'; el.title = 'Drag to move. Right-click to remove. Shift-click to add a point after.';
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (e.button === 2) { if (a.points.length > 3) { pushUndo(); a.points.splice(i, 1); syncHandles(); overlayDirty = true; need(); } return; }
      if (e.shiftKey) { pushUndo(); const q = a.points[(i + 1) % a.points.length]; a.points.splice(i + 1, 0, [Math.round((pt[0] + q[0]) / 2), Math.round((pt[1] + q[1]) / 2)]); syncHandles(); overlayDirty = true; need(); return; }
      pushUndo(); el.setPointerCapture(e.pointerId);
      const mv = (ev) => { const p = groundPoint(ev); if (!p) return; a.points[i] = ev.altKey ? [r3(p.x), r3(p.z)] : [Math.round(p.x), Math.round(p.z)]; overlayDirty = true; need(); };
      const upf = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', upf); changed(); };
      el.addEventListener('pointermove', mv); el.addEventListener('pointerup', upf);
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    document.body.appendChild(el); handles.push(el); el._i = i;
  });
  need();
}
function placeLabels() {
  const want = new Set();
  if (S.view.areas && !testState) for (const a of map.areas) {
    if (!a.points || a.points.length < 3) continue;
    const cx = a.points.reduce((s, p) => s + p[0], 0) / a.points.length, cz = a.points.reduce((s, p) => s + p[1], 0) / a.points.length;
    let el = labelEls.get(a); if (!el) { el = document.createElement('div'); el.className = 'label3d'; document.body.appendChild(el); labelEls.set(a, el); }
    const html = esc(a.name) + (a.maxLevel ? '<small>levels ' + a.minLevel + '-' + a.maxLevel + '</small>' : '');
    if (el._h !== html) { el.innerHTML = html; el._h = html; }
    el.style.color = a.color || '#e0b050';
    const [x, y, vis] = toScreen(cx, MD.heightAt(map, cx, cz) + 4, cz), r = view.getBoundingClientRect();
    el.style.display = vis && x > r.left && x < r.right && y > r.top && y < r.bottom ? '' : 'none'; el.style.left = x + 'px'; el.style.top = y + 'px';
    want.add(a);
  }
  for (const [a, el] of labelEls) if (!want.has(a)) { el.remove(); labelEls.delete(a); }
  if (handles.length && S.sel[0]) { const a = S.sel[0]; for (const el of handles) { const pt = a.points[el._i]; if (!pt) continue; const [x, y, vis] = toScreen(pt[0], MD.heightAt(map, pt[0], pt[1]) + 0.1, pt[1]); el.style.display = vis ? '' : 'none'; el.style.left = x + 'px'; el.style.top = y + 'px'; } }
}

// ---------- thumbnails for the object list (a small second renderer)
const thumbs = {};
let thumbQ = [], thumbR = null, thumbScene = null, thumbCam = null;
function queueThumbs() {
  const want = [...document.querySelectorAll('[data-ph]')].map((e) => e.dataset.ph);
  thumbQ = want.filter((m) => !thumbs[m]);
}
function makeThumb(model) {
  if (!thumbR) {
    thumbR = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true }); thumbR.setSize(84, 84); thumbR.setPixelRatio(1);
    thumbR.toneMapping = THREE.ACESFilmicToneMapping; thumbR.toneMappingExposure = 1.1;
    thumbScene = new THREE.Scene(); thumbScene.add(new THREE.HemisphereLight('#fff3e0', '#5a4a3a', 2.0)); const d = new THREE.DirectionalLight('#ffe0c0', 2.2); d.position.set(-3, 5, 4); thumbScene.add(d);
    thumbCam = new THREE.PerspectiveCamera(30, 1, 0.01, 500);
  }
  const src = world.M[model]; if (!src) return;
  const o = src.clone(true); o.traverse((m) => { if (m.isMesh) m.material = world.lambertOf(m.material); });
  const cat = BY_MODEL[model]; const s = Array.isArray(cat.scale) ? cat.scale : [cat.scale, cat.scale, cat.scale]; o.scale.set(...s);
  thumbScene.add(o); o.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(o), c = box.getCenter(new THREE.Vector3()), r = Math.max(0.2, box.getSize(new THREE.Vector3()).length() / 2);
  thumbCam.position.set(c.x + r * 1.6, c.y + r * 1.25, c.z + r * 2.4); thumbCam.lookAt(c); thumbCam.near = r * 0.05; thumbCam.far = r * 20; thumbCam.updateProjectionMatrix();
  thumbR.render(thumbScene, thumbCam); thumbs[model] = thumbR.domElement.toDataURL(); thumbScene.remove(o);
  const ph = document.querySelector('[data-ph="' + model + '"]'); if (ph) { const img = document.createElement('img'); img.alt = ''; img.src = thumbs[model]; ph.replaceWith(img); }
}

// ---------- check map
$('check').addEventListener('click', () => {
  world.recomputeBlocked();
  const probs = [...map.buildings.flatMap(doorwayProblems), ...MD.checkMap(map, world.grid, world)]; S.problems = probs;
  const d = $('dlg');
  d.innerHTML = '<h2>Check map</h2>' + (probs.length ? '<p>' + probs.length + ' thing' + (probs.length > 1 ? 's' : '') + ' to look at. These follow your rules: never block a doorway or a main path, keep every door opening clear (nothing poking into it, inside or out), and every door, person and skill spot should be reachable from the start tile.</p><div>' + probs.map((p, i) => '<div class="prob"><span>' + esc(p.text) + '</span><button class="btn sm" data-prob="' + i + '">Show</button></div>').join('') + '</div>' : '<p>No problems found. Every door, person and skill spot can be reached from the start, and nothing blocks a doorway or a road.</p>') + '<div class="row" style="justify-content:flex-end"><button class="btn" id="dlgclose">Close</button></div>';
  d.showModal(); $('dlgclose').onclick = () => d.close();
  for (const b of d.querySelectorAll('[data-prob]')) b.onclick = () => {
    const p = probs[+b.dataset.prob]; d.close();
    const [tx, tz] = p.tiles[0] || map.start; goTo(tx + 0.5, tz + 0.5, Math.min(cam.dist, 22)); flash(p.tiles, 6000);
    if (p.ref) { setToolKeep('select'); select([p.ref], p.kind === 'building' ? 'building' : p.kind === 'spawn' ? 'spawn' : 'object'); }
  };
});

// ---------- walk test
let testState = null;
function startTest(at) {
  if (testState) return;
  world.recomputeBlocked();
  let tile = at || map.start;
  if (world.grid.isBlocked(tile[0], tile[1])) { const r = MD.findPath(world.grid, tile, (x, z) => !world.grid.isBlocked(x, z)); tile = map.start; }
  if (world.grid.isBlocked(tile[0], tile[1])) { toast('The start tile is blocked. Set the start tile on open ground (Select tool, nothing selected).', 'warn', 5000); return; }
  clearSel(false); hideGhost(); ring.visible = false;
  const a = world.makeActor('hero', { animate: true }); if (!a) return;
  scene.add(a.root);
  testState = { a, tile: [...tile], path: [], pos: new THREE.Vector3(tile[0] + 0.5, MD.walkY(map, world.grid, tile[0] + 0.5, tile[1] + 0.5), tile[1] + 0.5), face: 0, saved: { dist: cam.dist, pitch: cam.pitch, top: S.view.top }, inB: null };
  cam.dist = 16; cam.pitch = 0.98; S.view.top = false;
  $('banner').innerHTML = 'Walk test: click to walk. Right-drag turns the camera. <button class="btn sm" id="stoptest">Stop (Esc)</button>'; $('banner').classList.add('show');
  $('stoptest').onclick = stopTest; $('walktest').textContent = 'Stop test';
  for (const el of labelEls.values()) el.style.display = 'none';
  syncHandles();
}
function stopTest() {
  if (!testState) return;
  scene.remove(testState.a.root);
  Object.assign(cam, { dist: testState.saved.dist, pitch: testState.saved.pitch }); S.view.top = testState.saved.top;
  testState = null; applyRoofView(); $('banner').classList.remove('show'); $('walktest').textContent = 'Walk test'; need();
}
$('walktest').addEventListener('click', () => (testState ? stopTest() : startTest()));
function testClick(e) {
  setRay(e); const hit = world.pick(ray, { roofsAsGround: true });
  let p = hit && (hit.ground || hit.point); if (!p) return;
  const tx = Math.floor(p.x), tz = Math.floor(p.z), g = world.grid, cur = testState.path.length ? testState.path[0] : testState.tile;
  const goal = g.isBlocked(tx, tz) ? (x, z) => Math.max(Math.abs(x - tx), Math.abs(z - tz)) === 1 : (x, z) => x === tx && z === tz;
  const path = MD.findPath(g, cur, goal);
  if (path === null) { toast("You can't reach that spot.", 'warn'); return; }
  testState.path = testState.path.length ? [testState.path[0], ...path] : path;
}
function updateTest(dt) {
  const T = testState; if (!T) return;
  let moving = false;
  if (T.path.length) {
    const [nx, nz] = T.path[0], tx = nx + 0.5, tz = nz + 0.5, dx = tx - T.pos.x, dz = tz - T.pos.z, d = Math.hypot(dx, dz), step = 2.7 * dt;
    T.face = Math.atan2(dx, dz); moving = true;
    if (d <= step) { T.pos.x = tx; T.pos.z = tz; T.tile = [nx, nz]; T.path.shift(); } else { T.pos.x += dx / d * step; T.pos.z += dz / d * step; }
    T.pos.y = MD.walkY(map, world.grid, T.pos.x, T.pos.z);
  }
  T.a.root.position.copy(T.pos);
  let dr = T.face - T.a.root.rotation.y; while (dr > Math.PI) dr -= Math.PI * 2; while (dr < -Math.PI) dr += Math.PI * 2; T.a.root.rotation.y += dr * 0.22;
  T.a.play(moving ? 'Walk' : 'Idle', 1.25); T.a.mixer.update(dt);
  const inB = MD.buildingAt(map, Math.floor(T.pos.x), Math.floor(T.pos.z));
  if (inB !== T.inB) { T.inB = inB; applyRoofView(); }
  cam.target.lerp(new THREE.Vector3(T.pos.x, T.pos.y + 0.9, T.pos.z), 0.12);
  need();
}

// ---------- files
async function saveFile() {
  await stashDraft();
  const encoded = encodeOfflineMap(map, world.grid);
  const json = JSON.stringify(encoded);
  const name = getSaveFilename(map);
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'hm:saveRequest', filename: name, isPiece: isWorldPiece(map), piece: map._meta ? map._meta.piece : null, json }, '*');
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  hasLocalChanges = false;
  $('stSave').textContent = 'Saved ' + name;
  toast('Saved ' + name + ' (copy into game/world/full/pieces/ to update offline game)', 'ok', 4500);
}
$('savebtn').addEventListener('click', saveFile);

async function openSaveAll() {
  await stashDraft();
  try { await pruneSaved(); } catch (e) { console.warn(e); }
  updateSaveAll(); renderSaveAll();
}
function renderSaveAll() {
  const d = $('dlg'), list = listDrafts(), lib = BE.libraryNeedsSaving(), any = list.length || lib;
  const libRow = lib ? '<div class="prob"><span><b>Your blocks, textures and models</b> · ' + Object.keys(BL.library.objects).length + ' objects, ' + Object.keys(BL.library.models).length + ' imported models, ' + BL.library.ground.filter(Boolean).length + ' ground textures</span></div>' : '';
  const extra = () => BE.filesToSave();
  const rows = list.map((r) => '<div class="prob"><span><b>' + esc(r.id) + '</b> · ' + esc(r.name || '') + ' · changed ' + esc(new Date(r.savedAt).toLocaleString()) + '</span><span style="display:flex;gap:4px"><button class="btn sm" data-dgo="' + esc(r.id) + '">Open</button><button class="btn sm red" data-ddrop="' + esc(r.id) + '">Discard</button></span></div>').join('');
  d.innerHTML = '<h2>Save all</h2>' + (any
    ? '<p>' + list.length + ' changed area' + (list.length === 1 ? '' : 's') + ' waiting to be saved into the game.</p><div>' + rows + libRow + '</div>' +
      '<p class="hint">' + (canPickFolder() ? '<b>Save into game</b> asks for your game folder, keeps a backup, then replaces the changed files.' : 'This browser cannot write into folders, so download the zip and unzip it over your game folder.') + '</p><p class="hint" id="sa_msg"></p>'
    : '<p>Nothing is waiting. Every area matches the game folder.</p>') +
    '<div class="row" style="justify-content:flex-end">' + (any ? '<button class="btn" id="sa_zip">Download zip</button>' + (canPickFolder() ? '<button class="btn gold" id="sa_folder">Save into game</button>' : '') : '') + '<button class="btn" id="dlgclose">Close</button></div>';
  if (!d.open) d.showModal();
  $('dlgclose').onclick = () => d.close();
  const say = (t) => { const el = $('sa_msg'); if (el) el.textContent = t; };
  const guard = async (fn) => {
    try { await stashDraft(); await fn(); }
    catch (e) { if (e.name === 'AbortError') return; console.warn(e); say('Could not save: ' + e.message + (e.name === 'SecurityError' || e.name === 'NotAllowedError' ? ' Use Download zip instead.' : '')); }
  };
  if ($('sa_folder')) $('sa_folder').onclick = () => guard(async () => {
    const r = await saveToFolder(world, say, extra(), prepareMap);
    await BE.refreshFile();
    _worldIndexCache = null; pieceRawCache.clear(); updateSaveAll();
    if (!r.elsewhere) {
      hasLocalChanges = false;
      if (map._meta && pieceIdOf(map)) { const t = await fetch('../world/full/pieces/' + pieceIdOf(map) + '.json', { cache: 'no-store' }); if (t.ok) map._meta.diskText = await t.text(); }
    }
    renderSaveAll(); changed();
    toast(r.elsewhere ? 'Wrote ' + r.saved + ' areas, but this editor is not reading from that folder. Your changes are still kept here.' : 'Saved ' + r.saved + ' areas into the game. Old files are in ' + r.backup + '.', r.elsewhere ? 'warn' : 'ok', 9000);
  });
  if ($('sa_zip')) $('sa_zip').onclick = () => guard(async () => {
    const n = await downloadZip(world, extra(), prepareMap);
    say('Downloaded ' + n + ' area' + (n > 1 ? 's' : '') + '. Unzip it over your game folder. The list clears once the files are there.');
  });
  for (const b of d.querySelectorAll('[data-dgo]')) b.onclick = async () => {
    const id = b.dataset.dgo; d.close();
    await loadPieceById(id); history.replaceState(null, '', '?piece=' + id);
  };
  for (const b of d.querySelectorAll('[data-ddrop]')) b.onclick = async () => {
    const id = b.dataset.ddrop;
    if (!confirm('Throw away your changes to ' + id + '?')) return;
    const open = pieceIdOf(map) === id;
    if (open) { hasLocalChanges = false; clearTimeout(saveTimer); }
    await dropDraft(id); pieceRawCache.delete(id); updateSaveAll();
    if (open) await loadPieceById(id);
    renderSaveAll();
  };
}
$('saveallbtn').addEventListener('click', openSaveAll);
function prepareMap(m) { return BE.ensureBlockModels(world, m.objects); }

// ---------- building blocks
const block = { shape: 'cube', tex: 'cobble', color: '#ffffff', w: 1, h: 1, d: 1 };
const BLOCK_SIZES = { cube: [1, 1, 1], cylinder: [0.6, 2, 0.6], wedge: [2, 1, 1], stairs: [2, 1, 1.5], arch: [2.5, 2.8, 0.5], cone: [0.5, 1, 0.5], rubble: [0.8, 0.5, 0.7], door: [1.4, 2.4, 1.2] };
let faceSel = 'all', cornerSel = 2; // which side gets the next texture, and which corner is being pulled
async function useBlock() {
  const id = BL.blockId(block);
  try { await BE.ensureBlock(world, id); } catch (e) { toast('Could not make that block: ' + e.message, 'warn'); return; }
  if (S.tool !== 'blocks' || BL.blockId(block) !== id) return;
  S.placeModel = id; hideGhost(); need();
}
// Where a new block goes: on the ground, on top of a block, or against its side.
function blockSpot(ev, ground) {
  const b = BL.parseBlock(S.placeModel), snap = (v) => r3(ev && ev.altKey ? v : snapV(v, S.snap));
  setRay(ev);
  const mine = world.pickables.filter((im) => im.userData.group && BY_MODEL[im.userData.group.model] && BY_MODEL[im.userData.group.model].solids);
  const hit = ray.intersectObjects(mine, false)[0];
  let x = ground.x, z = ground.z, y = null;
  if (hit) {
    const n = hit.face.normal.clone(), im = new THREE.Matrix4();
    hit.object.getMatrixAt(hit.instanceId, im); n.transformDirection(im);
    if (n.dot(ray.ray.direction) > 0) n.negate();
    x = hit.point.x; z = hit.point.z;
    if (n.y > 0.5) y = hit.point.y;
    else {
      const reach = Math.abs(n.x) * b.w / 2 + Math.abs(n.z) * b.d / 2;
      x += n.x * reach; z += n.z * reach;
      const under = hit.object.userData.group.objs[hit.instanceId], cat = BY_MODEL[under.model];
      const base = new THREE.Vector3().setFromMatrixPosition(world.objMatrix(under)).y + 0.02;
      y = base + Math.max(0, Math.floor((hit.point.y - base) / b.h)) * b.h;
      if (cat.cat === BE.MY_OBJECTS) y = base;
    }
  }
  x = snap(x); z = snap(z);
  const o = { model: S.placeModel, x: clamp(x, 0, map.width - 0.01), z: clamp(z, 0, map.depth - 0.01), rot: r3(S.placeRot), scale: 1 };
  if (S.placeTiltX) o.tiltX = r3(S.placeTiltX);
  if (S.placeTiltZ) o.tiltZ = r3(S.placeTiltZ);
  stick(o, ev);
  if (y !== null) { const lift = r3(y - MD.objectBaseY(map, o, BY_MODEL[o.model], world.grid)); if (Math.abs(lift) > 0.01) o.yOffset = lift; }
  return o;
}
function placeBlock(ev, p) {
  if (!S.placeModel || !BY_MODEL[S.placeModel]) return;
  const at = blockSpot(ev, p);
  pushUndo();
  const o = { id: newId('o'), ...at };
  map.objects.push(o); world.addObject(o); afterEdit({ objects: [o] });
}
function liftSel(dir) {
  if (S.selType !== 'object' || !S.sel.length) return;
  pushUndo();
  for (const o of S.sel) { const d = (!o.look && BY_MODEL[o.model] && BY_MODEL[o.model].yOffset) || 0, v = r3((o.yOffset ?? d) + dir * 0.25); if (v !== d) o.yOffset = v; else delete o.yOffset; world.updateObject(o); }
  afterEdit({ objects: S.sel }); renderSide();
}
function textureButtons(cur) {
  const all = [...BL.BUILTIN_TEXTURES, ...Object.entries(BL.library.textures).map(([id, t]) => [id, t.name])];
  return field('b_face', 'Put it on', sel('b_face', faceSel, BL.FACES)) + '<div class="seg">' + all.map(([id, name]) => '<button class="btn sm" data-btex="' + esc(id) + '" aria-pressed="' + (id === cur) + '">' + esc(name) + '</button>').join('') + '</div>' +
    '<div class="row"><button class="btn sm gold" id="b_addtex">Add your own picture…</button><input type="file" id="b_texfile" accept="image/*" hidden></div>';
}
function sizeFields(b) {
  return field('b_w', 'Width (m)', num('b_w', b.w, 0.25, 0.05, 20)) + field('b_h', 'Height (m)', num('b_h', b.h, 0.25, 0.05, 20)) + field('b_d', 'Depth (m)', num('b_d', b.d, 0.25, 0.05, 20));
}
const CORNERS = [[2, 'Top, back left'], [3, 'Top, back right'], [6, 'Top, front left'], [7, 'Top, front right'], [0, 'Bottom, back left'], [1, 'Bottom, back right'], [4, 'Bottom, front left'], [5, 'Bottom, front right']];
function shapeFields(b) {
  const c = (b.corners && b.corners[cornerSel]) || [0, 0, 0];
  return '<h3>Distort</h3><div class="row"><button class="btn sm" data-bwarp="taper">Narrower top</button><button class="btn sm" data-bwarp="lean">Lean</button><button class="btn sm" data-bwarp="broken">Broken top</button><button class="btn sm" data-bwarp="reset">Reset</button></div>' +
    '<p class="hint">Or pull one corner at a time (metres):</p>' + field('b_corner', 'Corner', sel('b_corner', cornerSel, CORNERS)) +
    field('b_cx', 'Sideways', num('b_cx', c[0], 0.1, -10, 10)) + field('b_cy', 'Up / down', num('b_cy', c[1], 0.1, -10, 10)) + field('b_cz', 'Front / back', num('b_cz', c[2], 0.1, -10, 10));
}
const noCorners = () => Array.from({ length: 8 }, () => [0, 0, 0]);
function warped(b, kind) {
  if (kind === 'reset') return null;
  const c = b.corners ? b.corners.map((v) => v.slice()) : noCorners();
  for (const i of [2, 3, 6, 7]) {
    if (kind === 'taper') { c[i][0] += r3((i & 1 ? -1 : 1) * b.w * 0.12); c[i][2] += r3((i & 4 ? -1 : 1) * b.d * 0.12); }
    if (kind === 'lean') c[i][0] += r3(b.h * 0.15);
    if (kind === 'broken') c[i][1] = r3(-Math.random() * b.h * 0.45);
  }
  return c;
}
function groundPanel() {
  const slot = /^c[0-3]$/.test(S.paintLayer) ? +S.paintLayer[1] : -1, g = BL.library.ground[slot];
  return '<h3>My textures</h3><div class="seg">' + BL.library.ground.map((t, i) => (t
    ? '<button class="btn sm" data-layer="c' + i + '" aria-pressed="' + (i === slot) + '">' + esc(t.name) + '</button>'
    : '<button class="btn sm" data-gadd="' + i + '">+ Empty slot</button>')).join('') + '</div>' +
    (g ? field('g_size', 'Picture repeats every (m)', num('g_size', g.size || 2.2, 0.5, 0.5, 32)) + '<div class="row"><button class="btn sm" data-gadd="' + slot + '">Change picture…</button></div>' : '') +
    '<input type="file" id="g_file" accept="image/*" hidden>';
}
function blocksPanel() {
  const objs = Object.entries(BL.library.objects);
  return '<h2>Blocks</h2><p class="hint">Click the ground to place. Click the top of a block to stack, or its side to build along. <kbd>R</kbd> turns, <kbd>X</kbd>/<kbd>Z</kbd> tilt.</p>' +
    '<div class="seg">' + BL.SHAPES.map(([id, name]) => '<button class="btn sm" data-bshape="' + id + '" aria-pressed="' + (id === block.shape) + '">' + name + '</button>').join('') + '</div>' +
    sizeFields(block) + shapeFields(block) + hollowPanel(block) +
    '<h3>Texture</h3>' + textureButtons(block.tex) +
    field('b_color', 'Tint', '<input type="color" id="b_color" value="' + esc(block.color) + '">') +
    field('f_snap', 'Snap to', sel('f_snap', S.snap, [[0, 'Free'], [0.25, 'Quarter metre'], [0.5, 'Half metre'], [1, 'Whole tiles']])) +
    '<p class="hint">To make an object: pick <b>Select</b>, drag a box over your blocks, then press <b>Make object</b>.</p>' +
    (objs.length ? '<h3>My objects</h3><div class="seg">' + objs.map(([slug, o]) => '<button class="btn sm" data-bobj="' + esc(slug) + '">' + esc(o.label) + '</button>').join('') + '</div>' : '');
}
// Extra controls when blocks or saved objects are selected.
function blockSelPanel() {
  if (S.selType !== 'object' || !S.sel.length) return '';
  const blocks = S.sel.filter((o) => BL.isBlockId(o.model)), one = S.sel.length === 1 ? S.sel[0] : null;
  const saved = one && BL.isObjectId(one.model);
  if (!blocks.length && !saved && S.sel.length < 2) return '';
  let h = '<div class="row">' +
    (saved ? '<button class="btn sm gold" id="b_break">Break into pieces</button>' : '<button class="btn sm gold" id="b_make">Make object</button>') +
    '<button class="btn sm" id="b_up" title="PageUp">Raise</button><button class="btn sm" id="b_down" title="PageDown">Lower</button></div>';
  if (BK.canBrick(S.sel)) h += '<div class="row"><button class="btn sm gold" id="b_brick">Brick it…</button></div><p class="hint">Turn it into bricks, then knock it down to make a ruin.</p>';
  if (blocks.length) {
    const b = BL.parseBlock(blocks[0].model);
    if (one) h += '<div class="row"><button class="btn sm gold" id="b_cut">Cut holes with this block</button><button class="btn sm gold" id="b_cutkeep">Cut and keep this block</button></div><p class="hint">Move it into another block first (drag it, or Raise / Lower). Wherever they overlap is removed.</p>';
    if (one) h += '<div class="row"><button class="btn sm gold" id="b_free" aria-pressed="' + FT.isOn(one) + '">Free transform</button></div>' +
      (FT.isOn(one) ? '<p class="hint">Drag a <b>gold</b> corner or a <b>white</b> side handle. Corners slide flat; hold <kbd>Shift</kbd> to move one up and down. Press the button again when done.</p>' : '');
    h += (one ? sizeFields(b) + shapeFields(b) : '') + hollowPanel(b) + '<h3>Texture</h3>' + textureButtons((b.faces && b.faces[faceSel]) || b.tex) + field('b_color', 'Tint', '<input type="color" id="b_color" value="' + esc(b.color) + '">');
  }
  return h;
}
// The hollow is cut to fit, so it has to be cut again when the block changes size.
function resized(b, patch) {
  const next = { ...b, ...patch }, h = (next.cuts || []).find((c) => c.hollow);
  return h && ['w', 'h', 'd', 'corners'].some((k) => k in patch) ? { ...next, ...hollowed(next, h.open, h.hollow) } : next;
}
// Change the selected blocks (or the next block to place).
async function changeBlocks(patch) {
  const of = (b) => (typeof patch === 'function' ? patch(b) : patch);
  if (S.tool === 'blocks') { Object.assign(block, resized(block, of(block))); await useBlock(); updateSaveAll(); renderSide(); return; }
  const targets = S.sel.filter((o) => BL.isBlockId(o.model));
  if (!targets.length) return;
  const next = targets.map((o) => { const b = BL.parseBlock(o.model); return BL.blockId(resized(b, of(b))); });
  for (const id of next) await BE.ensureBlock(world, id);
  pushUndo();
  targets.forEach((o, i) => { world.removeObject(o); o.model = next[i]; world.addObject(o); });
  afterEdit({ objects: targets }); await BE.persist(); updateSaveAll(); renderSide();
}
// A hollow block is the block with a slightly smaller copy of itself cut out of the middle.
const CAN_HOLLOW = ['cube', 'brick', 'cylinder', 'door'];
let wallT = 0; // 0 = work it out from the block's size
const usualWall = (b) => Math.max(0.1, Math.round(Math.min(b.w, b.d) * 7.5) / 100);
function hollowed(b, open, thick) {
  const cuts = (b.cuts || []).filter((c) => !c.hollow);
  if (open === null) return { cuts };
  const t = r3(Math.min(thick || usualWall(b), Math.min(b.w, b.d) * 0.4, b.h * 0.4));
  cuts.push({ shape: b.shape === 'brick' ? 'cube' : b.shape, w: r3(b.w - 2 * t), h: r3(open ? b.h - t + 0.3 : b.h - 2 * t), d: r3(b.d - 2 * t), corners: b.corners,
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, t, 0, 1], hollow: t, open });
  return { cuts };
}
function hollowPanel(b) {
  if (!CAN_HOLLOW.includes(b.shape)) return '';
  const h = (b.cuts || []).find((c) => c.hollow);
  return '<h3>Hollow</h3><div class="row"><button class="btn sm gold" data-hollow="open">Hollow, open top</button><button class="btn sm" data-hollow="closed">Hollow, closed</button>' +
    (h ? '<button class="btn sm" data-hollow="fill">Fill it in</button>' : '') + '</div>' + field('b_wall', 'Wall thickness (m)', num('b_wall', h ? h.hollow : usualWall(b), 0.05, 0.05, 5));
}
function faceTexture(tex) {
  return (b) => {
    if (faceSel === 'all') return { tex, faces: null };
    const faces = { ...(b.faces || {}) };
    for (const f of faceSel === 'sides' ? ['front', 'back', 'left', 'right'] : [faceSel]) faces[f] = tex;
    return { faces };
  };
}
function boundsOf(o) {
  const z = world.sizes[o.model];
  return z && new THREE.Box3(new THREE.Vector3(z.x0, z.y0, z.z0), new THREE.Vector3(z.x1, z.h, z.z1)).applyMatrix4(world.objMatrix(o)).expandByScalar(-0.02);
}
async function cutWith(keep) {
  const tool = S.sel[0], box = boundsOf(tool);
  const targets = map.objects.filter((o) => o !== tool && BL.isBlockId(o.model) && boundsOf(o) && boundsOf(o).intersectsBox(box));
  if (!targets.length) { toast('It is not inside another block yet. Drag it in, or use Raise / Lower.', 'warn', 6000); return; }
  const c = BL.parseBlock(tool.model), inv = new THREE.Matrix4(), toolM = world.objMatrix(tool);
  const next = targets.map((o) => {
    const b = BL.parseBlock(o.model);
    const m = inv.copy(world.objMatrix(o)).invert().multiply(toolM).elements.map((v) => Math.round(v * 10000) / 10000);
    b.cuts = [...(b.cuts || []), { shape: c.shape, w: c.w, h: c.h, d: c.d, corners: c.corners, m }];
    return { id: BL.blockId(b), left: BL.blockPositions(b).length };
  });
  for (const n of next) if (n.left) await BE.ensureBlock(world, n.id);
  pushUndo();
  targets.forEach((o, i) => {
    world.removeObject(o);
    if (next[i].left) { o.model = next[i].id; world.addObject(o); } else map.objects.splice(map.objects.indexOf(o), 1);
  });
  if (!keep) { world.removeObject(tool); map.objects.splice(map.objects.indexOf(tool), 1); }
  clearSel(false); afterEdit({ objects: targets }); await BE.persist(); updateSaveAll();
  select(keep ? [tool] : targets.filter((o, i) => next[i].left), 'object'); // kept: still in hand, ready to drag to the next spot
  toast('Cut ' + targets.length + ' block' + (targets.length > 1 ? 's' : '') + (keep ? '. Drag your cutting block away to use it again.' : '. Undo brings them back.'), 'ok', 4000);
}
function brickIt() {
  const targets = [...S.sel];
  if (targets.some((o) => o.skill || o.station)) { toast('Gathering spots and stations cannot be bricked.', 'warn', 5000); return; }
  clearSel(false); renderSide();
  BK.openBrickLab({
    world, map, scene, camera, cvs, toast, need, targets,
    setRay: (e) => { setRay(e); return ray; },
    heightAt: (x, z) => MD.heightAt(map, x, z),
    cancel: () => select(targets, 'object'),
    freeze: async (label, def, anchor) => {
      const slug = BE.slugify(label);
      BL.library.objects[slug] = def;
      await BE.ensureObject(world, 'obj:' + slug, true); await BE.persist();
      pushUndo();
      for (const o of targets) { world.removeObject(o); map.objects.splice(map.objects.indexOf(o), 1); }
      const o = { id: newId('o'), model: 'obj:' + slug, x: clamp(anchor.x, 0, map.width - 0.01), z: clamp(anchor.z, 0, map.depth - 0.01), rot: 0, scale: 1 };
      const lift = r3(anchor.y - MD.objectBaseY(map, o, BY_MODEL[o.model], world.grid));
      if (Math.abs(lift) > 0.01) o.yOffset = lift;
      map.objects.push(o); world.addObject(o); delete thumbs[o.model];
      afterEdit({ objects: [o] }); select([o], 'object'); updateSaveAll();
    },
  });
}
async function makeObject() {
  const picked = [...S.sel];
  if (!picked.length) return;
  if (picked.some((o) => o.skill || o.station)) { toast('Leave gathering spots and stations out: inside an object they would stop working.', 'warn', 6000); return; }
  const label = (prompt('Name this object', 'Rubble wall') || '').trim();
  if (!label) return;
  const slug = BE.slugify(label);
  if (BL.library.objects[slug] && !confirm('Replace your object "' + BL.library.objects[slug].label + '"? Every copy of it changes too.')) return;
  const made = BE.buildDefinition(world, map, picked, label);
  BL.library.objects[slug] = made.def;
  try { await BE.ensureObject(world, 'obj:' + slug, true); await BE.persist(); }
  catch (e) { toast('Could not make the object: ' + e.message, 'warn', 6000); return; }
  pushUndo();
  for (const o of picked) { world.removeObject(o); map.objects.splice(map.objects.indexOf(o), 1); }
  const o = { id: newId('o'), model: 'obj:' + slug, x: clamp(made.x, 0, map.width - 0.01), z: clamp(made.z, 0, map.depth - 0.01), rot: 0, scale: 1 };
  const lift = r3(made.y - MD.objectBaseY(map, o, BY_MODEL[o.model], world.grid));
  if (Math.abs(lift) > 0.01) o.yOffset = lift;
  map.objects.push(o); world.addObject(o); delete thumbs[o.model];
  clearSel(false); afterEdit({ objects: [o] }); select([o], 'object'); updateSaveAll();
  toast('Made "' + label + '". Find it in Objects under My objects.', 'ok', 5000);
}
async function breakObject() {
  const src = S.sel[0];
  const pieces = BE.breakApart(world, map, src, newId, (x, z) => MD.objectBaseY(map, { x, z }, null, world.grid));
  if (!pieces.length) return;
  await BE.ensureBlockModels(world, pieces);
  await ensureLookModelsFor(world, pieces);
  pushUndo();
  world.removeObject(src); map.objects.splice(map.objects.indexOf(src), 1);
  // ids were handed out before the pieces were on the map, so number them again one by one
  for (const o of pieces) { o.id = newId('o'); map.objects.push(o); world.addObject(o); }
  clearSel(false); afterEdit({ objects: pieces }); select(pieces, 'object');
}
function bindBlocks() {
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  let slotFor = 0;
  for (const b of document.querySelectorAll('#side [data-gadd]')) b.onclick = () => { slotFor = +b.dataset.gadd; $('g_file').click(); };
  on('g_file', 'change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { await BE.addGround(f, slotFor); S.paintLayer = 'c' + slotFor; updateSaveAll(); renderSide(); world.updateGround(); need(); }
    catch (err) { toast('Could not use that picture: ' + err.message, 'warn', 6000); }
  });
  on('g_size', 'change', async (e) => {
    const g = BL.library.ground[+S.paintLayer[1]]; if (!g) return;
    BL.library.ground[+S.paintLayer[1]] = { ...g, size: clamp(+e.target.value || 2.2, 0.5, 32) };
    await BL.loadGround(); await BE.persist(); updateSaveAll(); need();
  });
  for (const b of document.querySelectorAll('#side [data-bshape]')) b.onclick = () => {
    const [w, h, d] = BLOCK_SIZES[b.dataset.bshape];
    changeBlocks({ shape: b.dataset.bshape, w, h, d, corners: null, cuts: null });
  };
  for (const b of document.querySelectorAll('#side [data-btex]')) b.onclick = () => changeBlocks(faceTexture(b.dataset.btex));
  for (const k of ['w', 'h', 'd']) on('b_' + k, 'change', (e) => changeBlocks({ [k]: clamp(+e.target.value || 1, 0.05, 20) }));
  on('b_color', 'change', (e) => changeBlocks({ color: e.target.value }));
  on('b_addtex', 'click', () => $('b_texfile').click());
  on('b_texfile', 'change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const tex = await BE.addTexture(f); updateSaveAll(); await changeBlocks(faceTexture(tex)); renderSide(); }
    catch (err) { toast('Could not use that picture: ' + err.message, 'warn', 6000); }
  });
  on('b_make', 'click', makeObject);
  on('b_brick', 'click', brickIt);
  on('b_free', 'click', () => {
    const o = S.sel[0];
    if (FT.isOn(o)) { FT.stop(); renderSide(); return; }
    FT.start({
      target: o, world, scene, camera, cvs, need, toScreen,
      setRay: (e) => { setRay(e); return ray; },
      stillOn: () => S.tool === 'select' && S.sel.length === 1 && S.sel[0] === o && map.objects.includes(o),
      apply: (corners) => changeBlocks({ corners }),
    });
    renderSide();
  });
  on('b_cut', 'click', () => cutWith(false));
  on('b_cutkeep', 'click', () => cutWith(true));
  on('b_face', 'change', (e) => { faceSel = e.target.value; renderSide(); });
  on('b_corner', 'change', (e) => { cornerSel = +e.target.value; renderSide(); });
  ['b_cx', 'b_cy', 'b_cz'].forEach((id, axis) => on(id, 'change', (e) => changeBlocks((b) => {
    const corners = b.corners ? b.corners.map((v) => v.slice()) : noCorners();
    corners[cornerSel][axis] = clamp(+e.target.value || 0, -10, 10);
    return { corners };
  })));
  for (const btn of document.querySelectorAll('#side [data-bwarp]')) btn.onclick = () => changeBlocks((b) => ({ corners: warped(b, btn.dataset.bwarp) }));
  on('b_wall', 'change', (e) => {
    wallT = clamp(+e.target.value || 0.1, 0.05, 5);
    changeBlocks((b) => { const h = (b.cuts || []).find((c) => c.hollow); return h ? hollowed(b, h.open, wallT) : {}; });
  });
  for (const btn of document.querySelectorAll('#side [data-hollow]')) btn.onclick = () => {
    const kind = btn.dataset.hollow;
    changeBlocks((b) => (CAN_HOLLOW.includes(b.shape) ? hollowed(b, kind === 'fill' ? null : kind === 'open', wallT) : {}));
  };
  on('b_break', 'click', breakObject);
  on('b_up', 'click', () => liftSel(1));
  on('b_down', 'click', () => liftSel(-1));
  for (const b of document.querySelectorAll('#side [data-bobj]')) b.onclick = () => {
    const id = 'obj:' + b.dataset.bobj;
    S.placeCat = BE.MY_OBJECTS; S.placeSearch = ''; setTool('place'); S.placeModel = id; renderSide();
  };
}
addEventListener('pagehide', () => { stashDraft(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stashDraft(); });
$('openbtn').addEventListener('click', () => $('openfile').click());

// ---------- multi-chunk 3D view (3×3 neighbors & full 640×640 world)
const neighborRoot = new THREE.Group();
scene.add(neighborRoot);
const grassRoot = new THREE.Group();
scene.add(grassRoot);
let grassOn = true;
let grassMatch = true;
let grassHex = (() => { try { return localStorage.getItem('hm-grass-hex') || '#536b32'; } catch { return '#536b32'; } })();
let grassTimer = 0;

function syncGrassUI() {
  if ($('vGrass')) $('vGrass').setAttribute('aria-pressed', String(grassOn));
  if ($('vGrassMatch')) {
    $('vGrassMatch').setAttribute('aria-pressed', String(grassMatch));
    $('vGrassMatch').style.display = grassOn ? '' : 'none';
  }
  if ($('grassColor')) {
    $('grassColor').value = grassHex;
    $('grassColor').style.display = grassOn && !grassMatch ? '' : 'none';
  }
}
syncGrassUI();

if ($('grassColor')) {
  $('grassColor').addEventListener('input', (e) => {
    grassHex = e.target.value;
    grassMatch = false;
    setGrassTintColor(grassHex);
    try { localStorage.setItem('hm-grass-hex', grassHex); } catch {}
    syncGrassUI();
    need();
  });
}
$('vGrassMatch') && $('vGrassMatch').addEventListener('click', () => {
  grassMatch = !grassMatch;
  syncGrassUI();
  rebuildGrass();
  toast(grassMatch ? 'Grass color: matched to ground texture under each tuft' : 'Grass color: custom picker (' + grassHex + ')', 'ok', 2500);
});

function rebuildGrass() {
  for (const c of [...grassRoot.children]) {
    grassRoot.remove(c);
    if (typeof c.dispose === 'function') c.dispose();
  }
  if (!grassOn || !map) { need(); return; }
  const im = buildGrassMesh(map, { density: 1, baseHex: grassHex, matchGround: grassMatch, groundTextures: world.T });
  if (im) grassRoot.add(im);
  need();
}
function scheduleGrassRebuild() {
  if (!grassOn) return;
  clearTimeout(grassTimer);
  grassTimer = setTimeout(rebuildGrass, 180);
}
$('vGrass') && $('vGrass').addEventListener('click', () => {
  grassOn = !grassOn;
  syncGrassUI();
  rebuildGrass();
  const count = grassRoot.children[0]?.userData?.tuftCount || 0;
  toast(grassOn ? '3D grass preview ON (' + count.toLocaleString() + ' tufts — not saved to map file)' : '3D grass preview OFF', 'ok', 2800);
});
const pieceRawCache = new Map();
const neighborLabelEls = [];
let neighborBuildGen = 0;

function clearNeighborLabels() {
  for (const el of neighborLabelEls) el.remove();
  neighborLabelEls.length = 0;
}

function clearNeighbors() {
  neighborBuildGen++;
  for (const c of [...neighborRoot.children]) {
    neighborRoot.remove(c);
    c.traverse((o) => {
      if (o.geometry && !o.userData.sharedGeo) o.geometry.dispose();
    });
  }
  clearNeighborLabels();
  if (world.sea) world.sea.visible = true;
}

async function ensureWorldIndex() {
  if (!_worldIndexCache) {
    _worldIndexCache = await (await fetch('../world/full/index.json')).json();
  }
  return _worldIndexCache;
}

async function fetchRawPiece(pieceId) {
  if (pieceRawCache.has(pieceId)) return pieceRawCache.get(pieceId);
  let text = getDraft(pieceId) && getDraft(pieceId).json;
  if (!text) {
    const res = await fetch('../world/full/pieces/' + pieceId + '.json', { cache: 'no-store' });
    if (!res.ok) return null;
    text = await res.text();
  }
  const data = decodeOfflineMap(text, 'pieces/' + pieceId + '.json');
  await BE.ensureBlockModels(world, data.objects);
  pieceRawCache.set(pieceId, data);
  return data;
}

// Shared Hollowmere v16 biome terrain material: renders paint (dirt/cobble/sand),
// paint2 (rock/scree, SNOW, ash), and per-vertex biome tint (centered at 128 = 1.0x)!
let _biomeMat = null;
function getBiomeTerrainMaterial() {
  if (_biomeMat) return _biomeMat;
  const T = world.T;
  const mat = new THREE.MeshLambertMaterial({ map: T.grass, vertexColors: true });
  mat.customProgramCacheKey = () => 'hm-biome-v16';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.cobbleMap = { value: T.cobble };
    sh.uniforms.dirtMap = { value: T.dirt };
    sh.vertexShader =
      'attribute float sandW;\nattribute vec3 p2;\nattribute vec3 vtint;\n' +
      'varying float vSand;\nvarying vec3 vP2;\nvarying vec3 vTint;\n' +
      sh.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvSand = sandW;\nvP2 = p2;\nvTint = vtint;'
      );
    sh.fragmentShader =
      'uniform sampler2D cobbleMap;\nuniform sampler2D dirtMap;\n' +
      'varying float vSand;\nvarying vec3 vP2;\nvarying vec3 vTint;\n' +
      sh.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
          vec3 gC = texture2D(map, vMapUv).rgb * mix(0.82, 1.12, vColor.r);
          vec3 dC = texture2D(dirtMap, vMapUv * 1.3).rgb;
          vec3 sC = dC * vec3(1.55, 1.38, 1.05) + vec3(0.06, 0.05, 0.02);
          vec3 cC = texture2D(cobbleMap, vMapUv * 1.1).rgb;
          vec3 rC = texture2D(cobbleMap, vMapUv * 0.65).rgb * vec3(0.86, 0.85, 0.82);
          vec3 ashC = dC * vec3(0.46, 0.41, 0.39);
          vec3 snowC = mix(vec3(0.82, 0.88, 0.93), vec3(0.97, 0.98, 1.0), clamp(texture2D(dirtMap, vMapUv * 0.8).r * 1.25, 0.0, 1.0));
          // Base biome tint applies primarily to grass/moors so snow, cobble, and ash stay crisp
          vec3 tintMul = clamp(vTint, vec3(0.55), vec3(1.6));
          gC *= mix(vec3(1.0), tintMul, 0.72);
          vec3 groundC = mix(gC, sC, vSand);
          groundC = mix(groundC, dC, vColor.b);
          groundC = mix(groundC, cC, vColor.g);
          groundC = mix(groundC, rC, vP2.r);
          groundC = mix(groundC, ashC, vP2.b);
          groundC = mix(groundC, snowC, vP2.g);
          diffuseColor.rgb *= groundC;
          `
        )
        .replace('#include <color_fragment>', '');
    BL.groundShader(sh);
  };
  _biomeMat = mat;
  return mat;
}

function applyBiomeToGroundMesh(mesh, pmap, step = 1) {
  const geo = mesh.geometry;
  const W = pmap.width, D = pmap.depth, W1 = W + 1;
  const gxN = Math.ceil(W / step), gzN = Math.ceil(D / step), cols = gxN + 1, rows = gzN + 1;
  const nv = cols * rows;
  const p2Attr = new Float32Array(nv * 3);
  const tintAttr = new Float32Array(nv * 3);
  const p2 = pmap._meta && pmap._meta.paint2;
  const tt = pmap._meta && pmap._meta.tint;
  for (let rz = 0; rz <= gzN; rz++) {
    const z = Math.min(D, rz * step);
    for (let cx = 0; cx <= gxN; cx++) {
      const x = Math.min(W, cx * step);
      const si = (z * W1 + x) * 3;
      const di = (rz * cols + cx) * 3;
      if (p2) {
        p2Attr[di] = p2[si] / 255;
        p2Attr[di + 1] = p2[si + 1] / 255;
        p2Attr[di + 2] = p2[si + 2] / 255;
      }
      if (tt) {
        tintAttr[di] = tt[si] / 128;
        tintAttr[di + 1] = tt[si + 1] / 128;
        tintAttr[di + 2] = tt[si + 2] / 128;
      } else {
        tintAttr[di] = tintAttr[di + 1] = tintAttr[di + 2] = 1;
      }
    }
  }
  geo.setAttribute('p2', new THREE.BufferAttribute(p2Attr, 3));
  geo.setAttribute('vtint', new THREE.BufferAttribute(tintAttr, 3));
  if (!geo.attributes.cust) { // your own ground textures, for the neighbouring areas
    const cust = new Uint8Array(nv * 4);
    if (pmap.custom) for (let rz = 0; rz <= gzN; rz++) for (let cx = 0; cx <= gxN; cx++) {
      const si = (Math.min(D, rz * step) * W1 + Math.min(W, cx * step)) * 4;
      cust.set(pmap.custom.subarray(si, si + 4), (rz * cols + cx) * 4);
    }
    geo.setAttribute('cust', new THREE.BufferAttribute(cust, 4, true));
  }
  mesh.material = getBiomeTerrainMaterial();
}

function buildNeighborChunkGroup(pmap, dx, dz, step, fullMode) {
  const g = new THREE.Group();
  g.position.set(dx, 0, dz);
  const W = pmap.width, D = pmap.depth, W1 = W + 1;

  // 1. Terrain mesh (step=1 seamless in 3×3 mode, step=2 super light in Full map mode)
  const gxN = Math.ceil(W / step), gzN = Math.ceil(D / step), cols = gxN + 1, rows = gzN + 1;
  const nv = cols * rows;
  const pos = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), col = new Float32Array(nv * 3), sand = new Float32Array(nv);
  for (let rz = 0; rz <= gzN; rz++) {
    const z = Math.min(D, rz * step);
    for (let cx = 0; cx <= gxN; cx++) {
      const x = Math.min(W, cx * step);
      const si = z * W1 + x, di = rz * cols + cx;
      pos[di * 3] = x; pos[di * 3 + 1] = pmap.heights[si]; pos[di * 3 + 2] = z;
      uv[di * 2] = x / 2.2; uv[di * 2 + 1] = z / 2.2;
      col[di * 3] = 0.5 + 0.5 * Math.sin(x * 0.3 + Math.cos(z * 0.22) * 2) * Math.cos(z * 0.27);
      col[di * 3 + 1] = pmap.paint[si * 3 + 1] / 255;
      col[di * 3 + 2] = pmap.paint[si * 3] / 255;
      sand[di] = pmap.paint[si * 3 + 2] / 255;
    }
  }
  const idxArr = new (nv > 65535 ? Uint32Array : Uint16Array)(gxN * gzN * 6);
  let k = 0;
  for (let rz = 0; rz < gzN; rz++) for (let cx = 0; cx < gxN; cx++) {
    const a = rz * cols + cx, b = a + cols, c = b + 1, d = a + 1;
    idxArr.set([a, b, d, b, c, d], k); k += 6;
  }
  const geo = new THREE.BufferGeometry();
  geo.setIndex(new THREE.BufferAttribute(idxArr, 1));
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('sandW', new THREE.BufferAttribute(sand, 1));
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, getBiomeTerrainMaterial());
  applyBiomeToGroundMesh(mesh, pmap, step);
  mesh.receiveShadow = !fullMode;
  g.add(mesh);

  // water and lava
  g.add(buildLiquids(pmap));

  // 2. Buildings: REAL modular buildings via world.layoutBuilding in 3×3 mode, fast instanced roofs/walls in Full map mode!
  if (pmap.buildings && pmap.buildings.length) {
    if (!fullMode && typeof world.layoutBuilding === 'function') {
      const bByModel = new Map();
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), yAxis = new THREE.Vector3(0, 1, 0), sv = new THREE.Vector3(), pv = new THREE.Vector3();
      for (const B of pmap.buildings) {
        world.layoutBuilding(B, (batch, name, x, z, o = {}) => {
          if (!world.M[name]) return;
          if (!bByModel.has(name)) bByModel.set(name, []);
          pv.set(x, o.y || 0, z);
          q.setFromAxisAngle(yAxis, o.rot || 0);
          sv.set(o.sx || 1, o.sy || 1, o.sz || 1);
          bByModel.get(name).push(new THREE.Matrix4().compose(pv, q, sv));
        });
      }
      for (const [name, mats] of bByModel) {
        const parts = world.prepModel(name) || [];
        for (const part of parts) {
          const im = new THREE.InstancedMesh(part.geo, part.mat, mats.length);
          im.userData.sharedGeo = true;
          for (let i = 0; i < mats.length; i++) {
            m4.multiplyMatrices(mats[i], part.local);
            im.setMatrixAt(i, m4);
          }
          im.instanceMatrix.needsUpdate = true;
          g.add(im);
        }
      }
    } else {
      const wallMat = new THREE.MeshLambertMaterial({ color: '#c7b89c' });
      const roofMat = new THREE.MeshLambertMaterial({ color: '#7a442d' });
      const unitBox = new THREE.BoxGeometry(1, 1, 1);
      const bCount = pmap.buildings.length;
      const wallsIm = new THREE.InstancedMesh(unitBox, wallMat, bCount);
      const roofsIm = new THREE.InstancedMesh(unitBox, roofMat, bCount);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      pmap.buildings.forEach((B, i) => {
        const fy = MD.floorY(B);
        const h = (B.floors || 1) * 3.1;
        const bw = B.w || 6, bd = B.d || 6, cx = B.a + bw / 2, cz = B.b + bd / 2;
        p.set(cx, fy + h / 2, cz); s.set(bw, h, bd); m4.compose(p, q, s); wallsIm.setMatrixAt(i, m4);
        p.set(cx, fy + h + 0.9, cz); s.set(bw + 0.6, 1.8, bd + 0.6); m4.compose(p, q, s); roofsIm.setMatrixAt(i, m4);
      });
      wallsIm.instanceMatrix.needsUpdate = true; roofsIm.instanceMatrix.needsUpdate = true;
      wallsIm.userData.sharedGeo = false; roofsIm.userData.sharedGeo = true;
      g.add(wallsIm, roofsIm);
    }
  }

  // 3. Instanced scenery objects (real slice/models "look" overrides when decoded, otherwise base catalog)
  const byModel = new Map();
  for (const o of pmap.objects || []) {
    const cat = BY_MODEL[o.model] || {};
    const vk = world.visualKeyFor ? world.visualKeyFor(o) : o.model;
    if (!world.parts[vk]) continue;
    // Skip tiny ground clutter (grass, flowers) in Full map mode so all 25 chunks stay silky smooth!
    if (fullMode && cat.block === 'none' && !isLookKey(vk)) continue;
    if (!byModel.has(vk)) byModel.set(vk, []);
    byModel.get(vk).push(o);
  }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), yAxis = new THREE.Vector3(0, 1, 0), sv = new THREE.Vector3(), pv = new THREE.Vector3();
  for (const [vk, list] of byModel) {
    const parts = world.parts[vk];
    const isLook = isLookKey(vk);
    for (const part of parts) {
      const im = new THREE.InstancedMesh(part.geo, part.mat, list.length);
      im.userData.sharedGeo = true;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        const cat = BY_MODEL[o.model] || {};
        const yOff = isLook ? (o.yOffset ?? 0) : (o.yOffset ?? cat.yOffset ?? 0);
        const y = MD.heightAt(pmap, o.x, o.z) + yOff - 0.04;
        const sc = isLook ? getLookScale(o, vk) : (Array.isArray(o.scale) ? o.scale : [o.scale ?? 1, o.scale ?? 1, o.scale ?? 1]);
        pv.set(o.x, y, o.z); q.setFromEuler(new THREE.Euler(o.tiltX || 0, o.rot || 0, o.tiltZ || 0, 'YXZ')); sv.set(sc[0], sc[1], sc[2]);
        m4.compose(pv, q, sv).multiply(part.local);
        im.setMatrixAt(i, m4);
      }
      im.instanceMatrix.needsUpdate = true;
      g.add(im);
    }
  }

  // 4. Chunk outline frame
  const bPts = [0, 0.25, 0, W, 0.25, 0, W, 0.25, D, 0, 0.25, D, 0, 0.25, 0];
  const bGeo = new THREE.BufferGeometry();
  bGeo.setAttribute('position', new THREE.Float32BufferAttribute(bPts, 3));
  g.add(new THREE.Line(bGeo, new THREE.LineBasicMaterial({ color: '#c89f55', transparent: true, opacity: 0.45, depthWrite: false })));

  return g;
}

function addActiveChunkBorder() {
  const W = map.width, D = map.depth;
  const pts = [0, 0.45, 0, W, 0.45, 0, W, 0.45, D, 0, 0.45, D, 0, 0.45, 0];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  neighborRoot.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: '#ffd978', linewidth: 2, depthTest: false, transparent: true, opacity: 0.95 })));
}

function updateNeighborLabels() {
  if (worldViewMode === 'single' || !_worldIndexCache || testState || !isWorldPiece(map)) {
    for (const el of neighborLabelEls) el.style.display = 'none';
    return;
  }
  const ix = _worldIndexCache, [curOx, curOz] = getPieceOrigin(map), PS = ix.pieceSize;
  const curId = map._meta.piece ? 'p_' + map._meta.piece[0] + '_' + map._meta.piece[1] : '';

  if (!neighborLabelEls.length) {
    // Chunk labels
    for (const p of ix.pieces) {
      if (worldViewMode === 'ring' && (Math.abs(p.cx - (map._meta.piece?.[0] ?? 0)) > 1 || Math.abs(p.cz - (map._meta.piece?.[1] ?? 0)) > 1)) continue;
      const el = document.createElement('button');
      el.className = 'label3d';
      el.style.pointerEvents = 'auto';
      el.style.cursor = 'pointer';
      el.style.background = p.id === curId ? '#f0c060dd' : '#1c140dcc';
      el.style.color = p.id === curId ? '#1c130c' : '#f1e5c8';
      el.style.border = p.id === curId ? '2px solid #fff' : '1px solid #8a6a3c';
      el.style.borderRadius = '4px';
      el.style.padding = '1px 6px';
      el.style.fontSize = '11px';
      el.style.fontFamily = 'monospace';
      el.textContent = p.id + (p.id === curId ? ' (editing)' : '');
      el.dataset.lx = String(p.cx * PS + PS / 2 - curOx);
      el.dataset.lz = String(p.cz * PS + PS / 2 - curOz);
      el.dataset.ly = '12';
      el.title = 'Click to edit ' + p.id + '.json';
      el.onclick = async () => {
        if (p.id === curId) return;
        await loadPieceById(p.id);
        history.replaceState(null, '', '?piece=' + p.id);
      };
      document.body.appendChild(el);
      neighborLabelEls.push(el);
    }
    // Town pins in Full Map mode
    if (worldViewMode === 'full') {
      for (const t of ix.towns || []) {
        const el = document.createElement('button');
        el.className = 'label3d';
        el.style.pointerEvents = 'auto';
        el.style.cursor = 'pointer';
        el.style.background = 'none';
        el.style.border = 'none';
        el.style.color = '#ffd978';
        el.style.fontSize = '12px';
        el.style.padding = '0';
        el.textContent = '★ ' + t.name;
        el.dataset.lx = String(t.x - curOx);
        el.dataset.lz = String(t.z - curOz);
        el.dataset.ly = '18';
        el.onclick = async () => {
          const id = 'p_' + Math.floor(t.x / PS) + '_' + Math.floor(t.z / PS);
          await loadPieceById(id, [t.x, t.z]);
          history.replaceState(null, '', '?piece=' + id + '&x=' + Math.round(t.x) + '&z=' + Math.round(t.z));
        };
        document.body.appendChild(el);
        neighborLabelEls.push(el);
      }
    }
  }

  for (const el of neighborLabelEls) {
    const [sx, sy, ok] = toScreen(Number(el.dataset.lx), Number(el.dataset.ly), Number(el.dataset.lz));
    el.style.display = ok && sx > 60 && sx < window.innerWidth - 300 && sy > 46 && sy < window.innerHeight - 28 ? 'block' : 'none';
    if (ok) { el.style.left = sx + 'px'; el.style.top = sy + 'px'; }
  }
}

async function setWorldViewMode(mode, keepCamera = false) {
  worldViewMode = mode;
  $('vNeighbors') && $('vNeighbors').setAttribute('aria-pressed', String(mode === 'ring'));
  $('vFullMap') && $('vFullMap').setAttribute('aria-pressed', String(mode === 'full'));
  clearNeighbors();
  if (mode === 'single' || !isWorldPiece(map)) {
    if (mode !== 'single') toast('Open a world piece (Chunks button) to view surrounding chunks.', 'warn', 3500);
    worldViewMode = 'single';
    $('vNeighbors') && $('vNeighbors').setAttribute('aria-pressed', 'false');
    $('vFullMap') && $('vFullMap').setAttribute('aria-pressed', 'false');
    need();
    return;
  }

  const gen = ++neighborBuildGen;
  let ix;
  try { ix = await ensureWorldIndex(); }
  catch (err) { toast('Could not load world index: ' + err.message, 'warn', 4500); return; }
  if (gen !== neighborBuildGen) return;

  const [curCx, curCz] = map._meta.piece || [0, 0];
  const [curOx, curOz] = getPieceOrigin(map);
  const PS = ix.pieceSize, [worldW, worldD] = ix.size;

  if (world.sea) world.sea.visible = false; // the neighbouring areas take its place
  addActiveChunkBorder();

  const targets = ix.pieces.filter((p) => {
    if (p.cx === curCx && p.cz === curCz) return false;
    if (mode === 'ring') return Math.abs(p.cx - curCx) <= 1 && Math.abs(p.cz - curCz) <= 1;
    return true;
  });

  if (!keepCamera) {
    if (mode === 'full') {
      cam.target.set(worldW / 2 - curOx, 0, worldD / 2 - curOz);
      cam.dist = 560;
      cam.pitch = 1.08;
      need();
    } else {
      cam.dist = Math.max(cam.dist, 155);
      need();
    }
  }

  toast('Loading ' + targets.length + (mode === 'full' ? ' chunks (full 640×640 world)…' : ' neighboring chunks…'), 'ok', 2500);
  const step = mode === 'full' ? 2 : 1;
  let loadedCount = 0;
  for (const p of targets) {
    if (gen !== neighborBuildGen) return;
    try {
      const pmap = await fetchRawPiece(p.id);
      if (!pmap || gen !== neighborBuildGen) continue;
      if (mode !== 'full') await ensureLookModelsFor(world, pmap.objects);
      if (gen !== neighborBuildGen) return;
      const g = buildNeighborChunkGroup(pmap, p.cx * PS - curOx, p.cz * PS - curOz, step, mode === 'full');
      neighborRoot.add(g);
      loadedCount++;
      need();
      // Yield every 2 chunks so the browser stays smooth and renders live progress
      if (loadedCount % 2 === 0) await new Promise((r) => setTimeout(r, 0));
    } catch (e) { console.warn('Neighbor chunk skipped:', p.id, e); }
  }
  if (gen === neighborBuildGen) {
    toast(mode === 'full' ? 'Full 640×640 world loaded — click any chunk or town label to edit it.' : '3×3 neighbor chunks loaded — click a chunk label to switch.', 'ok', 4000);
    need();
  }
}

$('vNeighbors') && $('vNeighbors').addEventListener('click', () => setWorldViewMode(worldViewMode === 'ring' ? 'single' : 'ring'));
$('vFullMap') && $('vFullMap').addEventListener('click', () => setWorldViewMode(worldViewMode === 'full' ? 'single' : 'full'));

// ---------- toggleable mini world map (click anywhere to jump there!)
let miniMapBuilt = false;
let miniMapOn = true;

function toggleMiniMap(force) {
  miniMapOn = typeof force === 'boolean' ? force : !miniMapOn;
  const el = $('minimap');
  if (el) el.classList.toggle('hide', !miniMapOn);
  const btn = $('vMiniMap');
  if (btn) btn.setAttribute('aria-pressed', String(miniMapOn));
  if (miniMapOn) { initMiniMap(); updateMiniMap(); }
}

async function initMiniMap() {
  if (miniMapBuilt || !$('mm_box')) return;
  try {
    const ix = await ensureWorldIndex();
    const [W, D] = ix.size, PS = ix.pieceSize;
    const cols = Math.ceil(W / PS), rows = Math.ceil(D / PS);
    const grid = $('mm_grid');
    grid.style.gridTemplateColumns = 'repeat(' + cols + ', 1fr)';
    grid.style.gridTemplateRows = 'repeat(' + rows + ', 1fr)';
    let cells = '';
    for (let cz = 0; cz < rows; cz++) for (let cx = 0; cx < cols; cx++) {
      cells += '<div data-mmcell="p_' + cx + '_' + cz + '"></div>';
    }
    grid.innerHTML = cells;
    $('mm_towns').innerHTML = (ix.towns || []).map((t) =>
      '<button class="mm_town" data-mmtown="' + t.x + ',' + t.z + '" data-name="' + esc(t.name) + '" title="' + esc(t.name) + '" style="left:' + (t.x / W * 100) + '%;top:' + (t.z / D * 100) + '%"></button>'
    ).join('');
    for (const tb of $('mm_towns').querySelectorAll('[data-mmtown]')) {
      tb.onclick = async (e) => {
        e.stopPropagation();
        const [tx, tz] = tb.dataset.mmtown.split(',').map(Number);
        await jumpToWorldPoint(tx, tz, tb.dataset.name);
      };
    }
    miniMapBuilt = true;
    updateMiniMap();
  } catch (e) { /* ignore if world index unavailable */ }
}

async function jumpToWorldPoint(gx, gz, label) {
  const ix = await ensureWorldIndex();
  const [W, D] = ix.size, PS = ix.pieceSize;
  const cx = clamp(Math.floor(gx / PS), 0, Math.ceil(W / PS) - 1);
  const cz = clamp(Math.floor(gz / PS), 0, Math.ceil(D / PS) - 1);
  const targetId = 'p_' + cx + '_' + cz;
  const curId = isWorldPiece(map) && map._meta.piece ? 'p_' + map._meta.piece[0] + '_' + map._meta.piece[1] : '';
  if (targetId === curId) {
    const [ox, oz] = getPieceOrigin(map);
    goTo(clamp(gx - ox, 2, map.width - 2), clamp(gz - oz, 2, map.depth - 2), Math.min(cam.dist, 46));
    toast(label ? 'Jumped to ' + label : 'Moved camera to ' + Math.round(gx) + ', ' + Math.round(gz), 'ok', 1800);
  } else {
    await loadPieceById(targetId, [gx, gz]);
    history.replaceState(null, '', '?piece=' + targetId + '&x=' + Math.round(gx) + '&z=' + Math.round(gz));
    if (label) toast('Jumped to ' + label + ' (' + targetId + ')', 'ok', 2400);
  }
}

function updateMiniMap() {
  if (!miniMapOn || !miniMapBuilt || !_worldIndexCache || !map) return;
  const [W, D] = _worldIndexCache.size;
  const [ox, oz] = getPieceOrigin(map);
  const gx = clamp(cam.target.x + ox, 0, W);
  const gz = clamp(cam.target.z + oz, 0, D);
  const dot = $('mm_you');
  if (dot) { dot.style.left = (gx / W * 100) + '%'; dot.style.top = (gz / D * 100) + '%'; }
  const curId = isWorldPiece(map) && map._meta.piece ? 'p_' + map._meta.piece[0] + '_' + map._meta.piece[1] : '';
  for (const el of $('mm_grid').children) {
    el.classList.toggle('cur', el.dataset.mmcell === curId);
  }
  const cEl = $('mm_coord');
  if (cEl && isWorldPiece(map)) cEl.textContent = Math.round(gx) + ', ' + Math.round(gz) + ' · ' + curId;
}

$('vMiniMap') && $('vMiniMap').addEventListener('click', () => toggleMiniMap());
$('mm_close') && $('mm_close').addEventListener('click', () => toggleMiniMap(false));
if ($('mm_box')) {
  $('mm_box').addEventListener('click', async (e) => {
    if (!_worldIndexCache) return;
    const r = $('mm_box').getBoundingClientRect();
    const u = clamp((e.clientX - r.left) / r.width, 0, 0.999);
    const v = clamp((e.clientY - r.top) / r.height, 0, 0.999);
    const [W, D] = _worldIndexCache.size;
    await jumpToWorldPoint(u * W, v * D);
  });
  $('mm_box').addEventListener('pointermove', (e) => {
    if (!_worldIndexCache) return;
    const r = $('mm_box').getBoundingClientRect();
    const u = clamp((e.clientX - r.left) / r.width, 0, 1);
    const v = clamp((e.clientY - r.top) / r.height, 0, 1);
    const [W, D] = _worldIndexCache.size;
    const hitTown = (_worldIndexCache.towns || []).find((t) => Math.hypot(t.x - u * W, t.z - v * D) < 18);
    if ($('mm_coord')) $('mm_coord').textContent = hitTown ? hitTown.name : (Math.round(u * W) + ', ' + Math.round(v * D));
  });
}
window.addEventListener('keydown', (e) => {
  if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'm') toggleMiniMap();
});
async function openChunksDialog() {
  const d = $('dlg');
  d.innerHTML = '<h2>Switch world chunk</h2><p>Loading Hollowmere world map…</p><div class="row" style="justify-content:flex-end"><button class="btn" id="dlgclose">Close</button></div>';
  d.showModal();
  $('dlgclose').onclick = () => d.close();
  try {
    if (!_worldIndexCache) _worldIndexCache = await (await fetch('../world/full/index.json')).json();
  } catch (err) {
    d.innerHTML = '<h2>Switch world chunk</h2><p>Could not load <code>../world/full/index.json</code>: ' + esc(err.message) + '</p><p>You can still click <b>Open…</b> and pick any <code>p_x_z.json</code> file from <code>game\\world\\full\\pieces\\</code>.</p><div class="row" style="justify-content:flex-end"><button class="btn" id="dlgclose">Close</button></div>';
    $('dlgclose').onclick = () => d.close();
    return;
  }
  const ix = _worldIndexCache, [W, D] = ix.size, PS = ix.pieceSize;
  const cols = Math.ceil(W / PS), rows = Math.ceil(D / PS);
  const curId = isWorldPiece(map) && map._meta.piece ? 'p_' + map._meta.piece[0] + '_' + map._meta.piece[1] : '';
  const byKey = new Map(ix.pieces.map((p) => [p.cx + '_' + p.cz, p]));
  let grid = '';
  for (let cz = 0; cz < rows; cz++) for (let cx = 0; cx < cols; cx++) {
    const p = byKey.get(cx + '_' + cz);
    if (!p) { grid += '<div></div>'; continue; }
    const active = p.id === curId;
    grid += '<button data-piece="' + p.id + '" title="' + p.id + '.json · ' + p.buildings + ' buildings, ' + p.objects + ' objects, ' + p.spawns + ' spawns" style="position:relative;border:' + (active ? '2px solid #f0c060' : '1px solid #0008') + ';background:' + (active ? '#f0c06033' : 'transparent') + ';cursor:pointer;padding:3px;display:flex;flex-direction:column;justify-content:space-between;align-items:flex-start;color:#fff;font-size:10px;font-weight:700;text-shadow:0 1px 2px #000">' +
      '<span style="background:' + (active ? '#f0c060;color:#1c130c;text-shadow:none' : '#000a') + ';padding:1px 4px;border-radius:3px;font-family:monospace">' + p.id + '</span>' +
      '<span style="background:#0009;padding:0 3px;border-radius:2px;font-size:9px;opacity:.9">' + p.buildings + 'B·' + p.objects + 'O</span></button>';
  }
  const towns = (ix.towns || []).map((t) => '<button data-town="' + t.x + ',' + t.z + '" title="' + esc(t.name) + ' (' + t.x + ', ' + t.z + ')" style="position:absolute;left:' + (t.x / W * 100) + '%;top:' + (t.z / D * 100) + '%;transform:translate(-50%,-50%);width:10px;height:10px;border-radius:50%;background:#f0c060;border:2px solid #120c07;cursor:pointer;padding:0;z-index:2"></button>').join('');
  const townList = (ix.towns || []).map((t) => '<button class="btn sm" data-town="' + t.x + ',' + t.z + '" style="font-size:12px">' + esc(t.name) + '</button>').join('');
  d.innerHTML = '<h2>Switch world chunk (' + W + '×' + D + ')</h2><p style="margin:0 0 8px;color:var(--dim);font-size:13px">Click any chunk on the map or pick a town below. Save your current chunk first if you made changes.</p>' +
    '<div style="position:relative;width:min(420px,82vw);aspect-ratio:1/1;margin:0 auto 10px;border:2px solid #6b5236;border-radius:6px;overflow:hidden;background:#120c07">' +
      '<img src="../world/full/overview.png" alt="World map" style="width:100%;height:100%;object-fit:cover;display:block">' +
      '<div style="position:absolute;inset:0;display:grid;grid-template-columns:repeat(' + cols + ',1fr);grid-template-rows:repeat(' + rows + ',1fr)">' + grid + '</div>' +
      towns +
    '</div>' +
    '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;max-height:76px;overflow:auto">' + townList + '</div>' +
    '<div class="row" style="justify-content:flex-end;margin:0"><button class="btn" id="dlgclose">Close</button></div>';
  $('dlgclose').onclick = () => d.close();
  for (const btn of d.querySelectorAll('[data-piece]')) {
    btn.onclick = async () => {
      const id = btn.dataset.piece;
      d.close();
      try { await loadPieceById(id); history.replaceState(null, '', '?piece=' + id); }
      catch (err) { toast('Could not load ' + id + ': ' + err.message, 'warn', 5000); }
    };
  }
  for (const btn of d.querySelectorAll('[data-town]')) {
    btn.onclick = async () => {
      const [tx, tz] = btn.dataset.town.split(',').map(Number);
      const id = 'p_' + Math.floor(tx / PS) + '_' + Math.floor(tz / PS);
      d.close();
      try { await loadPieceById(id, [tx, tz]); history.replaceState(null, '', '?piece=' + id + '&x=' + Math.round(tx) + '&z=' + Math.round(tz)); }
      catch (err) { toast('Could not jump to town: ' + err.message, 'warn', 5000); }
    };
  }
}
$('chunksbtn') && $('chunksbtn').addEventListener('click', openChunksDialog);

// ---------- Mesh Reader (import .glb/.gltf/.obj/.stl/.json or browse packs/*.bin into usable Objects)
let mrR = null, mrScene = null, mrCam = null, mrHolder = null, mrRaf = 0;
let mrState = {
  tab: 'import', fileName: '', ext: '', buffer: null, extraFiles: [],
  mtlText: null, texBuf: null, texMime: 'image/png', texName: '',
  rawRoot: null, normRoot: null, format: '', stats: null,
  groundY: true, centerXZ: true, zUp: false, useBaseColor: false, baseColor: '#c8bfb0',
  model: '', label: '', cat: CUSTOM_CATEGORY, scale: 1, block: 'box',
  walkAround: false, onWater: false, surface: false, vary: false, snap: 0, look: '',
  wireframe: false, yaw: 0.6, pitch: 0.45, dist: 3.5, packFilter: '', saved: [],
};

function mrDisposeLoop() {
  if (mrRaf) { cancelAnimationFrame(mrRaf); mrRaf = 0; }
}
function mrEnsureRenderer(host) {
  if (!mrR) {
    mrR = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    mrR.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    mrR.toneMapping = THREE.ACESFilmicToneMapping;
    mrR.toneMappingExposure = 1.05;
    mrScene = new THREE.Scene();
    mrScene.add(new THREE.HemisphereLight('#fff0dc', '#4a3d30', 1.9));
    const sun = new THREE.DirectionalLight('#ffd9b0', 2.2);
    sun.position.set(-4, 7, 5);
    mrScene.add(sun);
    const grid = new THREE.GridHelper(6, 6, '#8a6a3c', '#4a3826');
    mrScene.add(grid);
    mrHolder = new THREE.Group();
    mrScene.add(mrHolder);
    mrCam = new THREE.PerspectiveCamera(38, 4 / 3, 0.05, 500);
  }
  if (host && mrR.domElement.parentNode !== host) {
    host.prepend(mrR.domElement);
  }
  if (host) {
    const w = Math.max(200, host.clientWidth || 320);
    const h = Math.max(150, host.clientHeight || 240);
    mrR.setSize(w, h, false);
    mrCam.aspect = w / h;
    mrCam.updateProjectionMatrix();
  }
}
function mrRenderPreview() {
  if (!mrR || !mrCam) return;
  const cx = mrState.targetY || 0.8;
  const cy = Math.cos(mrState.pitch);
  mrCam.position.set(
    Math.sin(mrState.yaw) * cy * mrState.dist,
    cx + Math.sin(mrState.pitch) * mrState.dist,
    Math.cos(mrState.yaw) * cy * mrState.dist
  );
  mrCam.lookAt(0, cx, 0);
  mrR.render(mrScene, mrCam);
}
function mrRebuildNormalized() {
  if (!mrState.rawRoot) return;
  const norm = normalizeMeshRoot(mrState.rawRoot, {
    groundY: mrState.groundY,
    centerXZ: mrState.centerXZ,
    rotX: mrState.zUp ? -Math.PI / 2 : 0,
    baseColor: mrState.useBaseColor ? mrState.baseColor : null,
  });
  norm.traverse((o) => {
    if (o.isMesh && o.material) {
      o.material = o.material.clone();
      o.material.wireframe = !!mrState.wireframe;
    }
  });
  mrState.normRoot = norm;
  mrState.stats = inspectMeshRoot(norm);
  if (mrHolder) {
    while (mrHolder.children.length) mrHolder.remove(mrHolder.children[0]);
    const pv = norm.clone(true);
    const sc = mrState.scale || 1;
    pv.scale.set(sc, sc, sc);
    mrHolder.add(pv);
    pv.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(pv);
    const sz = new THREE.Vector3();
    const ctr = new THREE.Vector3();
    if (isFinite(box.min.x)) {
      box.getSize(sz);
      box.getCenter(ctr);
      mrState.targetY = Math.max(0.25, ctr.y);
      mrState.fitDist = clamp(Math.max(sz.x, sz.y, sz.z, 0.6) * 2.1, 1.4, 80);
    }
  }
  mrRenderPreview();
}
function mrCurrentEntry() {
  return {
    model: slugifyModelId(mrState.model || mrState.fileName || 'custom_mesh'),
    label: (mrState.label || prettyLabelFromName(mrState.fileName) || 'Custom mesh').trim(),
    cat: mrState.cat || CUSTOM_CATEGORY,
    scale: r3(Math.max(0.01, Number(mrState.scale) || 1)),
    block: mrState.block || 'box',
    walkAround: !!mrState.walkAround,
    onWater: !!mrState.onWater,
    surface: !!mrState.surface,
    vary: !!mrState.vary,
    snap: Number(mrState.snap) || 0,
    look: (mrState.look || '').trim() || undefined,
    ext: mrState.ext || '.glb',
    custom: true,
  };
}
function mrDownloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
async function mrCopyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg, 'ok', 2800); }
  catch { prompt('Copy this snippet:', text); }
}
async function mrLoadFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const main = files.find((f) => SUPPORTED_EXTS.includes(getFileExt(f.name)));
  if (!main) {
    toast('Pick a mesh file: ' + SUPPORTED_EXTS.join(', '), 'warn', 4000);
    return;
  }
  const extraFiles = files.filter((f) => f !== main);
  try {
    const buffer = await main.arrayBuffer();
    const ext = getFileExt(main.name);
    const mtlFile = extraFiles.find((f) => getFileExt(f.name) === '.mtl');
    const mtlText = mtlFile ? await mtlFile.text() : null;
    const res = await readMeshBuffer({
      buffer, fileName: main.name, ext, extraFiles,
      defaultColor: mrState.baseColor, mtlText,
    });
    mrState.fileName = main.name;
    mrState.ext = ext;
    mrState.buffer = buffer;
    mrState.extraFiles = extraFiles;
    mrState.mtlText = mtlText;
    mrState.texBuf = null;
    mrState.texName = '';
    mrState.rawRoot = res.root;
    mrState.format = res.format;
    const meta = res.meta;
    mrState.model = (meta && meta.model) || slugifyModelId(main.name);
    mrState.label = (meta && meta.label) || prettyLabelFromName(main.name);
    mrState.cat = (meta && meta.cat) || CUSTOM_CATEGORY;
    mrState.scale = (meta && typeof meta.scale === 'number') ? meta.scale : 1;
    mrState.block = (meta && meta.block) || 'box';
    mrState.walkAround = !!(meta && meta.walkAround);
    mrState.onWater = !!(meta && meta.onWater);
    mrState.surface = !!(meta && meta.surface);
    mrState.vary = !!(meta && meta.vary);
    mrState.snap = (meta && meta.snap) || 0;
    mrState.look = (meta && meta.look) || '';
    mrState.zUp = false;
    mrState.useBaseColor = (ext === '.stl');
    mrState.stats = inspectMeshRoot(res.root);
    // Auto-pick a sensible initial scale for tiny or huge meshes (like mm STLs)
    if (!meta && mrState.stats.sizeY > 0) {
      if (mrState.stats.sizeY > 30) mrState.scale = r3(3 / mrState.stats.sizeY);
      else if (mrState.stats.sizeY < 0.08) mrState.scale = r3(1 / mrState.stats.sizeY);
    }
    mrState.tab = 'import';
    renderMeshReaderDialog();
    mrRebuildNormalized();
    if (mrState.fitDist) { mrState.dist = mrState.fitDist; mrRenderPreview(); }
    toast('Loaded ' + main.name + ' (' + res.format + ')', 'ok', 2500);
  } catch (err) {
    toast('Could not read mesh: ' + err.message, 'warn', 6000);
  }
}
async function mrLoadTexture(file) {
  if (!file || !mrState.buffer) return;
  try {
    const texBuf = await file.arrayBuffer();
    const res = await readMeshBuffer({
      buffer: mrState.buffer, fileName: mrState.fileName, ext: mrState.ext,
      extraFiles: mrState.extraFiles, defaultColor: mrState.baseColor,
      defaultTextureBuf: texBuf, defaultTextureMime: file.type || 'image/png',
      mtlText: mrState.mtlText,
    });
    mrState.texBuf = texBuf;
    mrState.texMime = file.type || 'image/png';
    mrState.texName = file.name;
    mrState.useBaseColor = false;
    mrState.rawRoot = res.root;
    mrState.stats = inspectMeshRoot(res.root);
    mrRebuildNormalized();
    toast('Applied texture ' + file.name, 'ok', 2200);
  } catch (err) {
    toast('Could not apply texture: ' + err.message, 'warn', 4500);
  }
}
async function mrCommitToCatalog() {
  if (!mrState.rawRoot) { toast('Load a mesh file first.', 'warn'); return; }
  const entry = mrCurrentEntry();
  const normClean = normalizeMeshRoot(mrState.rawRoot, {
    groundY: mrState.groundY,
    centerXZ: mrState.centerXZ,
    rotX: mrState.zUp ? -Math.PI / 2 : 0,
    baseColor: mrState.useBaseColor ? mrState.baseColor : null,
  });
  registerCustomMesh(world, entry, normClean);
  delete thumbs[entry.model];
  let savedOk = false;
  if (mrState.buffer) {
    try {
      await saveStoredMesh({
        model: entry.model,
        entry,
        fileName: mrState.fileName,
        ext: mrState.ext,
        buffer: mrState.buffer,
        extraFiles: mrState.extraFiles || [],
        mtlText: mrState.mtlText || null,
        texBuf: mrState.texBuf || null,
        texMime: mrState.texMime || 'image/png',
        texName: mrState.texName || '',
        groundY: mrState.groundY,
        centerXZ: mrState.centerXZ,
        zUp: mrState.zUp,
        useBaseColor: mrState.useBaseColor,
        baseColor: mrState.baseColor,
        savedAt: Date.now(),
      });
      savedOk = true;
    } catch (e) { console.warn('Could not persist mesh to IndexedDB:', e); }
  }
  await BE.syncModels(world); updateSaveAll();
  S.placeCat = entry.cat;
  S.placeModel = entry.model;
  S.placeSearch = '';
  setTool('place');
  mrDisposeLoop();
  $('dlg').close();
  toast('Added "' + entry.label + '" to Objects' + (savedOk ? ' (saved in browser)' : ''), 'ok', 4000);
}
async function restoreCustomMeshes() {
  const list = await loadAllStoredMeshes();
  let count = 0;
  for (const rec of list) {
    try {
      const res = await readMeshBuffer({
        buffer: rec.buffer, fileName: rec.fileName, ext: rec.ext,
        extraFiles: rec.extraFiles || [],
        defaultColor: rec.baseColor || '#c8bfb0',
        defaultTextureBuf: rec.texBuf || null,
        defaultTextureMime: rec.texMime || 'image/png',
        mtlText: rec.mtlText || null,
      });
      const norm = normalizeMeshRoot(res.root, {
        groundY: rec.groundY !== false,
        centerXZ: rec.centerXZ !== false,
        rotX: rec.zUp ? -Math.PI / 2 : 0,
        baseColor: rec.useBaseColor ? (rec.baseColor || null) : null,
      });
      registerCustomMesh(world, rec.entry, norm);
      count++;
    } catch (err) {
      console.warn('Could not restore custom mesh', rec && rec.model, err);
    }
  }
  return count;
}
function renderMeshReaderDialog() {
  const d = $('dlg');
  d.className = 'mr-dlg';
  const tabs = [['import', 'Import file'], ['packs', 'Game packs'], ['saved', 'Saved meshes (' + mrState.saved.length + ')']];
  let body = '';
  if (mrState.tab === 'import') {
    const st = mrState.stats;
    const catOpts = [...new Set([CUSTOM_CATEGORY, ...CATEGORIES])];
    const targetH = st && st.sizeY > 0 ? r3(st.sizeY * (mrState.scale || 1)) : 0;
    const entryPreview = mrState.rawRoot ? buildCatalogSnippet(mrCurrentEntry()) : '';
    body = '<div class="mr-grid">' +
      '<div>' +
        '<div class="mr-drop" id="mr_drop">' + (mrState.fileName ? '<b>' + esc(mrState.fileName) + '</b><br><small>Drop another file to replace (supports .glb, .gltf, .obj+.mtl, .stl, .json)</small>' : '<b>Drop a mesh file here</b> or click to browse<br><small>.glb / .gltf (Meshopt OK) · .obj (+ .mtl &amp; textures) · .stl · .json</small>') + '</div>' +
        '<input type="file" id="mr_file" accept=".glb,.gltf,.obj,.stl,.json,.mtl,.bin,.png,.jpg,.jpeg,.webp" multiple hidden>' +
        '<input type="file" id="mr_tex" accept=".png,.jpg,.jpeg,.webp" hidden>' +
        '<div class="mr-prev" id="mr_prev"><div class="mr-prev-bar"><button class="btn sm" id="mr_wire" aria-pressed="' + (!!mrState.wireframe) + '">Wireframe</button><button class="btn sm" id="mr_texbtn">Texture…</button><button class="btn sm" id="mr_fit">Reset view</button></div></div>' +
        '<div class="mr-stats">' + (st
          ? '<span>Format: <b>' + esc(mrState.format) + '</b></span><span>Meshes: <b>' + st.meshes + '</b></span>' +
            '<span>Triangles: <b>' + st.triangles.toLocaleString() + '</b></span><span>Vertices: <b>' + st.vertices.toLocaleString() + '</b></span>' +
            '<span>Size (m): <b>' + r3(st.sizeX * mrState.scale) + ' × ' + r3(st.sizeY * mrState.scale) + ' × ' + r3(st.sizeZ * mrState.scale) + '</b></span>' +
            '<span>Info: <b>' + (st.hasTextures ? 'Textured' : 'No tex') + (st.hasUV ? ' · UV' : '') + '</b></span>'
          : '<span style="grid-column:1/-1">Load any mesh file to preview its geometry, dimensions, and materials here.</span>') + '</div>' +
        (entryPreview ? '<textarea class="mr-code" id="mr_snip" readonly title="Ready to paste into catalog.js">' + esc(entryPreview) + '</textarea>' : '') +
      '</div>' +
      '<div>' +
        '<div class="mr-checks">' +
          '<label><input type="checkbox" id="mr_ground"' + (mrState.groundY ? ' checked' : '') + '> Ground bottom (Y=0)</label>' +
          '<label><input type="checkbox" id="mr_center"' + (mrState.centerXZ ? ' checked' : '') + '> Center X/Z</label>' +
          '<label><input type="checkbox" id="mr_zup"' + (mrState.zUp ? ' checked' : '') + '> Z-up → Y-up</label>' +
        '</div>' +
        field('mr_color', 'Tint color', '<div class="angrow"><input type="checkbox" id="mr_usecol"' + (mrState.useBaseColor ? ' checked' : '') + ' title="Override untextured mesh colors"><input type="color" id="mr_color" value="' + esc(mrState.baseColor) + '" style="flex:1"' + (st && st.hasTextures ? ' disabled title="Mesh uses a texture"' : '') + '></div>') +
        field('mr_model', 'Model ID', txt('mr_model', mrState.model, 'my_prop')) +
        field('mr_label', 'Label', txt('mr_label', mrState.label, 'My prop')) +
        field('mr_cat', 'Category', sel('mr_cat', mrState.cat, catOpts)) +
        field('mr_scale', 'Scale', num('mr_scale', mrState.scale, 0.05, 0.001, 500)) +
        (st && st.sizeY > 0 ? field('mr_height', 'Height (m)', num('mr_height', targetH, 0.1, 0.05, 200)) : '') +
        field('mr_block', 'Blocks', sel('mr_block', mrState.block, [['box', 'Its footprint'], ['tile', 'One tile'], ['none', 'Nothing']])) +
        field('mr_snap', 'Snap', sel('mr_snap', mrState.snap, [[0, 'Free'], [0.25, 'Quarter metre'], [0.5, 'Half metre'], [1, 'Whole tiles']])) +
        field('mr_look', 'Look alias', txt('mr_look', mrState.look, 'Optional (e.g. palisade)')) +
        '<div class="mr-checks">' +
          '<label><input type="checkbox" id="mr_walk"' + (mrState.walkAround ? ' checked' : '') + '> Walk around</label>' +
          '<label><input type="checkbox" id="mr_water"' + (mrState.onWater ? ' checked' : '') + '> On water</label>' +
          '<label><input type="checkbox" id="mr_surf"' + (mrState.surface ? ' checked' : '') + '> Walkable top</label>' +
          '<label><input type="checkbox" id="mr_vary"' + (mrState.vary ? ' checked' : '') + '> Random vary</label>' +
        '</div>' +
        '<div class="row" style="margin-top:10px">' +
          '<button class="btn gold" id="mr_add"' + (mrState.rawRoot ? '' : ' disabled') + '>Add to Objects</button>' +
          '<button class="btn" id="mr_copy"' + (mrState.rawRoot ? '' : ' disabled') + '>Copy catalog entry</button>' +
          '<button class="btn" id="mr_exp"' + (mrState.rawRoot ? '' : ' disabled') + '>Export .json</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  } else if (mrState.tab === 'packs') {
    const all = listPackedSliceModels();
    const q = mrState.packFilter.trim().toLowerCase();
    const filtered = all.filter((m) => !q || (m.name + ' ' + m.folder).toLowerCase().includes(q));
    body = all.length
      ? '<div class="row" style="margin:0 0 8px;align-items:center"><button class="btn gold" id="mr_loadall">Load all</button>' + (packSetCount() ? '<button class="btn sm" id="mr_unloadall">Remove all (' + packSetCount() + ')</button>' : '') + '<small id="mr_loadmsg">' + (packSetCount() ? packSetCount() + ' loaded into Objects' : 'Adds every model to Objects, set up the way your map uses it') + '</small></div>' +
        '<p class="hint" style="margin:0 0 6px">Browse <b>' + all.length + '</b> packed <code>slice/models/*.glb</code> meshes already in your game folder. Click <b>Load</b> to preview and add one to the Objects palette.</p>' +
        '<input type="search" id="mr_pfilter" placeholder="Search packed models (e.g. palisade, burned_wall, waystone)…" value="' + esc(mrState.packFilter) + '" style="width:100%;background:#1c140d;border:1px solid #5a4430;border-radius:5px;padding:5px 8px">' +
        '<div class="mr-packlist">' + filtered.slice(0, 200).map((m) => '<div class="mr-packrow"><span><b>' + esc(m.name) + '</b> <small>' + esc(m.folder) + ' · ' + Math.max(1, Math.round(m.size / 1024)) + ' KB</small></span><button class="btn sm" data-mrpack="' + esc(m.rel) + '" data-mrname="' + esc(m.name) + '">Load</button></div>').join('') + (filtered.length > 200 ? '<p class="hint" style="padding:6px 8px">Showing first 200 of ' + filtered.length + '. Type to narrow down.</p>' : '') + '</div>'
      : '<p class="hint">No <code>packs/index.json</code> detected. Run this editor inside your Hollowmere game folder (<code>http://localhost:8746/editor/</code>) to browse packed models, or use the <b>Import file</b> tab to load local mesh files.</p>';
  } else {
    body = mrState.saved.length
      ? '<div class="mr-packlist">' + mrState.saved.map((r) => '<div class="mr-packrow"><span><b>' + esc(r.entry.label) + '</b> <small>' + esc(r.entry.model) + ' · ' + esc(r.ext || '') + ' · ' + Math.max(1, Math.round((r.buffer?.byteLength || 0) / 1024)) + ' KB</small></span><span style="display:flex;gap:4px"><button class="btn sm gold" data-mrplace="' + esc(r.model) + '">Place</button><button class="btn sm" data-mrcopy="' + esc(r.model) + '">Catalog</button><button class="btn sm red" data-mrdel="' + esc(r.model) + '">Delete</button></span></div>').join('') + '</div>'
      : '<p class="hint">No custom meshes saved yet. Import a file from the <b>Import file</b> tab and click <b>Add to Objects</b>.</p>';
  }

  d.innerHTML = '<h2>Mesh reader</h2>' +
    '<div class="mr-tabs">' + tabs.map(([id, label]) => '<button class="btn sm" data-mrtab="' + id + '" aria-pressed="' + (mrState.tab === id) + '">' + esc(label) + '</button>').join('') + '<span class="sp"></span><button class="btn sm" id="mr_close">Close</button></div>' +
    body;

  if (!d.open) d.showModal();
  const close = () => { mrDisposeLoop(); d.className = ''; d.close(); };
  $('mr_close').onclick = close;
  d.oncancel = () => { mrDisposeLoop(); d.className = ''; };

  for (const b of d.querySelectorAll('[data-mrtab]')) {
    b.onclick = async () => {
      mrState.tab = b.dataset.mrtab;
      if (mrState.tab === 'saved') mrState.saved = await loadAllStoredMeshes();
      renderMeshReaderDialog();
    };
  }

  if (mrState.tab === 'import') {
    const prevHost = $('mr_prev');
    mrEnsureRenderer(prevHost);
    mrRebuildNormalized();
    const cv = mrR.domElement;
    let dragging = false, lx = 0, ly = 0;
    cv.onpointerdown = (e) => { dragging = true; lx = e.clientX; ly = e.clientY; cv.setPointerCapture?.(e.pointerId); };
    cv.onpointermove = (e) => {
      if (!dragging) return;
      mrState.yaw -= (e.clientX - lx) * 0.012;
      mrState.pitch = clamp(mrState.pitch + (e.clientY - ly) * 0.01, -0.4, 1.45);
      lx = e.clientX; ly = e.clientY;
      mrRenderPreview();
    };
    cv.onpointerup = () => { dragging = false; };
    cv.onwheel = (e) => { e.preventDefault(); mrState.dist = clamp(mrState.dist * (1 + Math.sign(e.deltaY) * 0.12), 0.5, 120); mrRenderPreview(); };

    const drop = $('mr_drop'), fi = $('mr_file'), ti = $('mr_tex');
    drop.onclick = () => fi.click();
    fi.onchange = (e) => { mrLoadFiles(e.target.files); e.target.value = ''; };
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); mrLoadFiles(e.dataTransfer.files); };

    $('mr_texbtn').onclick = () => ti.click();
    ti.onchange = (e) => { if (e.target.files[0]) mrLoadTexture(e.target.files[0]); e.target.value = ''; };
    $('mr_wire').onclick = () => { mrState.wireframe = !mrState.wireframe; $('mr_wire').setAttribute('aria-pressed', String(mrState.wireframe)); mrRebuildNormalized(); };
    $('mr_fit').onclick = () => { mrState.yaw = 0.6; mrState.pitch = 0.45; mrState.dist = mrState.fitDist || 3.5; mrRenderPreview(); };

    const updateSnip = () => { const sn = $('mr_snip'); if (sn && mrState.rawRoot) sn.value = buildCatalogSnippet(mrCurrentEntry()); };
    const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
    on('mr_ground', 'change', (e) => { mrState.groundY = e.target.checked; mrRebuildNormalized(); });
    on('mr_center', 'change', (e) => { mrState.centerXZ = e.target.checked; mrRebuildNormalized(); });
    on('mr_zup', 'change', (e) => { mrState.zUp = e.target.checked; mrRebuildNormalized(); });
    on('mr_usecol', 'change', (e) => { mrState.useBaseColor = e.target.checked; mrRebuildNormalized(); });
    on('mr_color', 'input', (e) => { mrState.baseColor = e.target.value; mrState.useBaseColor = true; const cb = $('mr_usecol'); if (cb) cb.checked = true; mrRebuildNormalized(); });
    on('mr_model', 'input', (e) => { mrState.model = e.target.value; updateSnip(); });
    on('mr_label', 'input', (e) => { mrState.label = e.target.value; updateSnip(); });
    on('mr_cat', 'change', (e) => { mrState.cat = e.target.value; updateSnip(); });
    on('mr_scale', 'input', (e) => {
      const s = clamp(parseFloat(e.target.value) || 1, 0.001, 500);
      mrState.scale = s;
      const hEl = $('mr_height');
      if (hEl && mrState.stats && mrState.stats.sizeY > 0) hEl.value = r3(mrState.stats.sizeY * s);
      mrRebuildNormalized(); updateSnip();
    });
    on('mr_height', 'input', (e) => {
      if (!mrState.stats || !mrState.stats.sizeY) return;
      const h = clamp(parseFloat(e.target.value) || 1, 0.05, 200);
      mrState.scale = r3(h / mrState.stats.sizeY);
      const sEl = $('mr_scale');
      if (sEl) sEl.value = mrState.scale;
      mrRebuildNormalized(); updateSnip();
    });
    on('mr_block', 'change', (e) => { mrState.block = e.target.value; updateSnip(); });
    on('mr_snap', 'change', (e) => { mrState.snap = +e.target.value; updateSnip(); });
    on('mr_look', 'input', (e) => { mrState.look = e.target.value; updateSnip(); });
    on('mr_walk', 'change', (e) => { mrState.walkAround = e.target.checked; updateSnip(); });
    on('mr_water', 'change', (e) => { mrState.onWater = e.target.checked; updateSnip(); });
    on('mr_surf', 'change', (e) => { mrState.surface = e.target.checked; updateSnip(); });
    on('mr_vary', 'change', (e) => { mrState.vary = e.target.checked; updateSnip(); });
    on('mr_add', 'click', mrCommitToCatalog);
    on('mr_copy', 'click', () => mrCopyText(buildCatalogSnippet(mrCurrentEntry()), 'Copied catalog.js entry'));
    on('mr_exp', 'click', () => {
      if (!mrState.normRoot) return;
      const entry = mrCurrentEntry();
      mrDownloadJson(entry.model + '.hm-mesh.json', exportMeshToJSON(entry, mrState.normRoot));
      toast('Exported ' + entry.model + '.hm-mesh.json', 'ok', 2800);
    });
  } else if (mrState.tab === 'packs') {
    const la = $('mr_loadall');
    if (la) la.onclick = async () => {
      la.disabled = true;
      const say = (t) => { const el = $('mr_loadmsg'); if (el) el.textContent = t; };
      try {
        say('Reading your map…');
        const r = await loadAllPackMeshes(world, say);
        for (const id of r.ids) delete thumbs[id];
        renderMeshReaderDialog(); renderSide();
        toast('Loaded ' + r.ids.length + ' models. ' + r.unused + ' of them are under "Not on your map yet"' + (r.failed ? ', ' + r.failed + ' failed' : '') + '.', 'ok', 8000);
      } catch (err) {
        la.disabled = false; say('');
        toast('Could not load all: ' + err.message, 'warn', 7000);
      }
    };
    const ua = $('mr_unloadall');
    if (ua) ua.onclick = () => {
      for (const id of removeAllPackMeshes()) delete thumbs[id];
      if (S.placeModel && !BY_MODEL[S.placeModel]) { S.placeModel = null; hideGhost(); }
      renderMeshReaderDialog(); renderSide();
      toast('Removed the loaded pack models from Objects', 'ok', 3000);
    };
    const pf = $('mr_pfilter');
    if (pf) pf.addEventListener('input', (e) => {
      mrState.packFilter = e.target.value;
      const pos = e.target.selectionStart;
      renderMeshReaderDialog();
      const s = $('mr_pfilter');
      if (s) { s.focus(); s.setSelectionRange(pos, pos); }
    });
    for (const b of d.querySelectorAll('[data-mrpack]')) {
      b.onclick = async () => {
        try {
          const rel = b.dataset.mrpack, nm = b.dataset.mrname;
          const buf = await loadPackedModelBuffer(rel);
          const ext = getFileExt(rel) || '.glb';
          const file = new File([buf], nm + ext, { type: 'model/gltf-binary' });
          await mrLoadFiles([file]);
          mrState.look = nm;
          renderMeshReaderDialog();
          mrRebuildNormalized();
        } catch (err) {
          toast('Could not load packed model: ' + err.message, 'warn', 5000);
        }
      };
    }
  } else if (mrState.tab === 'saved') {
    for (const b of d.querySelectorAll('[data-mrplace]')) {
      b.onclick = () => {
        const id = b.dataset.mrplace;
        const entry = BY_MODEL[id];
        if (entry) { S.placeCat = entry.cat; S.placeModel = id; S.placeSearch = ''; setTool('place'); }
        close();
      };
    }
    for (const b of d.querySelectorAll('[data-mrcopy]')) {
      b.onclick = () => {
        const entry = BY_MODEL[b.dataset.mrcopy];
        if (entry) mrCopyText(buildCatalogSnippet(entry), 'Copied catalog.js entry');
      };
    }
    for (const b of d.querySelectorAll('[data-mrdel]')) {
      b.onclick = async () => {
        const id = b.dataset.mrdel;
        await deleteStoredMesh(id);
        unregisterCustomMesh(id);
        BE.forgetModel(id); updateSaveAll();
        delete thumbs[id];
        mrState.saved = await loadAllStoredMeshes();
        renderMeshReaderDialog();
        renderSide();
        toast('Removed saved mesh "' + id + '"');
      };
    }
  }
}
async function openMeshReaderDialog() {
  mrState.saved = await loadAllStoredMeshes();
  renderMeshReaderDialog();
}
$('meshbtn') && $('meshbtn').addEventListener('click', openMeshReaderDialog);

$('openfile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const m = decodeOfflineMap(await f.text(), f.name);
    const id = pieceIdOf(m);
    await BE.ensureBlockModels(world, m.objects);
    await stashDraft();
    if (id && getDraft(id) && !confirm('You have unsaved changes to ' + id + '. Replace them with this file?')) return;
    hasLocalChanges = false; loadMap(m); undoStack.length = 0; redoStack.length = 0;
    hasLocalChanges = true; changed(); await stashDraft(); toast('Opened ' + f.name, 'ok');
  }
  catch (err) { toast('Could not open that file: ' + err.message, 'warn', 6000); }
});
$('newmap').addEventListener('click', () => {
  const d = $('dlg');
  d.innerHTML = '<h2>New map</h2><p>Start a blank grassy map, or go back to the Hollowmere town. Your current map stays in Undo, but save it to a file first if you want to keep it.</p>' +
    '<div class="field"><label for="nm_size">Size</label><select id="nm_size"><option value="48">48 x 48 m (a village)</option><option value="72" selected>72 x 72 m (the town demo size)</option><option value="96">96 x 96 m</option><option value="128">128 x 128 m (a region)</option><option value="192">192 x 192 m</option><option value="256">256 x 256 m (big; slower)</option></select></div>' +
    '<div class="field"><label for="nm_name">Name</label><input type="text" id="nm_name" value="New map"></div>' +
    '<div class="row" style="justify-content:flex-end"><button class="btn" id="nm_town">Load Hollowmere town</button><button class="btn gold" id="nm_go">Make blank map</button><button class="btn" id="nm_x">Cancel</button></div>';
  d.showModal();
  $('nm_x').onclick = () => d.close();
  $('nm_go').onclick = () => { const s = +$('nm_size').value; const m = MD.newMap({ width: s, depth: s, name: $('nm_name').value || 'New map' }); for (let i = 0; i < m.tiles.length; i++) { const x = i % s, z = Math.floor(i / s); if (x === 0 || z === 0 || x === s - 1 || z === s - 1) m.tiles[i] = 1; } d.close(); stashDraft(); hasLocalChanges = false; loadMap(m); undoStack.length = 0; redoStack.length = 0; changed(); toast('Blank map made. The outer ring of tiles is blocked so nobody walks off the edge.', 'ok', 4500); };
  $('nm_town').onclick = async () => { d.close(); try { const m = decodeOfflineMap(await (await fetch('./maps/hollowmere-town.map.json')).json(), 'hollowmere-town.map.json'); await stashDraft(); hasLocalChanges = false; loadMap(m); undoStack.length = 0; redoStack.length = 0; changed(); toast('Hollowmere town (72x72 demo) loaded', 'ok'); } catch (err) { toast('Could not load the town: ' + err.message, 'warn'); } };
});
$('mapname').addEventListener('change', (e) => { pushUndo(); map.name = e.target.value || 'Untitled'; renderSide(); });
$('undo').addEventListener('click', undo); $('redo').addEventListener('click', redo);
$('helpbtn').addEventListener('click', () => {
  const d = $('dlg');
  d.innerHTML = '<h2>How to use the map editor</h2><div class="keys">' +
    [['1 to 9', 'Tools: Select, Ground, Height, Water, Houses, Objects, People, Areas, Walkable'], ['Right-drag', 'Turn the camera (or Ctrl-drag)'], ['Middle-drag', 'Move the camera (or Space-drag, or W A S D / arrows)'], ['Wheel', 'Zoom'], ['Q / E', 'Turn the camera'],
      ['Click, drag', 'Select and move (Select tool). Shift-click adds; drag on empty ground box-selects objects'], ['R', 'Turn what is selected (Shift+R the other way)'], ['X / Z', 'Tilt forward/back or side-to-side by 15° (Shift reverses)'], ['U', 'Reset tilt back to 0°'], ['Mesh reader', 'Import .glb, .gltf, .obj, .stl or .json meshes into Objects (or browse game packs)'], ['Alt', 'While dragging or placing: no snapping'], ['Ctrl+D', 'Copy the selected objects'], ['Delete', 'Delete what is selected'],
      ['Ctrl+Z / Ctrl+Y', 'Undo / redo'], ['[ and ]', 'Brush size'], ['F', 'Look at the selection'], ['G', 'Show the tile grid'], ['T', 'Walk test (Esc stops)'], ['Ctrl+S', 'Save the map file']].map(([k, v]) => '<kbd>' + k + '</kbd><span>' + v + '</span>').join('') +
    '</div><p>This editor reads Hollowmere\'s offline <b>packs/*.bin</b> models and <b>world/full/pieces/p_x_z.json</b> world pieces directly, keeping global coordinates, paint2, tint, liquid, and recomputed walkability bitmasks intact. <b>Save file</b> writes directly back to your linked offline game folder (or downloads the exact JSON).</p><div class="row" style="justify-content:flex-end"><button class="btn" id="dlgclose">Close</button></div>';
  d.showModal(); $('dlgclose').onclick = () => d.close();
});

// Fixes to the starter town made after people had already saved a copy of it.
const TOWN_FIXES = [['shelf_B_large_decorated', 45.5, 43.25, 45, 43.25], ['weaponrack', 53.5, 40.4, 55.2, 40.4]];
function fixStarterTown(m) {
  if (!/Converted from the warm evening town demo/.test(m.notes || '')) return 0;
  let n = 0;
  for (const [model, x, z, nx, nz] of TOWN_FIXES) { const o = m.objects.find((q) => q.model === model && Math.abs(q.x - x) < 0.01 && Math.abs(q.z - z) < 0.01); if (o) { o.x = nx; o.z = nz; n++; } }
  return n;
}
// Everything about the land that has to be put back whenever the map is rebuilt (opening a map, undo, redo):
// the snow, ash, rock and biome colours.
function buildLand() {
  world.setMap(map);
  if (world.ground) applyBiomeToGroundMesh(world.ground, map, 1);
}
function loadMap(m) {
  const fixed = fixStarterTown(m);
  map = m; clearSel(false); S.areaDraft = null;
  buildLand();
  rebuildGrass();
  buildOverlay(); applyRoofView();
  $('mapname').value = map.name;
  goTo(map.start[0] + 0.5, map.start[1] + 0.5); cam.dist = Math.min(40, Math.max(map.width, map.depth) * 0.55);
  renderSide(); updateWarnCount(); changed();
  if (fixed) { store.edited = true; toast('Moved ' + (fixed > 1 ? 'the townhouse shelves and the watchtower weapon rack' : 'one item') + ' out of the doorways.', 'ok', 4500); }
}

// ---------- main loop
let lavaDrawn = 0;
let last = performance.now(), frames = 0, fpsT = 0, lastFrameMs = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  // keyboard camera
  if (!testState || true) {
    const sp = cam.dist * 0.9 * dt, c = Math.cos(cam.yaw), s = Math.sin(cam.yaw); let mx = 0, mz = 0;
    if (held.has('w') || held.has('arrowup')) mz -= 1; if (held.has('s') || held.has('arrowdown')) mz += 1; if (held.has('a') || held.has('arrowleft')) mx -= 1; if (held.has('d') || held.has('arrowright')) mx += 1;
    if ((mx || mz) && !testState) {
      const [ox, oz] = getPieceOrigin(map);
      const minX = worldViewMode === 'single' ? -10 : -ox - 10;
      const maxX = worldViewMode === 'single' ? map.width + 10 : 640 - ox + 10;
      const minZ = worldViewMode === 'single' ? -10 : -oz - 10;
      const maxZ = worldViewMode === 'single' ? map.depth + 10 : 640 - oz + 10;
      cam.target.x = clamp(cam.target.x + (mx * c + mz * s) * sp, minX, maxX);
      cam.target.z = clamp(cam.target.z + (-mx * s + mz * c) * sp, minZ, maxZ);
      cam.target.y = worldViewMode === 'single' ? MD.heightAt(map, cam.target.x, cam.target.z) : 0;
      need();
    }
    if (held.has('q')) { cam.yaw += dt * 1.5; need(); } if (held.has('e')) { cam.yaw -= dt * 1.5; need(); }
  }
  if (painting && painting.tool !== 'walk' && painting.p) {
    if (painting.tool === 'paint') paintAt(painting.p, dt);
    else heightAtBrush(painting.p, dt, painting.tool === 'water' ? S.waterMode : S.heightMode);
    placeRing(painting.p.x, painting.p.z, S.brush.size, false); need();
  }
  updateTest(dt);
  if (S.flash && now > S.flash.until) { S.flash = null; overlayDirty = true; need(); }
  if (thumbQ.length) { const t0 = performance.now(); while (thumbQ.length && performance.now() - t0 < 12) makeThumb(thumbQ.shift()); }
  if (map.liquid && now - lavaDrawn > 33 && map.liquid.includes(1)) { lavaDrawn = now; need(); }
  if (dirty) {
    dirty = false;
    if (overlayDirty) drawOverlay();
    placeCamera();
    const t0 = performance.now(); renderer.render(scene, camera); lastFrameMs = performance.now() - t0;
    placeLabels(); updateNeighborLabels(); updateMiniMap(); frames++;
  }
  fpsT += dt; if (fpsT > 0.5) { $('fps').textContent = frames ? 'FPS ' + Math.round(frames / fpsT) : 'FPS idle (draws only when something changes)'; frames = 0; fpsT = 0; }
  requestAnimationFrame(frame);
}

// ---------- start
async function loadPieceById(pieceId, focusGlobal = null) {
  const safeId = String(pieceId).replace(/[^a-zA-Z0-9_]/g, '');
  const url = '../world/full/pieces/' + safeId + '.json';
  $('loadtext') && ($('loadtext').textContent = 'Loading world piece ' + safeId + '…');
  if (!(await stashDraft()) && !confirm('Your changes to this area could not be kept. Leave it anyway?')) return;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('Piece ' + safeId + ' not found (' + res.status + ')');
  const diskText = await res.text();
  let draft = getDraft(safeId);
  if (draft && draft.json === diskText) { await dropDraft(safeId); draft = null; updateSaveAll(); }
  const m = decodeOfflineMap(draft ? draft.json : diskText, 'pieces/' + safeId + '.json');
  m._meta.diskText = draft ? draft.diskWas : diskText;
  const changedOnDisk = draft && draft.diskWas && draft.diskWas !== diskText;
  const lt = $('loadtext');
  await ensureLookModelsFor(world, m.objects, (d, tot) => {
    if (lt) lt.textContent = 'Decoding world props & crops… ' + d + ' of ' + tot;
  });
  hasLocalChanges = false;
  store.edited = false;
  await BE.ensureBlockModels(world, m.objects);
  loadMap(m);
  undoStack.length = 0;
  redoStack.length = 0;
  if (focusGlobal && Array.isArray(focusGlobal)) {
    const [ox, oz] = getPieceOrigin(m);
    const lx = clamp(focusGlobal[0] - ox, 4, m.width - 4);
    const lz = clamp(focusGlobal[1] - oz, 4, m.depth - 4);
    goTo(lx, lz);
    cam.dist = 38;
  } else if (safeId === 'p_1_3') {
    // Center right on Hollowmere town square!
    const [ox, oz] = getPieceOrigin(m);
    goTo(clamp(240 - ox, 8, m.width - 8), clamp(392 - oz, 8, m.depth - 8));
    cam.dist = 42;
  }
  changed();
  initMiniMap();
  updateMiniMap();
  if (worldViewMode !== 'single') setWorldViewMode(worldViewMode, true);
  if (changedOnDisk) toast(safeId + ' changed in the game folder after you edited it. You are seeing your version; to use the new one, open Save all and press Discard.', 'warn', 10000);
  else toast('Loaded ' + m.name + ' (' + safeId + '.json)' + (draft ? ' with your unsaved changes' : ''), 'ok', 2800);
}

window.addEventListener('message', async (ev) => {
  const d = ev.data;
  if (!d || typeof d !== 'object') return;
  try {
    if (d.type === 'hm:loadPiece' && d.pieceId) {
      await loadPieceById(d.pieceId, d.focus || null);
    } else if (d.type === 'hm:loadTown') {
      const m = decodeOfflineMap(await (await fetch('./maps/hollowmere-town.map.json')).json(), 'hollowmere-town.map.json');
      await stashDraft(); hasLocalChanges = false; loadMap(m); undoStack.length = 0; redoStack.length = 0; changed();
      toast('Loaded legacy Hollowmere Town (72x72 demo)', 'ok', 2800);
    } else if (d.type === 'hm:loadJson' && d.json) {
      const m = decodeOfflineMap(d.json, d.filename || null);
      await stashDraft(); hasLocalChanges = false; loadMap(m); undoStack.length = 0; redoStack.length = 0; changed();
      toast('Opened ' + (d.filename || m.name), 'ok', 2800);
    } else if (d.type === 'hm:requestExport') {
      const encoded = encodeOfflineMap(map, world.grid);
      const json = JSON.stringify(encoded);
      window.parent.postMessage({ type: 'hm:saveRequest', filename: getSaveFilename(map), isPiece: isWorldPiece(map), piece: map._meta ? map._meta.piece : null, json, silent: !!d.silent }, '*');
    } else if (d.type === 'hm:savedToDisk') {
      hasLocalChanges = false;
      $('stSave').textContent = 'Saved ' + (d.filename || getSaveFilename(map));
      toast('Saved ' + (d.filename || getSaveFilename(map)) + ' directly to disk', 'ok', 3500);
      postStatus();
    } else if (d.type === 'hm:focusCoords' && Array.isArray(d.coords)) {
      const [ox, oz] = getPieceOrigin(map);
      goTo(clamp(d.coords[0] - ox, 2, map.width - 2), clamp(d.coords[1] - oz, 2, map.depth - 2));
      cam.dist = d.dist || 36;
      need();
    } else if (d.type === 'hm:toggleView' && d.key) {
      toggleView(d.key);
    }
  } catch (err) {
    toast('Error: ' + err.message, 'warn', 5000);
  }
});

async function start() {
  try {
    $('loadtext').textContent = 'Opening offline model packs…';
    await openPacks();
    $('loadtext').textContent = 'Loading Hollowmere 3D models & textures…';
    await world.load();
    await restoreCustomMeshes();
    await restorePackMeshes(world, (t) => { $('loadtext').textContent = t; });
    await loadDrafts(); await pruneSaved().catch(() => {});
    await BE.loadLibrary(); await BE.loadModels(world); await BE.ensureAllObjects(world); await BL.loadGround(); if (world.ground) { world.updateGround(); need(); } updateSaveAll();
  } catch (e) {
    $('loadtext').textContent = e.message + '. Try reloading the page.';
    return;
  }

  const params = new URLSearchParams(location.search);
  const startPiece = params.get('piece') || 'p_1_3';
  const fx = params.get('x'), fz = params.get('z');
  const focus = (fx !== null && fz !== null) ? [+fx, +fz] : null;

  let loaded = false;
  try {
    await loadPieceById(startPiece, focus);
    loaded = true;
  } catch (e) {
    console.warn('Could not load world piece ' + startPiece + ', falling back to demo town:', e);
  }
  if (!loaded) {
    let m = null;
    try { m = decodeOfflineMap(await (await fetch('./maps/hollowmere-town.map.json')).json(), 'hollowmere-town.map.json'); }
    catch (e) { m = MD.newMap({ name: 'New map' }); }
    loadMap(m);
  }

  lights.sun.castShadow = S.view.shadows;
  $('vShadows').setAttribute('aria-pressed', String(S.view.shadows));
  undoStack.length = 0; changed(); resize();
  setTool('select');
  $('loading').remove();
  postStatus({ ready: true });
  if (GPU.soft) toast('Software WebGL detected — shadows are off for smoother editing.', 'warn', 6000);
  requestAnimationFrame(frame);
}

window.__editor = {
  get map() { return map; }, world, S, setTool, select, startTest, stopTest, undo, redo, cam, need, MD,
  toolDown, toolMove, toolUp, finishArea, loadPieceById, get testState() { return testState; },
  tiltSel, resetTiltSel, matchSlopeSel, openMeshReaderDialog,
  renderer, camera, get lastFrameMs() { return lastFrameMs; },
  encodeOffline: () => encodeOfflineMap(map, world.grid),
};
start();
