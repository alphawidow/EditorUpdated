import { H } from './hub.js';
import { P, W, takeLootItem, takeNearbyLootAll, lootName } from './game.js';

const RADIUS = 6;
let root = null, toggle = null, lastHTML = '', isOpen = true, lastCount = 0;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function nearby() {
  return W.loot.filter((L) => Math.max(Math.abs(L.tx - P.e.tx), Math.abs(L.tz - P.e.tz)) <= RADIUS)
    .sort((a, b) => Math.hypot(a.tx - P.e.tx, a.tz - P.e.tz) - Math.hypot(b.tx - P.e.tx, b.tz - P.e.tz));
}
function grouped(piles) {
  const byId = new Map();
  for (const L of piles) for (const [id, qty] of L.items) {
    if (!byId.has(id)) byId.set(id, { id, qty: 0, piles: [] });
    const entry = byId.get(id); entry.qty += qty; entry.piles.push(L);
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}
// Keep the button just above the chat, whatever size the window is, and let the list open above the button.
function place() {
  const chat = document.getElementById('chat'), c = chat && chat.getBoundingClientRect();
  if (!c || !c.height) return; // no chat on screen: the stylesheet's own place is used
  const above = Math.round(innerHeight - c.top) + 8;
  toggle.style.left = root.style.left = Math.round(c.left) + 'px';
  toggle.style.bottom = above + 'px';
  root.style.top = 'auto'; root.style.transform = 'none';
  root.style.bottom = above + 43 + 'px';
  root.style.maxHeight = Math.max(150, Math.min(440, Math.round(c.top) - 66)) + 'px';
}
function render() {
  if (!root || !H.S || !P.e) return;
  const entries = grouped(nearby());
  lastCount = entries.length;
  toggle.textContent = 'Ground loot (' + entries.length + ')';
  toggle.hidden = !entries.length;
  const html = entries.length
    ? '<header class="lootpanel-head"><span>Ground loot <b>' + entries.length + '</b></span><span class="lootpanel-range">Nearby</span><button class="lootpanel-close" type="button" data-loot-close aria-label="Close ground loot" title="Close">×</button></header>'
      + '<div class="lootpanel-list">' + entries.map(({ id, qty }) => '<button class="lootpanel-item" data-loot-id="' + esc(id) + '" title="Take ' + esc(lootName(id, qty)) + '">' + H.ui.ico(id.replace(/^slip:/, '')) + '<span>' + esc(id.startsWith('slip:') ? lootName(id, qty) : (id === 'coins' ? 'Coins' : lootName(id, 1).replace(/^(a|an) /, '').replace(/^./, (c) => c.toUpperCase()))) + '</span><b class="lootpanel-qty">' + qty.toLocaleString() + '</b></button>').join('') + '</div>'
      + '<button class="lootpanel-all" data-loot-all>Loot all</button>'
    : '';
  if (html !== lastHTML) { root.innerHTML = html; lastHTML = html; }
  root.hidden = !entries.length || !isOpen;
  place();
}
export function mountLootPanel() {
  root = document.createElement('aside'); root.id = 'ground-loot'; root.className = 'frame'; root.setAttribute('aria-label', 'Ground loot');
  toggle = document.createElement('button'); toggle.id = 'ground-loot-toggle'; toggle.type = 'button'; toggle.textContent = 'Ground loot'; toggle.setAttribute('aria-label', 'Open ground loot');
  document.getElementById('ui').append(root, toggle);
  toggle.addEventListener('click', () => { isOpen = true; render(); });
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-loot-close]')) { isOpen = false; render(); return; }
    if (e.target.closest('[data-loot-all]')) { takeNearbyLootAll(RADIUS); lastHTML = ''; render(); return; }
    const b = e.target.closest('[data-loot-id]'); if (!b) return;
    const id = b.dataset.lootId;
    // Take the selected item from every nearby tile, not just the first pile.
    for (const L of nearby()) if (L.items.some((it) => it[0] === id) && !takeLootItem(L, id)) break;
    lastHTML = ''; render();
  });
  addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'g' || e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
    const target = e.target;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    e.preventDefault(); isOpen = !isOpen; render();
  });
  addEventListener('resize', place);
  render(); setInterval(render, 350);
}
