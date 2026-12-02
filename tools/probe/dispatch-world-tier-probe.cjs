/* 探针 D77：派遣档位与世界的对应关系。
 * 问题：DISPATCH_TIERS 里 5 个档位分属两个世界
 *   wasteland_nuclear: suburb / midrange / deepzone
 *   xianxia_sect:      sect_ruins / sect_outskirts
 * 面板是按什么过滤的？玩家在废土能不能派宗门遗迹？
 * 门开了吗？worldLocked 拦得住吗？
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');

function makeNode(tag) {
  const L = {};
  const n = {
    tag: tag || 'div', className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, cb) { (L[t] || (L[t] = [])).push(cb); },
    setAttribute(k, v) { n.attributes[k] = String(v); }, getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {},
    get firstChild() { return this.children[0] || null; }
  };
  Object.defineProperty(n, 'textContent', {
    get() { return this.children.map(c => c && c.textContent != null ? c.textContent : '').join(''); },
    set(v) { this.children = (v === '' ? [] : [{textContent: String(v), tag: '#text'}]); }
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
const SAVE_KEY = 'xxsxWastelandShopV1';
function createSession(seed) {
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}),
    body: makeNode('body'),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage: {
    getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k)}};
  const math = Object.create(Math);
  math.random = makeRnd(0x5eed77);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function () {};
  realUI.renderItemDetail = function () {};
  realUI.renderCounter = function () {};
  realUI.renderLootClaim = function () {};
  realUI.renderBaseView = function () {};
  var __realDispatchPanel = realUI.renderDispatchPanel;
  realUI.renderDispatchPanel = function (n, d, cb) {
    callbacks.dispatch = cb; callbacks.dispatchData = d;
    __realDispatchPanel.call(realUI, n, d, cb);
  };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks, state: () => window.WastelandShop.getState()};
}
function collectText(node, out) {
  if (!node) return;
  if (node.children) node.children.forEach(c => collectText(c, out));
  const t = node.textContent;
  if (t && t.trim()) out.push(t);
}
function scene(worldId) {
  const s = createSession();
  const live = s.state();
  live.worldId = worldId;
  live.gold = 100000;
  live.playerSkill = live.playerSkill || {identify: {}, negotiate: 0};
  live.playerSkill.health = 100;
  live.baseState = live.baseState || {};
  live.baseState.fixedSlots = live.baseState.fixedSlots || {};
  live.baseState.fixedSlots.power = {installed: true, level: 1, fuel: 999};
  live.activeView = 'base';
  live.todayNPCs = [{
    id: 'npc_0', name: '测试商旅', label: '拾荒者', intel: false, dispatched: false, activated: false,
    budget: 1000, wants: [{category: 'water', qty: 1}],
    worldId: worldId, offers: [], tags: []
  }];
  live.dispatches = [];
  live.gameOver = null;
  live.worldLocked = false;
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-base').onclick();
  return sess;
}

['wasteland_nuclear', 'xianxia_sect'].forEach(function (w) {
  console.log('\n═══ 世界 ' + w + ' ═══');
  const s = scene(w);
  const d = s.callbacks.dispatchData;
  console.log('面板档位:', Object.keys(d.tiers || {}).join(', '));
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  console.log('面板文本:', out.join(' | ').slice(0, 900));
  /* 每个档位派一下试试 */
  Object.keys(d.tiers || {}).forEach(function (k) {
    const before = s.state().dispatches.length;
    try {
      s.callbacks.dispatch.onSend(k, 'npc_0');
    } catch (e) {
      console.log('  ' + k + ' → 抛异常: ' + e.message);
      return;
    }
    const st = s.state();
    const trip = (st.dispatches || [])[before];
    const evs = (st.todayEvents || []).slice(-1)[0] || {};
    console.log('  ' + k + ' → ' + (trip ? '派出成功 dest=' + JSON.stringify(trip.destTier || trip.tier || trip.dest) : '未派出') +
      ' | 事件: ' + (evs.label || '') + ' / ' + String(evs.desc || '').slice(0, 120));
  });
});
