/* 测试沙箱 —— 共用的最小 DOM + 模块装载
 *
 * 为什么抽出来：
 *   每个契约测试都要写一遍「假 DOM + vm 装载三个模块 + 固定种子随机」，
 *   复制粘贴的版本一旦有一个漏改，就会出现「这个套件测的是假状态」。
 *   抽成一份，谁都用同一套 —— 沙箱本身变了，所有套件一起变。
 *
 * 提供：
 *   createSession(seedObj, randomFn)  → {window, values, nodes, callbacks, state(), ...}
 *   makeRnd(seed)                    → 可复现的 xorshift 随机源
 *   rewrite(session, mutator)        → 改存档后重载（getState 是深拷贝）
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..', '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

function makeNode(tag) {
  const listeners = {}, classes = new Set();
  const node = {
    tag, className: '', style: { cssText: '' }, dataset: {}, children: [], attributes: {},
    innerHTML: '', textContent: '',
    appendChild(child) { this.children.push(child); return child; },
    addEventListener(type, cb) { (listeners[type] || (listeners[type] = [])).push(cb); },
    setAttribute(key, value) { this.attributes[key] = String(value); },
    getAttribute(key) { return this.attributes[key] || null; },
    querySelectorAll() { return []; },
    remove() {}, focus() {},
    fire(type, event) {
      (listeners[type] || []).forEach(cb => cb(Object.assign(
        { preventDefault() {}, stopPropagation() {}, key: '', dataTransfer: { setData() {}, getData() { return ''; } } },
        event || {})));
    }
  };
  node.classList = {
    add(v) { classes.add(v); node.className = [...classes].join(' '); },
    remove(v) { classes.delete(v); node.className = [...classes].join(' '); },
    contains(v) { return classes.has(v); },
    toggle(v, force) {
      const enabled = force == null ? !classes.has(v) : !!force;
      if (enabled) classes.add(v); else classes.delete(v);
      node.className = [...classes].join(' ');
      return enabled;
    }
  };
  return node;
}

const MODULES = ['wasteland-core', 'wasteland-npc', 'wasteland-shop'];

function createSession(seed, random) {
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'),
    createElement: makeNode,
    createTextNode: text => ({ textContent: text, tag: '#text' }),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {
    document,
    localStorage: {
      getItem: k => values.get(k) || null,
      setItem: (k, v) => values.set(k, String(v)),
      removeItem: k => values.delete(k)
    }
  };
  const ui = {
    renderGrid(n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; },
    renderCounter(n, d, cb) { callbacks.counter = cb; callbacks.counterData = d; },
    renderMarketBoard(n, d) { callbacks.market = d; },
    renderItemDetail(n, d) { callbacks.detail = d; },
    renderAuction(n, d, cb) { callbacks.auction = { data: d, cb }; },
    renderMarketTicker() {},
    renderBaseView(n, d) { callbacks.base = d; },
    renderEventLog(n, d) { callbacks.events = d; },
    renderContacts(n, d, o, cb) { callbacks.contacts = { data: d, offers: o, cb }; },
    renderNpcQueue(n, d, cb) { callbacks.queue = { data: d, cb }; },
    renderMachineZone(n, d) { callbacks.machines = d; },
    renderWorldPicker(n, d, cb) { callbacks.worlds = { data: d, cb }; },
    renderLootClaim(n, i, cb) { callbacks.loot = { items: i, cb }; },
    /* v0.1 缺口 V1：玩家生存面板。 */
    renderSurvival(n, d, cb) { callbacks.survival = { data: d, cb }; },
    /* v0.1 缺口 V5：暗格 / 隐藏仓库面板。 */
    renderConcealedStorage(n, d, cb) { callbacks.concealed = { data: d, cb }; },
    /* v0.1 缺口 V3：搜查压力面板。 */
    renderSearchPressure(n, d, cb) { callbacks.search = { data: d, cb }; },
    /* v0.1 缺口 V4：黑市面板。 */
    renderBlackMarket(n, d, cb) { callbacks.black = { data: d, cb }; }
  };
  window.WastelandUI = ui;
  const math = Object.create(Math);
  if (random) math.random = random;
  const context = vm.createContext({
    window, document, console, Math: math, Date, JSON, Object, Array,
    String, Number, Boolean, parseInt, parseFloat, isNaN
  });
  for (const f of MODULES) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, { filename: f + '.js' });
  }
  assert.ok(window.WastelandShop.enter());
  return {
    window, values, nodes, callbacks, _rnd: random,
    endDay() { nodes.get('wl-end-day-btn').onclick(); },
    state() { return window.WastelandShop.getState(); },
    raw() { return values.get(SAVE_KEY); },
    /* 读存档里的活状态（不是深拷贝），用来做「存档往返」类断言。 */
    live() { return JSON.parse(values.get(SAVE_KEY)); }
  };
}

/* 可复现的随机源（xorshift32）。 */
function makeRnd(seed0) {
  let seed = seed0 >>> 0;
  return function () {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return ((seed >>> 0) % 1000000) / 1000000;
  };
}

/* getState() 是深拷贝 —— 要改活状态只能写存档再重载。 */
function rewrite(session, mutate) {
  const live = session.state();
  mutate(live);
  session.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({ [SAVE_KEY]: session.values.get(SAVE_KEY) }, session._rnd);
}

/* 同一个 session 内改活状态。
 *
 * 【为什么要有它】
 *   rewrite() 返回的是一个**新** session（新的 vm 上下文、新的 state），
 *   于是「改存档 → 放货 → 调函数」这条链上，调用点必须把 session 换掉，
 *   漏换一处就是在**旧 state** 上验断言 —— 症状是断言莫名其妙地全 false。
 *
 *   mutate() 不换 session：写完存档后在**同一个 vm 上下文**里重新 enter()，
 *   mount() 会把存档读回 state，window.WastelandShop 仍是同一个对象。
 *   这样调用点不用改 session，链条是直的。 */
function mutate(session, fn) {
  const live = session.state();
  fn(live);
  session.values.set(SAVE_KEY, JSON.stringify(live));
  session.window.WastelandShop.enter();
  return session;
}

module.exports = { createSession, makeRnd, rewrite, mutate, makeNode, root, SAVE_KEY };

/* 真实 UI 渲染 —— 拿真的 wasteland-ui.js 跑一遍。
 *
 * 【为什么单独装载】
 *   sandbox 的 ui 是一堆**桩**（只记录参数，不真的建 DOM），
 *   所以它验不了「界面是不是真的把字画出来了」。
 *   契约测试里凡是「玩家看得见吗」那一类断言，都得走这一份。 */
function loadRealUI() {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const uiWindow = {document: {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}),
    getElementById(id) { return makeNode('div'); }
  }};
  const uiContext = vm.createContext({
    window: uiWindow, document: uiWindow.document,
    console, Math, Date, JSON, Object, Array, String, Number, Boolean,
    parseInt, parseFloat, isNaN
  });
  vm.runInContext(
    fs.readFileSync(path.join(root, 'src', 'wasteland-ui.js'), 'utf8'),
    uiContext, {filename: 'wasteland-ui.js'});
  return uiWindow.WastelandUI;
}

/* 节点里的全部文字（递归）。 */
function deepText(node) {
  if (!node) return '';
  const own = node.textContent || '';
  const kids = (node.children || []).map(deepText).join(' ');
  return (own + ' ' + kids).trim();
}

/* 按 class 精确找节点。 */
function findByClass(node, cls) {
  if (!node) return null;
  if (node.className === cls) return node;
  for (const child of (node.children || [])) {
    const hit = findByClass(child, cls);
    if (hit) return hit;
  }
  return null;
}

module.exports.loadRealUI = loadRealUI;
module.exports.deepText = deepText;
module.exports.findByClass = findByClass;
