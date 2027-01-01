// Lossless decoder & encoder for both Hollowmere offline v16 world pieces (p_x_z.json)
// and standalone maps (hollowmere-town.map.json).
// World pieces store buildings/objects/spawns in GLOBAL world coordinates and include
// paint2, tint, liquid, and a precomputed walk bitmask. This adapter shifts to piece-local
// coordinates while editing and restores global coordinates + recomputes walk on export.
import * as MD from './mapdata.js';

const KNOWN_PIECE_KEYS = new Set([
  'format', 'version', 'name', 'width', 'depth', 'waterLevel', 'start',
  'terrain', 'tiles', 'buildings', 'objects', 'spawns', 'areas', 'notes',
  'piece', 'origin', 'walk'
]);

const cloneDeep = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

export function isWorldPiece(map) {
  return !!(map && map._meta && map._meta.isPiece);
}

export function getPieceOrigin(map) {
  if (map && map._meta && Array.isArray(map._meta.origin)) return map._meta.origin;
  return [0, 0];
}

export function getSaveFilename(map) {
  if (isWorldPiece(map) && Array.isArray(map._meta.piece)) {
    const [cx, cz] = map._meta.piece;
    return `p_${cx}_${cz}.json`;
  }
  const slug = ((map.name || 'map').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'map');
  return `${slug}.map.json`;
}

export function decodeOfflineMap(json, sourceFile = null) {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  if (!j || j.format !== MD.FORMAT) throw new Error('This is not a Hollowmere map or world piece file.');
  if (j.version !== MD.VERSION) throw new Error('Map format version ' + j.version + ' is not supported (expected ' + MD.VERSION + ').');

  const width = j.width | 0;
  const depth = j.depth | 0;
  const nv = (width + 1) * (depth + 1);
  const hb = MD.b64ToBytes(j.terrain.heights);
  if (hb.byteLength !== nv * 2) throw new Error('Height grid has the wrong size.');
  const heights = new Float32Array(nv);
  const dv = new DataView(hb.buffer, hb.byteOffset, hb.byteLength);
  for (let i = 0; i < nv; i++) heights[i] = dv.getInt16(i * 2, true) / 100;

  const paint = MD.b64ToBytes(j.terrain.paint);
  if (paint.length !== nv * 3) throw new Error('Ground paint grid has the wrong size.');

  const tiles = j.tiles ? MD.b64ToBytes(j.tiles) : new Uint8Array(width * depth);
  if (tiles.length !== width * depth) throw new Error('Tile grid has the wrong size.');

  const isPiece = Array.isArray(j.origin) && j.origin.length === 2;
  const ox = isPiece ? Number(j.origin[0]) || 0 : 0;
  const oz = isPiece ? Number(j.origin[1]) || 0 : 0;

  // Preserve extra terrain channels (paint2, tint) without mutating them.
  const terrainExtra = {};
  for (const k of Object.keys(j.terrain)) {
    if (k !== 'heights' && k !== 'paint' && k !== 'custom') terrainExtra[k] = j.terrain[k];
  }
  const paint2 = j.terrain.paint2 ? MD.b64ToBytes(j.terrain.paint2) : null;
  const tint = j.terrain.tint ? MD.b64ToBytes(j.terrain.tint) : null;
  const liquid = j.liquid ? MD.b64ToBytes(j.liquid) : null;
  const custom = j.terrain.custom ? MD.b64ToBytes(j.terrain.custom) : null;

  // Preserve any top-level extra fields (liquid, etc.).
  const extra = {};
  for (const k of Object.keys(j)) {
    if (!KNOWN_PIECE_KEYS.has(k)) extra[k] = j[k];
  }

  const shiftB = (b) => {
    const c = cloneDeep(b);
    if (isPiece) { c.a = Number(c.a) - ox; c.b = Number(c.b) - oz; }
    return c;
  };
  const shiftPos = (o) => {
    const c = cloneDeep(o);
    if (isPiece) { c.x = Number(c.x) - ox; c.z = Number(c.z) - oz; }
    return c;
  };
  const shiftArea = (a) => {
    const c = cloneDeep(a);
    if (isPiece && Array.isArray(c.points)) {
      c.points = c.points.map(([x, z]) => [x - ox, z - oz]);
    }
    return c;
  };

  let start = Array.isArray(j.start) ? [j.start[0], j.start[1]] : [width >> 1, depth >> 1];
  // Some piece files store local start [64,64]; clamp safely if global.
  if (start[0] < 0 || start[0] >= width || start[1] < 0 || start[1] >= depth) {
    start = [
      Math.max(1, Math.min(width - 2, isPiece && start[0] >= ox ? start[0] - ox : width >> 1)),
      Math.max(1, Math.min(depth - 2, isPiece && start[1] >= oz ? start[1] - oz : depth >> 1)),
    ];
  }

  const map = {
    liquid: liquid && liquid.length === width * depth ? liquid : null,
    name: j.name || 'Untitled',
    width,
    depth,
    waterLevel: j.waterLevel ?? -0.32,
    start,
    heights,
    paint,
    custom: custom && custom.length === nv * 4 ? custom : null,
    tiles,
    buildings: (j.buildings || []).map(shiftB),
    objects: (j.objects || []).map(shiftPos),
    spawns: (j.spawns || []).map(shiftPos),
    areas: (j.areas || []).map(shiftArea),
    notes: j.notes || '',
    extra,
    _meta: {
      isPiece,
      piece: Array.isArray(j.piece) ? [...j.piece] : null,
      origin: isPiece ? [ox, oz] : [0, 0],
      terrainExtra,
      paint2: paint2 && paint2.length === nv * 3 ? paint2 : null,
      tint: tint && tint.length === nv * 3 ? tint : null,
      sourceFile: sourceFile || (isPiece && Array.isArray(j.piece) ? `pieces/p_${j.piece[0]}_${j.piece[1]}.json` : null),
      origWalk: j.walk || null,
    },
  };

  return map;
}

const r3 = (v) => Math.round(v * 1000) / 1000;

export function encodeOfflineMap(map, grid = null) {
  const isPiece = isWorldPiece(map);
  const [ox, oz] = getPieceOrigin(map);
  const W = map.width;
  const D = map.depth;
  const nv = (W + 1) * (D + 1);

  const hb = new Uint8Array(nv * 2);
  const dv = new DataView(hb.buffer);
  for (let i = 0; i < nv; i++) {
    dv.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(map.heights[i] * 100))), true);
  }

  const cleanObj = (o) => {
    const c = {};
    for (const [k, v] of Object.entries(o)) {
      if (k.startsWith('_') || v === undefined) continue;
      c[k] = typeof v === 'number' ? r3(v) : v;
    }
    return c;
  };

  const unshiftB = (b) => {
    const c = cleanObj(b);
    if (isPiece) { c.a = Math.round(Number(c.a) + ox); c.b = Math.round(Number(c.b) + oz); }
    return c;
  };
  const unshiftPos = (o) => {
    const c = cleanObj(o);
    if (isPiece) { c.x = r3(Number(c.x) + ox); c.z = r3(Number(c.z) + oz); }
    return c;
  };
  const unshiftArea = (a) => {
    const c = cleanObj(a);
    if (isPiece && Array.isArray(c.points)) {
      c.points = c.points.map(([x, z]) => [r3(x + ox), r3(z + oz)]);
    }
    return c;
  };

  const terrain = {
    heights: MD.bytesToB64(hb),
    paint: MD.bytesToB64(map.paint),
    ...((map._meta && map._meta.terrainExtra) || {}),
  };
  if (map.custom && map.custom.some((v) => v)) terrain.custom = MD.bytesToB64(map.custom);

  const out = {
    format: MD.FORMAT,
    version: MD.VERSION,
  };
  if (isPiece && map._meta.piece) out.piece = [...map._meta.piece];
  if (isPiece) out.origin = [ox, oz];

  out.name = map.name;
  out.width = W;
  out.depth = D;
  out.waterLevel = map.waterLevel;
  out.start = [...map.start];
  out.terrain = terrain;
  out.tiles = MD.bytesToB64(map.tiles);
  out.buildings = map.buildings.map(unshiftB);
  out.objects = map.objects.map(unshiftPos);
  out.spawns = map.spawns.map(unshiftPos);
  out.areas = map.areas.map(unshiftArea);
  out.notes = map.notes || '';

  if (map.liquid) out.liquid = MD.bytesToB64(map.liquid);

  // Preserve extra fields
  if (map.extra) {
    for (const [k, v] of Object.entries(map.extra)) {
      if (!(k in out)) out[k] = v;
    }
  }

  // Recompute the compact walk bitmask (1 bit per tile, LSB-first, matching stream.js)
  if (isPiece) {
    if (grid && grid.blocked && grid.blocked.length === W * D) {
      const bits = new Uint8Array(Math.ceil((W * D) / 8));
      for (let i = 0; i < W * D; i++) {
        if (grid.blocked[i]) bits[i >> 3] |= 1 << (i & 7);
      }
      out.walk = MD.bytesToB64(bits);
    } else if (map._meta && map._meta.origWalk) {
      out.walk = map._meta.origWalk;
    }
  }

  return out;
}
