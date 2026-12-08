/* 契约 D89：体力是有限经营资源，但玩家在鉴定/复核这一路上，
 * 看不到「自己还剩多少体力」「差多少」「几天能回」。
 *
 * 缺陷本体：
 *
 *   体力机制（D75 立的）是对的：
 *
 *     var STAMINA_MAX = 100;
 *     var STAMINA_RECOVER = 30;   // 每天恢复
 *
 *   D75 已经在**派遣**面板上修过一次同样的洞：
 *     · 面板写「当前体力 X / 100 点」
 *     · 体力不够时按钮**直接禁掉**
 *     · 档次那一排写「体力 N 点（基准 M，省 K）」
 *
 *   但**鉴定 / 复核**这一路完全没跟上：
 *
 *     a. 详情面板的「🔁 再看一眼（8 体力）」按钮
 *        **不因体力不足而禁用** ——
 *        玩家体力 3 点，按钮照样亮着、照样能点，
 *        点下去才被弹回一句
 *        「再看一眼要 8 点体力，当前只剩 3 点」，
 *        而且**不扣钱、不改结论** —— 白点一次；
 *
 *     b. 台面上那一行的复核按钮同样不禁用；
 *
 *     c. 界面上**从来没有**「你还有多少体力」这句话；
 *
 *     d. 「每天恢复多少」这条数**从来没被写出来过** ——
 *        派遣面板只写「每天恢复」，不写恢复多少，
 *        玩家差 4 点体力，不知道要等几天。
 *
 *   这个缺陷的形状跟 D75 同源：**账上扣的那笔与界面上说的不是一回事**。
 *
 * 修法（口径单一来源）：
 *   · shop 侧新增 _staminaPosture() ——
 *     把「当前余额 / 上限 / 每天恢复多少」收成一处，
 *     全部取自**结算用的同一个** _stamina() / STAMINA_RECOVER；
 *   · 详情面板的调用处把 posture 一起下发；
 *   · 柜台数据也把 posture 一起下发；
 *   · 界面据此：
 *     · 体力不够 → 按钮**禁掉**（玩家不用点了才知道）；
 *     · 体力不够 → 写「还差 N 点体力，睡 M 天能回来」；
 *     · 体力够   → 也把余额摆出来（玩家要能权衡）；
 *     · 派遣面板的「每天恢复」补上恢复的数；
 *   · 界面不许自己算恢复量、不许知道 shop 的常量名
 *     （那又会变成第二份口径）。
 *
 * 【PRNG 契约】_staminaPosture 是纯读取，不抽随机数。
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';
const D89_SEED = 0xD89;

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
function findButton(node, labelPart) {
  const out = [];
  (function walk(n) {
    if (!n) return;
    if (n.tag === 'button') {
      const t = deepText(n);
      if (t.indexOf(labelPart) >= 0) out.push({node: n, text: t});
    }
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
  math.random = rnd || makeRnd(D89_SEED);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  const realRenderItemDetail = realUI.renderItemDetail;
  realUI.renderItemDetail = function (n, d, tools, sk, mkt, oR, oA, oRe, oOpts) {
    callbacks.detail = d;
    /* 把 shop **真的**传下来的参数记下来 ——
     * 契约要验「shop 下发了体力姿态」，就不能自己在测试里编一个传进去。 */
    callbacks.detailArgs = {tools: tools, skill: sk, market: mkt, opts: oOpts};
  };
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

/* ══ 造局 ═══════════════════════════════════════════════════
 *
 * withCounter=true  → 商旅上台、货摆上柜台（走台面那一路）
 * withCounter=false → 只有仓库（走详情面板那一路）
 *
 * 体力放在**存档**里再重载 —— 契约要验的是真机上
 * 「界面显示的余额」与「结算读到的余额」是同一个。 */
function scenario(stamina, withCounter) {
  const s = loadShop(undefined, makeRnd(D89_SEED));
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
  live.playerSkill.health = stamina;
  live.todayNPCs = [{
    id: 'npc_x', name: '测试商旅', label: '测试商旅', role: 'trader',
    budget: 1000000, premium: 1.0, attitude: 1.0,
    wants: [{category: 'material', qty: 8}], excludeCategories: [],
    offers: [], activated: false, dispatched: false, tags: [], faction: '中立'
  }];
  live.gold = 1000000;
  values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: values.get(SAVE_KEY)}, makeRnd(D89_SEED));
  const id = Object.values(s2.state().grid.items)[0].item.id;
  if (withCounter) {
    s2.callbacks.queue.cb.onActivate('npc_x');
  }
  s2.callbacks.grid.onSelect(id);
  return {s: s2, id: id};
}

/* ══ 一、口径必须只有一个出处 ═════════════════════════════ */
console.log('\n[一] 口径必须只有一个出处');

test('D89: 体力常量必须写成命名常量', function () {
  assert.ok(/var\s+STAMINA_MAX\s*=\s*100/.test(shopCode),
    '体力上限必须写出来（STAMINA_MAX）');
  assert.ok(/var\s+STAMINA_RECOVER\s*=\s*30/.test(shopCode),
    '每天恢复量必须写出来（STAMINA_RECOVER）');
});

test('D89: 体力姿态口径必须收在一处（_staminaPosture）', function () {
  assert.ok(/function\s+_staminaPosture\s*\(/.test(shopCode),
    '必须有 _staminaPosture —— 「余额 / 上限 / 每天恢复」不许散在两处');
});

test('D89: 体力姿态必须取自结算用的那个 _stamina()', function () {
  const i = shopCode.indexOf('function _staminaPosture');
  assert.ok(i >= 0, '找不到 _staminaPosture');
  const body = shopCode.slice(i, i + 700);
  assert.ok(/_stamina\(\)/.test(body),
    '余额必须问 _stamina() —— 自己读 state.playerSkill.health 就是第二份口径');
  assert.ok(/STAMINA_MAX/.test(body), '上限必须取自 STAMINA_MAX');
  assert.ok(/STAMINA_RECOVER/.test(body), '每天恢复多少必须取自 STAMINA_RECOVER');
});

test('D89: _staminaPosture 必须是纯函数（PRNG 契约）', function () {
  const i = shopCode.indexOf('function _staminaPosture');
  const body = shopCode.slice(i, i + 700);
  assert.ok(!/Math\.random/.test(body),
    '_staminaPosture 抽了随机数 = 整条种子随机流偏移');
});

test('D89: 界面不许知道 shop 的体力常量名', function () {
  assert.ok(!/STAMINA_RECOVER/.test(uiCode),
    '界面不许知道 shop 的常量名 —— 恢复量要由 shop 下发');
  assert.ok(!/STAMINA_MAX/.test(uiCode),
    '界面不许知道 shop 的常量名 —— 上限要由 shop 下发');
});

test('D89: 界面不许自己算恢复量', function () {
  /* 界面写死 30 就是抄了一份口径 —— 以后改了恢复量，
   * 派遣面板与复核面板会各说各话。
   *
   * 判据不能只盯一种写法（`var stamRecover = 30`），
   * 否则换个变量名就漏了。所以这里盯的是**所有可能的取数口**：
   * 恢复量必须**只**从 `stam.recover` / `cStam.recover` / `d.staminaRecover`
   * 这三个下发口进来，别的地方一律不许出现 30。 */
  assert.ok(!/staminaRecover\s*==\s*null\s*\?\s*30\s*:/.test(uiCode),
    '界面不许兜底写死 30');
  /* 所有「恢复量」的赋值点都必须来自下发口。 */
  const assigns = uiCode.match(/(?:var\s+)?\w*[Rr]ecover\w*\s*=\s*[^;\n]+/g) || [];
  assigns.forEach(function (a) {
    assert.ok(/stam\.recover|cStam\.recover|staminaRecover|d\.staminaRecover/.test(a),
      '恢复量的赋值必须来自 shop 下发的口径 —— 实际：' + a.trim());
  });
  /* 界面上不许出现「30 点」这种带恢复量的字面量。 */
  assert.ok(!/30\s*点/.test(uiCode),
    '界面不许出现「30 点」—— 恢复量只从 shop 下发的口径进来');
});

test('D89: 界面不许自己读 playerSkill.health', function () {
  assert.ok(!/playerSkill\s*\.\s*health/.test(uiCode),
    '界面不许直接读体力余额 —— 余额要由 shop 下发');
});

/* ══ 二、shop 必须把姿态下发 ═══════════════════════════════ */
console.log('\n[二] shop 必须把姿态下发');

test('D89: 详情面板的调用处必须下发体力姿态', function () {
  /* shop 里有**三处**要下发体力姿态：
   *   · 两处 renderItemDetail 调用（网格点选那一路 + render() 那一路）
   *   · 一处柜台数据
   * 少一处，那一路的界面就拿不到余额 —— 按钮不禁、差额也不写。 */
  const calls = shopCode.match(/stamina:\s*_staminaPosture\(\)/g) || [];
  assert.ok(calls.length >= 3,
    '三处下发点（两处详情面板 + 一处柜台）必须都在 —— 实测 ' + calls.length + ' 处');
  /* 不许用空对象覆盖掉下发的姿态。 */
  const overrides = shopCode.match(/stamina:\s*\{\s*\}/g) || [];
  assert.strictEqual(overrides.length, 0, '不许用空对象覆盖下发的体力姿态');
});

test('D89: 柜台数据必须下发体力姿态', function () {
  assert.ok(/stamina:\s*_staminaPosture\(\)/.test(shopCode),
    '柜台必须下发体力姿态 —— 台面上的复核按钮也要知道余额');
  /* 柜台下发的那个数必须跟结算读到的是同一个 ——
   * 这一条守住「界面显示的余额 = 账上的余额」。 */
  const r = scenario(41, true);
  const cd = r.s.callbacks.counterData;
  assert.ok(cd && cd.stamina, '柜台数据里必须有体力姿态');
  assert.strictEqual(cd.stamina.current, 41,
    '柜台下发的余额必须是 41（存档里就是 41）');
  assert.strictEqual(cd.stamina.max, 100, '柜台下发的上限必须是 100');
  assert.strictEqual(cd.stamina.recover, 30, '柜台下发的恢复量必须是 30');
});

test('D89: 派遣数据必须下发每天恢复量', function () {
  assert.ok(/staminaRecover:\s*STAMINA_RECOVER/.test(shopCode),
    '派遣面板也要知道每天恢复多少 —— 玩家差 4 点体力要知道等几天');
});

test('D89: 体力姿态必须有对外出口', function () {
  assert.ok(/staminaPosture:\s*function\s*\(\)/.test(shopCode),
    '必须有 staminaPosture 出口 —— 契约测试要能直接问它');
});

/* ══ 三、界面上必须说出来 ═══════════════════════════════════ */
console.log('\n[三] 界面上必须说出来');

test('D89: 详情面板必须写「还差几点体力」', function () {
  assert.ok(/还差/.test(uiCode),
    '界面必须写「还差 N 点体力」—— 玩家最想知道的那个数');
});

test('D89: 详情面板必须写「睡几天能回来」', function () {
  assert.ok(/睡\s*'\s*\+\s*Math\.ceil/.test(uiCode),
    '界面必须按恢复量算出等几天 —— 玩家差 4 点体力要知道等几天');
});

test('D89: 详情面板必须把体力余额摆出来', function () {
  assert.ok(/当前体力/.test(uiCode),
    '界面必须写当前体力 —— 玩家要能权衡「现在看还是明天看」');
});

test('D89: 台面上的复核按钮也必须禁掉', function () {
  const i = uiCode.indexOf('function renderCounter');
  assert.ok(i >= 0, '找不到 renderCounter');
  const body = uiCode.slice(i, i + 30000);
  assert.ok(/\.disabled\s*=/.test(body),
    '台面上的复核按钮必须按体力禁掉');
  assert.ok(/还差/.test(body),
    '台面上也必须写「还差几点体力」');
});

test('D89: 派遣面板必须写出恢复多少', function () {
  const i = uiCode.indexOf('function renderDispatch');
  assert.ok(i >= 0, '找不到 renderDispatch');
  const body = uiCode.slice(i, i + 30000);
  assert.ok(/staminaRecover/.test(body),
    '派遣面板必须读 staminaRecover —— 不许只写「每天恢复」不写恢复多少');
});

/* ══ 四、真机上必须真的对得上 ═════════════════════════════ */
console.log('\n[四] 真机上必须真的对得上');

/* 详情面板那一路：用 shop **真的**传下来的参数渲染。 */
function renderDetail(r) {
  const el2 = makeNode('div');
  const Shop = r.s.window.WastelandShop;
  const dargs = r.s.callbacks.detailArgs;
  r.s.realRenderItemDetail(el2, r.s.callbacks.detail, dargs.tools, dargs.skill, dargs.market, null,
    function (x) { return Shop.appraiseItem(x); },
    function (x) { return Shop.reappraiseItem(x); },
    dargs.opts);
  return {el: el2, txt: deepText(el2), btns: findButton(el2, '再看一眼')};
}

test('D89: 体力姿态必须真的送到详情面板（真机）', function () {
  /* M9 那一类变异（调用处不下发姿态）在**真机**上会立刻失效：
   * 界面拿不到余额 → 不禁按钮 → 体力 3 点时按钮照样亮着。
   * 所以这条断言守住的是「姿态真的到了界面」，而不是源码长什么样。 */
  const r = scenario(3, false);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const opts = r.s.callbacks.detailArgs && r.s.callbacks.detailArgs.opts;
  assert.ok(opts && opts.stamina,
    'shop 必须把体力姿态送到详情面板 —— 实测 opts = ' + JSON.stringify(opts));
  assert.strictEqual(opts.stamina.current, 3, '送过去的余额必须是 3');
  assert.strictEqual(opts.stamina.max, 100, '送过去的上限必须是 100');
  assert.strictEqual(opts.stamina.recover, 30, '送过去的恢复量必须是 30');
});

test('D89: 点仓库格子那一路也必须下发体力姿态', function () {
  /* shop 里下发体力姿态的调用点有**两处**：
   *   · 点仓库格子（gridCb.onSelect）—— 变异 M9
   *   · 鉴定完成后重画详情（render 那一路）—— 变异 M9b
   *
   * 上一条断言盯的是**后一处** —— 因为它在 appraiseItem 之后才读，
   * 而 appraiseItem 会把整个详情面板重画一遍，
   * 把前一次 onSelect 记下的参数**整个盖掉**。
   *
   * 于是 M9（点格子那一路不下发）改掉了源码，测试却一直是绿的 ——
   * 变异测试的「漏网」不是运气差，是这条断言压根没碰到那一处代码。
   *
   * 现在单独一条：只点格子、不鉴定，直接读那一刻的参数。 */
  const r = scenario(3, false);
  /* scenario() 内部已经调过 grid.onSelect(id) —— 这里读的就是那一路的产物。 */
  const opts = r.s.callbacks.detailArgs && r.s.callbacks.detailArgs.opts;
  assert.ok(opts && opts.stamina,
    '点仓库格子也必须下发体力姿态 —— 实测 opts = ' + JSON.stringify(opts));
  assert.strictEqual(opts.stamina.current, 3, '送过去的余额必须是 3');
  assert.strictEqual(opts.stamina.max, 100, '送过去的上限必须是 100');
  assert.strictEqual(opts.stamina.recover, 30, '送过去的恢复量必须是 30');
});

test('D89: 体力不够时详情面板的复核按钮必须禁掉', function () {
  const r = scenario(3, false);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const out = renderDetail(r);
  assert.ok(out.btns.length >= 1,
    '详情面板必须仍有「再看一眼」按钮（只是禁掉），实际文字：' + out.txt.slice(0, 300));
  assert.strictEqual(out.btns[0].node.disabled, true,
    '体力 3 点时按钮必须禁掉 —— 玩家点下去只会被弹回来一句，白点一次');
});

test('D89: 体力够时按钮不许被禁掉', function () {
  const r = scenario(10, false);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const out = renderDetail(r);
  assert.ok(out.btns.length >= 1, '详情面板必须有「再看一眼」按钮');
  assert.notStrictEqual(out.btns[0].node.disabled, true,
    '体力 10 ≥ 起步价 8，按钮不该被禁 —— 禁了就永远看不成第二眼');
});

test('D89: 体力不够时必须写清「差多少」与「等几天」', function () {
  const r = scenario(3, false);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const out = renderDetail(r);
  assert.ok(/还差\s*5\s*点体力/.test(out.txt),
    '必须写「还差 5 点体力」（8 - 3），实际文字：' + out.txt.slice(0, 400));
  assert.ok(/睡\s*1\s*天/.test(out.txt),
    '必须写「睡 1 天能回来」（ceil(5 / 30)），实际文字：' + out.txt.slice(0, 400));
});

test('D89: 界面写的余额必须与结算读到的余额是同一个数', function () {
  const r = scenario(37, false);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const out = renderDetail(r);
  const m = out.txt.match(/当前体力\s*(\d+)\s*\/\s*(\d+)/);
  assert.ok(m, '必须写「当前体力 X / Y 点」，实际文字：' + out.txt.slice(0, 400));
  assert.strictEqual(Number(m[1]), 37, '界面写的余额必须是 37（存档里就是 37）');
  assert.strictEqual(Number(m[2]), 100, '界面写的上限必须是 100');
  /* 结算读到的是同一个 —— 走一次真机：复核要扣的体力。 */
  const before = r.s.state().playerSkill.health;
  r.s.window.WastelandShop.reappraiseItem(r.id);
  const spent = before - r.s.state().playerSkill.health;
  assert.strictEqual(spent, 8, '第一次复核必须真扣 8 点（起步价）');
});

test('D89: 界面上写的恢复量必须与结算恢复的一致', function () {
  const r = scenario(10, false);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const out = renderDetail(r);
  const m = out.txt.match(/每天恢复\s*(\d+)\s*点/);
  assert.ok(m, '必须写「每天恢复 N 点」，实际文字：' + out.txt.slice(0, 400));
  assert.strictEqual(Number(m[1]), 30, '恢复量必须是 30（与结算同一个）');
});

test('D89: 台面上的复核按钮在体力不够时必须禁掉', function () {
  const r = scenario(3, true);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const el2 = makeNode('div');
  r.s.window.WastelandUI.renderCounter(el2, r.s.callbacks.counterData, {
    onReappraiseItem: function (x) { return r.s.window.WastelandShop.reappraiseItem(x); }
  });
  const btns = findButton(el2, '再看一眼');
  assert.ok(btns.length >= 1, '台面上必须有「再看一眼」按钮');
  assert.strictEqual(btns[0].node.disabled, true,
    '体力 3 点时台面按钮必须禁掉');
  const txt = deepText(el2);
  assert.ok(/还差\s*5\s*点体力/.test(txt),
    '台面上也必须写「还差 5 点体力」，实际文字：' + txt.slice(0, 400));
});

test('D89: 台面按钮在体力够时不许被禁掉', function () {
  const r = scenario(10, true);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const el2 = makeNode('div');
  r.s.window.WastelandUI.renderCounter(el2, r.s.callbacks.counterData, {
    onReappraiseItem: function (x) { return r.s.window.WastelandShop.reappraiseItem(x); }
  });
  const btns = findButton(el2, '再看一眼');
  assert.ok(btns.length >= 1, '台面上必须有「再看一眼」按钮');
  assert.notStrictEqual(btns[0].node.disabled, true,
    '体力 10 ≥ 起步价 8，台面按钮不该被禁');
});

test('D89: 体力刚够时按钮不许被禁（差 1 点也算够）', function () {
  /* 边界：体力 8，起步价 8 —— 付得起。
   * 判定被写松成 `>= cost - 1` 时这一条抓不住，
   * 所以必须钉住**刚好够**和**刚好差 1 点**两个边界。 */
  const r = scenario(8, false);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const out = renderDetail(r);
  assert.ok(out.btns.length >= 1, '详情面板必须有「再看一眼」按钮');
  assert.notStrictEqual(out.btns[0].node.disabled, true,
    '体力 8 = 起步价 8，按钮不该被禁 —— 刚好够也要能看');
  const before = r.s.state().playerSkill.health;
  r.s.window.WastelandShop.reappraiseItem(r.id);
  assert.strictEqual(before - r.s.state().playerSkill.health, 8,
    '体力刚好够时必须真扣 8 点');
});

test('D89: 体力差 1 点时按钮必须禁掉', function () {
  const r = scenario(7, false);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const out = renderDetail(r);
  assert.ok(out.btns.length >= 1, '详情面板必须有「再看一眼」按钮');
  assert.strictEqual(out.btns[0].node.disabled, true,
    '体力 7 < 起步价 8，差 1 点也付不起 —— 按钮必须禁掉');
  assert.ok(/还差\s*1\s*点体力/.test(out.txt),
    '必须写「还差 1 点体力」，实际文字：' + out.txt.slice(0, 400));
});

test('D89: 体力刚够时台面按钮也不许被禁', function () {
  const r = scenario(8, true);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const el2 = makeNode('div');
  r.s.window.WastelandUI.renderCounter(el2, r.s.callbacks.counterData, {
    onReappraiseItem: function (x) { return r.s.window.WastelandShop.reappraiseItem(x); }
  });
  const btns = findButton(el2, '再看一眼');
  assert.ok(btns.length >= 1, '台面上必须有「再看一眼」按钮');
  assert.notStrictEqual(btns[0].node.disabled, true,
    '体力 8 = 起步价 8，台面按钮不该被禁');
});

test('D89: 体力差 1 点时台面按钮必须禁掉', function () {
  const r = scenario(7, true);
  r.s.window.WastelandShop.appraiseItem(r.id);
  const el2 = makeNode('div');
  r.s.window.WastelandUI.renderCounter(el2, r.s.callbacks.counterData, {
    onReappraiseItem: function (x) { return r.s.window.WastelandShop.reappraiseItem(x); }
  });
  const btns = findButton(el2, '再看一眼');
  assert.ok(btns.length >= 1, '台面上必须有「再看一眼」按钮');
  assert.strictEqual(btns[0].node.disabled, true,
    '体力 7 < 起步价 8，台面按钮必须禁掉');
});

test('D89: 体力不够时点下去不许既扣钱又没结论', function () {
  /* 这是缺陷最扎人的地方：按钮亮着，点下去**什么都没发生**，
   * 玩家只得到一句弹回提示。修好之后按钮是禁的，这条自然过。 */
  const r = scenario(3, false);
  const Shop = r.s.window.WastelandShop;
  Shop.appraiseItem(r.id);
  const before = Shop.getState().playerSkill.health;
  const beforeAttempts = (Shop.getState()._counterItems[r.id] || {}).appraisalAttempts || 0;
  Shop.reappraiseItem(r.id);
  const after = Shop.getState().playerSkill.health;
  const afterAttempts = (Shop.getState()._counterItems[r.id] || {}).appraisalAttempts || 0;
  assert.strictEqual(after, before, '体力不够时不许扣体力');
  assert.strictEqual(afterAttempts, beforeAttempts, '体力不够时不许消耗一次翻案机会');
});

test('D89: staminaPosture 出口必须与结算读的是同一个数', function () {
  const r = scenario(42, false);
  const p = r.s.window.WastelandShop.staminaPosture();
  assert.ok(p, 'staminaPosture 必须返回姿态');
  assert.strictEqual(p.current, 42, '余额必须是 42');
  assert.strictEqual(p.max, 100, '上限必须是 100');
  assert.strictEqual(p.recover, 30, '恢复量必须是 30');
});

/* ══ 收口 ═════════════════════════════════════════════════ */
console.log('');
console.log('D89 契约：' + passed + ' 通过 / ' + (passed + failed) + ' 项');
if (failed) { console.log('失败 ' + failed + ' 项'); process.exit(1); }
console.log('全部通过。');
