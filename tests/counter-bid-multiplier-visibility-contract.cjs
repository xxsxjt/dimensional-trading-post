/* 契约测试 D84：柜台出价公式有八个乘数，界面上只讲了其中两个。
 *
 * 这条缺陷的形状：
 *
 *   shop 的 evaluateCounterOffer 里，最终出价是八个乘数相乘：
 *
 *     var multiplier = npc.premium * cs.attitude * wantBonus * bulkBonus *
 *                      agedBonus * negotiateBonus * tagBonus.multiplier * repFactor;
 *
 *   其中：
 *     ① npc.premium      角色身份定价   1.00~1.45（拾荒者 1.00 → 散修 1.45，差 45%）
 *     ② cs.attitude      当日态度       角色基线 × 当日心情（0.95~1.05）
 *     ③ wantBonus        清单达成率加成 1.00~1.30（凑得越齐他越急着买）
 *     ④ bulkBonus        整单批发加成   ×1.25（凑齐整单才有）
 *     ⑤ agedBonus        陈年酒加成     ×1.30（藏家 + 陈年 >10 天）
 *     ⑥ negotiateBonus   议价本事加成   1.00~1.06（玩家技能）
 *     ⑦ tagBonus.multiplier 标签系数   D74 修过，界面上有
 *     ⑧ repFactor        声誉系数       D62 修过，界面上有
 *
 *   而柜台上玩家能看到的只有 ⑦⑧。
 *   ①②③④⑤⑥ 六项 —— 一个字都没提。
 *
 *   后果是具体的，不是「不够友好」这种空话：
 *
 *   一、议价技能面板写着「嘴皮子越利，出价越高」，
 *      柜台上却从不说它加了多少 —— 技能看得见（D43）却**说不上话**。
 *   二、陈年酒 +30% 完全隐形 —— 玩家把酒在仓库放十天再卖给藏家，
 *      多拿三成，他不知道；他也不知道「再放几天就能沾上这个加成」。
 *   三、清单达成率写着 78%，但「凑得越齐他越急着买」这条因果没写。
 *   四、「整单凑齐，出价含批发加成」说了加成的**存在**，不说它是 ×1.25。
 *   五、同一批货，藏家给你 ×1.40 的身份定价、拾荒者只给 ×1.00 ——
 *      而这件事玩家**看不到**，于是「这批货该卖给谁」根本没法回答。
 *
 * 修法：商店把八项逐项**记进柜台状态**（cs.priceBreakdown），
 *       界面只负责把这些数字显示出来，不许自己另算一套。
 *
 * 本套件守八件事：
 *   ① 柜台状态里有 priceBreakdown 字段（初始就有，不靠迁移补）；
 *   ② 分解是**八项**，一项都不许少；
 *   ③ 八项的值必须**等于**真正参与出价公式的那八个数（不许是两套数）；
 *   ④ 商旅上台时（还没摆货）分解就已经摆出来了；
 *   ⑤ 界面必须把八项都显示出来，并写出总乘数；
 *   ⑥ 界面不许自己算这些系数（只显示，不另算）；
 *   ⑦ 陈年酒的门槛与生效都要说出来；
 *   ⑧ 兜底渲染（没有 UI 模块时）显示同样的东西。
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
const cssSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.css'), 'utf8');

/* 剥掉注释 —— 注释里可以提这件事（「不许自己算」），代码里不许有字面量。 */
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
  const listeners = {};
  const node = {
    tag, className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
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
  node.classList = {add() {}, remove() {}, contains() { return false; }, toggle() {}};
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

/* ══ 载入真实模块 ═════════════════════════════════════════ */
function loadShop(seed) {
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
  const context = vm.createContext({window, document, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  /* 真实的 UI 模块已经载进来了 ——
   * 但它的渲染函数要真的跑（柜台面板必须真的画出来），
   * 而它的回调我们又要抓在手（摆货要靠 onSelect）。
   *
   * 于是：把回调型的渲染函数换成记账版，
   * 把**柜台面板**那一处包一层 —— 记账 + 真的画。 */
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  realUI.renderItemDetail = function (n, d) { callbacks.detail = d; };
  realUI.renderMarketBoard = function (n, d) { callbacks.market = d; };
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
    state: () => window.WastelandShop.getState()};
}

/* 造一局：一个商旅（可指定身份定价/态度/角色/标签）+ 若干件指定 SKU 的货。 */
function scenario(opts) {
  const o = opts || {};
  const s = loadShop();
  const values = s.values;
  const live = s.state();
  const core = s.core();
  Object.keys(live.grid.items).forEach(function (id) { core.remove(live.grid, id); });
  for (let i = 0; i < (o.count || 4); i++) {
    const item = core.createItem(o.skuId || 'iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'});
    if (o.agedDays != null) item.agedDays = o.agedDays;
    let placed = false;
    for (let row = 0; row < live.grid.rows && !placed; row++) {
      for (let col = 0; col < live.grid.cols && !placed; col++) {
        if (core.canPlace(live.grid, item, col, row)) { core.place(live.grid, item, col, row); placed = true; }
      }
    }
    assert.ok(placed, '货必须放得进仓库');
  }
  live.todayNPCs = [Object.assign({
    id: 'npc_x', name: '测试商旅', label: '测试商旅', role: 'trader',
    budget: 1000000, premium: 1.0, attitude: 1.0,
    wants: [], offers: [], activated: false, dispatched: false,
    tags: [], faction: '中立'
  }, o.npc || {})];
  live.gold = 1000000;
  live.counterState = {npcId: null, npc: null, slots: new Array(32).fill(null),
    phase: 'idle', offer: null, attitude: 1.0};
  live._counterItems = {};
  live.worldLocked = false;
  values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: values.get(SAVE_KEY)});
  const ids = Object.values(s2.state().grid.items).map(function (e) { return e.item.id; });
  return {s: s2, ids: ids};
}

/* 摆货上台，返回柜台状态。
 * put 明确给 0 就是「一件都不摆」—— 不能用 || 兜底
 * （0 是假值，||1 会变成摆一件，量出来的就不是「摆货前」的状态了）。 */
function negotiate(opts) {
  const {s, ids} = scenario(opts);
  s.callbacks.queue.cb.onActivate('npc_x');
  const put = (opts.put != null) ? opts.put : 1;
  for (let i = 0; i < put; i++) s.callbacks.grid.onSelect(ids[i]);
  return {s: s, st: s.state(), cs: s.state().counterState};
}

/* 喂给真实 renderCounter 的数据。 */
function counterViewData(cs, npc) {
  return Object.assign({}, cs, {
    slots: cs.slots || [],
    npc: cs.npc || npc || {},
    npcId: cs.npcId || 'npc_x',
    phase: cs.phase === 'idle' ? 'negotiating' : cs.phase
  });
}

/* ══ 一、状态里有这个字段 ═══════════════════════════════════ */
console.log('\n[一] 柜台状态必须自带这个字段');

test('D84: 柜台初始状态必须自带 priceBreakdown', function () {
  assert.ok(/priceBreakdown\s*:\s*\[\]/.test(shopCode),
    'counterState 初始必须自带 priceBreakdown: []');
});

test('D84: evaluateCounterOffer 必须写 cs.priceBreakdown', function () {
  assert.ok(/cs\.priceBreakdown\s*=/.test(shopCode),
    'cs.priceBreakdown 必须被赋值 —— 不写 = 界面没东西可显示');
});

test('D84: 分解里必须有全部八项', function () {
  ['premium', 'attitude', 'wantBonus', 'bulkBonus', 'agedBonus', 'negotiate', 'tag', 'rep']
    .forEach(function (key) {
      assert.ok(new RegExp("key:\\s*'" + key + "'").test(shopCode),
        '分解里必须有 ' + key + ' 这一项');
    });
});

test('D84: 八项必须按出价公式的顺序排', function () {
  /* 顺序错的话，玩家看到的第一项就不是最重要的那项，
   * 而这个列表是要当「出价怎么算出来的」读的。 */
  const keys = ['premium', 'attitude', 'wantBonus', 'bulkBonus', 'agedBonus', 'negotiate', 'tag', 'rep'];
  const idx = keys.map(function (k) { return shopCode.indexOf("key: '" + k + "'"); });
  assert.ok(idx.every(function (v) { return v >= 0; }), '八项必须都在');
  for (let i = 1; i < idx.length; i++) {
    assert.ok(idx[i] > idx[i - 1],
      '顺序错了这一处：' + keys[i] + ' 跑到了 ' + keys[i - 1] + ' 前面');
  }
});

/* ══ 二、分解的值必须等于真正参与公式的数 ═══════════════════ */
console.log('\n[二] 分解的值不许跟出价公式走散');

test('D84: 八项的值必须来自出价公式用的那几个变量', function () {
  /* 界面显示的 ×1.30 如果跟真正乘进公式的不是同一个数，
   * 那玩家就被界面骗了 —— 比不显示更糟。 */
  const m = shopCode.match(/var priceBreakdown = _priceBreakdown\(npc,\s*\{([\s\S]*?)\}\);/);
  assert.ok(m, '找不到 _priceBreakdown 的调用点');
  const body = m[1];
  const pairs = {
    premium: /premium:\s*npc\.premium/,
    attitude: /attitude:\s*cs\.attitude/,
    wantBonus: /wantBonus:\s*wantBonus/,
    bulkBonus: /bulkBonus:\s*bulkBonus/,
    agedBonus: /agedBonus:\s*agedBonus/,
    negotiate: /negotiate:\s*negotiateBonus/,
    tag: /tag:\s*tagBonus\.multiplier/,
    rep: /rep:\s*repFactor/
  };
  Object.keys(pairs).forEach(function (k) {
    assert.ok(pairs[k].test(body),
      k + ' 这一项必须直接取公式里的那个变量 —— 抄一份就会走散');
  });
});

test('D84: 出价公式必须还是那八项（不许偷偷加减一项）', function () {
  const m = shopCode.match(/var multiplier = ([^;]+);/);
  assert.ok(m, '找不到出价公式那一行');
  const terms = m[1].split('*').map(function (s) { return s.trim(); }).filter(Boolean);
  assert.strictEqual(terms.length, 8,
    '出价公式必须还是八项乘数 —— 实测：' + terms.length + ' 项：' + terms.join(' * '));
});

test('D84: 分解里不许出现写死的乘数（那会跟公式走散）', function () {
  const m = shopCode.match(/var priceBreakdown = _priceBreakdown\(npc,\s*\{([\s\S]*?)\}\);/);
  assert.ok(m, '找不到 _priceBreakdown 的调用点');
  assert.ok(!/\d\.\d\d/.test(m[1]),
    '分解里不许写死任何乘数 —— 实测：' + m[1]);
});

test('D84: 摆货前的基准分解也必须走同一个函数', function () {
  assert.ok(/function _baselineBreakdown/.test(shopCode),
    '必须有 _baselineBreakdown —— 摆货前也要有一份分解');
  const i = shopCode.indexOf('function _baselineBreakdown');
  const body = shopCode.slice(i, shopCode.indexOf('\n  }', i));
  assert.ok(/_priceBreakdown\(/.test(body),
    '基准分解必须走 _priceBreakdown —— 另写一份就会走散');
  /* 不许在里面自己摆一张八项的表 ——
   * 那样两处的「八项」就会各走各的，少一项都不知道。 */
  assert.ok(!/key\s*:\s*'premium'/.test(body),
    '基准分解里不许自己摆八项的表 —— 必须走 _priceBreakdown');
  assert.ok(!/key\s*:\s*'rep'/.test(body),
    '基准分解里不许自己摆八项的表 —— 必须走 _priceBreakdown');
});

/* ══ 三、上台就有 ═══════════════════════════════════════════ */
console.log('\n[三] 商旅上台那一刻，分解就得在');

test('D84: activateNpc 必须摆出分解', function () {
  const i = shopCode.indexOf('function activateNpc');
  assert.ok(i > 0, '找不到 activateNpc');
  const body = shopCode.slice(i, i + 4000);
  assert.ok(/priceBreakdown\s*=\s*_baselineBreakdown/.test(body),
    '商旅上台时必须摆出分解 —— 不然玩家摆货前看不到「他本身值多少倍」');
});

test('D84: 摆货前的基准分解必须真的有八项', function () {
  const r = negotiate({put: 0, npc: {premium: 1.45, label: '散修'}});
  const bd = r.cs.priceBreakdown;
  assert.ok(Array.isArray(bd), '上台后必须有 priceBreakdown 数组');
  assert.strictEqual(bd.length, 8, '必须正好八项 —— 实测：' + (bd && bd.length));
  const prem = bd.filter(function (p) { return p.key === 'premium'; })[0];
  assert.ok(prem, '必须有 premium 这一项');
  assert.strictEqual(prem.value, 1.45, '身份定价必须显示真值 —— 实测：' + prem.value);
});

test('D84: 摆货前的达成率加成必须是「无缺口」的 1.30', function () {
  /* 摆货前还没有缺口，达成率按 1.0 算 → 加成 ×1.30。
   * 写死成 1.0 就等于骗玩家「凑齐了也不加价」。 */
  const r = negotiate({put: 0, npc: {wants: [{category: 'material', qty: 3}]}});
  const wb = r.cs.priceBreakdown.filter(function (p) { return p.key === 'wantBonus'; })[0];
  assert.ok(wb, '必须有 wantBonus 这一项');
  assert.strictEqual(wb.value, 1.3,
    '摆货前的达成率加成必须是 ×1.30（无缺口）—— 实测：' + wb.value);
});

test('D84: 摆货前的议价加成必须跟着技能走', function () {
  /* 技能 0 → ×1.00，技能 100 → ×1.06。
   * 写死成 1.0 就等于「议价技能在柜台上不起作用」。 */
  const zero = negotiate({put: 0});
  const zeroNeg = zero.cs.priceBreakdown.filter(function (p) { return p.key === 'negotiate'; })[0];
  assert.strictEqual(zeroNeg.value, 1.0, '没练嘴皮子时必须是 ×1.00 —— 实测：' + zeroNeg.value);

  /* 技能 100 的那一局要单独造 —— 技能写在存档里。 */
  const s = loadShop();
  const live = s.state();
  live.playerSkill = {identify: {}, negotiate: 100, health: 100};
  live.todayNPCs = [{id: 'npc_x', name: '测试商旅', label: '测试商旅', role: 'trader',
    budget: 1000000, premium: 1.0, attitude: 1.0, wants: [], offers: [],
    activated: false, dispatched: false, tags: [], faction: '中立'}];
  live.counterState = {npcId: null, npc: null, slots: new Array(32).fill(null),
    phase: 'idle', offer: null, attitude: 1.0};
  live._counterItems = {};
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  s2.callbacks.queue.cb.onActivate('npc_x');
  const cs2 = s2.state().counterState;
  const neg = cs2.priceBreakdown.filter(function (p) { return p.key === 'negotiate'; })[0];
  assert.ok(neg, '上台后必须有 negotiate 这一项');
  assert.ok(Math.abs(neg.value - 1.06) < 1e-9,
    '满技能时议价加成必须是 ×1.06 —— 实测：' + neg.value);
});

test('D84: 摆完货后分解必须重算（不是上台那一份）', function () {
  /* 摆齐整单会拿到批发加成 ×1.25 —— 摆货前的分解里没有它。 */
  const r = negotiate({put: 1, npc: {wants: [{category: 'material', qty: 1}]}});
  const bulk = r.cs.priceBreakdown.filter(function (p) { return p.key === 'bulkBonus'; })[0];
  assert.ok(bulk, '必须有 bulkBonus 这一项');
  assert.strictEqual(bulk.value, 1.25, '凑齐整单后批发加成必须是 ×1.25 —— 实测：' + bulk.value);
});

test('D84: 摆完货后议价加成必须跟着技能走', function () {
  /* 摆完货走的是 evaluateCounterOffer 那条路径 ——
   * 它自己算一遍 negotiateBonus。技能 100 时必须是 ×1.06。
   * 写死成 1.0 就等于「议价技能白练」。 */
  const s = loadShop();
  const live = s.state();
  const core = s.core();
  Object.keys(live.grid.items).forEach(function (id) { core.remove(live.grid, id); });
  const item = core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'});
  let placed = false;
  for (let row = 0; row < live.grid.rows && !placed; row++) {
    for (let col = 0; col < live.grid.cols && !placed; col++) {
      if (core.canPlace(live.grid, item, col, row)) { core.place(live.grid, item, col, row); placed = true; }
    }
  }
  live.playerSkill = {identify: {}, negotiate: 100, health: 100};
  live.todayNPCs = [{id: 'npc_x', name: '测试商旅', label: '测试商旅', role: 'trader',
    budget: 1000000, premium: 1.0, attitude: 1.0, wants: [], offers: [],
    activated: false, dispatched: false, tags: [], faction: '中立'}];
  live.counterState = {npcId: null, npc: null, slots: new Array(32).fill(null),
    phase: 'idle', offer: null, attitude: 1.0};
  live._counterItems = {};
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  s2.callbacks.queue.cb.onActivate('npc_x');
  const id = Object.values(s2.state().grid.items)[0].item.id;
  s2.callbacks.grid.onSelect(id);
  const cs = s2.state().counterState;
  const neg = cs.priceBreakdown.filter(function (p) { return p.key === 'negotiate'; })[0];
  assert.ok(neg, '摆完货后必须有 negotiate 这一项');
  assert.ok(Math.abs(neg.value - 1.06) < 1e-9,
    '满技能时摆完货的议价加成必须是 ×1.06 —— 实测：' + neg.value);
});

test('D84: 换商旅时分解必须换成新商旅的（不残留上一位的）', function () {
  /* 换商旅走 _returnCounterItems 清场 + activateNpc 重算。
   * 清场后 activateNpc 会摆上新商旅的基准分解 ——
   * 所以「换完之后」分解**不是空的**，而是新商旅的那一份。
   *
   * 真正要卡的是**残留**：新商旅上台后，柜台上不许还挂着上一位的身份定价。
   * 甲是 ×1.45、乙是 ×1.00 —— 要是残留了，玩家照着一个错的价做决定。 */
  const s = loadShop();
  const live = s.state();
  live.todayNPCs = [
    {id: 'npc_a', name: '甲', label: '甲', role: 'trader', budget: 1000000,
      premium: 1.45, attitude: 1.0, wants: [], offers: [], activated: false,
      dispatched: false, tags: [], faction: '中立'},
    {id: 'npc_b', name: '乙', label: '乙', role: 'trader', budget: 1000000,
      premium: 1.0, attitude: 1.0, wants: [], offers: [], activated: false,
      dispatched: false, tags: [], faction: '中立'}
  ];
  live.counterState = {npcId: null, npc: null, slots: new Array(32).fill(null),
    phase: 'idle', offer: null, attitude: 1.0};
  live._counterItems = {};
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  s2.callbacks.queue.cb.onActivate('npc_a');
  const aPre = s2.state().counterState.priceBreakdown
    .filter(function (p) { return p.key === 'premium'; })[0];
  assert.strictEqual(aPre.value, 1.45, '甲的身份定价必须是 ×1.45 —— 实测：' + aPre.value);

  s2.callbacks.queue.cb.onActivate('npc_b');
  const cs = s2.state().counterState;
  const bPre = cs.priceBreakdown.filter(function (p) { return p.key === 'premium'; })[0];
  assert.ok(bPre, '换商旅后必须有 premium 这一项');
  assert.strictEqual(bPre.value, 1.0,
    '换商旅后身份定价必须是**乙的** ×1.00 —— 残留了甲的就是 bug —— 实测：' + bPre.value);
  /* 陈年门槛的标记也不能残留 —— 乙不是藏家，甲的标记得清掉。 */
  assert.equal(cs.agedBonusReady, false, '换商旅后陈年门槛提示必须清空');
});

/* ══ 四、界面必须显示 ═══════════════════════════════════════ */
console.log('\n[四] 界面必须把八项摆出来');

test('D84: 界面必须读 priceBreakdown', function () {
  assert.ok(/priceBreakdown/.test(uiCode), '界面必须读 priceBreakdown');
});

test('D84: 界面不许自己算这些乘数（只显示，不另算）', function () {
  const i = uiCode.indexOf('priceBreakdown');
  assert.ok(i > 0, '界面必须读 priceBreakdown');
  const body = uiCode.slice(i, i + 2000);
  /* 不许出现 1.25 / 1.30 / 1.06 / 0.3 / 0.06 这些写死的乘数 ——
   * 一旦界面自己抄一份，公式改了就只有界面没跟上。 */
  assert.ok(!/1\.25|1\.30|1\.06|\b0\.3\b|\b0\.06\b/.test(body),
    '界面不许硬编码乘数 —— 抄一份就会跟公式走散');
});

test('D84: 界面必须写出总乘数', function () {
  assert.ok(/reduce\(function\s*\(acc/.test(uiCode),
    '界面必须把八项乘起来给出总乘数');
  assert.ok(/一共值原来的/.test(uiSrc),
    '界面必须写出总乘数那句话');
});

test('D84: 真渲染：八项必须逐条显示出来', function () {
  const r = negotiate({put: 1, npc: {premium: 1.45, label: '散修', wants: [{category: 'material', qty: 1}]}});
  const s = r.s;
  const container = makeNode('div');
  s.window.WastelandUI.renderCounter(container, counterViewData(r.cs, r.st.todayNPCs[0]), {});
  const text = deepText(container);
  ['身份定价', '态度', '达成率', '批发', '陈年', '议价', '标签', '名声'].forEach(function (word) {
    assert.ok(text.indexOf(word) >= 0,
      '柜台必须显示「' + word + '」这一项 —— 实际：' + text.slice(0, 500));
  });
  assert.ok(/1\.45/.test(text), '必须显示身份定价的真值 1.45 —— 实际：' + text.slice(0, 500));
  assert.ok(/1\.25/.test(text), '必须显示整单批发加成 ×1.25 —— 实际：' + text.slice(0, 500));
});

test('D84: 真渲染：总乘数必须显示出来', function () {
  const r = negotiate({put: 1, npc: {premium: 1.0, attitude: 1.0, wants: [{category: 'material', qty: 1}]}});
  const s = r.s;
  const container = makeNode('div');
  s.window.WastelandUI.renderCounter(container, counterViewData(r.cs, r.st.todayNPCs[0]), {});
  const text = deepText(container);
  assert.ok(/一共值原来的/.test(text), '必须写出总乘数 —— 实际：' + text.slice(0, 500));
  assert.ok(/×\d\.\d\d/.test(text), '总乘数必须是个具体的倍数');
});

test('D84: 真渲染：总乘数必须是八项真乘出来的（不许写死）', function () {
  /* 这一条卡的是「界面把总乘数写死成 1.00」——
   * 那样的话玩家看到的「你的货一共值 ×1.00」永远是真的，
   * 而公式早就改了。 */
  const r = negotiate({put: 1, npc: {premium: 1.45, label: '散修', attitude: 1.0,
    wants: [{category: 'material', qty: 1}]}});
  const expected = r.cs.priceBreakdown.reduce(function (acc, p) {
    return acc * Number(p.value);
  }, 1);
  const s = r.s;
  const container = makeNode('div');
  s.window.WastelandUI.renderCounter(container, counterViewData(r.cs, r.st.todayNPCs[0]), {});
  const text = deepText(container);
  assert.ok(text.indexOf(expected.toFixed(2)) >= 0,
    '界面必须显示真算出来的总乘数 ' + expected.toFixed(2) + ' —— 实际：' + text.slice(0, 500));
});

/* ══ 五、陈年酒的门槛 ═══════════════════════════════════════ */
console.log('\n[五] 陈年酒的门槛与生效都要说出来');

test('D84: 陈年酒加成生效时必须说出来', function () {
  const r = negotiate({put: 1, skuId: 'whisky_700', agedDays: 15,
    npc: {wantAged: true, wants: [{category: 'alcohol', qty: 1}]}});
  assert.equal(r.cs.agedBonusActive, true, '陈年酒加成必须生效');
  const aged = r.cs.priceBreakdown.filter(function (p) { return p.key === 'agedBonus'; })[0];
  assert.ok(aged, '必须有 agedBonus 这一项');
  assert.strictEqual(aged.value, 1.3, '陈年酒加成必须是 ×1.30 —— 实测：' + aged.value);
  const s = r.s;
  const container = makeNode('div');
  s.window.WastelandUI.renderCounter(container, counterViewData(r.cs, r.st.todayNPCs[0]), {});
  const text = deepText(container);
  assert.ok(/陈年/.test(text), '界面必须说陈年酒的事 —— 实际：' + text.slice(0, 500));
  /* 光提「陈年」两个字不够 —— 必须说「已经算进价里」，
   * 否则玩家不知道这一行是「解释当前出价」还是「一条背景知识」。 */
  assert.ok(/已经算进价里/.test(text),
    '界面必须说明陈年加成**已经算进价里** —— 实际：' + text.slice(0, 500));
});

test('D84: 酒还没陈够时，必须告诉玩家「放满 10 天能多拿三成」', function () {
  /* 这是 D84 的关键一步 ——
   * 光显示「陈年酒加成 ×1.30」不够，
   * 玩家得知道**怎么才能拿到它**。 */
  const r = negotiate({put: 1, skuId: 'whisky_700', agedDays: 3,
    npc: {wantAged: true, wants: [{category: 'alcohol', qty: 1}]}});
  assert.equal(r.cs.agedBonusReady, true, '必须标出「再放放就能沾上」');
  const s = r.s;
  const container = makeNode('div');
  s.window.WastelandUI.renderCounter(container, counterViewData(r.cs, r.st.todayNPCs[0]), {});
  const text = deepText(container);
  assert.ok(/10\s*天/.test(text), '必须写出「放满 10 天」—— 实际：' + text.slice(0, 500));
  assert.ok(/1\.30/.test(text), '必须写出加成的倍数 ×1.30 —— 实际：' + text.slice(0, 500));
  /* 光有「10 天」和「1.30」还不够 —— 必须说这是**能拿到的**，
   * 否则玩家读到的还是一句悬空的数字。 */
  assert.ok(/放满/.test(text),
    '必须说「放满 … 天」—— 玩家要知道自己该做什么 —— 实际：' + text.slice(0, 500));
});

test('D84: 不是他对陈年酒出价时，不许提这事', function () {
  const r = negotiate({put: 1, npc: {wantAged: false, wants: [{category: 'material', qty: 1}]}});
  assert.equal(r.cs.agedBonusReady, false, '不是他对陈年酒出价，就不该提');
});

/* ══ 六、样式与兜底 ═══════════════════════════════════════ */
console.log('\n[六] 样式与兜底渲染');

test('D84: 分解区的样式必须存在（不是死样式）', function () {
  assert.ok(/\.wl-counter-price\b/.test(cssSrc), '分解区必须有样式');
  assert.ok(/\.wl-counter-price__value\b/.test(cssSrc), '每个乘数的样式必须有');
});

test('D84: 界面用的类名必须与 CSS 对得上', function () {
  const cls = ['wl-counter-price', 'wl-counter-price__title', 'wl-counter-price__list',
    'wl-counter-price__row', 'wl-counter-price__name', 'wl-counter-price__value',
    'wl-counter-price__total'];
  cls.forEach(function (c) {
    assert.ok(new RegExp('\\.' + c.replace(/[-]/g, '\\-') + '(?![\\w-])').test(cssSrc),
      'CSS 里必须有 .' + c);
    assert.ok(uiSrc.indexOf(c) >= 0, '界面必须用 .' + c);
  });
  /* 界面用的类名必须**逐字**出现在 CSS 里 ——
   * 类名写错一个字母，样式就落空，整块看着像没画出来。
   * 这一条比「两边都提到过这个名字」严：
   * 它要求界面用的名字**就是** CSS 里那一条规则的名字。 */
  const used = (uiSrc.match(/class:\s*'(wl-counter-price[^']*)'/g) || [])
    .map(function (s) { return s.match(/'(wl-counter-price[^']*)'/)[1]; });
  assert.ok(used.length >= 7, '界面必须用到这些类名 —— 实测：' + used.length + ' 个');
  used.forEach(function (c) {
    assert.ok(new RegExp('\\.' + c.replace(/[-]/g, '\\-') + '(?![\\w-])').test(cssSrc),
      '界面用的 .' + c + ' 在 CSS 里没有对应规则 —— 那一块拿不到样式');
  });
});

test('D84: 兜底渲染也必须显示分解', function () {
  const i = shopSrc.indexOf('function _renderCounterFallback');
  assert.ok(i > 0, '必须有兜底渲染器定义');
  const body = shopSrc.slice(i, i + 8000);
  assert.ok(/priceBreakdown/.test(body), '兜底渲染必须显示八项分解');
  assert.ok(/一共值原来的/.test(body), '兜底渲染必须显示总乘数');
});

test('D84: 兜底渲染的总乘数必须是真算出来的', function () {
  const i = shopSrc.indexOf('function _renderCounterFallback');
  const body = shopSrc.slice(i, i + 8000);
  /* 兜底路径自己也算一遍总乘数 ——
   * 它不许写死 ×1.00（那样玩家永远看到假数字）。 */
  const m = body.match(/priceTotal\s*=\s*priceParts\.reduce\(/);
  assert.ok(m, '兜底渲染必须自己把八项乘起来');
  assert.ok(!/一共值原来的 ×1\.00/.test(body),
    '兜底渲染不许把总乘数写死成 ×1.00');
});

test('D84: 成交之后分解必须被清空（不留给下一位商旅）', function () {
  /* 留着的话，下一位商旅刚上台，柜台上先显示的是上一位的身份定价 ——
   * 玩家会照着一个错的价做决定。 */
  const r = negotiate({put: 1, npc: {premium: 1.45, label: '散修',
    wants: [{category: 'material', qty: 1}]}});
  assert.ok(r.cs.priceBreakdown.length > 0, '成交前必须有分解');
  r.s.callbacks.counter.onConfirm();
  const after = r.s.state().counterState;
  assert.equal(after.priceBreakdown.length, 0,
    '成交之后 priceBreakdown 必须清空 —— 实测：' + JSON.stringify(after.priceBreakdown));
  assert.equal(after.agedBonusActive, false, '成交之后陈年标记必须清空');
  assert.equal(after.agedBonusReady, false, '成交之后陈年门槛提示必须清空');
});

test('D84: 旧存档读档后不能崩（priceBreakdown 必须补出来）', function () {
  /* 迁移在 mount() 里 —— 补字段的地方必须在读档路径上。 */
  const i = shopCode.indexOf('function mount()');
  assert.ok(i > 0, '找不到 mount()');
  const body = shopCode.slice(i, i + 6000);
  assert.ok(/if\s*\(!Array\.isArray\(state\.counterState\.priceBreakdown\)\)/.test(body),
    '迁移路径必须补出 priceBreakdown —— 不补的话旧档读进来就是 undefined');
  assert.ok(/agedBonusActive/.test(body), '迁移路径必须补出 agedBonusActive');
  assert.ok(/agedBonusPotential/.test(body), '迁移路径必须补出 agedBonusPotential');
  assert.ok(/agedBonusReady/.test(body), '迁移路径必须补出 agedBonusReady');
});

test('D84: 真读一次旧档，柜台不许崩', function () {
  /* 造一个**没有** priceBreakdown 的旧存档，读档之后
   * 柜台状态必须有这个字段（不许是 undefined）。 */
  const s = loadShop();
  const raw = JSON.parse(s.values.get(SAVE_KEY));
  delete raw.counterState.priceBreakdown;
  delete raw.counterState.agedBonusActive;
  delete raw.counterState.agedBonusReady;
  const s2 = loadShop({[SAVE_KEY]: JSON.stringify(raw)});
  const cs = s2.state().counterState;
  assert.ok(Array.isArray(cs.priceBreakdown),
    '旧存档读档后必须补出 priceBreakdown 数组');
  assert.equal(cs.priceBreakdown.length, 0);
  assert.equal(typeof cs.agedBonusActive, 'boolean');
  assert.equal(typeof cs.agedBonusReady, 'boolean');
});

console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项');
if (failed) process.exit(1);
