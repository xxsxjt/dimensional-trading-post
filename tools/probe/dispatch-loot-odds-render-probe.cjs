/* 探针 D79-c：派遣面板上的「件数 / 稀有 / 稀有槽失效」文案。
 *
 * 用法：node tools/probe/dispatch-loot-odds-render-probe.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

function makeNode(tag) {
  const n = {
    tag: tag || 'div', className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {},
    __handlers: {},
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
    addEventListener(t, cb) { (n.__handlers[t] || (n.__handlers[t] = [])).push(cb); },
    setAttribute(k, v) { n.attributes[k] = String(v); }, getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {},
    get firstChild() { return n.children[0] || null; }
  };
  Object.defineProperty(n, 'textContent', {
    get() { return n.children.map(c => c && c.textContent != null ? c.textContent : '').join(''); },
    set(v) { n.children = (v === '' ? [] : [{textContent: String(v), tag: '#text'}]); }
  });
  n.classList = {add() {}, remove() {}, contains() { return false; }, toggle() {}};
  return n;
}
function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function createSession(seed) {
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}), body: makeNode('body'),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage: {
    getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k)}};
  const math = Object.create(Math); math.random = makeRnd(0x5eed77);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  ['renderGrid', 'renderItemDetail', 'renderCounter', 'renderLootClaim', 'renderBaseView']
    .forEach(k => { realUI[k] = function () {}; });
  const __real = realUI.renderDispatchPanel;
  realUI.renderDispatchPanel = function (n, d, cb) {
    callbacks.dispatch = cb; callbacks.dispatchData = d;
    __real.call(realUI, n, d, cb);
  };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks, state: () => window.WastelandShop.getState()};
}
function scene(tags, worldId, npcList) {
  const s = createSession();
  const live = s.state();
  live.worldId = worldId || 'wasteland_nuclear';
  live.gold = 100000;
  live.playerSkill = live.playerSkill || {identify: {}, negotiate: 0};
  live.playerSkill.health = 100;
  live.baseState = live.baseState || {};
  live.baseState.fixedSlots = live.baseState.fixedSlots || {};
  live.baseState.fixedSlots.power = {installed: true, level: 1, fuel: 999};
  live.activeView = 'base';
  live.todayNPCs = npcList || [{
    id: 'npc_0', name: '老山猫', label: '拾荒者', intel: false, dispatched: false, activated: false,
    budget: 1000, wants: [], worldId: live.worldId, offers: [], tags: tags || []
  }];
  live.dispatches = [];
  live.gameOver = null;
  live.worldLocked = false;
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-base').onclick();
  return sess;
}
function tierMetas(sess) {
  const host = makeNode('div');
  sess.window.WastelandUI.renderDispatchPanel(host, sess.callbacks.dispatchData, sess.callbacks.dispatch);
  const rows = [];
  (function walk(n) {
    if (!n) return;
    if (n.className && String(n.className).indexOf('wl-dispatch__dest-meta') >= 0) rows.push(n.textContent || '');
    (n.children || []).forEach(walk);
  })(host);
  return rows;
}

console.log('══ 探针 D79-c：件数 / 稀有 / 稀有槽专长失效 ══\n');

const cases = [
  {title: '废土 · 无标签', tags: [], world: 'wasteland_nuclear'},
  {title: '废土 · 「搜索:电子」（禁区稀有池没有电子）', tags: ['搜索:电子'], world: 'wasteland_nuclear'},
  {title: '废土 · 「搜索:医疗」（禁区稀有池有血清/手术包）', tags: ['搜索:医疗'], world: 'wasteland_nuclear'},
  {title: '宗门 · 无标签', tags: [], world: 'xianxia_sect'}
];

cases.forEach(function (c) {
  console.log('── ' + c.title + ' ──');
  const s = scene(c.tags, c.world);
  const rows = tierMetas(s);
  rows.forEach(r => console.log('  ' + r));
  console.log('');
});

console.log('── 在途队伍那一行（等待期）──');
{
  const s = scene([], 'wasteland_nuclear');
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, s.callbacks.dispatchData, s.callbacks.dispatch);
  const rows = [];
  (function walk(n) {
    if (!n) return;
    if (n.className && String(n.className).indexOf('wl-dispatch-row__count') >= 0) rows.push(n.textContent || '');
    (n.children || []).forEach(walk);
  })(host);
  console.log('  （还没派出，所以是空的）', rows.length ? rows.join(' | ') : '');
}
console.log('');
console.log('  ↑ 期待每行都含：件数（1-3 件 / 固定 N 件）· 稀有货 X-Y%');
