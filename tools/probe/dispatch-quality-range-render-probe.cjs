/* 探针 D78-b：看一眼派遣面板上**实际渲染出来**的品质文字。
 *
 * 目的：契约测试断言的是「有没有」，这个探针把真实文案打出来，
 * 人工确认读起来是不是人话、是不是跟机制对得上。
 *
 * 用法：node tools/probe/dispatch-quality-range-render-probe.cjs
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

console.log('══ 探针 D78-b：派遣面板上的品质文案 ══\n');

const cases = [
  {title: '废土 · 「可靠」(+1 级)', tags: ['可靠'], world: 'wasteland_nuclear'},
  {title: '废土 · 「不可靠」(-1 级)', tags: ['不可靠'], world: 'wasteland_nuclear'},
  {title: '废土 · 无标签', tags: [], world: 'wasteland_nuclear'},
  {title: '宗门 · 「可靠」(+1 级)', tags: ['可靠'], world: 'xianxia_sect'},
  {title: '宗门 · 「不可靠」(-1 级)', tags: ['不可靠'], world: 'xianxia_sect'},
  {title: '宗门 · 无标签', tags: [], world: 'xianxia_sect'}
];

cases.forEach(function (c) {
  console.log('── ' + c.title + ' ──');
  const s = scene(c.tags, c.world);
  const rows = tierMetas(s);
  rows.forEach(r => console.log('  ' + r));
  console.log('');
});

console.log('── 后果面板（逐条明细）──');
['可靠', '不可靠', '擅长野外搜索'].forEach(function (tag) {
  const s = scene([tag]);
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, s.callbacks.dispatchData, s.callbacks.dispatch);
  const effs = [];
  (function walk(n) {
    if (!n) return;
    if (n.className && String(n.className).indexOf('wl-dispatch__trait-eff') >= 0) effs.push(n.textContent || '');
    (n.children || []).forEach(walk);
  })(host);
  console.log('  [' + tag + '] ' + (effs.join(' / ') || '（无）'));
});
console.log('');
console.log('  ↑ 注意：这里报的是**偏移量**（+1 级），');
console.log('    而档位那一行报的是**实际区间** —— 两者互补，不冲突。');
