/* 契约 D90：拍卖的**最低加价幅度**不可见，而犯错的代价是**丢一整拍**。
 *
 * 缺陷本体：
 *
 *   规则（core 立的）：
 *
 *     minIncrement: Math.max(10, Math.floor(base * 0.05))
 *     玩家出价必须 >= currentBid + minIncrement
 *
 *   而出价**失败**的代价（shop 的 playerBid）：
 *
 *     if (isNaN(bid) || bid < minNeeded) {
 *       state.todayEvents.push(_makeEvent('bid_fail', '出价无效', '最低需要 ¤' + minNeeded + '。'));
 *       _advanceAuctionRound();     // ← 回合**照样推进**
 *       ...
 *     }
 *
 *   也就是说：**出价低于最低价 = 弃权 = 白丢一拍**。
 *   而这一局总共只有 maxRounds（5~8）拍 —— 丢一拍可能就是输掉这一局。
 *
 *   界面上呢？
 *     · 「回合: 2/7」写着；
 *     · 「本档上限 ¤X」写着（D17）；
 *     · 输入框有 min="..." / step="..." 属性 —— 但那是**看不见**的
 *       （要按 F12 打开开发者工具才看得到）；
 *     · 而且那两个属性里的数是界面**自己算**的
 *       （`var minBid = (s.currentBid || 0) + (s.minIncrement || 1);`）——
 *       抄了一份规则，跟结算那侧迟早走散；
 *     · 但**没有任何一句话**告诉玩家「你现在至少要出多少」。
 *
 *   于是玩家看着「当前最高 ¤1000」，以为自己出 ¤1000 就行 ——
 *   那是**连续出价**，不是**加价**。最低是 ¤1050。
 *   点下去 → 弹回一句「最低需要 ¤1050」→ **而且白丢一整拍**。
 *
 *   这个缺陷的形状跟 D88/D89 同源：**判定用的数与界面写的数不是同一个数**，
 *   而且这一条更要命 —— 判错一次要赔一拍。
 *
 * 修法（口径单一来源）：
 *   · shop 侧新增 _auctionMinBid(auc) ——
 *     「这一次至少要出多少」收成一处，
 *     playerBid 判它、界面显示它，用的是**同一个数**；
 *   · render 把 minBid 下发给界面；
 *   · 界面写出「至少要出 ¤X（当前价之上每次至少加 ¤Y）。低于这条线算弃权，这一拍就没了。」；
 *   · 界面**不许自己算**这个数（那又会变成第二份口径）。
 *
 * 【PRNG 契约】_auctionMinBid 是纯读取，不抽随机数。
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';
const D90_SEED = 0xD90;

const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
}
const shopCode = stripComments(shopSrc);
const uiCode = stripComments(uiSrc);

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n      ' + e.message); }
}

/* ══ 沙箱 ═══════════════════════════════════════════════════ */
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
function findInput(node) {
  let out = null;
  (function walk(n) {
    if (!n || out) return;
    if (n.tag === 'input' && !out) out = n;
    (n.children || []).forEach(walk);
  })(node);
  return out;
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
  math.random = rnd || makeRnd(D90_SEED);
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

/* ══ 造局：一局**进行中**的拍卖 ═══════════════════════════════
 *
 * 字段照 _createAuctionState 一致 —— 走真路径（存档 → 重载 → render）。
 * 契约要验的是「shop 下发了什么」「界面写了什么」，
 * 所以必须拿 shop 自己下发的，不能在测试里自己编一份。 */
function scenario(overrides) {
  const s = loadShop(undefined, makeRnd(D90_SEED));
  const values = s.values;
  const live = s.state();
  live.gold = 1000000;
  live.auction = Object.assign({
    tier: 'mid', containerName: '测试箱', clues: [],
    crate: {categories: ['material'], contraband: false},
    basePrice: 1000, currentBid: 1000, currentLeader: null,
    minIncrement: 50, competitors: [], round: 1, maxRounds: 7,
    done: false, playerWon: false
  }, overrides || {});
  values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: values.get(SAVE_KEY)}, makeRnd(D90_SEED));
  const auc = s2.state().auction;
  assert.ok(auc, '拍卖必须存在');
  assert.ok(s2.callbacks.auction, 'shop 必须下发拍卖数据');
  return {s: s2, auc: auc};
}

/* 渲染面板并返回文字与输入框。 */
function renderPanel(r) {
  const el2 = makeNode('div');
  r.s.realRenderAuction(el2, r.s.callbacks.auction, r.s.callbacks.auctionCb);
  return {txt: deepText(el2), input: findInput(el2), el: el2};
}

/* ══ 一、口径必须只有一个出处 ═════════════════════════════ */
console.log('\n[一] 口径必须只有一个出处');

test('D90: 最低出价口径必须收在一处（_auctionMinBid）', function () {
  assert.ok(/function\s+_auctionMinBid\s*\(/.test(shopCode),
    '必须有 _auctionMinBid —— 「这一次至少要出多少」不许散在两处');
});

test('D90: playerBid 必须问那一个口径函数', function () {
  const i = shopCode.indexOf('function playerBid');
  assert.ok(i >= 0, '找不到 playerBid');
  const body = shopCode.slice(i, i + 1200);
  assert.ok(/_auctionMinBid\(/.test(body),
    'playerBid 必须问 _auctionMinBid —— 自己写一遍 currentBid + minIncrement 就会走散');
  assert.ok(!/minNeeded\s*=\s*auc\.currentBid\s*\+/.test(body),
    'playerBid 不许自己再写一遍加法');
});

test('D90: _auctionMinBid 必须是纯函数（PRNG 契约）', function () {
  const i = shopCode.indexOf('function _auctionMinBid');
  const body = shopCode.slice(i, i + 700);
  assert.ok(!/Math\.random/.test(body),
    '_auctionMinBid 抽了随机数 = 整条种子随机流偏移');
});

test('D90: 界面不许自己算最低出价', function () {
  /* 界面原来那一行：`(s.currentBid || 0) + (s.minIncrement || 1)` ——
   * 抄了第二份规则。 */
  assert.ok(!/\(s\.currentBid\s*\|\|\s*0\)\s*\+\s*\(s\.minIncrement/.test(uiCode),
    '界面不许自己算最低出价 —— 那是抄了第二份规则');
  assert.ok(!/s\.currentBid\s*\+\s*s\.minIncrement/.test(uiCode),
    '界面不许自己算最低出价');
});

test('D90: 界面不许知道 shop 的口径函数名', function () {
  assert.ok(!/_auctionMinBid/.test(uiCode),
    '界面不许直接调 shop 的内部函数 —— 那个数要由 shop 下发');
});

/* ══ 二、shop 必须下发 ═════════════════════════════════════ */
console.log('\n[二] shop 必须下发');

test('D90: 拍卖数据必须下发最低出价', function () {
  assert.ok(/minBid:\s*_auctionMinBid\(auc\)/.test(shopCode),
    '拍卖面板必须拿到 minBid —— 界面才知道至少要出多少');
});

test('D90: 下发的最低出价必须与结算判的是同一个数', function () {
  const r = scenario();
  const a = r.s.callbacks.auction;
  assert.ok(a.minBid != null, 'shop 必须下发 minBid');
  assert.strictEqual(a.minBid, 1050,
    'minBid 必须是 1050（当前价 1000 + 加价幅度 50）');
  /* 结算那侧：出 1049 必须被拒、出 1050 必须过。 */
  const before = r.auc.round;
  r.s.callbacks.auctionCb.onBid(1049);
  assert.strictEqual(r.s.state().auction.round, before + 1,
    '出价 1049（低于最低）必须失败');
});

/* ══ 三、界面上必须说出来 ═══════════════════════════════════ */
console.log('\n[三] 界面上必须说出来');

test('D90: 面板必须写出「至少要出多少」', function () {
  const r = scenario();
  const out = renderPanel(r);
  assert.ok(/至少要出/.test(out.txt),
    '面板必须写「至少要出 ¤X」—— 实际文字：' + out.txt.slice(0, 400));
  assert.ok(/1,050|1050/.test(out.txt),
    '面板必须写出那个数 1050 —— 实际文字：' + out.txt.slice(0, 400));
});

test('D90: 面板必须写清「低于这条线算弃权」', function () {
  const r = scenario();
  const out = renderPanel(r);
  assert.ok(/弃权|这一拍就没了/.test(out.txt),
    '面板必须写清犯错的代价 —— 玩家不知道自己会丢一拍。实际文字：' + out.txt.slice(0, 400));
});

test('D90: 面板必须写出加价幅度', function () {
  const r = scenario();
  const out = renderPanel(r);
  assert.ok(/每次至少加/.test(out.txt),
    '面板必须写出「每次至少加 ¤50」—— 玩家要知道这是个阶梯');
  assert.ok(/50/.test(out.txt), '面板必须写出加价幅度 50');
});

test('D90: 输入框的 min 必须用下发的那个数', function () {
  const r = scenario();
  const out = renderPanel(r);
  assert.ok(out.input, '必须有出价输入框');
  assert.strictEqual(out.input.attributes.min, '1050',
    '输入框的 min 必须是 shop 下发的 1050 —— 界面不许自己算');
});

test('D90: 加价幅度变了，显示的那个数必须跟着变', function () {
  const r = scenario({currentBid: 2000, minIncrement: 100});
  const out = renderPanel(r);
  assert.ok(/2,100|2100/.test(out.txt),
    '当前价 2000 + 幅度 100 = 2100，实际文字：' + out.txt.slice(0, 400));
});

/* ══ 四、真机上必须真的对得上 ═════════════════════════════ */
console.log('\n[四] 真机上必须真的对得上');

test('D90: 面板写的最低出价必须与真扣的判据是同一个数', function () {
  const r = scenario();
  const out = renderPanel(r);
  const m = out.txt.match(/至少要出\s*¤?([\d,]+)/);
  assert.ok(m, '必须写出「至少要出 ¤X」，实际文字：' + out.txt.slice(0, 400));
  const shown = Number(m[1].replace(/,/g, ''));
  const a = r.s.callbacks.auction;
  assert.strictEqual(shown, a.minBid,
    '面板写的 ' + shown + ' 必须等于 shop 下发的 ' + a.minBid);
  /* 真机：出 shown - 1 必须被拒（丢一拍）。 */
  const before = r.auc.round;
  r.s.callbacks.auctionCb.onBid(shown - 1);
  assert.strictEqual(r.s.state().auction.round, before + 1,
    '出价（面板写的最低 - 1）必须失败并丢一拍');
});

test('D90: 出价刚好等于最低出价必须被接受', function () {
  /* 最低出价 1050 必须**低于本档出价上限**，否则会先被上限那条挡掉
   * （mid 档上限就是 ¤1000）。所以这一局把 basePrice 压低，
   * 让上限抬到 5000 —— 测的是「最低出价这条线本身」，
   * 不是上限那条线。 */
  const r = scenario({basePrice: 100, currentBid: 100, minIncrement: 50});
  const a = r.s.callbacks.auction;
  assert.strictEqual(a.minBid, 150, '最低出价必须是 150');
  r.s.callbacks.auctionCb.onBid(a.minBid);
  const ev = (r.s.state().todayEvents || []).filter(e => e.type === 'bid_fail');
  assert.strictEqual(ev.length, 0,
    '出价等于最低出价时不许出价失败 —— 实际事件：' +
    (ev.length ? ev[ev.length - 1].desc : '（无）'));
  assert.ok(r.s.state().auction.currentBid >= a.minBid,
    '出价成功后当前价必须至少是 minBid');
});

test('D90: 出价失败的提示必须写清「弃权」', function () {
  const r = scenario();
  r.s.callbacks.auctionCb.onBid(r.auc.currentBid);
  const ev = (r.s.state().todayEvents || []).filter(e => e.type === 'bid_fail');
  assert.ok(ev.length, '必须有 bid_fail 事件');
  const t = ev[ev.length - 1].desc || '';
  assert.ok(/弃权/.test(t),
    '出价失败的提示必须写清「视为弃权」—— 实际：' + t);
  assert.ok(/最低需要/.test(t), '出价失败的提示必须写清最低价 —— 实际：' + t);
});

test('D90: 出价失败必须真的丢一拍（机制的代价）', function () {
  const r = scenario();
  const before = r.auc.round;
  r.s.callbacks.auctionCb.onBid(r.auc.currentBid);
  assert.strictEqual(r.s.state().auction.round, before + 1,
    '出价失败=弃权，回合照样推进 —— 这一拍就没了');
});

/* ══ 五、口径不许分叉 ═════════════════════════════════════ */
console.log('\n[五] 口径不许分叉');

test('D90: 界面上不许出现第二份最低出价公式', function () {
  /* 所有「加价」相关的运算都必须在 shop 一处。
   * 判据：currentBid 后面跟着「+」的，只允许是字符串拼接（toLocaleString），
   * 不许是数值加法。 */
  const hits = uiCode.match(/currentBid[^\n;]{0,60}\+/g) || [];
  hits.forEach(function (h) {
    assert.ok(/toLocaleString/.test(h),
      '界面不许拿 currentBid 自己做加法 —— 实际：' + h.trim());
  });
});

test('D90: shop 里最低出价只能算一次', function () {
  /* `_auctionMinBid` 是唯一的口径函数；
   * shop 里不许在别处再写一遍 `currentBid + minIncrement`。 */
  const hits = shopCode.match(/currentBid\s*\+\s*(?:auc\.)?minIncrement/g) || [];
  assert.strictEqual(hits.length, 0,
    'shop 里不许再写一遍加法 —— 实际出现 ' + hits.length + ' 次');
});

test('D90: 下发的 minBid 必须是纯数字', function () {
  const r = scenario();
  const a = r.s.callbacks.auction;
  assert.strictEqual(typeof a.minBid, 'number', 'minBid 必须是数字');
  assert.ok(isFinite(a.minBid), 'minBid 必须是有限数');
});

/* ══ 收口 ═════════════════════════════════════════════════ */
console.log('');
console.log('D90 契约：' + passed + ' 通过 / ' + (passed + failed) + ' 项');
if (failed) { console.log('失败 ' + failed + ' 项'); process.exit(1); }
console.log('全部通过。');
