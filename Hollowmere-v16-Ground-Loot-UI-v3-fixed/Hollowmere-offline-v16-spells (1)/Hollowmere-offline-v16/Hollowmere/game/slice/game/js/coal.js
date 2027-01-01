// The coal bag, the Great Forge's fee, and coffers (coins left with someone to pay for things as you go).
import { H } from './hub.js';
import { DATA, lvOf } from './data.js';
import { P, addItem, removeItem, invCount, freeSlots } from './game.js';

export const BAG = 'coal_bag', BAG_MAX = 108;
// Numbers you might want to change. Coins are the amounts you see in the game.
export const BAG_PRICE = 150000, BAG_SMITHING = 50, BAG_BARS = 200; // bars smelted at the Great Forge before Hal trusts you with one
export const FORGE_FEE = { bronze_bar: 10, iron_bar: 15, silver_bar: 20, steel_bar: 40, gold_bar: 40, cobalt_bar: 150, starmetal_bar: 300 };

const S = () => H.S;
const say = (t, k = 'game', c = '') => H.ui.say(t, k, c);
const refresh = () => { H.ui.renderPage(); H.ui.refreshBank(); };

// ---------- the bag
export const inBag = () => S().coalBag || 0;
export const carrying = () => S().inv.some((x) => x && x[0] === BAG);
export const owns = () => carrying() || S().bank.some((x) => x[0] === BAG && x[1] > 0) || (S().chest || []).some((x) => x[0] === BAG);
const room = () => BAG_MAX - inBag();
const full = () => { say('Your coal bag is already full (' + BAG_MAX + ').'); return false; };
export function fillFromPack() {
  if (!room()) return full();
  const n = removeItem('coal', Math.min(room(), invCount('coal')));
  if (!n) { say('You have no coal in your pack.', 'game', 'bad'); return false; }
  S().coalBag = inBag() + n; say('You put ' + n + ' coal in the bag. It holds ' + inBag() + '.'); refresh(); return true;
}
export function fillFromBank() {
  if (!room()) return full();
  const i = S().bank.findIndex((x) => x[0] === 'coal' && x[1] > 0);
  if (i < 0) { say('There is no coal in your bank.', 'game', 'bad'); return false; }
  const row = S().bank[i], n = Math.min(room(), row[1]);
  S().coalBag = inBag() + n; row[1] -= n; if (!row[1] && S().bankKeep === false) S().bank.splice(i, 1);
  say('You fill the bag with ' + n + ' coal from your bank. It holds ' + inBag() + '.'); refresh(); return true;
}
export function emptyToBank() {
  if (!inBag()) return say('The bag is empty.');
  const n = inBag(); S().coalBag = 0; H.ui.bankAdd('coal', n); say('You empty ' + n + ' coal into your bank.'); refresh();
}
export function emptyToPack() {
  if (!inBag()) return say('The bag is empty.');
  const got = addItem('coal', Math.min(inBag(), freeSlots()));
  if (!got) return say('Your pack is full.', 'game', 'bad');
  S().coalBag = inBag() - got; say('You take ' + got + ' coal out. The bag holds ' + inBag() + '.'); refresh();
}
export const check = () => say('Your coal bag holds ' + inBag() + ' of ' + BAG_MAX + ' coal.');
// why Hal won't sell you one yet, or ''
export function bagRefusal() {
  if (owns()) return 'You already have a coal bag.';
  if (lvOf(S().xp.smithing) < BAG_SMITHING) return 'Hal: "Come back when your Smithing is ' + BAG_SMITHING + '."';
  const done = S().stats.forged || 0;
  if (done < BAG_BARS) return 'Hal: "Smelt ' + BAG_BARS + ' bars in my forge first. You\'re at ' + done + '."';
  return '';
}

// ---------- coffers
export const coffer = (key) => (S().coffers && S().coffers[key]) || 0;
export function cofferAdd(key, n) { S().coffers = { ...S().coffers, [key]: coffer(key) + n }; }
export function cofferTake(key, n) { if (coffer(key) < n) return false; cofferAdd(key, -n); return true; }
const NAMES = { greatforge: ['Forge coffer', 'Hal takes his fee from this for every bar his forge smelts.'] };
export function openCoffer(key, title, blurb) {
  const [t, b] = title ? [title, blurb] : NAMES[key];
  const held = invCount('coins'), have = coffer(key);
  const btn = (id, label, off) => '<button class="btn small" id="' + id + '"' + (off ? ' disabled' : '') + '>' + label + '</button>';
  H.ui.win('confirm', t, '<p>' + b + '</p><p>In the coffer: <b>' + have.toLocaleString() + ' coins</b><br>In your pack: ' + held.toLocaleString() + ' coins</p>'
    + '<form class="xbox" onsubmit="return false"><input id="cofamt" type="number" min="1" inputmode="numeric" placeholder="How many coins" aria-label="How many coins"></form>'
    + '<div class="bbar">' + btn('cofin', 'Put in', !held) + btn('cofinall', 'Put in all', !held) + '<span class="grow"></span>' + btn('cofout', 'Take out', !have) + btn('cofoutall', 'Take all', !have) + '</div>', { label: t });
  const $ = (id) => document.getElementById(id), typed = () => Math.floor(+$('cofamt').value) || 0;
  const again = () => { H.ui.renderPage(); openCoffer(key, t, b); };
  const put = (n) => { n = Math.min(n, invCount('coins')); if (n > 0) { removeItem('coins', n); cofferAdd(key, n); again(); } };
  const take = (n) => { n = Math.min(n, coffer(key)); if (n <= 0) return; if (!addItem('coins', n)) return say('Your pack is full. Free one space for the coins.', 'game', 'bad'); cofferAdd(key, -n); again(); };
  $('cofin').onclick = () => (typed() > 0 ? put(typed()) : say('Type how many first.'));
  $('cofinall').onclick = () => put(Infinity);
  $('cofout').onclick = () => (typed() > 0 ? take(typed()) : say('Type how many first.'));
  $('cofoutall').onclick = () => take(Infinity);
}
