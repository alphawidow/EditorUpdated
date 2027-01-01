// Free transform: drag handles on a block's corners and sides to pull it into any shape.
import * as THREE from 'three';
import * as B from './blocks.js';

let live = null;
export const isOn = (o) => !!live && live.ctx.target === o;
export function stop() {
  if (!live) return;
  cancelAnimationFrame(live.raf);
  live.els.forEach((el) => el.remove());
  live.ctx.scene.remove(live.lines);
  live.lines.geometry.dispose();
  if (live.ghost) { live.ctx.scene.remove(live.ghost); live.ghost.geometry.dispose(); }
  live = null;
  document.getElementById('ft-style')?.remove();
}
// corner number = 1 if right, + 2 if top, + 4 if front (the same numbering blocks.js uses)
const SIDES = [1, 2, 4].flatMap((bit) => [false, true].map((high) => ({ axis: bit === 1 ? 0 : bit === 2 ? 1 : 2, corners: [0, 1, 2, 3, 4, 5, 6, 7].filter((c) => !!(c & bit) === high), out: high ? 1 : -1 })));
const EDGES = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((c) => [1, 2, 4].filter((bit) => !(c & bit)).map((bit) => [c, c | bit]));

export function start(ctx) {
  stop();
  const { target, world, scene, cvs } = ctx;
  const style = document.createElement('style');
  style.id = 'ft-style';
  style.textContent = '.ft{position:fixed;width:13px;height:13px;margin:-7px 0 0 -7px;background:#f0c060;border:2px solid #2a1a08;cursor:grab;z-index:20;touch-action:none}.ft.side{background:#fff;border-radius:50%}';
  document.head.appendChild(style);
  const lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#ffe9a8', depthTest: false, transparent: true, toneMapped: false, fog: false }));
  lines.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(EDGES.length * 6), 3));
  lines.renderOrder = 6; lines.frustumCulled = false; scene.add(lines);
  live = { ctx, lines, els: [], raf: 0, draft: null, ghost: null };

  const block = () => B.parseBlock(target.model);
  const cornersNow = () => live.draft || (block().corners ? block().corners.map((v) => v.slice()) : Array.from({ length: 8 }, () => [0, 0, 0]));
  const matrix = () => world.objMatrix(target);
  const cornerAt = (i, b, corners, m) => new THREE.Vector3((i & 1 ? 0.5 : -0.5) * b.w + corners[i][0], (i & 2 ? b.h : 0) + corners[i][1], (i & 4 ? 0.5 : -0.5) * b.d + corners[i][2]).applyMatrix4(m);
  const handleAt = (h, pts) => (h.side ? h.side.corners.reduce((sum, c) => sum.add(pts[c]), new THREE.Vector3()).multiplyScalar(0.25) : pts[h.corner].clone());

  // a see-through copy of the new shape while you drag
  function preview(b, corners) {
    const pos = B.blockPositions({ ...b, corners, cuts: null, clip: null });
    if (!live.ghost) { live.ghost = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: '#ffd36a', transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide })); live.ghost.matrixAutoUpdate = false; scene.add(live.ghost); }
    live.ghost.geometry.dispose();
    live.ghost.geometry = new THREE.BufferGeometry();
    live.ghost.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    live.ghost.geometry.computeBoundingSphere();
    live.ghost.matrix.copy(matrix()); live.ghost.matrixWorldNeedsUpdate = true;
    ctx.need();
  }

  function drag(e, h, el) {
    e.preventDefault(); e.stopPropagation();
    if (e.button !== 0) return;
    const b = block(), before = cornersNow(), m = matrix(), inv = m.clone().invert();
    const grabbed = handleAt(h, before.map((_, i) => cornerAt(i, b, before, m)));
    const sx = e.clientX, sy = e.clientY;
    let upright = null, flat = null, moved = false;
    el.setPointerCapture(e.pointerId);
    const mv = (ev) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
      moved = true;
      const corners = before.map((v) => v.slice());
      const ray = ctx.setRay(ev);
      let move; // in the block's own directions, in metres
      if (h.side) { // a side only moves straight in or out
        const axis = new THREE.Vector3().setComponent(h.side.axis, 1).transformDirection(m);
        const p0 = ctx.toScreen(grabbed.x, grabbed.y, grabbed.z), p1 = ctx.toScreen(grabbed.x + axis.x, grabbed.y + axis.y, grabbed.z + axis.z);
        const vx = p1[0] - p0[0], vy = p1[1] - p0[1], len = vx * vx + vy * vy;
        if (len < 25) return; // pointing straight at the camera: turn the view first
        const metres = ((ev.clientX - sx) * vx + (ev.clientY - sy) * vy) / len;
        const to = grabbed.clone().addScaledVector(axis, metres).applyMatrix4(inv), from = grabbed.clone().applyMatrix4(inv);
        move = [0, 0, 0]; move[h.side.axis] = to.getComponent(h.side.axis) - from.getComponent(h.side.axis);
      } else {
        const normal = ev.shiftKey ? ray.ray.direction.clone().setY(0).normalize() : new THREE.Vector3(0, 1, 0);
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, grabbed), q = ray.ray.intersectPlane(plane, new THREE.Vector3());
        if (!q || q.distanceTo(grabbed) > 25) return;
        if (ev.shiftKey) { if (!upright) upright = { from: q.y, keep: flat || new THREE.Vector3() }; q.set(grabbed.x + upright.keep.x, grabbed.y + (q.y - upright.from), grabbed.z + upright.keep.z); }
        else { upright = null; flat = q.clone().sub(grabbed); }
        const to = q.applyMatrix4(inv), from = grabbed.clone().applyMatrix4(inv);
        move = [to.x - from.x, to.y - from.y, to.z - from.z];
      }
      const who = h.side ? h.side.corners : [h.corner];
      const step = ev.altKey ? 0.001 : 0.05;
      for (const c of who) for (let a = 0; a < 3; a++) corners[c][a] = Math.round(Math.max(-10, Math.min(10, before[c][a] + Math.round(move[a] / step) * step)) * 1000) / 1000;
      live.draft = corners;
      preview(b, corners);
    };
    const up = async () => {
      el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      if (!live) return;
      if (live.ghost) { scene.remove(live.ghost); live.ghost.geometry.dispose(); live.ghost = null; }
      const done = live.draft;
      if (moved && done) await ctx.apply(done);
      if (live) live.draft = null;
      ctx.need();
    };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  }

  const handles = [...[0, 1, 2, 3, 4, 5, 6, 7].map((corner) => ({ corner })), ...SIDES.map((side) => ({ side }))];
  for (const h of handles) {
    const el = document.createElement('div');
    el.className = h.side ? 'ft side' : 'ft';
    el.title = h.side ? 'Drag to push or pull this side' : 'Drag to move this corner. Shift: up and down.';
    el.addEventListener('pointerdown', (e) => drag(e, h, el));
    document.body.appendChild(el);
    live.els.push(el);
  }
  const tick = () => {
    if (!live) return;
    if (!ctx.stillOn()) { stop(); ctx.need(); return; }
    let b;
    try { b = block(); } catch { stop(); return; }
    const m = matrix(), corners = cornersNow(), pts = corners.map((_, i) => cornerAt(i, b, corners, m)), r = cvs.getBoundingClientRect();
    const p = lines.geometry.attributes.position;
    EDGES.forEach(([a, z], i) => { p.setXYZ(i * 2, pts[a].x, pts[a].y, pts[a].z); p.setXYZ(i * 2 + 1, pts[z].x, pts[z].y, pts[z].z); });
    p.needsUpdate = true;
    handles.forEach((h, i) => {
      const at = handleAt(h, pts), [x, y, seen] = ctx.toScreen(at.x, at.y, at.z), el = live.els[i];
      el.style.display = seen && x > r.left && x < r.right && y > r.top && y < r.bottom ? '' : 'none';
      el.style.left = x + 'px'; el.style.top = y + 'px';
    });
    const key = pts.map((v) => v.x.toFixed(2) + v.y.toFixed(2)).join();
    if (key !== live.key) { live.key = key; ctx.need(); }
    live.raf = requestAnimationFrame(tick);
  };
  tick();
}
