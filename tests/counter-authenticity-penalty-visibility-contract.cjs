/* 契约 D87：柜台上的真伪折价（鉴出是仿品 ×0.35 / 看不准 ×0.75）在界面上完全看不见。
 *
 * 缺陷本体：
 *
 *   柜台出价里有一条**按件**生效的真伪折价（D52 立的）：
 *
 *     var FAKE_PENALTY_FAKE   = 0.35;   // 鉴出是假：对方只肯给仿品价
 *     var FAKE_PENALTY_UNSURE = 0.75;   // 看不准：对方也不确定，只肯给七成五
 *
 *     function _counterItemPenalty(item) {
 *       var verdict = _playerVerdict(item);
 *       if (verdict === 'fake')     return FAKE_PENALTY_FAKE;
 *       if (verdict === 'uncertain') return FAKE_PENALTY_UNSURE;
 *       return 1.0;
 *     }
 *
 *   机制是真的，界面却一个字都没解释**价格后果**：
 *     · 鉴定面板上写着「是仿品」「看不准」——
 *       但那只是**结论**，跟钱一点关系都没连起来。
 *       玩家看到出价从 ¤60 掉到 ¤21，
 *       完全不知道是这一件被打了折（以及打了多少）。
 *     · 「看不准」那条（×0.75）连一个字都不说钱的事 ——
 *       玩家根本不知道出价里已经扣掉了 25%。
 *
 *   而 D86 那条「品质门槛七折」是**逐件标出来**的（台面上挂 ×0.70），
 *   两类折价在同一张柜台上，一类看得见、一类看不见。
 *
 * 修法（口径单一来源）：
 *   · shop 侧新增 _authenticityAdjustment(item) ——
 *     「结论 → 系数 → 一句话说明」收成一处，
 *     系数取自结算用的那个 _counterItemPenalty，
 *     于是界面写的 ×0.35 跟结算用的 0.35 不可能对不上；
 *   · 估值循环把真伪说明挂进那一件的 notes；
 *   · 柜台状态下发 fakeVerdictFactor / unsureVerdictFactor，
 *     面板上写清两条口径；
 *   · 界面逐件标出「鉴出是仿品 ×0.35」；
 *   · 内嵌 fallback（UI 模块缺失时走的路）显示同样的内容。
 *
 * 【PRNG 契约】_authenticityAdjustment 是纯查表，不抽随机数。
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
/* 收集所有带指定类名的元素（按 className 里的词切分匹配）。 */
function collectByClass(node, cls, out) {
  out = out || [];
  if (!node) return out;
  const classes = String(node.className || '').split(/\s+/);
  if (classes.indexOf(cls) >= 0) out.push(node);
  (node.children || []).forEach(function (c) { collectByClass(c, cls, out); });
  return out;
}
/* 面板上的**说明行**文字（.wl-counter-hint）。
 * 必须跟逐件标记（.wl-counter-adjust）分开取 ——
 * 否则「逐件标记里有『鉴出是仿品』」会顶替「面板上写了那句话」，
 * 契约就守不住面板那一路了。 */
function hintText(node) {
  return collectByClass(node, 'wl-counter-hint').map(deepText).join(' | ');
}

/* 固定种子的 PRNG —— 每次建会话都用**同一种子的新**流，
 * 这样两个会话看到同一条随机流（当日心情一样），
 * 差异只可能来自被测的那一条规则。 */
function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const D87_SEED = 0xD87;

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
  math.random = rnd || makeRnd(D87_SEED);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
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
  /* 柜台面板必须**真的画出来** —— 契约要验「画出来了什么」。 */
  const realRenderCounter = realUI.renderCounter;
  realUI.renderCounter = function (n, d, cb) {
    callbacks.counter = cb;
    callbacks.counterData = d;
    realRenderCounter(n, d, cb);
  };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    core: () => window.WastelandCore,
    npc: () => window.WastelandNPC,
    state: () => window.WastelandShop.getState()};
}

/* 取出某处 if 的**完整**条件（配平括号）——
 * 简单的 indexOf(')') 会被 Array.isArray(x) 里的括号截断。 */
function ifConditionAt(src, pos) {
  const start = src.lastIndexOf('if (', pos);
  if (start < 0) return '';
  let depth = 0;
  for (let k = start + 3; k < src.length; k++) {
    if (src[k] === '(') depth++;
    else if (src[k] === ')') { depth--; if (depth === 0) return src.slice(start, k + 1); }
  }
  return src.slice(start);
}

/* ══ 一、口径必须只有一个出处 ═════════════════════════════ */
console.log('\n[一] 口径必须只有一个出处');

test('D87: 两个真伪折价系数必须写成命名常量', function () {
  assert.ok(/var\s+FAKE_PENALTY_FAKE\s*=\s*0\.35/.test(shopCode),
    '仿品折价必须写出来（FAKE_PENALTY_FAKE）');
  assert.ok(/var\s+FAKE_PENALTY_UNSURE\s*=\s*0\.75/.test(shopCode),
    '看不准折价必须写出来（FAKE_PENALTY_UNSURE）');
});

test('D87: 说明口径必须收在一处（_authenticityAdjustment）', function () {
  assert.ok(/function\s+_authenticityAdjustment\s*\(/.test(shopCode),
    '必须有 _authenticityAdjustment —— 「结论→系数→说明」不许散在两处');
});

test('D87: 说明的数值必须取自结算用的那个系数', function () {
  const i = shopCode.indexOf('function _authenticityAdjustment');
  assert.ok(i >= 0, '找不到 _authenticityAdjustment');
  const body = shopCode.slice(i, i + 900);
  assert.ok(/_counterItemPenalty\(/.test(body),
    '说明必须问 _counterItemPenalty —— 自己写一份 0.35 就会跟结算走散');
  assert.ok(!/0\.35|0\.75/.test(body),
    '说明函数里不许再写死这两个数');
});

test('D87: 说明文案必须写成查表（不许散落的字面量）', function () {
  assert.ok(/AUTHENTICITY_PENALTY_LABELS/.test(shopCode),
    '说明文案必须写成查表 —— 散落的字面量迟早会走散');
  assert.ok(/AUTHENTICITY_PENALTY_TONES/.test(shopCode),
    '语气必须写成查表 —— 界面要靠它分颜色');
  assert.ok(/fake\s*:\s*'鉴出是仿品/.test(shopCode),
    '仿品那条文案必须在表里');
  assert.ok(/uncertain\s*:\s*'看不准/.test(shopCode),
    '看不准那条文案必须在表里');
});

test('D87: _authenticityAdjustment 必须是纯函数（PRNG 契约）', function () {
  const i = shopCode.indexOf('function _authenticityAdjustment');
  assert.ok(i >= 0, '找不到 _authenticityAdjustment');
  const body = shopCode.slice(i, i + 900);
  assert.ok(!/Math\.random/.test(body),
    '_authenticityAdjustment 抽了随机数 = 整条种子随机流偏移');
});

test('D87: 不许出现「整笔交易一个真伪系数」的老坑', function () {
  /* D52 立的原则：真伪折价**按件**算，不进 multiplier。
   * 一旦整笔共用一个系数，一件假的会把全柜的货一起压价。 */
  assert.ok(!/fakePenalty\s*\*\s*agedBonus/.test(shopCode),
    '不许把真伪折价挂进乘数链');
});

/* ══ 二、逐件调整里必须带上真伪说明 ═════════════════════ */
console.log('\n[二] 逐件调整里必须带上真伪说明');

test('D87: 估值循环必须调 _authenticityAdjustment', function () {
  assert.ok(/_authenticityAdjustment\(item\)/.test(shopCode),
    '估值循环必须问 _authenticityAdjustment');
});

test('D87: 真伪说明必须并进那一件的 notes', function () {
  assert.ok(/adjNotes\s*=\s*adjNotes\.concat\(\[\s*authAdj\.note\s*\]\)/.test(shopCode),
    '真伪说明必须并进 notes —— 界面只认 notes');
});

test('D87: 真伪折价不许混进 multiplier', function () {
  /* 折价已经乘进 itemValue 了，再进 multiplier 就是双重折价。 */
  const i = shopCode.indexOf('function _authenticityAdjustment');
  const j = shopCode.indexOf('adjRow', i);
  assert.ok(j > i, '找不到逐件调整行');
  const body = shopCode.slice(i, j + 400);
  assert.ok(!/multiplier\s*\*=\s*authAdj/.test(body),
    '真伪折价不许再乘进 multiplier —— 那是双重折价');
});

test('D87: 逐件行必须记下真伪结论与系数', function () {
  assert.ok(/authenticity\s*:\s*authAdj\s*\?\s*authAdj\.verdict\s*:\s*null/.test(shopCode),
    '逐件行必须记下 authenticity 结论');
  assert.ok(/authenticityFactor\s*:\s*authAdj\s*\?\s*authAdj\.factor\s*:\s*null/.test(shopCode),
    '逐件行必须记下 authenticityFactor');
});

/* ══ 三、柜台状态必须下发两个系数 ═════════════════════════ */
console.log('\n[三] 柜台状态必须下发两个系数');

test('D87: 柜台初始状态必须自带两个系数', function () {
  assert.ok(/fakeVerdictFactor\s*:\s*null/.test(shopCode),
    'counterState 初始必须自带 fakeVerdictFactor: null');
  assert.ok(/unsureVerdictFactor\s*:\s*null/.test(shopCode),
    'counterState 初始必须自带 unsureVerdictFactor: null');
});

test('D87: 商旅上台时必须下发两个系数', function () {
  assert.ok(/cs\.fakeVerdictFactor\s*=\s*FAKE_PENALTY_FAKE/.test(shopCode),
    'fakeVerdictFactor 必须由常量转发 —— 界面问不到就写不出折了多少');
  assert.ok(/cs\.unsureVerdictFactor\s*=\s*FAKE_PENALTY_UNSURE/.test(shopCode),
    'unsureVerdictFactor 必须由常量转发');
});

test('D87: 界面不许兜底写死这两个数', function () {
  assert.ok(!/0\.35/.test(uiCode), '界面不许把仿品折价写死成 0.35');
  assert.ok(!/0\.75/.test(uiCode), '界面不许把看不准折价写死成 0.75');
});

test('D87: 旧存档必须有迁移兜底', function () {
  assert.ok(/if\s*\(!Number\.isFinite\(state\.counterState\.fakeVerdictFactor\)\)/.test(shopCode),
    '旧存档没有 fakeVerdictFactor = 读档后界面读到 undefined');
  assert.ok(/if\s*\(!Number\.isFinite\(state\.counterState\.unsureVerdictFactor\)\)/.test(shopCode),
    '旧存档没有 unsureVerdictFactor = 读档后界面读到 undefined');
});

test('D87: 柜台清场必须把两个系数清掉', function () {
  const clears = (shopCode.match(/cs\.fakeVerdictFactor\s*=\s*null/g) || []).length;
  assert.ok(clears >= 2,
    '柜台有两个清场点（收台面货 / 成交）—— 实测 ' + clears + ' 处');
});

/* ══ 四、界面上必须说出来 ═══════════════════════════════════ */
console.log('\n[四] 界面上必须说出来');

test('D87: 界面必须读柜台下发的两个系数', function () {
  assert.ok(/fakeVerdictFactor/.test(uiCode),
    '界面必须读 fakeVerdictFactor');
  assert.ok(/unsureVerdictFactor/.test(uiCode),
    '界面必须读 unsureVerdictFactor');
});

test('D87: 界面必须写出仿品折价口径', function () {
  assert.ok(/鉴出是仿品/.test(uiCode),
    '界面必须写「鉴出是仿品的货，对方只肯给 ×X 计价」');
  assert.ok(/看不准/.test(uiCode),
    '界面必须写「看不准的货，对方也拿不准，只给 ×X 计价」');
});

test('D87: 界面必须写「计价」二字（写清是钱的事）', function () {
  assert.ok(/计价/.test(uiCode),
    '界面必须说清这是**计价**折价 —— 只写「是仿品」等于没写');
});

test('D87: 界面的语气必须支持 warn 这一档', function () {
  /* 看不准那条是 warn 语气（不是 bad）——
   * 「看不准」不等于「就是假的」，颜色不能一样。 */
  assert.ok(/note\.tone\s*===\s*'warn'/.test(uiCode),
    '界面必须认 warn 语气');
  assert.ok(/wl-counter-adjust__item--warn/.test(uiCode),
    '界面必须有 warn 档的类名');
});

test('D87: warn 档的样式必须存在', function () {
  assert.ok(/\.wl-counter-adjust__item--warn\b/.test(cssSrc),
    'warn 档的样式必须存在 —— 没有样式 = 看着跟别的没区别');
});

test('D87: 界面用的类名必须跟 CSS 对得上', function () {
  const used = [];
  const re = /wl-counter-adjust[\w-]*/g;
  let m;
  while ((m = re.exec(uiCode)) !== null) used.push(m[0]);
  assert.ok(used.length > 0, '界面必须用到逐件标记的类名');
  used.forEach(function (cls) {
    const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.ok(new RegExp('\\.' + esc + '(?![\\w-])').test(cssSrc),
      '类名 ' + cls + ' 在 CSS 里没有对应样式 —— 那一块拿不到样式，看着像没写');
  });
});

test('D87: 内嵌 fallback 必须显示同样的内容', function () {
  const i = shopCode.indexOf('function _renderCounterFallback');
  assert.ok(i > 0, '找不到 _renderCounterFallback');
  const body = shopCode.slice(i, i + 20000);
  assert.ok(/cs\.fakeVerdictFactor/.test(body),
    'fallback 必须显示仿品折价 —— 两条路显示的东西必须一样');
  assert.ok(/cs\.unsureVerdictFactor/.test(body),
    'fallback 必须显示看不准折价 —— 两条路显示的东西必须一样');
  assert.ok(/fakeNote\.textContent\s*=/.test(body),
    'fallback 必须真的把仿品折价写进界面');
  assert.ok(/unsureNote\.textContent\s*=/.test(body),
    'fallback 必须真的把看不准折价写进界面');
  assert.ok(/wrap\.appendChild\(fakeNote\)/.test(body),
    'fallback 必须把仿品折价挂到面板上');
  assert.ok(/wrap\.appendChild\(unsureNote\)/.test(body),
    'fallback 必须把看不准折价挂到面板上');
  /* 更强：两段说明的**开启条件**必须各自只看自己的字段 ——
   * 条件写成 `false` 或者混进别的判断，界面就少显示一条。 */
  const fakeCond = ifConditionAt(body, body.indexOf('fakeNote'));
  assert.ok(/cs\.fakeVerdictFactor/.test(fakeCond),
    'fallback 的仿品折价必须由系数可用才显示 —— 实测：' + fakeCond);
  const unsureCond = ifConditionAt(body, body.indexOf('unsureNote'));
  assert.ok(/cs\.unsureVerdictFactor/.test(unsureCond),
    'fallback 的看不准折价必须由系数可用才显示 —— 实测：' + unsureCond);
});

test('D87: fallback 必须逐件也标出真伪折价', function () {
  const i = shopCode.indexOf('function _renderCounterFallback');
  const body = shopCode.slice(i, i + 20000);
  assert.ok(/cs\.itemAdjustments/.test(body),
    'fallback 必须读逐件调整 —— 台面上那一件也要挂它的真伪标记');
  assert.ok(/slot\.appendChild\(span\)/.test(body),
    'fallback 必须把逐件标记挂到槽位上');
  /* 逐件标记必须**按这一件自己的 id**取 —— 按别的取就挂错件了。 */
  assert.ok(/fbAdjMap\[id\]/.test(body),
    'fallback 的逐件标记必须按这一件自己的 id 取');
});

/* ══ 五、真机上必须真的算对、真的画出来 ═════════════════════ */
console.log('\n[五] 真机上必须真的算对、真的画出来');

function setEye(st, skill) {
  if (!st.playerSkill) st.playerSkill = {identify: {}, negotiate: 0, health: 100};
  if (!st.playerSkill.identify) st.playerSkill.identify = {};
  ['material','misc','water','food','medicine','tech','equipment','tobacco','alcohol',
   'chemical','illegal'].forEach(function (cat) { st.playerSkill.identify[cat] = skill; });
}

/* 造一局：一个商旅 + 若干件指定 SKU 的货。
 * appraisal 由 opts.appraisal 指定 —— 直接把结论写进 item，
 * 省掉「玩家花钱鉴定」这一步的随机性。 */
function scenario(opts) {
  const o = opts || {};
  const s = loadShop(undefined, makeRnd(D87_SEED));
  const values = s.values;
  const live = s.state();
  const core = s.core();
  Object.keys(live.grid.items).forEach(function (id) { core.remove(live.grid, id); });
  const specs = o.items || [{skuId: 'iron_ingot_1kg', quality: 3}];
  specs.forEach(function (spec) {
    const overrides = {
      quality: spec.quality == null ? 3 : spec.quality,
      genuine: spec.genuine !== false,
      origin: 'trade'
    };
    if (spec.appraisal) {
      overrides.appraised = true;
      overrides.appraisal = spec.appraisal;
    }
    const item = core.createItem(spec.skuId, overrides);
    let placed = false;
    for (let row = 0; row < live.grid.rows && !placed; row++) {
      for (let col = 0; col < live.grid.cols && !placed; col++) {
        if (core.canPlace(live.grid, item, col, col)) { core.place(live.grid, item, col, col); placed = true; }
      }
    }
    assert.ok(placed, '货必须放得进仓库');
  });
  live.todayNPCs = [Object.assign({
    id: 'npc_x', name: '测试商旅', label: '测试商旅', role: 'trader',
    budget: 1000000, premium: 1.0, attitude: 1.0,
    wants: [{category: 'material', qty: 8}],
    excludeCategories: [],
    offers: [], activated: false, dispatched: false,
    tags: [], faction: '中立'
  }, o.npc || {})];
  live.gold = 1000000;
  /* 眼力拉满 —— 鉴定结论确定，不掺随机。 */
  setEye(live, 100);
  live.counterState = {npcId: null, npc: null, slots: new Array(32).fill(null),
    phase: 'idle', offer: null, attitude: 1.0};
  live._counterItems = {};
  live.worldLocked = false;
  values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: values.get(SAVE_KEY)}, makeRnd(D87_SEED));
  const ids = Object.values(s2.state().grid.items).map(function (e) { return e.item.id; });
  return {s: s2, ids: ids};
}

/* 摆货上台，返回柜台状态。
 *
 * 注意：**已鉴出是仿品**的货根本摆不上柜台（handleCounterDrop 会拦，D41/D47），
 * 所以「鉴出是假 → 只值三成」这条路只能这样走：
 *   先把货摆上去（未鉴定）→ 再鉴定 → 出价跟着变（D49 的重算路径）。 */
function negotiate(opts) {
  const r = scenario(opts);
  r.s.callbacks.queue.cb.onActivate('npc_x');
  const put = (opts.put != null) ? opts.put : 1;
  for (let i = 0; i < put; i++) r.s.callbacks.grid.onSelect(r.ids[i]);
  return {s: r.s, st: r.s.state(), cs: r.s.state().counterState, ids: r.ids};
}

/* 把柜台上某一件**鉴定**（结论由真伪 + 眼力决定），返回结论。 */
function appraise(r, index) {
  const res = r.s.window.WastelandShop.appraiseItem(r.ids[index]);
  assert.ok(res, '鉴定必须返回结论');
  r.cs = r.s.state().counterState;
  r.st = r.s.state();
  return res;
}

const UNSURE_APPRAISAL = {verdict: 'uncertain', confidence: 0.4, method: 'skill', binding: true};
const AUTHENTIC_APPRAISAL = {verdict: 'authentic', confidence: 0.9, method: 'skill', binding: true};

test('D87: 鉴出是仿品的货，逐件调整必须报出折价', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3, genuine: false}],
    put: 1
  });
  const verdict = appraise(r, 0);
  assert.strictEqual(verdict.verdict, 'fake',
    '一件未鉴定的仿品，眼力拉满时必须鉴成 fake（实际 ' + verdict.verdict + '）');
  const row = r.cs.itemAdjustments[0];
  assert.ok(row, '摆一件货就该有一行逐件调整');
  assert.strictEqual(row.authenticity, 'fake', '必须标出 authenticity = fake');
  assert.ok(Math.abs(row.authenticityFactor - 0.35) < 1e-9,
    '折价系数必须是 0.35，实际 ' + row.authenticityFactor);
  const note = (row.notes || []).filter(function (n) { return n.key === 'authenticity'; })[0];
  assert.ok(note, 'notes 里必须有 authenticity 那一条');
  assert.strictEqual(note.tone, 'bad', '仿品那条必须是 bad 语气');
  assert.ok(Math.abs(Number(note.value) - 0.35) < 1e-9,
    '说明里必须带真实系数，实际 ' + note.value);
});

test('D87: 看不准的货，逐件调整必须报出折价', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3, appraisal: UNSURE_APPRAISAL}],
    put: 1
  });
  const row = r.cs.itemAdjustments[0];
  assert.strictEqual(row.authenticity, 'uncertain', '必须标出 authenticity = uncertain');
  assert.ok(Math.abs(row.authenticityFactor - 0.75) < 1e-9,
    '折价系数必须是 0.75，实际 ' + row.authenticityFactor);
  const note = (row.notes || []).filter(function (n) { return n.key === 'authenticity'; })[0];
  assert.ok(note, 'notes 里必须有 authenticity 那一条');
  assert.strictEqual(note.tone, 'warn', '看不准那条必须是 warn 语气（不等于就是假的）');
});

test('D87: 真货不许被折价', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3, appraisal: AUTHENTIC_APPRAISAL}],
    put: 1
  });
  const row = r.cs.itemAdjustments[0];
  assert.strictEqual(row.authenticity, null, '真货不该有 authenticity 结论');
  assert.strictEqual(row.authenticityFactor, null, '真货不该有折价系数');
});

test('D87: 没鉴过的货不许被折价', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3}],
    put: 1
  });
  const row = r.cs.itemAdjustments[0];
  assert.strictEqual(row.authenticity, null, '没鉴过不该有 authenticity 结论');
});

test('D87: 不算数的结论（binding=false）不许折价', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3,
      appraisal: {verdict: 'fake', confidence: 0.2, method: 'guess', binding: false}}],
    put: 1
  });
  const row = r.cs.itemAdjustments[0];
  assert.strictEqual(row.authenticity, null, '不算数的结论不该折价');
});

test('D87: 柜台状态必须下发两个系数', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3}],
    put: 1
  });
  assert.ok(Math.abs(r.cs.fakeVerdictFactor - 0.35) < 1e-9,
    'fakeVerdictFactor 必须是 0.35，实际 ' + r.cs.fakeVerdictFactor);
  assert.ok(Math.abs(r.cs.unsureVerdictFactor - 0.75) < 1e-9,
    'unsureVerdictFactor 必须是 0.75，实际 ' + r.cs.unsureVerdictFactor);
});

/* 把柜台状态渲染成 DOM，返回元素与文本。 */
function renderCounterDom(r) {
  const el2 = makeNode('div');
  const data = Object.assign({}, r.cs, {
    slots: r.cs.slots.map(function (id) {
      if (!id) return null;
      const it = r.st._counterItems[id];
      return {id: id, name: it.name, type: it.category, icon: ''};
    }),
    npc: r.cs.npc || {}, npcId: 'npc_x',
    phase: 'negotiating'
  });
  r.s.window.WastelandUI.renderCounter(el2, data, {});
  return el2;
}

/* 走**内嵌 fallback** 那条路：把 UI 模块的 renderCounter 摘掉，
 * shop 就会自己画柜台。 */
function renderCounterFallback(r) {
  r.s.window.WastelandUI.renderCounter = undefined;
  /* 触发一次重算 —— evaluateCounterOffer 末尾会调 render()。 */
  r.s.window.WastelandShop.appraiseItem(r.ids[0]);
  const el2 = r.s.nodes.get('wl-counter');
  assert.ok(el2, '必须有柜台容器');
  return el2;
}

test('D87: 界面必须真的把仿品折价画出来', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3, genuine: false}],
    put: 1
  });
  appraise(r, 0);
  const el2 = renderCounterDom(r);
  /* 面板上的**说明行**（不含逐件标记）必须自己写清折价口径。 */
  const hints = hintText(el2);
  assert.ok(hints.indexOf('鉴出是仿品') >= 0,
    '面板上必须说清是仿品那条，实际说明行：' + hints);
  assert.ok(hints.indexOf('×0.35') >= 0,
    '面板上必须显示仿品折价 ×0.35，实际说明行：' + hints);
  assert.ok(hints.indexOf('计价') >= 0,
    '面板上必须说清是计价上的折价，实际说明行：' + hints);
});

test('D87: 界面必须真的把看不准折价画出来', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3, appraisal: UNSURE_APPRAISAL}],
    put: 1
  });
  const el2 = renderCounterDom(r);
  const hints = hintText(el2);
  assert.ok(hints.indexOf('看不准') >= 0,
    '面板上必须说清看不准那条，实际说明行：' + hints);
  assert.ok(hints.indexOf('×0.75') >= 0,
    '面板上必须显示看不准折价 ×0.75，实际说明行：' + hints);
});

test('D87: 台面上那一件必须挂自己的真伪标记', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3, genuine: false}],
    put: 1
  });
  appraise(r, 0);
  const el2 = renderCounterDom(r);
  /* 逐件标记挂在 .wl-counter-adjust 里 —— 面板上那两句说明不在这个类里。 */
  const badges = collectByClass(el2, 'wl-counter-adjust');
  assert.ok(badges.length > 0, '那一件的槽位上必须挂真伪标记');
  const badgeText = badges.map(deepText).join(' | ');
  assert.ok(badgeText.indexOf('×0.35') >= 0,
    '那一件必须挂 ×0.35 的标记，实际：' + badgeText);
});

test('D87: 真货不许被标上折价标记', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3, appraisal: AUTHENTIC_APPRAISAL}],
    put: 1
  });
  const el2 = renderCounterDom(r);
  const badges = collectByClass(el2, 'wl-counter-adjust');
  const badgeText = badges.map(deepText).join(' | ');
  assert.ok(badgeText.indexOf('×0.35') < 0,
    '真货不该挂仿品标记，实际：' + badgeText);
  assert.ok(badgeText.indexOf('×0.75') < 0,
    '真货不该挂看不准标记，实际：' + badgeText);
});

test('D87: 一件假的只压自己那一件（D52 的机制不许被改坏）', function () {
  /* 机制本身早就在（D52），D87 只是把它显出来。
   * 这里量一下：一件假 + 一件真，同柜出价必须比「两件都真」低。 */
  const both = negotiate({
    npc: {tags: []},
    items: [
      {skuId: 'iron_ingot_5kg', quality: 5},
      {skuId: 'iron_ingot_1kg', quality: 3, genuine: false}
    ],
    put: 2
  });
  appraise(both, 1);
  const clean = negotiate({
    npc: {tags: []},
    items: [
      {skuId: 'iron_ingot_5kg', quality: 5},
      {skuId: 'iron_ingot_1kg', quality: 3}
    ],
    put: 2
  });
  assert.ok(both.cs.offer < clean.cs.offer,
    '有一件是假的，出价必须更低（fake=' + both.cs.offer + ', clean=' + clean.cs.offer + '）');
  /* 真货那件必须一分不少：降幅只相当于假件打折那一档。 */
  const ratio = both.cs.offer / clean.cs.offer;
  assert.ok(ratio > 0.55,
    '真货不许被连坐（ratio=' + ratio.toFixed(3) + '）');
});

test('D87: 真伪折价必须真的进价（不是只显示）', function () {
  /* 用**贵**的货来量 —— 便宜货的差额会被取整吃掉。 */
  const fake = negotiate({
    npc: {tags: []},
    items: [{skuId: 'ration_pack', quality: 3, genuine: false}],
    put: 1
  });
  appraise(fake, 0);
  const clean = negotiate({
    npc: {tags: []},
    items: [{skuId: 'ration_pack', quality: 3}],
    put: 1
  });
  const ratio = fake.cs.offer / clean.cs.offer;
  assert.ok(ratio < 0.45,
    '仿品必须真的被压到三成那一档（ratio=' + ratio.toFixed(3) + '）');
});

test('D87: 台面清空后真伪标记必须被清掉', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3, appraisal: UNSURE_APPRAISAL}],
    put: 1
  });
  assert.ok(r.cs.itemAdjustments.length === 1, '摆货后必须有一行');
  r.s.callbacks.counter.onRemoveFromSlot(0);
  const after = r.s.state().counterState;
  assert.strictEqual(after.itemAdjustments.length, 0,
    '取回后逐件调整必须清空 —— 不清 = 界面上还挂着上一件的真伪标记');
});

test('D87: 内嵌 fallback 必须真的把折价画出来', function () {
  /* UI 模块缺失时走的那条路 —— 显示的内容必须跟主路一样。 */
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3, genuine: false}],
    put: 1
  });
  const el2 = renderCounterFallback(r);
  const text = deepText(el2);
  assert.ok(text.indexOf('鉴出是仿品') >= 0,
    'fallback 必须说清是仿品那条，实际文字：' + text.slice(0, 800));
  assert.ok(text.indexOf('×0.35') >= 0,
    'fallback 必须显示仿品折价 ×0.35，实际文字：' + text.slice(0, 800));
  assert.ok(text.indexOf('看不准') >= 0,
    'fallback 必须说清看不准那条，实际文字：' + text.slice(0, 800));
  assert.ok(text.indexOf('×0.75') >= 0,
    'fallback 必须显示看不准折价 ×0.75，实际文字：' + text.slice(0, 800));
});

test('D87: 内嵌 fallback 必须逐件挂出真伪折价', function () {
  const r = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 3, appraisal: UNSURE_APPRAISAL}],
    put: 1
  });
  const el2 = renderCounterFallback(r);
  const text = deepText(el2);
  assert.ok(text.indexOf('看不准') >= 0,
    'fallback 的台面槽位上必须挂看不准那条标记，实际文字：' + text.slice(0, 800));
  assert.ok(text.indexOf('×0.75') >= 0,
    'fallback 的台面槽位上必须挂 ×0.75，实际文字：' + text.slice(0, 800));
});

/* ══ 六、口径不许分叉 ═════════════════════════════════════ */
console.log('\n[六] 口径不许分叉');

test('D87: 界面与 shop 必须共用同一个折价口径', function () {
  assert.ok(/_authenticityAdjustment/.test(shopCode), 'shop 必须有唯一口径函数');
  assert.ok(!/itemValue\s*\*=\s*0\.35/.test(shopCode), 'shop 里不许再内联写死 0.35');
  assert.ok(!/itemValue\s*\*=\s*0\.75/.test(shopCode), 'shop 里不许再内联写死 0.75');
});

test('D87: 界面不许自己算折价', function () {
  /* 界面自己拿真伪结论去乘一个数就是抄了一份判定 ——
   * 真伪判定与折价都在 shop 一处，界面照单显示。 */
  assert.ok(!/verdict[^\n]{0,60}\*/.test(uiCode),
    '界面不许拿真伪结论去乘任何东西 —— 折价只在 shop 一处');
  assert.ok(!/authenticityFactor\s*[*/]/.test(uiCode),
    '界面不许拿折价系数做乘法 —— 界面只负责显示');
});

/* ══ 收口 ═════════════════════════════════════════════════ */
console.log('');
console.log('D87 契约：' + passed + ' 通过 / ' + (passed + failed) + ' 项');
if (failed) { console.log('失败 ' + failed + ' 项'); process.exit(1); }
console.log('全部通过。');
