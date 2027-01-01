// Keeps every area you change (in this browser) until it is written into the game folder,
// and writes them all at once with "Save all".
import * as MD from './mapdata.js';
import { decodeOfflineMap } from './piece-io.js';

const DB = 'hollowmere-editor-drafts', STORE = 'pieces';
let dbp = null;
const cache = new Map(); // piece id -> { id, json, name, savedAt, diskWas }

function db() {
  return dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
}
async function run(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => res(req && req.result); tx.onerror = tx.onabort = () => rej(tx.error);
  });
}
export async function loadDrafts() {
  try { for (const r of (await run('readonly', (s) => s.getAll())) || []) cache.set(r.id, r); }
  catch (e) { console.warn('Could not open the area drafts', e); }
}
export const getDraft = (id) => cache.get(id) || null;
export const listDrafts = () => [...cache.values()].sort((a, b) => a.id.localeCompare(b.id));
export const draftCount = () => cache.size;
export function putDraft(rec) { cache.set(rec.id, rec); return run('readwrite', (s) => s.put(rec)); }
export function dropDraft(id) { cache.delete(id); return run('readwrite', (s) => s.delete(id)); }

async function diskText(id) {
  const r = await fetch('../world/full/pieces/' + id + '.json', { cache: 'no-store' });
  return r.ok ? r.text() : null;
}
// Forget drafts the game folder already has (for example after unzipping a download).
export async function pruneSaved() {
  let n = 0;
  for (const d of listDrafts()) if ((await diskText(d.id)) === d.json) { await dropDraft(d.id); n++; }
  return n;
}

// The game reads what you can't walk on from world/full/index.json, not from the area files.
// Change only the tiles that your edit changed.
async function patchIndex(index, world, changes, prepare) {
  const [W] = index.size, bits = MD.b64ToBytes(index.walk);
  for (const { id, oldText, draft } of changes) {
    const before = decodeOfflineMap(oldText, id + '.json'), after = decodeOfflineMap(draft.json, id + '.json');
    if (prepare) { await prepare(before); await prepare(after); }
    const a = MD.computeBlocked(before, world).blocked, b = MD.computeBlocked(after, world).blocked;
    const [ox, oz] = after._meta.origin;
    for (let z = 0; z < after.depth; z++) for (let x = 0; x < after.width; x++) {
      const t = z * after.width + x;
      if (!!a[t] === !!b[t]) continue;
      const i = (oz + z) * W + (ox + x);
      if (b[t]) bits[i >> 3] |= 1 << (i & 7); else bits[i >> 3] &= ~(1 << (i & 7));
    }
    const entry = index.pieces.find((p) => p.id === id);
    if (entry) Object.assign(entry, { objects: after.objects.length, buildings: after.buildings.length, spawns: after.spawns.length, bytes: new TextEncoder().encode(draft.json).length, empty: false });
  }
  index.walk = MD.bytesToB64(bits);
  return JSON.stringify(index);
}

// ---------- write straight into the game folder (Chrome and Edge)
export const canPickFolder = () => typeof window.showDirectoryPicker === 'function';

async function findWorld(root) {
  for (const path of [[], ['game'], ['Hollowmere', 'game']]) {
    try {
      let dir = root;
      for (const p of [...path, 'world', 'full']) dir = await dir.getDirectoryHandle(p);
      await dir.getFileHandle('index.json');
      return dir;
    } catch { /* try the next shape */ }
  }
  throw new Error('That folder has no world/full inside it. Pick your game folder.');
}
const readFile = async (dir, name) => (await (await dir.getFileHandle(name)).getFile()).text();
async function writeFile(dir, name, text) {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(text); await w.close();
}
export async function saveToFolder(world, say = () => {}, extra = [], prepare = null) {
  const root = await window.showDirectoryPicker({ id: 'hollowmere-game', mode: 'readwrite' });
  const full = await findWorld(root), pieces = await full.getDirectoryHandle('pieces');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const backup = await (await full.getDirectoryHandle('backup', { create: true })).getDirectoryHandle(stamp, { create: true });
  const changes = [];
  for (const draft of listDrafts()) changes.push({ id: draft.id, draft, oldText: await readFile(pieces, draft.id + '.json') });
  const indexText = await readFile(full, 'index.json');
  // Work out everything before the first file is replaced.
  say('Updating the walking map…');
  const newIndex = await patchIndex(JSON.parse(indexText), world, changes, prepare);
  await writeFile(backup, 'index.json', indexText);
  for (const c of changes) await writeFile(backup, c.id + '.json', c.oldText);
  let n = 0;
  for (const c of changes) { say('Saving ' + (++n) + ' of ' + changes.length + '…'); await writeFile(pieces, c.id + '.json', c.draft.json); }
  await writeFile(full, 'index.json', newIndex);
  for (const [name, text] of extra) {
    try { await writeFile(backup, name, await readFile(full, name)); } catch { /* first time: nothing to back up */ }
    await writeFile(full, name, text);
  }
  // Only forget a draft once the editor itself can read the saved file back.
  const cleared = await pruneSaved();
  return { saved: changes.length, elsewhere: changes.length - cleared, backup: 'world/full/backup/' + stamp };
}

// ---------- or download one zip to unzip over the game folder
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) { // stored, no compression
  const enc = new TextEncoder(), parts = [], dir = [];
  let at = 0;
  const now = new Date(), time = (now.getHours() << 11) | (now.getMinutes() << 5), date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const [name, text] of files) {
    const n = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(10, time, true); head.setUint16(12, date, true);
    head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true); head.setUint16(26, n.length, true);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(12, time, true); cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true); cen.setUint16(28, n.length, true); cen.setUint32(42, at, true);
    parts.push(head.buffer, n, data); dir.push(cen.buffer, n);
    at += 30 + n.length + data.length;
  }
  const size = dir.reduce((s, p) => s + p.byteLength, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  return new Blob([...parts, ...dir, end.buffer], { type: 'application/zip' });
}
export async function downloadZip(world, extra = [], prepare = null) {
  const changes = [];
  for (const draft of listDrafts()) changes.push({ id: draft.id, draft, oldText: await diskText(draft.id) });
  const r = await fetch('../world/full/index.json', { cache: 'no-store' });
  if (!r.ok) throw new Error('Could not read world/full/index.json');
  const files = changes.map((c) => ['world/full/pieces/' + c.id + '.json', c.draft.json]);
  files.push(['world/full/index.json', await patchIndex(await r.json(), world, changes, prepare)]);
  for (const [name, text] of extra) files.push(['world/full/' + name, text]);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(zip(files)); a.download = 'hollowmere-areas.zip';
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  return changes.length;
}
