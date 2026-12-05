/* 契约 D88：「再看一眼」的体力代价一次比一次贵，但界面上**永远写 8**。
 *
 * 缺陷本体：
 *
 *   机制（D48 立的）是对的：
 *
 *     var APPRAISE_RETRY_COST = 8;   // 起步代价
 *     var APPRAISE_RETRY_STEP = 6;   // 每多看一眼再涨这么多
 *     var APPRAISE_MAX_ATTEMPTS = 4; // 一件货最多看几眼
 *
 *     function _appraisalRetryCost(item) {
 *       var attempts = (item && item.appraisalAttempts) || 0;
 *       return APPRAISE_RETRY_COST + APPRAISE_RETRY_STEP * Math.max(0, attempts - 1);
 *     }
 *
 *   于是真实的代价是 8 / 14 / 20 —— 而且**每次都不一样**。
 *
 *   界面却写的是**常数**：
 *
 *     UI.renderItemDetail(detailEl, adaptItem(item), [], sk, mkt, …,
 *       { retryCost: APPRAISE_RETRY_COST, bindingSkill: APPRAISE_BINDING_SKILL });
 *     //  ↓
 *     '🔁 再看一眼（' + retryCost + ' 体力）'
 *
 *   玩家看着「8 体力」点下去，真扣的是 14 —— **界面在骗人**，
 *   而且骗的是「一次比一次贵」这条**他自己看不见的涨价**：
 *   他甚至不知道第二次要花 14 体力，因为界面上从 8 之后永远是 8。
 *
 *   台面上的那件也一样（`s.reappraiseCost` 是全局常数）。
 *
 *   还有一个连带的洞：**上限也不可见**。
 *   APPRAISE_MAX_ATTEMPTS = 4 看满之后就再也不给新结论了，
 *   而界面**一直**给「再看一眼」按钮 ——
 *   玩家点下去被弹回一句「已经看了 4 眼，还是这个说法」。
 *
 *   这个缺陷的形状跟 D87 同源：**结算用的数与界面写的数不是同一个数**。
 *
 * 修法（口径单一来源）：
 *   · shop 侧新增 _appraisalRetryState(item) ——
 *     把「这一次要多少体力」「还能看几眼」「看满了没有」
 *     收成一处，全部取自**结算用的那个公式**；
 *   · adaptItem 把它们逐件带出来（appraisalRetryCost /
 *     appraisalAttemptsMax / appraisalAttemptsLeft / appraisalExhausted）；
 *   · 界面照单显示：写实际的体力代价 + 「还能看几眼」，
 *     到上限就把按钮换成一句说明 —— 玩家不用点了才知道；
 *   · 界面不许自己算这个数（那又会变成第二份口径）。
 *
 * 【PRNG 契约】_appraisalRetryState 是纯查表，不抽随机数。
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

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
function collectByClass(node, cls, out) {
  out = out || [];
  if (!node) return out;
  const classes = String(node.className || '').split(/\s+/);
  if (classes.indexOf(cls) >= 0) out.push(node);
  (node.children || []).forEach(function (c) { collectByClass(c, cls, out); });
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
const D88_SEED = 0xD88;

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
  math.random = rnd || makeRnd(D88_SEED);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  /* 详情面板默认被摘掉 —— 但 D88 要验「详情面板画出了什么」，
   * 所以把**真的那个**留下备用。 */
  const realRenderItemDetail = realUI.renderItemDetail;
  realUI.renderItemDetail = function (n, d) { callbacks.detail = d; };
  realUI.renderMarketBoard = function (n, d, cb) { callbacks.market = cb; };
  realUI.renderMarketTicker = function () {};
  realUI.renderBaseView = function (n, d) { callbacks.base = d; };
  realUI.renderEventLog = function (n, d) { callbacks.events = d; };
  realUI.renderContacts = function (n, d, o, cb) { callbacks.contacts = {data: d, offers: o, cb: cb}; };
  realUI.renderNpcQueue = function (n, d, cb) { callbacks.queue = {data: d, cb: cb}; };
  realUI.renderMachineZone = function (n, d, cb) { callbacks.machines = {data: d, cb: cb}; };
  realUI.renderWorldPicker = function (n, d, cb) { callbacks.worlds = {data: d, cb: cb}; };
  realUI.renderLootClaim = function (n, i, cb) { callbacks.loot = {items: i, cb: cb}; };
  const realRenderCounter = realUI.renderCounter;
  realUI.renderCounter = function (n, d, cb) {
    callbacks.counter = cb;
    callbacks.counterData = d;
    realRenderCounter(n, d, cb);
  };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    core: () => window.WastelandCore,
    state: () => window.WastelandShop.getState(),
    realRenderItemDetail: realRenderItemDetail};
}

/* ══ 造局：一件货、眼力拉满、体力满、上柜台 ═══════════════════
 *
 * 走**真机路径**：
 *   仓库里放一件货 → 激活商旅 → 把它摆上柜台。
 * 这样柜台的 slots[] 里的每一件就是 shop 的 adaptItem 输出 ——
 * 而 adaptItem 正是界面拿到数据的唯一入口。
 * 契约要验「界面显示的数」与「结算扣的数」是同一个，
 * 就必须从这条真实的路上取数，不能自己在测试里重算一遍。 */
function scenario() {
  const s = loadShop(undefined, makeRnd(D88_SEED));
  const values = s.values;
  const live = s.state();
  const core = s.core();
  Object.keys(live.grid.items).forEach(function (id) { core.remove(live.grid, id); });
  const item = core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'});
  let placed = false;
  for (let row = 0; row < live.grid.rows && !placed; row++) {
    for (let col = 0; col < live.grid.cols && !placed; col++) {
      if (core.canPlace(live.grid, item, col, col)) { core.place(live.grid, item, col, col); placed = true; }
    }
  }
  assert.ok(placed, '货必须放得进仓库');
  if (!live.playerSkill) live.playerSkill = {identify: {}, negotiate: 0, health: 100};
  if (!live.playerSkill.identify) live.playerSkill.identify = {};
  ['material','misc','water','food','medicine','tech','equipment','tobacco','alcohol','chemical','illegal']
    .forEach(function (c) { live.playerSkill.identify[c] = 100; });
  live.playerSkill.health = 100;
  live.todayNPCs = [{
    id: 'npc_x', name: '测试商旅', label: '测试商旅', role: 'trader',
    budget: 1000000, premium: 1.0, attitude: 1.0,
    wants: [{category: 'material', qty: 8}], excludeCategories: [],
    offers: [], activated: false, dispatched: false, tags: [], faction: '中立'
  }];
  live.gold = 1000000;
  values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: values.get(SAVE_KEY)}, makeRnd(D88_SEED));
  const id = Object.values(s2.state().grid.items)[0].item.id;
  /* 上柜台 —— 柜台的 slots[] 就是 adaptItem 的输出。 */
  s2.callbacks.queue.cb.onActivate('npc_x');
  s2.callbacks.grid.onSelect(id);
  return {s: s2, id: id};
}

/* 拿这一件在柜台上的适配数据（= adaptItem 的输出）。 */
function slotData(r) {
  const d = r.s.callbacks.counterData;
  assert.ok(d, '柜台数据必须下发');
  const slot = d.slots.filter(Boolean)[0];
  assert.ok(slot, '台面上必须有一件');
  return slot;
}

/* ══ 一、口径必须只有一个出处 ═════════════════════════════ */
console.log('\n[一] 口径必须只有一个出处');

test('D88: 三个常量必须写成命名常量', function () {
  assert.ok(/var\s+APPRAISE_RETRY_COST\s*=\s*8/.test(shopCode),
    '起步代价必须写出来（APPRAISE_RETRY_COST）');
  assert.ok(/var\s+APPRAISE_RETRY_STEP\s*=\s*6/.test(shopCode),
    '每次涨价必须写出来（APPRAISE_RETRY_STEP）');
  assert.ok(/var\s+APPRAISE_MAX_ATTEMPTS\s*=\s*4/.test(shopCode),
    '上限必须写出来（APPRAISE_MAX_ATTEMPTS）');
});

test('D88: 代价口径必须收在一处（_appraisalRetryState）', function () {
  assert.ok(/function\s+_appraisalRetryState\s*\(/.test(shopCode),
    '必须有 _appraisalRetryState —— 「代价 + 剩余次数」不许散在两处');
});

test('D88: 代价口径必须取自结算用的那个公式', function () {
  const i = shopCode.indexOf('function _appraisalRetryState');
  assert.ok(i >= 0, '找不到 _appraisalRetryState');
  const body = shopCode.slice(i, i + 700);
  assert.ok(/_appraisalRetryCost\(/.test(body),
    '代价必须问 _appraisalRetryCost —— 自己写一份 8 + 6 * n 就会跟结算走散');
  assert.ok(!/APPRAISE_RETRY_COST\s*\+/.test(body),
    '代价函数里不许自己再写一遍加法');
});

test('D88: 剩余次数必须用同一个上限算出来', function () {
  const i = shopCode.indexOf('function _appraisalRetryState');
  const body = shopCode.slice(i, i + 700);
  assert.ok(/APPRAISE_MAX_ATTEMPTS\s*-\s*attempts/.test(body),
    '剩余次数必须用 APPRAISE_MAX_ATTEMPTS 减已看次数');
});

test('D88: _appraisalRetryState 必须是纯函数（PRNG 契约）', function () {
  const i = shopCode.indexOf('function _appraisalRetryState');
  const body = shopCode.slice(i, i + 700);
  assert.ok(!/Math\.random/.test(body),
    '_appraisalRetryState 抽了随机数 = 整条种子随机流偏移');
});

test('D88: 结算用的公式不许被改坏', function () {
  const i = shopCode.indexOf('function _appraisalRetryCost');
  assert.ok(i >= 0, '找不到 _appraisalRetryCost');
  const body = shopCode.slice(i, i + 400);
  assert.ok(/APPRAISE_RETRY_COST\s*\+\s*APPRAISE_RETRY_STEP\s*\*/.test(body),
    '结算公式不许变 —— 涨价是设计');
});

/* ══ 二、逐件下发 ═════════════════════════════════════════ */
console.log('\n[二] 逐件下发');

test('D88: adaptItem 必须把代价带出来', function () {
  assert.ok(/appraisalRetryCost\s*=\s*retry\.cost/.test(shopCode),
    'adaptItem 必须带出 appraisalRetryCost');
});

test('D88: adaptItem 必须把上限与剩余次数带出来', function () {
  assert.ok(/appraisalAttemptsMax\s*=\s*retry\.maxAttempts/.test(shopCode),
    'adaptItem 必须带出 appraisalAttemptsMax');
  assert.ok(/appraisalAttemptsLeft\s*=\s*retry\.remaining/.test(shopCode),
    'adaptItem 必须带出 appraisalAttemptsLeft');
  assert.ok(/appraisalExhausted\s*=\s*retry\.exhausted/.test(shopCode),
    'adaptItem 必须带出 appraisalExhausted');
});

test('D88: 界面不许自己算这个代价', function () {
  /* 界面自己写 `8 + 6 * (attempts - 1)` 就是抄了一份公式 —— */
  assert.ok(!/appraisalRetryCost\s*[+*]/.test(uiCode),
    '界面不许拿代价做运算 —— 代价只在 shop 一处');
  assert.ok(!/APPRAISE_RETRY/.test(uiCode),
    '界面不许知道 shop 的常量名');
  assert.ok(!/8\s*\+\s*6\s*\*\s*\(/.test(uiCode),
    '界面不许内联写死涨价公式');
});

test('D88: 界面不许兜底写死起步价', function () {
  /* 兜底写死 8 也算抄了一份 —— 但界面上「拿不到值」时总得有句话，
   * 所以只禁「拿不到就写 8」这种（8 恰好等于起步价，容易混）。 */
  assert.ok(!/retryCost\s*==\s*null\s*\?\s*8\s*:/.test(uiCode),
    '界面不许兜底写死 8');
  assert.ok(!/reappraiseCost\s*==\s*null\s*\?\s*8\s*:/.test(uiCode),
    '界面不许兜底写死 8');
});

/* ══ 三、界面上必须说出来 ═══════════════════════════════════ */
console.log('\n[三] 界面上必须说出来');

test('D88: 界面必须读逐件的代价', function () {
  assert.ok(/item\.appraisalRetryCost/.test(uiCode),
    '界面必须读这一件自己的 appraisalRetryCost');
  assert.ok(/item\.appraisalAttemptsLeft/.test(uiCode),
    '界面必须读这一件自己的 appraisalAttemptsLeft');
});

test('D88: 界面必须写出「还能看几眼」', function () {
  assert.ok(/还能看/.test(uiCode),
    '界面必须写「还能看 N 眼」—— 玩家得知道翻案机会还剩几次');
});

test('D88: 看满了必须把按钮换成说明', function () {
  assert.ok(/retryExhausted/.test(uiCode),
    '界面必须认 exhausted');
  assert.ok(/看满了/.test(uiCode),
    '看满了必须写出来 —— 玩家不用点了才知道');
});

test('D88: 台面那一行的按钮也要按逐件代价走', function () {
  /* 台面上的货（renderCounter 里的 b3）也必须读 item.appraisalRetryCost，
   * 不能只读全局的 s.reappraiseCost。 */
  const i = uiCode.indexOf('function renderCounter');
  assert.ok(i >= 0, '找不到 renderCounter');
  const body = uiCode.slice(i, i + 30000);
  assert.ok(/item\.appraisalRetryCost/.test(body),
    '台面上的复核按钮必须读这一件自己的代价');
  assert.ok(/还能看/.test(body),
    '台面上的复核按钮必须写「还能看几眼」');
  assert.ok(/看满了/.test(body),
    '台面上看满了必须换成说明');
});

test('D88: 台面上的复核按钮不许只读全局值', function () {
  const i = uiCode.indexOf('function renderCounter');
  const body = uiCode.slice(i, i + 30000);
  /* 全局值只能当**兜底**，不许是唯一来源。 */
  assert.ok(!/s\.reappraiseCost\s*==\s*null\s*\?\s*8\s*:\s*s\.reappraiseCost/.test(body),
    '台面按钮不许只读全局 reappraiseCost');
});

/* ── 详情面板那一路必须单独守 ────────────────────────────────
 *
 * 上面的断言都是**全局**的（整个 ui.js 里有没有这句话），
 * 于是台面那一句就能替详情面板那一句顶包 ——
 * 详情面板写错了，全局 grep 照样绿。
 *
 * 所以详情面板必须**就地**守：
 *   · 它自己得读这一件的代价；
 *   · 它自己得写出「还能看几眼」；
 *   · 那个「几」必须是从这一件来的，不是写死的。 */
function detailBody() {
  const i = uiCode.indexOf('function renderItemDetail');
  assert.ok(i >= 0, '找不到 renderItemDetail');
  return uiCode.slice(i, i + 40000);
}

test('D88: 详情面板必须自己读这一件的代价', function () {
  assert.ok(/item\.appraisalRetryCost/.test(detailBody()),
    '详情面板必须读 item.appraisalRetryCost —— 台面那一句不能替它顶包');
});

test('D88: 详情面板必须自己写出「还能看几眼」', function () {
  assert.ok(/还能看/.test(detailBody()),
    '详情面板必须写出「还能看 N 眼」—— 台面那一句不能替它顶包');
});

test('D88: 详情面板的「还能看 N 眼」必须用这一件剩下的眼数', function () {
  const body = detailBody();
  assert.ok(/还能看\s*'\s*\+\s*retryLeft/.test(body),
    '详情面板的「还能看」必须用 retryLeft —— 写死一个数就是抄了一份上限');
});

/* ══ 四、真机上必须真的对得上 ═════════════════════════════ */
console.log('\n[四] 真机上必须真的对得上');

/* 走一遍真机：鉴定 → 反复复核 → 每一次都量
 * 「界面显示的代价」与「真扣的体力」是不是同一个数。 */
function probeEscalation() {
  const r = scenario();
  const Shop = r.s.window.WastelandShop;
  const realUI = r.s.window.WastelandUI;
  const id = r.id;
  Shop.appraiseItem(id);
  const rows = [];
  for (let k = 0; k < 3; k++) {
    const before = r.s.state().playerSkill.health;
    /* 界面会显示什么？ —— 柜台那一件的适配数据就是界面拿到的东西。 */
    const slot = slotData(r);
    const el2 = makeNode('div');
    realUI.renderCounter(el2, r.s.callbacks.counterData, {
      onReappraiseItem: function (x) { return Shop.reappraiseItem(x); }
    });
    const txt = deepText(el2);
    const m = txt.match(/再看一眼（(\d+) 体力）/);
    Shop.reappraiseItem(id);
    const spent = before - r.s.state().playerSkill.health;
    rows.push({shown: m ? Number(m[1]) : null, spent: spent, txt: txt, slot: slot});
  }
  return rows;
}

test('D88: 界面写的代价必须与真扣的体力是同一个数', function () {
  const rows = probeEscalation();
  assert.ok(rows.length >= 3, '至少要跑三次复核');
  rows.forEach(function (row, i) {
    assert.ok(row.shown != null,
      '第 ' + (i + 1) + ' 次复核时界面必须显示代价，实际文字：' + row.txt.slice(0, 300));
    assert.strictEqual(row.shown, row.spent,
      '第 ' + (i + 1) + ' 次复核：界面写 ' + row.shown + '，真扣 ' + row.spent +
      ' —— 界面在骗人');
  });
});

test('D88: 代价必须真的一次比一次贵', function () {
  const rows = probeEscalation();
  const shown = rows.map(r => r.shown);
  for (let i = 1; i < shown.length; i++) {
    assert.ok(shown[i] > shown[i - 1],
      '第 ' + (i + 1) + ' 次必须比第 ' + i + ' 次贵（' + shown.join(' → ') + '）');
  }
});

test('D88: 起步代价必须是 8，第二次必须是 14', function () {
  const rows = probeEscalation();
  assert.strictEqual(rows[0].shown, 8, '第一次复核必须是 8 体力');
  assert.strictEqual(rows[1].shown, 14, '第二次复核必须是 14 体力');
});

test('D88: 看满了以后不许再给「再看一眼」按钮', function () {
  const r = scenario();
  const Shop = r.s.window.WastelandShop;
  const realUI = r.s.window.WastelandUI;
  const id = r.id;
  Shop.appraiseItem(id);
  /* 复核到上限（APPRAISE_MAX_ATTEMPTS = 4）。 */
  for (let k = 0; k < 3; k++) Shop.reappraiseItem(id);
  const cur = r.s.state()._counterItems[id];
  assert.ok(cur, '货在柜台上');
  assert.ok((cur.appraisalAttempts || 0) >= 4,
    '必须已经看满 4 眼，实际 ' + cur.appraisalAttempts);
  const slot = slotData(r);
  assert.strictEqual(slot.appraisalExhausted, true, 'adaptItem 必须标出 exhausted');
  assert.strictEqual(slot.appraisalAttemptsLeft, 0, '剩余次数必须是 0');
  const el2 = makeNode('div');
  r.s.realRenderItemDetail(el2, slot, [], 100, 20, null,
    function (x) { return Shop.appraiseItem(x); },
    function (x) { return Shop.reappraiseItem(x); },
    {retryCost: slot.appraisalRetryCost, bindingSkill: 1});
  const txt = deepText(el2);
  assert.ok(txt.indexOf('看满') >= 0,
    '看满了必须写出来，实际文字：' + txt.slice(0, 300));
  assert.ok(txt.indexOf('再看一眼') < 0,
    '看满了不许再给「再看一眼」按钮，实际文字：' + txt.slice(0, 300));
});

test('D88: 台面上的按钮也必须在看满后消失', function () {
  const r = scenario();
  const Shop = r.s.window.WastelandShop;
  const id = r.id;
  Shop.appraiseItem(id);
  for (let k = 0; k < 3; k++) Shop.reappraiseItem(id);
  const cur = r.s.state()._counterItems[id];
  const slot = slotData(r);
  const el2 = makeNode('div');
  r.s.window.WastelandUI.renderCounter(el2, Object.assign({}, r.s.callbacks.counterData, {
    slots: [slot]
  }), {onReappraiseItem: function () { return Shop.reappraiseItem(id); }});
  const txt = deepText(el2);
  assert.ok(txt.indexOf('看满') >= 0,
    '台面看满了必须写出来，实际文字：' + txt.slice(0, 400));
  assert.ok(txt.indexOf('再看一眼') < 0,
    '台面看满了不许再给「再看一眼」按钮，实际文字：' + txt.slice(0, 400));
});

test('D88: 没看过的货不该有复核按钮', function () {
  const r = scenario();
  const slot = slotData(r);
  assert.strictEqual(slot.appraisalExhausted, false, '没看过不该算看满');
  assert.ok(slot.appraisalAttemptsLeft > 0, '没看过就该还有眼数');
});

/* ══ 五、口径不许分叉 ═════════════════════════════════════ */
console.log('\n[五] 口径不许分叉');

test('D88: 界面与 shop 必须共用同一个代价', function () {
  assert.ok(/_appraisalRetryState/.test(shopCode), 'shop 必须有唯一口径函数');
  assert.ok(!/retryCost\s*=\s*8\b/.test(shopCode),
    'shop 里不许内联写死 8');
});

test('D88: 详情面板的 retryCost 必须来自这一件', function () {
  /* 两处 renderItemDetail 调用都必须传 adaptItem 带出来的那个数。 */
  const calls = shopCode.match(/retryCost:\s*\(adapted\d?\.appraisalRetryCost/g) || [];
  assert.ok(calls.length >= 2,
    '两处 renderItemDetail 调用都必须传逐件代价 —— 实测 ' + calls.length + ' 处');
});

test('D88: 柜台也必须下发货的上限', function () {
  assert.ok(/reappraiseMaxAttempts:\s*APPRAISE_MAX_ATTEMPTS/.test(shopCode),
    '柜台必须下发货的上限 —— 界面才知道什么时候看满');
});

/* ══ 收口 ═════════════════════════════════════════════════ */
console.log('');
console.log('D88 契约：' + passed + ' 通过 / ' + (passed + failed) + ' 项');
if (failed) { console.log('失败 ' + failed + ' 项'); process.exit(1); }
console.log('全部通过。');
