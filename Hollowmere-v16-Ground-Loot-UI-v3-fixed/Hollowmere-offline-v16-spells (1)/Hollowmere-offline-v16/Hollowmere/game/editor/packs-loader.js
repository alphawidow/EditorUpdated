// Loads packed Hollowmere 3D model files directly from ../packs/*.bin via ../packs/index.json.
// Hooks THREE.FileLoader.prototype.load so world.js, GLTFLoader, and offline pieces work with zero loose model files.
import * as THREE from 'three';

const root = new URL('../', document.baseURI).href;
const openBuffers = new Map();
let index = null;
let installed = false;

function getPack(name) {
  let p = openBuffers.get(name);
  if (!p) {
    p = fetch(root + 'packs/' + name + '.bin').then((r) => {
      if (!r.ok) throw new Error('Could not load pack "' + name + '" (' + r.status + ')');
      return r.arrayBuffer();
    });
    p.catch(() => openBuffers.delete(name));
    openBuffers.set(name, p);
  }
  return p;
}

export async function openPacks() {
  if (installed) return index;
  try {
    const r = await fetch(root + 'packs/index.json');
    if (r.ok) index = await r.json();
  } catch {
    index = null;
  }
  if (!index) return null;

  const plainLoad = THREE.FileLoader.prototype.load;
  THREE.FileLoader.prototype.load = function (url, onLoad, onProgress, onError) {
    let resolved;
    try {
      const raw = (this.path || '') + url;
      resolved = new URL(this.manager.resolveURL(raw), document.baseURI).href;
    } catch {
      return plainLoad.call(this, url, onLoad, onProgress, onError);
    }

    const rel = resolved.startsWith(root) ? resolved.slice(root.length) : null;
    const entry = rel ? index[rel] : null;
    if (!entry) return plainLoad.call(this, url, onLoad, onProgress, onError);

    this.manager.itemStart(url);
    getPack(entry[0])
      .then((buf) => {
        const slice = buf.slice(entry[1], entry[1] + entry[2]);
        if (this.responseType === 'text' || this.responseType === '') {
          onLoad && onLoad(new TextDecoder().decode(slice));
        } else if (this.responseType === 'json') {
          onLoad && onLoad(JSON.parse(new TextDecoder().decode(slice)));
        } else if (this.responseType === 'blob') {
          onLoad && onLoad(new Blob([slice]));
        } else {
          onLoad && onLoad(slice);
        }
      })
      .catch((err) => {
        if (onError) onError(err);
        else console.error(err);
        this.manager.itemError(url);
      })
      .finally(() => {
        this.manager.itemEnd(url);
      });
  };

  installed = true;
  return index;
}

export function getPackIndex() {
  return index;
}

export function getPackStats() {
  if (!index) return null;
  const counts = {};
  for (const [, v] of Object.entries(index)) counts[v[0]] = (counts[v[0]] || 0) + 1;
  return { totalFiles: Object.keys(index).length, packs: counts };
}
