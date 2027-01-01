// Hollowmere Mesh Reader: reads .glb, .gltf (including Meshopt-compressed), .obj (+ optional .mtl/texture),
// .stl (binary or ASCII), and .json / .hm-mesh.json files and converts them into usable world-editor objects.
// Persists imported meshes in IndexedDB so they reload automatically next session.
import * as THREE from 'three';
import { GLTFLoader } from './addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from './meshopt_decoder.module.js';
import { getPackIndex } from './packs-loader.js';
import { MODELS, CATEGORIES, BY_MODEL } from './catalog.js';

export const CUSTOM_CATEGORY = 'Custom meshes';
export const SUPPORTED_EXTS = ['.glb', '.gltf', '.obj', '.stl', '.json'];

const DB_NAME = 'hollowmere-custom-meshes';
const DB_VER = 1;
const STORE_NAME = 'meshes';

let gltfLoaderPromise = null;

async function ensureGLTFLoader(urlMap = null) {
  await MeshoptDecoder.ready;
  if (!urlMap && gltfLoaderPromise) return gltfLoaderPromise;
  const manager = new THREE.LoadingManager();
  if (urlMap && urlMap.size) {
    manager.setURLModifier((url) => {
      const clean = decodeURIComponent(url.split('?')[0].split('#')[0]).replace(/\\/g, '/');
      const base = clean.split('/').pop().toLowerCase();
      if (urlMap.has(clean.toLowerCase())) return urlMap.get(clean.toLowerCase());
      if (urlMap.has(base)) return urlMap.get(base);
      return url;
    });
  }
  const loader = new GLTFLoader(manager);
  loader.setMeshoptDecoder(MeshoptDecoder);
  if (!urlMap) gltfLoaderPromise = loader;
  return loader;
}

export function slugifyModelId(name) {
  const base = String(name || 'custom_mesh')
    .replace(/\.(hm-mesh\.)?(glb|gltf|obj|stl|json)$/i, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return base || 'custom_mesh';
}

export function prettyLabelFromName(name) {
  const base = String(name || 'Custom mesh')
    .replace(/\.(hm-mesh\.)?(glb|gltf|obj|stl|json)$/i, '')
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return 'Custom mesh';
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function getFileExt(name) {
  const m = String(name || '').toLowerCase().match(/(\.[a-z0-9]+)$/);
  return m ? m[1] : '';
}

function makeDefaultMat(colorHex = '#c8bfb0', map = null, opacity = 1) {
  const mat = new THREE.MeshLambertMaterial({
    color: new THREE.Color(colorHex),
    map: map || null,
    transparent: opacity < 1,
    opacity,
    side: THREE.DoubleSide,
  });
  if (map) {
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
  }
  mat.userData.hm = true;
  return mat;
}

async function decodeTextureFile(fileOrBuf, mimeType = 'image/png') {
  const blob = fileOrBuf instanceof Blob ? fileOrBuf : new Blob([fileOrBuf], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const tex = await new Promise((resolve, reject) => {
      new THREE.TextureLoader().load(url, resolve, undefined, reject);
    });
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.flipY = true;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  } finally {
    // Allow image decode to settle before revoking
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}

// ---------- Wavefront MTL parser (diffuse color, opacity, texture filename)
export function parseMTL(text) {
  const mats = new Map();
  let cur = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toLowerCase();
    if (key === 'newmtl') {
      cur = { name: parts.slice(1).join(' '), color: '#cccccc', opacity: 1, mapKd: null };
      mats.set(cur.name, cur);
    } else if (cur && key === 'kd' && parts.length >= 4) {
      const r = Math.max(0, Math.min(1, parseFloat(parts[1]) || 0));
      const g = Math.max(0, Math.min(1, parseFloat(parts[2]) || 0));
      const b = Math.max(0, Math.min(1, parseFloat(parts[3]) || 0));
      cur.color = '#' + new THREE.Color(r, g, b).getHexString();
    } else if (cur && key === 'd' && parts.length >= 2) {
      cur.opacity = Math.max(0, Math.min(1, parseFloat(parts[1]) ?? 1));
    } else if (cur && key === 'tr' && parts.length >= 2) {
      cur.opacity = Math.max(0, Math.min(1, 1 - (parseFloat(parts[1]) || 0)));
    } else if (cur && key === 'map_kd' && parts.length >= 2) {
      cur.mapKd = parts.slice(1).join(' ').replace(/^.*[\\/]/, '');
    }
  }
  return mats;
}

// ---------- Wavefront OBJ parser (zero dependencies, handles quads/n-gons, negative indices, usemtl)
export function parseOBJ(text, { mtlMap = null, textureMap = null, defaultColor = '#c8bfb0', defaultTexture = null } = {}) {
  const V = [], VT = [], VN = [];
  const buckets = new Map();
  let curMtl = '__default';
  const ensureBucket = (name) => {
    if (!buckets.has(name)) buckets.set(name, { pos: [], uv: [], norm: [] });
    return buckets.get(name);
  };
  const resolveIdx = (raw, len) => {
    const n = parseInt(raw, 10);
    if (isNaN(n) || n === 0) return -1;
    return n > 0 ? n - 1 : len + n;
  };

  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const cmd = parts[0];
    if (cmd === 'v' && parts.length >= 4) {
      V.push([parseFloat(parts[1]) || 0, parseFloat(parts[2]) || 0, parseFloat(parts[3]) || 0]);
    } else if (cmd === 'vt' && parts.length >= 3) {
      VT.push([parseFloat(parts[1]) || 0, parseFloat(parts[2]) || 0]);
    } else if (cmd === 'vn' && parts.length >= 4) {
      VN.push([parseFloat(parts[1]) || 0, parseFloat(parts[2]) || 0, parseFloat(parts[3]) || 0]);
    } else if (cmd === 'usemtl') {
      curMtl = parts.slice(1).join(' ') || '__default';
    } else if (cmd === 'f' && parts.length >= 4) {
      const verts = parts.slice(1).map((tok) => {
        const seg = tok.split('/');
        return {
          vi: resolveIdx(seg[0], V.length),
          ti: seg[1] ? resolveIdx(seg[1], VT.length) : -1,
          ni: seg[2] ? resolveIdx(seg[2], VN.length) : -1,
        };
      });
      const b = ensureBucket(curMtl);
      for (let i = 1; i < verts.length - 1; i++) {
        for (const fv of [verts[0], verts[i], verts[i + 1]]) {
          const vp = V[fv.vi] || [0, 0, 0];
          b.pos.push(vp[0], vp[1], vp[2]);
          if (fv.ti >= 0 && VT[fv.ti]) b.uv.push(VT[fv.ti][0], VT[fv.ti][1]);
          else b.uv.push(0, 0);
          if (fv.ni >= 0 && VN[fv.ni]) b.norm.push(VN[fv.ni][0], VN[fv.ni][1], VN[fv.ni][2]);
        }
      }
    }
  }

  const group = new THREE.Group();
  let hasAny = false;
  for (const [mtlName, b] of buckets) {
    if (!b.pos.length) continue;
    hasAny = true;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    if (VT.length) geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    if (b.norm.length === b.pos.length) geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
    else geo.computeVertexNormals();

    const mtl = mtlMap && mtlMap.get(mtlName);
    let tex = defaultTexture || null;
    if (mtl && mtl.mapKd && textureMap) {
      tex = textureMap.get(mtl.mapKd.toLowerCase()) || tex;
    }
    const col = mtl ? mtl.color : defaultColor;
    const opacity = mtl ? mtl.opacity : 1;
    const mesh = new THREE.Mesh(geo, makeDefaultMat(tex ? '#ffffff' : col, tex, opacity));
    mesh.name = mtlName;
    group.add(mesh);
  }
  if (!hasAny) throw new Error('No triangles found in OBJ file.');
  return group;
}

// ---------- STL parser (auto-detects binary vs ASCII safely)
export function parseSTL(buffer, { defaultColor = '#c8bfb0', defaultTexture = null } = {}) {
  const bytes = new Uint8Array(buffer);
  let isBinary = false;
  if (bytes.byteLength >= 84) {
    const dv = new DataView(buffer);
    const triCount = dv.getUint32(80, true);
    if (84 + triCount * 50 === bytes.byteLength) isBinary = true;
  }

  const pos = [], norm = [];
  if (isBinary) {
    const dv = new DataView(buffer);
    const triCount = dv.getUint32(80, true);
    let off = 84;
    for (let i = 0; i < triCount; i++) {
      const nx = dv.getFloat32(off, true), ny = dv.getFloat32(off + 4, true), nz = dv.getFloat32(off + 8, true);
      off += 12;
      for (let v = 0; v < 3; v++) {
        pos.push(dv.getFloat32(off, true), dv.getFloat32(off + 4, true), dv.getFloat32(off + 8, true));
        norm.push(nx, ny, nz);
        off += 12;
      }
      off += 2; // attribute byte count
    }
  } else {
    const text = new TextDecoder().decode(bytes);
    const re = /facet\s+normal\s+([+\-\d.eE]+)\s+([+\-\d.eE]+)\s+([+\-\d.eE]+)[\s\S]*?vertex\s+([+\-\d.eE]+)\s+([+\-\d.eE]+)\s+([+\-\d.eE]+)\s+vertex\s+([+\-\d.eE]+)\s+([+\-\d.eE]+)\s+([+\-\d.eE]+)\s+vertex\s+([+\-\d.eE]+)\s+([+\-\d.eE]+)\s+([+\-\d.eE]+)/gi;
    let m;
    while ((m = re.exec(text)) !== null) {
      const nx = +m[1], ny = +m[2], nz = +m[3];
      for (let v = 0; v < 3; v++) {
        pos.push(+m[4 + v * 3], +m[5 + v * 3], +m[6 + v * 3]);
        norm.push(nx, ny, nz);
      }
    }
  }

  if (!pos.length) throw new Error('No triangles found in STL file.');
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // Recompute normals if binary header normals are zeroed out
  const hasGoodNorm = norm.some((v) => Math.abs(v) > 1e-6);
  if (hasGoodNorm) geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  else geo.computeVertexNormals();
  // Rotate STL from common Z-up? Keep original axes so user can verify/tilt easily.
  const group = new THREE.Group();
  const mesh = new THREE.Mesh(geo, makeDefaultMat(defaultTexture ? '#ffffff' : defaultColor, defaultTexture));
  group.add(mesh);
  return group;
}

// ---------- JSON / .hm-mesh.json parser
export function parseMeshJSON(jsonOrText, { defaultColor = '#c8bfb0', defaultTexture = null } = {}) {
  const data = typeof jsonOrText === 'string' ? JSON.parse(jsonOrText) : jsonOrText;
  if (!data || typeof data !== 'object') throw new Error('Invalid JSON mesh data.');

  const group = new THREE.Group();
  const buildPart = (p, idx) => {
    const rawPos = p.positions || p.vertices || p.pos;
    if (!Array.isArray(rawPos) || !rawPos.length) throw new Error('Mesh part ' + idx + ' is missing positions/vertices array.');
    const flatPos = Array.isArray(rawPos[0]) ? rawPos.flat() : rawPos;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(flatPos, 3));

    const rawIdx = p.indices || p.faces || p.tris;
    if (Array.isArray(rawIdx) && rawIdx.length) {
      const flatIdx = [];
      if (Array.isArray(rawIdx[0])) {
        for (const f of rawIdx) {
          for (let i = 1; i < f.length - 1; i++) flatIdx.push(f[0], f[i], f[i + 1]);
        }
      } else {
        flatIdx.push(...rawIdx);
      }
      geo.setIndex(flatIdx);
    }

    const rawNorm = p.normals || p.norm;
    if (Array.isArray(rawNorm) && rawNorm.length) {
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(Array.isArray(rawNorm[0]) ? rawNorm.flat() : rawNorm, 3));
    } else {
      geo.computeVertexNormals();
    }

    const rawUV = p.uvs || p.uv;
    if (Array.isArray(rawUV) && rawUV.length) {
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(Array.isArray(rawUV[0]) ? rawUV.flat() : rawUV, 2));
    }

    const rawCol = p.colors || p.vertexColors;
    const hasVC = Array.isArray(rawCol) && rawCol.length === flatPos.length;
    if (hasVC) {
      geo.setAttribute('color', new THREE.Float32BufferAttribute(rawCol, 3));
    }

    const matColor = defaultTexture ? '#ffffff' : (p.color || defaultColor);
    const mat = makeDefaultMat(matColor, defaultTexture, p.opacity ?? 1);
    if (hasVC) mat.vertexColors = true;
    const mesh = new THREE.Mesh(geo, mat);
    if (p.name) mesh.name = p.name;
    if (Array.isArray(p.matrix) && p.matrix.length === 16) {
      mesh.applyMatrix4(new THREE.Matrix4().fromArray(p.matrix));
    }
    group.add(mesh);
  };

  if (Array.isArray(data.parts) && data.parts.length) {
    data.parts.forEach(buildPart);
  } else if (Array.isArray(data.meshes) && data.meshes.length) {
    data.meshes.forEach(buildPart);
  } else {
    buildPart(data, 0);
  }
  return { root: group, meta: data.entry || data.meta || null };
}

// ---------- Main multi-format reader
export async function readMeshBuffer({
  buffer,
  fileName,
  ext = null,
  extraFiles = [],
  defaultColor = '#c8bfb0',
  defaultTextureBuf = null,
  defaultTextureMime = 'image/png',
  mtlText = null,
} = {}) {
  const e = (ext || getFileExt(fileName)).toLowerCase();
  if (!SUPPORTED_EXTS.includes(e)) {
    throw new Error('Unsupported mesh format "' + (e || 'unknown') + '". Supported: ' + SUPPORTED_EXTS.join(', '));
  }

  let defaultTexture = null;
  if (defaultTextureBuf) {
    defaultTexture = await decodeTextureFile(defaultTextureBuf, defaultTextureMime);
  }

  if (e === '.glb' || e === '.gltf') {
    const urlMap = new Map();
    const revoke = [];
    for (const f of extraFiles) {
      const u = URL.createObjectURL(f);
      revoke.push(u);
      urlMap.set(f.name.toLowerCase(), u);
    }
    const loader = await ensureGLTFLoader(urlMap.size ? urlMap : null);
    try {
      const gltf = await new Promise((resolve, reject) => {
        loader.parse(buffer, '', resolve, reject);
      });
      // Not tagged by file name: two imports that both use "texture.png" must not share a picture.
      gltf.scene.traverse((o) => { if (o.isMesh) o.material.userData.hmVC = true; });
      return { root: gltf.scene, meta: null, format: e.slice(1).toUpperCase() };
    } finally {
      if (revoke.length) setTimeout(() => revoke.forEach((u) => URL.revokeObjectURL(u)), 5000);
    }
  }

  if (e === '.obj') {
    const text = new TextDecoder().decode(buffer);
    let mtlMap = null;
    let texMap = null;
    if (mtlText) mtlMap = parseMTL(mtlText);
    const mtlFile = extraFiles.find((f) => getFileExt(f.name) === '.mtl');
    if (!mtlMap && mtlFile) mtlMap = parseMTL(await mtlFile.text());
    const imgFiles = extraFiles.filter((f) => /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name));
    if (imgFiles.length) {
      texMap = new Map();
      for (const f of imgFiles) {
        const tex = await decodeTextureFile(f, f.type || 'image/png');
        texMap.set(f.name.toLowerCase(), tex);
      }
    }
    const root = parseOBJ(text, { mtlMap, textureMap: texMap, defaultColor, defaultTexture });
    return { root, meta: null, format: 'OBJ' };
  }

  if (e === '.stl') {
    const root = parseSTL(buffer, { defaultColor, defaultTexture });
    return { root, meta: null, format: 'STL' };
  }

  if (e === '.json') {
    const text = new TextDecoder().decode(buffer);
    const { root, meta } = parseMeshJSON(text, { defaultColor, defaultTexture });
    return { root, meta, format: 'JSON' };
  }

  throw new Error('Could not read mesh file.');
}

// ---------- Inspection & normalization
export function inspectMeshRoot(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  if (isFinite(box.min.x)) {
    box.getSize(size);
    box.getCenter(center);
  }
  let meshes = 0, verts = 0, tris = 0, hasUV = false, hasNormals = false, hasTextures = false, hasColors = false;
  const mats = new Set();
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    meshes++;
    const g = o.geometry;
    const p = g.attributes.position;
    if (p) verts += p.count;
    if (g.index) tris += Math.floor(g.index.count / 3);
    else if (p) tris += Math.floor(p.count / 3);
    if (g.attributes.uv) hasUV = true;
    if (g.attributes.normal) hasNormals = true;
    if (g.attributes.color) hasColors = true;
    const mList = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mList) {
      if (!m) continue;
      mats.add(m);
      if (m.map) hasTextures = true;
    }
  });
  return {
    meshes,
    materials: mats.size,
    vertices: verts,
    triangles: tris,
    sizeX: Math.round(size.x * 1000) / 1000,
    sizeY: Math.round(size.y * 1000) / 1000,
    sizeZ: Math.round(size.z * 1000) / 1000,
    minY: isFinite(box.min.y) ? Math.round(box.min.y * 1000) / 1000 : 0,
    hasUV,
    hasNormals,
    hasTextures,
    hasColors,
  };
}

export function normalizeMeshRoot(root, { groundY = true, centerXZ = true, rotX = 0, baseColor = null } = {}) {
  const inner = new THREE.Group();
  const clone = root.clone(true);
  if (rotX) clone.rotation.x = rotX;
  clone.traverse((o) => {
    if (!o.isMesh) return;
    if (o.geometry && !o.geometry.attributes.normal) o.geometry.computeVertexNormals();
    if (baseColor && o.material && !o.material.map) {
      const m = o.material.clone();
      m.color = new THREE.Color(baseColor);
      m.userData.hm = true;
      o.material = m;
    }
  });
  inner.add(clone);
  inner.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(inner);
  const wrapper = new THREE.Group();
  if (isFinite(box.min.x)) {
    const cx = (box.min.x + box.max.x) / 2;
    const cz = (box.min.z + box.max.z) / 2;
    if (centerXZ) { inner.position.x -= cx; inner.position.z -= cz; }
    if (groundY) inner.position.y -= box.min.y;
  }
  wrapper.add(inner);
  wrapper.updateMatrixWorld(true);
  return wrapper;
}

// ---------- Register custom mesh into World + Catalog
export function registerCustomMesh(world, entry, normalizedRoot) {
  if (!CATEGORIES.includes(entry.cat)) CATEGORIES.push(entry.cat);
  const idx = MODELS.findIndex((m) => m.model === entry.model);
  if (idx >= 0) MODELS[idx] = entry;
  else MODELS.push(entry);
  BY_MODEL[entry.model] = entry;
  world.catalog[entry.model] = entry;

  world.M[entry.model] = normalizedRoot;
  delete world.parts[entry.model];
  world.prepModel(entry.model);

  // Refresh any existing instances of this model currently on the map
  if (world.groups && world.groups.has(entry.model)) {
    const g = world.groups.get(entry.model);
    g.parts = world.parts[entry.model] || [];
    for (const im of g.ims) {
      world.root.remove(im);
      const pi = world.pickables.indexOf(im);
      if (pi >= 0) world.pickables.splice(pi, 1);
      im.dispose();
    }
    g.ims = [];
    g.cap = 0;
    world.commitGroup(g);
  }
}

export function unregisterCustomMesh(modelId) {
  const idx = MODELS.findIndex((m) => m.model === modelId && m.custom);
  if (idx >= 0) MODELS.splice(idx, 1);
  delete BY_MODEL[modelId];
}

// ---------- Export helpers
export function buildCatalogSnippet(entry) {
  const parts = [
    `model: ${JSON.stringify(entry.model)}`,
    `label: ${JSON.stringify(entry.label)}`,
    `cat: ${JSON.stringify(entry.cat || CUSTOM_CATEGORY)}`,
    `file: './assets/custom/${entry.model}${entry.ext || '.glb'}'`,
    `scale: ${Array.isArray(entry.scale) ? JSON.stringify(entry.scale) : entry.scale}`,
    `block: ${JSON.stringify(entry.block || 'box')}`,
  ];
  if (entry.walkAround) parts.push('walkAround: true');
  if (entry.onWater) parts.push('onWater: true');
  if (entry.surface) parts.push('surface: true');
  if (entry.vary) parts.push('vary: true');
  if (entry.snap) parts.push(`snap: ${entry.snap}`);
  if (entry.yOffset) parts.push(`yOffset: ${entry.yOffset}`);
  if (entry.look) parts.push(`look: ${JSON.stringify(entry.look)}`);
  return `{ ${parts.join(', ')} },`;
}

export function exportMeshToJSON(entry, root) {
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    const round = (arr) => Array.from(arr, (v) => Math.round(v * 10000) / 10000);
    const p = {
      name: o.name || 'part_' + parts.length,
      positions: round(g.attributes.position.array),
      normals: round(g.attributes.normal.array),
      color: o.material && o.material.color ? '#' + o.material.color.getHexString() : '#c8bfb0',
    };
    if (g.attributes.uv) p.uvs = round(g.attributes.uv.array);
    if (g.attributes.color) p.colors = round(g.attributes.color.array);
    if (g.index) p.indices = Array.from(g.index.array);
    if (o.material && o.material.opacity !== undefined && o.material.opacity < 1) p.opacity = o.material.opacity;
    parts.push(p);
    g.dispose();
  });
  return {
    format: 'hollowmere-mesh',
    version: 1,
    entry: {
      model: entry.model,
      label: entry.label,
      cat: entry.cat,
      scale: entry.scale,
      block: entry.block,
      walkAround: !!entry.walkAround,
      onWater: !!entry.onWater,
      surface: !!entry.surface,
      vary: !!entry.vary,
      snap: entry.snap || 0,
      look: entry.look || undefined,
    },
    parts,
  };
}

// ---------- Browse existing slice/models/*.glb inside Hollowmere packs/*.bin
export function listPackedSliceModels() {
  const ix = getPackIndex();
  if (!ix) return [];
  const out = [];
  for (const rel of Object.keys(ix)) {
    if (!rel.startsWith('slice/models/')) continue;
    if (!/\.gl(b|tf)$/i.test(rel)) continue;
    const base = rel.split('/').pop().replace(/\.gl(b|tf)$/i, '');
    const folder = rel.split('/')[2] || '';
    const entry = ix[rel];
    out.push({ name: base, rel, folder, pack: entry[0], size: entry[2] });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export async function loadPackedModelBuffer(rel) {
  const rootUrl = new URL('../', document.baseURI).href;
  const ix = getPackIndex();
  const entry = ix && ix[rel];
  if (!entry) throw new Error('Pack entry not found: ' + rel);
  const res = await fetch(rootUrl + 'packs/' + entry[0] + '.bin');
  if (!res.ok) throw new Error('Could not fetch pack ' + entry[0] + '.bin (' + res.status + ')');
  const buf = await res.arrayBuffer();
  return buf.slice(entry[1], entry[1] + entry[2]);
}

// ---------- IndexedDB persistence
function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'model' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export async function saveStoredMesh(record) {
  const db = await openDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function deleteStoredMesh(modelId) {
  const db = await openDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(modelId);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadAllStoredMeshes() {
  try {
    const db = await openDB();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}
