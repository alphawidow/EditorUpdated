// Procedural 3D textured grass tuft preview layer for the Hollowmere map editor.
// Uses a shared 128x256 procedural CanvasTexture of fine multi-blade grass clumps
// with fiber streaks, dark earthy roots, warm tips, and crisp alpha cutout edges —
// all drawn in a single InstancedMesh draw call per chunk with zero saved-JSON changes.
import * as THREE from 'three';
import * as MD from './mapdata.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function hash2(x, z, seed = 0) {
  let n = Math.imul(Math.floor(x * 13) + seed * 37, 374761393) + Math.imul(Math.floor(z * 13) - seed * 17, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

let _tuftGeo = null;
let _tuftMat = null;
let _tuftTex = null;

// Paint a crisp neutral-grayscale/warm-toned 128x256 clump of 7 wispy tapered grass blades
// (neutral brightness so the live color picker & biome tint control the final hue accurately).
function getTuftTexture() {
  if (_tuftTex) return _tuftTex;
  const W = 128, H = 256;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  // 7 overlapping blades with varying heights, curves, widths & subtle warm/cool shifts
  const blades = [
    { bx: 24, bw: 15, tx: 6,   ty: 96,  cx: 18, cy: 175, shade: 0.78, warm: 0.06 },
    { bx: 40, bw: 16, tx: 22,  ty: 38,  cx: 32, cy: 150, shade: 0.94, warm: 0.02 },
    { bx: 55, bw: 18, tx: 50,  ty: 14,  cx: 54, cy: 140, shade: 1.00, warm: 0.00 },
    { bx: 68, bw: 17, tx: 80,  ty: 28,  cx: 73, cy: 145, shade: 0.92, warm: 0.08 },
    { bx: 84, bw: 16, tx: 102, ty: 56,  cx: 92, cy: 160, shade: 0.86, warm: 0.14 },
    { bx: 100, bw: 14, tx: 120, ty: 104, cx: 108, cy: 180, shade: 0.76, warm: 0.05 },
    { bx: 62, bw: 13, tx: 68,  ty: 64,  cx: 65, cy: 162, shade: 0.82, warm: 0.10 },
  ];

  // Draw back-to-front so center blades stand crisp
  for (const b of blades) {
    ctx.save();
    // Curved tapered blade polygon
    const steps = 14;
    const leftPts = [], rightPts = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const omt = 1 - t;
      const px = omt * omt * b.bx + 2 * omt * t * b.cx + t * t * b.tx;
      const py = omt * omt * H + 2 * omt * t * b.cy + t * t * b.ty;
      const halfW = b.bw * 0.5 * Math.pow(1 - t, 0.85);
      // Tiny natural width ripple so edges feel organic, never plastic
      const edge = 1 + Math.sin(t * 17 + b.bx) * 0.08;
      leftPts.push([px - halfW * edge, py]);
      rightPts.push([px + halfW * edge, py]);
    }

    ctx.beginPath();
    ctx.moveTo(leftPts[0][0], leftPts[0][1]);
    for (let i = 1; i < leftPts.length; i++) ctx.lineTo(leftPts[i][0], leftPts[i][1]);
    for (let i = rightPts.length - 1; i >= 0; i--) ctx.lineTo(rightPts[i][0], rightPts[i][1]);
    ctx.closePath();

    // Rich root-to-tip gradient (dark grounded soil base -> natural mid -> sunlit slightly warm tip)
    const grad = ctx.createLinearGradient(b.bx, H, b.tx, b.ty);
    const r0 = Math.round(78 * b.shade), g0 = Math.round(80 * b.shade), bl0 = Math.round(64 * b.shade);
    const r1 = Math.round((192 + b.warm * 42) * b.shade), g1 = Math.round((196 + b.warm * 14) * b.shade), bl1 = Math.round((166 - b.warm * 24) * b.shade);
    const r2 = Math.round((242 + b.warm * 13) * b.shade), g2 = Math.round((242 - b.warm * 10) * b.shade), bl2 = Math.round((202 - b.warm * 38) * b.shade);
    grad.addColorStop(0.0, `rgb(${r0},${g0},${bl0})`);
    grad.addColorStop(0.28, `rgb(${Math.round((r0 + r1) * 0.5)},${Math.round((g0 + g1) * 0.5)},${Math.round((bl0 + bl1) * 0.5)})`);
    grad.addColorStop(0.68, `rgb(${r1},${g1},${bl1})`);
    grad.addColorStop(1.0, `rgb(${Math.min(255, r2)},${Math.min(255, g2)},${Math.min(255, bl2)})`);
    ctx.fillStyle = grad;
    ctx.fill();

    // Subtle longitudinal fiber lines + midrib vein for close-up crispness
    ctx.clip();
    ctx.strokeStyle = 'rgba(30, 32, 22, 0.28)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(b.bx, H);
    ctx.quadraticCurveTo(b.cx, b.cy, b.tx, b.ty);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 250, 220, 0.16)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(b.bx + 2.2, H);
    ctx.quadraticCurveTo(b.cx + 1.5, b.cy, b.tx + 0.5, b.ty);
    ctx.stroke();

    for (let s = -2; s <= 2; s++) {
      if (s === 0) continue;
      ctx.strokeStyle = s % 2 ? 'rgba(25, 28, 18, 0.14)' : 'rgba(240, 240, 210, 0.12)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(b.bx + s * 2.1, H);
      ctx.quadraticCurveTo(b.cx + s * 1.4, b.cy, b.tx + s * 0.3, b.ty);
      ctx.stroke();
    }
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  _tuftTex = tex;
  return tex;
}

// 3 crossed slightly-curved grass clump cards per tuft (12 triangles total per tuft, full 360° volume)
function getTuftGeometry() {
  if (_tuftGeo) return _tuftGeo;
  const pos = [];
  const norm = [];
  const uv = [];

  const angles = [0, Math.PI / 3, (Math.PI * 2) / 3];
  const halfW = 0.34;
  const midH = 0.34;
  const topH = 0.66;
  const bend = 0.08;

  const pushTri = (p0, u0, p1, u1, p2, u2, n) => {
    pos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    uv.push(u0[0], u0[1], u1[0], u1[1], u2[0], u2[1]);
    norm.push(n[0], n[1], n[2], n[0], n[1], n[2], n[0], n[1], n[2]);
  };

  for (let k = 0; k < angles.length; k++) {
    const a = angles[k];
    const ca = Math.cos(a), sa = Math.sin(a);
    const dir = k % 2 === 0 ? 1 : -1;
    // Perpendicular bend normal
    const bx = -sa * bend * dir, bz = ca * bend * dir;

    const bl = [-ca * halfW, 0, -sa * halfW];
    const br = [ca * halfW, 0, sa * halfW];
    const ml = [-ca * halfW + bx * 0.32, midH, -sa * halfW + bz * 0.32];
    const mr = [ca * halfW + bx * 0.32, midH, sa * halfW + bz * 0.32];
    const tl = [-ca * halfW + bx, topH, -sa * halfW + bz];
    const tr = [ca * halfW + bx, topH, sa * halfW + bz];

    // Upward-biased normal so grass blends warmly with terrain sun & hemisphere fill (no harsh dark side!)
    const n = [-sa * 0.25, 0.96, ca * 0.25];

    // Bottom segment
    pushTri(bl, [0, 0], br, [1, 0], mr, [1, 0.5], n);
    pushTri(bl, [0, 0], mr, [1, 0.5], ml, [0, 0.5], n);
    // Top segment
    pushTri(ml, [0, 0.5], mr, [1, 0.5], tr, [1, 1], n);
    pushTri(ml, [0, 0.5], tr, [1, 1], tl, [0, 1], n);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  _tuftGeo = geo;
  return geo;
}

export function getTuftMaterial(baseHex = '#536b32') {
  if (!_tuftMat) {
    _tuftMat = new THREE.MeshLambertMaterial({
      color: new THREE.Color(baseHex),
      map: getTuftTexture(),
      alphaTest: 0.42,
      side: THREE.DoubleSide,
    });
  }
  return _tuftMat;
}

// Instant live tint change from the HUD color picker (zero geometry rebuild!)
export function setGrassTintColor(hex) {
  const mat = getTuftMaterial();
  mat.color.set(hex);
  mat.needsUpdate = false;
}

function sampleRGB(arr, W, D, x, z, out) {
  const W1 = W + 1;
  const fx = clamp(x, 0, W), fz = clamp(z, 0, D);
  const x0 = Math.min(W - 1, fx | 0), z0 = Math.min(D - 1, fz | 0);
  const tx = fx - x0, tz = fz - z0;
  const i00 = (z0 * W1 + x0) * 3;
  const i10 = i00 + 3;
  const i01 = i00 + W1 * 3;
  const i11 = i01 + 3;
  const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
  out[0] = arr[i00] * w00 + arr[i10] * w10 + arr[i01] * w01 + arr[i11] * w11;
  out[1] = arr[i00 + 1] * w00 + arr[i10 + 1] * w10 + arr[i01 + 1] * w01 + arr[i11 + 1] * w11;
  out[2] = arr[i00 + 2] * w00 + arr[i10 + 2] * w10 + arr[i01 + 2] * w01 + arr[i11 + 2] * w11;
}

function insideAnyBuilding(buildings, x, z, pad = 0.4) {
  if (!buildings || !buildings.length) return false;
  for (let i = 0; i < buildings.length; i++) {
    const B = buildings[i];
    if (x >= B.a + 0.5 - pad && x <= B.a + 0.5 + B.w + pad && z >= B.b + 0.5 - pad && z <= B.b + 0.5 + B.d + pad) {
      return true;
    }
  }
  return false;
}

// Cache sampled 2D pixel buffers from Three.js textures (grass.jpg, dirt.jpg) so each tuft can match the ground right below it.
const _texCache = new WeakMap();
function sampleTextureUV(tex, u, v, out) {
  if (!tex || !tex.image) { out[0] = out[1] = out[2] = 0.5; return; }
  let rec = _texCache.get(tex);
  if (!rec) {
    try {
      const img = tex.image;
      const w = Math.min(256, img.naturalWidth || img.width || 0);
      const h = Math.min(256, img.naturalHeight || img.height || 0);
      if (!w || !h) { out[0] = out[1] = out[2] = 0.5; return; }
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      rec = { w, h, data: ctx.getImageData(0, 0, w, h).data };
      _texCache.set(tex, rec);
    } catch {
      out[0] = out[1] = out[2] = 0.5;
      return;
    }
  }
  const uu = ((u % 1) + 1) % 1;
  const vv = ((v % 1) + 1) % 1;
  const px = Math.min(rec.w - 1, (uu * rec.w) | 0);
  const py = Math.min(rec.h - 1, ((1 - vv) * rec.h) | 0);
  const idx = (py * rec.w + px) * 4;
  // Convert sRGB bytes -> linear space (matching Three.js shader pipeline!)
  const toLin = (b) => Math.pow(b / 255, 2.2);
  out[0] = toLin(rec.data[idx]);
  out[1] = toLin(rec.data[idx + 1]);
  out[2] = toLin(rec.data[idx + 2]);
}

export function buildGrassMesh(map, { offsetX = 0, offsetZ = 0, density = 1, baseHex = '#536b32', matchGround = false, groundTextures = null } = {}) {
  if (!map || !map.paint || !map.heights) return null;
  const W = map.width, D = map.depth;
  const p = map.paint;
  const p2 = map._meta && map._meta.paint2;
  const tt = map._meta && map._meta.tint;
  const liq = map._meta && map._meta.liquid;
  const wl = map.waterLevel ?? -0.32;

  const subStep = density >= 1 ? 0.58 : 0.78;
  const tmpP = [0, 0, 0];
  const tmpP2 = [0, 0, 0];
  const tmpT = [128, 128, 128];
  const tmpG = [0.2, 0.3, 0.1];
  const tmpD = [0.25, 0.18, 0.1];

  const useTexMatch = !!(matchGround && groundTextures && groundTextures.grass);
  const matrices = [];
  const colors = [];

  const dummy = new THREE.Object3D();

  for (let gz = 0.25; gz < D - 0.25; gz += subStep) {
    for (let gx = 0.25; gx < W - 0.25; gx += subStep) {
      const h1 = hash2(gx, gz, 11);
      const h2 = hash2(gx, gz, 29);
      const h3 = hash2(gx, gz, 47);

      const x = gx + (h1 - 0.5) * subStep * 0.94;
      const z = gz + (h2 - 0.5) * subStep * 0.94;
      if (x < 0.2 || z < 0.2 || x > W - 0.2 || z > D - 0.2) continue;

      const tx = Math.min(W - 1, Math.max(0, x | 0));
      const tz = Math.min(D - 1, Math.max(0, z | 0));
      if (liq && liq[tz * W + tx] > 0) continue;

      const y = MD.heightAt(map, x, z);
      if (y < wl + 0.08) continue;

      const hx = MD.heightAt(map, Math.min(W, x + 0.6), z) - MD.heightAt(map, Math.max(0, x - 0.6), z);
      const hz = MD.heightAt(map, x, Math.min(D, z + 0.6)) - MD.heightAt(map, x, Math.max(0, z - 0.6));
      if (Math.abs(hx) + Math.abs(hz) > 0.72) continue;

      if (insideAnyBuilding(map.buildings, x, z, 0.35)) continue;

      sampleRGB(p, W, D, x, z, tmpP);
      const dirt = tmpP[0] / 255;
      const cobble = tmpP[1] / 255;
      const sand = tmpP[2] / 255;

      let rock = 0, snow = 0, ash = 0;
      if (p2) {
        sampleRGB(p2, W, D, x, z, tmpP2);
        rock = tmpP2[0] / 255;
        snow = tmpP2[1] / 255;
        ash = tmpP2[2] / 255;
      }

      let own = 0;
      if (map.custom) { const c = (tz * (W + 1) + tx) * 4; own = (map.custom[c] + map.custom[c + 1] + map.custom[c + 2] + map.custom[c + 3]) / 255; }
      const grassCover = clamp(1 - own * 1.5 - dirt * 1.35 - cobble * 1.5 - sand * 1.3 - rock * 1.25 - snow * 1.4 - ash * 1.35, 0, 1);
      if (grassCover < 0.22) continue;

      const shade = 0.5 + 0.5 * Math.sin(x * 0.3 + Math.cos(z * 0.22) * 2) * Math.cos(z * 0.27);
      const lush = clamp(1 - shade, 0, 1);

      const prob = clamp((grassCover - 0.2) * 0.95 * (0.30 + lush * 0.70), 0, 0.86) * density;
      if (h3 > prob) continue;

      const hScale = (0.46 + lush * 0.78) * (0.55 + grassCover * 0.55) * (0.76 + hash2(x, z, 71) * 0.54);
      const wScale = (0.78 + hash2(x, z, 83) * 0.54) * (0.82 + lush * 0.30);

      dummy.position.set(x, y - 0.035, z);
      dummy.rotation.set(
        (hash2(x, z, 101) - 0.5) * 0.24,
        hash2(x, z, 113) * Math.PI * 2,
        (hash2(x, z, 127) - 0.5) * 0.24
      );
      dummy.scale.set(wScale, hScale, wScale);
      dummy.updateMatrix();
      matrices.push(dummy.matrix.clone());

      // Local biome tint (same formula as editor.js biome terrain shader!)
      let tr = 1, tg = 1, tb = 1;
      if (tt) {
        sampleRGB(tt, W, D, x, z, tmpT);
        tr = clamp(tmpT[0] / 128, 0.55, 1.6);
        tg = clamp(tmpT[1] / 128, 0.55, 1.6);
        tb = clamp(tmpT[2] / 128, 0.55, 1.6);
      }

      if (useTexMatch) {
        // Sample the EXACT ground texture color right below this tuft (matching world.js UV = x/2.2, z/2.2)
        const u = x / 2.2, v = z / 2.2;
        sampleTextureUV(groundTextures.grass, u, v, tmpG);
        if (groundTextures.dirt) sampleTextureUV(groundTextures.dirt, u * 1.3, v * 1.3, tmpD);
        const shadeGround = 0.82 + shade * 0.30; // mix(0.82, 1.12, shade)
        let gr = tmpG[0] * shadeGround * (1 + (tr - 1) * 0.72);
        let gg = tmpG[1] * shadeGround * (1 + (tg - 1) * 0.72);
        let gb = tmpG[2] * shadeGround * (1 + (tb - 1) * 0.72);
        if (groundTextures.dirt && dirt > 0.01) {
          gr = gr + (tmpD[0] - gr) * dirt;
          gg = gg + (tmpD[1] - gg) * dirt;
          gb = gb + (tmpD[2] - gb) * dirt;
        }
        // Slight organic brightness jitter (+ gentle lift since texture midtone averages ~0.76)
        const lift = 1.28 * (0.88 + hash2(x, z, 149) * 0.24);
        colors.push(clamp(gr * lift, 0.02, 1.5), clamp(gg * lift, 0.02, 1.5), clamp(gb * lift, 0.02, 1.5));
      } else {
        const shadeMul = (0.68 + shade * 0.34) * (0.84 + hash2(x, z, 149) * 0.32);
        const dryMix = clamp(dirt * 0.45 + (1 - lush) * 0.14, 0, 0.55);
        const mr = (1.0 + dryMix * 0.22) * (1 + (tr - 1) * 0.55) * shadeMul;
        const mg = (1.0 - dryMix * 0.04) * (1 + (tg - 1) * 0.55) * shadeMul;
        const mb = (1.0 - dryMix * 0.16) * (1 + (tb - 1) * 0.55) * shadeMul;
        colors.push(clamp(mr, 0.25, 1.35), clamp(mg, 0.25, 1.35), clamp(mb, 0.20, 1.35));
      }
    }
  }

  if (!matrices.length) return null;

  const mat = getTuftMaterial(useTexMatch ? '#ffffff' : baseHex);
  mat.color.set(useTexMatch ? '#ffffff' : baseHex);
  const im = new THREE.InstancedMesh(getTuftGeometry(), mat, matrices.length);
  const c = new THREE.Color();
  for (let i = 0; i < matrices.length; i++) {
    im.setMatrixAt(i, matrices[i]);
    c.setRGB(colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]);
    im.setColorAt(i, c);
  }
  im.instanceMatrix.needsUpdate = true;
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.computeBoundingSphere();
  im.receiveShadow = true;
  im.castShadow = false;
  im.position.set(offsetX, 0, offsetZ);
  im.userData.sharedGeo = true;
  im.userData.tuftCount = matrices.length;
  return im;
}
