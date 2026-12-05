/* 探针 D90：拍卖的**最低加价幅度**不可见，而犯错的代价是**丢一整拍**。
 *
 * 拍卖的规则（core 立的）：
 *
 *   minIncrement: Math.max(10, Math.floor(base * 0.05))
 *
 *   玩家出价必须满足：
 *     bid >= currentBid + minIncrement
 *
 * 而出价**失败**的代价（shop 的 playerBid）：
 *
 *   if (isNaN(bid) || bid < minNeeded) {
 *     state.todayEvents.push(_makeEvent('bid_fail', '出价无效', '最低需要 ¤' + minNeeded + '。'));
 *     _advanceAuctionRound();     // ← 回合**照样推进**
 *     ...
 *   }
 *
 * 也就是说：**出价低于最低价 = 弃权 = 白丢一拍**。
 * 而这局拍卖总共只有 maxRounds（5~8）拍 ——
 * 丢一拍可能就是输掉这一局。
 *
 * 界面上呢？
 *   · 「回合: 2/7」写着；
 *   · 「本档上限 ¤X」写着（D17）；
 *   · 输入框有 min="..." / step="..." 属性（浏览器里**看不见**）；
 *   · 但**没有任何一句话**告诉玩家「你现在至少要出多少」。
 *
 * 于是玩家看着「当前最高 ¤1200」，
 * 以为自己出 ¤1200 就行 —— 那是**连续出价**，不是**加价**。
 * 最低是 ¤1200 + minIncrement（比如 +60）。
 * 点下去 → 弹回一句「最低需要 ¤1260」→ **而且丢了一拍**。
 *
 * 玩家损失的是：他不知道「最低加价」这个数存在。
 *
 * 跑法：node tools/probe/auction-min-increment-visibility-probe.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..', '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

function makeNode(tag) {
  const listeners = {}, classes = new Set();
  const node = {
    tag, className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
    textContent: '',
    appendChild(child) { this.children.push(child); return child; },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      return child;
    },
    addEventListener(type, cb) { (listeners[type] || (listeners[type] = [])).push(cb); },
    setAttribute(k, v) { node.attributes[k] = String(v); },
    getAttribute(k) { return node.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {},
    fire(type, ev) {
      (listeners[type] || (listeners[type] = [])).forEach(cb => cb(Object.assign(
        {preventDefault() {}, stopPropagation() {}, key: '', dataTransfer: {setData() {}, getData() { return ''; }}},
        ev || {})));
    }
  };
  node.classList = {
    add(v) { classes.add(v); node.className = [...classes].join(' '); },
    remove(v) { classes.delete(v); node.className = [...classes].join(' '); },
    contains(v) { return classes.has(v); },
    toggle(v, force) {
      const en = force == null ? !classes.has(v) : !!force;
      if (en) classes.add(v); else classes.delete(v);
      node.className = [...classes].join(' ');
      return en;
    }
  };
  Object.defineProperty(node, 'textContent', {
    get() { return node.children.map(c => (c && c.textContent != null ? c.textContent : '')).join(''); },
    set(v) { this.children = (v === '' ? [] : [{textContent: String(v), tag: '#text'}]); }
  });
  return node;
}
function deepText(node) {
  let t = node.textContent || '';
  (node.children || []).forEach(function (c) { t += deepText(c); });
  return t;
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
const SEED = 0xD90;

function loadShop(seed, rnd) {
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), body: makeNode('body'),
    createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage: {
    getItem: k => values.get(k) || null,
    setItem: (k, v) => values.set(k, String(v)),
    removeItem: k => values.delete(k)
  }};
  const math = Object.create(Math);
  math.random = rnd || makeRnd(SEED);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function () {};
  realUI.renderItemDetail = function () {};
  realUI.renderMarketBoard = function () {};
  realUI.renderMarketTicker = function () {};
  realUI.renderBaseView = function () {};
  realUI.renderEventLog = function () {};
  realUI.renderContacts = function () {};
  realUI.renderNpcQueue = function () {};
  realUI.renderMachineZone = function () {};
  realUI.renderWorldPicker = function () {};
  realUI.renderLootClaim = function () {};
  realUI.renderCounter = function () {};
  /* 拍卖面板**不**打桩 —— 它就是要被检查的那一块。 */
  const realRenderAuction = realUI.renderAuction;
  realUI.renderAuction = function (n, d, cb) {
    callbacks.auction = d;
    callbacks.auctionCb = cb;
    realRenderAuction(n, d, cb);
  };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    core: () => window.WastelandCore,
    state: () => window.WastelandShop.getState(),
    realRenderAuction: realRenderAuction};
}

/* 一局：摆一局**进行中**的拍卖（字段照 _createAuctionState 一致），
 * 然后存回存档重载 —— 这样 state.auction 是真的被读进来的。 */
function scenario() {
  const s = loadShop(undefined, makeRnd(SEED));
  const values = s.values;
  const live = s.state();
  live.gold = 1000000;
  live.auction = {
    tier: 'mid', containerName: '测试箱', clues: [],
    crate: {categories: ['material'], contraband: false},
    basePrice: 1000, currentBid: 1000, currentLeader: null,
    minIncrement: 50, competitors: [], round: 1, maxRounds: 7,
    done: false, playerWon: false
  };
  values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: values.get(SAVE_KEY)}, makeRnd(SEED));
  const auc = s2.state().auction;
  assert.ok(auc, '拍卖必须存在');
  /* render() 会把拍卖数据下发 —— 契约要验的是「shop 下发了什么」，
   * 所以必须拿 shop 自己下发的，不能自己编一份。 */
  assert.ok(s2.callbacks.auction, 'shop 必须下发拍卖数据');
  return {s: s2, auc: auc};
}

console.log('=== D90 探针：拍卖的最低加价幅度不可见 ===\n');

console.log('[一] shop 下发了什么、面板上写了什么');
{
  const r = scenario();
  const a = r.s.callbacks.auction;
  console.log('  shop 下发：currentBid=' + a.currentBid + ' minIncrement=' + a.minIncrement +
    ' round=' + a.round + '/' + a.maxRound);
  console.log('  有「最低要出多少」这个字段吗？', 'minBid' in a ? '有' : '没有');
  const el2 = makeNode('div');
  r.s.realRenderAuction(el2, a, r.s.callbacks.auctionCb);
  const txt = deepText(el2);
  console.log('  面板文字：', txt.replace(/\s+/g, ' ').slice(0, 300));
  console.log('  写了「至少要出」吗？', /至少/.test(txt) ? '写了' : '没写');
  console.log('  写了「最低」吗？', /最低/.test(txt) ? '写了' : '没写');
  console.log('  写了加价幅度这个数吗？', /加价|每次/.test(txt) ? '写了' : '没写');
}

console.log('\n[二] 出价失败会怎样');
{
  const r = scenario();
  const before = r.auc.round;
  /* 走 shop 真的那个 onBid（界面按钮点的就是它）。 */
  r.s.callbacks.auctionCb.onBid(r.auc.currentBid);   /* 连续出价 —— 低于最低加价 */
  const after = r.s.state().auction.round;
  console.log('  回合：' + before + ' → ' + after);
  console.log('  出价失败的后果：', after > before ? '丢了一整拍！' : '没丢');
  const ev = (r.s.state().todayEvents || []).filter(e => e.type === 'bid_fail');
  console.log('  事件：', ev.length ? ev[ev.length - 1].text : '（无）');
  console.log('  → 出价失败=弃权，回合照样推进，而这一局只有 ' + r.auc.maxRounds + ' 拍');
}

console.log('\n[三] 输入框的属性里有没有最低价');
{
  const r = scenario();
  const el2 = makeNode('div');
  r.s.realRenderAuction(el2, r.s.callbacks.auction, r.s.callbacks.auctionCb);
  let input = null;
  (function walk(n) {
    if (!n) return;
    if (n.tag === 'input' && !input) input = n;
    (n.children || []).forEach(walk);
  })(el2);
  if (input) {
    console.log('  input.min =', input.attributes.min, ' input.step =', input.attributes.step);
    console.log('  → 这两个属性在浏览器里是**看不见**的（要靠开发者工具）');
  } else {
    console.log('  没找到 input');
  }
}

console.log('\n[四] 界面源码里有没有把最低价写出来');
{
  const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
  const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
  console.log('  ui 读 minIncrement 了吗？', /minIncrement/.test(uiSrc) ? '读了' : '没读');
  const idx = uiSrc.indexOf('minIncrement');
  if (idx >= 0) console.log('    用法：', uiSrc.slice(idx - 60, idx + 90).replace(/\s+/g, ' '));
  console.log('  ui 里有「至少」这类文案吗？', /至少/.test(uiSrc) ? '有' : '没有');
  console.log('  shop 下发了「最低出价」这个数吗？',
    /minBid\s*:|minAcceptable\s*:/.test(shopSrc) ? '下了' : '没下（只下发了 minIncrement）');
}

console.log('\n=== 收口 ===');
console.log('当前: 拍卖的最低加价幅度不可见');
console.log('结果: 玩家以为可以连续出价，点下去被弹回一句「最低需要 ¤X」—— 而且白丢一整拍');
console.log('下一步: 把「至少要出多少」摆在面板上（口径单一来源）');
