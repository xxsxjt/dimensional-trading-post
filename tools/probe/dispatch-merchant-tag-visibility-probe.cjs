/* 探针 D77：派遣面板的「派谁去」芯片 —— 商旅的标签看得见吗？
 *
 * 背景：
 *   · D58 把柜台侧的标签面板做出来了（「他今天急着买」「只买套装」写在脸上）。
 *   · 柜台侧读 npc.tags 渲染 traitTags。
 *   · 派遣侧呢？「可靠」+1 品质、「擅长野外搜索」偏向 food/material 品类 ——
 *     这些真的影响带回什么，但芯片上只有名字。
 *
 * 顺带查：派遣时到底有没有把标签带进战利品生成。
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
function scene(tags, worldId) {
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
  live.todayNPCs = [{
    id: 'npc_0', name: '老山猫', label: '拾荒者', intel: false, dispatched: false, activated: false,
    budget: 1000, wants: [{category: 'water', qty: 1}],
    worldId: live.worldId, offers: [], tags: tags || []
  }];
  live.dispatches = [];
  live.gameOver = null;
  live.worldLocked = false;
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-base').onclick();
  return sess;
}

const TAGSETS = [
  [],
  ['可靠'],
  ['擅长野外搜索'],
  ['搜索:医疗'],
  ['武装', '可靠']
];

console.log('═══ 一、派遣芯片上写着什么 ═══');
TAGSETS.forEach(function (tags) {
  const s = scene(tags);
  const d = s.callbacks.dispatchData;
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  const all = out.join(' | ');
  console.log('\n标签 [' + (tags.join('、') || '（无）') + ']');
  console.log('  面板出现该标签的字样？ ' + tags.filter(t => all.indexOf(t) >= 0).join('、') || '（一个都没有）');
  console.log('  出现「品质」？ ' + (all.indexOf('品质') >= 0 ? '是' : '否'));
  console.log('  出现「偏向/擅长/更常带回」？ ' + (all.indexOf('偏向') >= 0 || all.indexOf('更常') >= 0 ? '是' : '否'));
});

console.log('\n═══ 二、柜台侧同一个人看得见标签吗（对照组）═══');
const s2 = scene(['可靠']);
console.log('  柜台 visitor 面板里有没有渲染 traitTags 的函数？');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
console.log('  wl-counter-traits 出现次数:', (uiSrc.match(/wl-counter-traits/g) || []).length);
console.log('  wl-dispatch__chips 附近有没有 tags 渲染：',
  /wl-dispatch__chips[\s\S]{0,1200}tags/.test(uiSrc) ? '有' : '没有');

console.log('\n═══ 三、标签真的影响战利品吗（逻辑层）═══');
const s3 = scene(['搜索:医疗']);
s3.callbacks.dispatch.onSend('suburb', 'npc_0');
const trip = (s3.state().dispatches || [])[0];
console.log('  trip.bias =', JSON.stringify(trip && trip.bias));
const s4 = scene(['可靠']);
s4.callbacks.dispatch.onSend('suburb', 'npc_0');
const trip4 = (s4.state().dispatches || [])[0];
console.log('  可靠 trip.bias =', JSON.stringify(trip4 && trip4.bias));
