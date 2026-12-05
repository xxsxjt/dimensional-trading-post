/* 契约测试 D83：行情冲击会自己走完，界面上必须写「还剩几天」。
 *
 * 这条缺陷的形状：
 *
 *   core 的 advanceDay 里每天有 15% 的概率给某个品类挂一条行情冲击：
 *     缺货   → delta +0.5，持续 3~5 天，系数 ×1.50
 *     涌入   → delta -0.4，持续 2~3 天，系数 ×0.60
 *     断供   → 系数钉在 ×3.00，持续 5~7 天
 *
 *   这些冲击**会精确回到基线**（基线机制 D16 修过），
 *   所以它们全是**临时**的 —— 缺货涨价最多五天后自己回落。
 *
 *   而行情板上写的是：
 *     品类名 · 基准比 · ×1.50 · +50%
 *   —— 只写**当前系数**，**不写还剩几天**。
 *
 *   于是玩家看到的是一个**快照**，却不知道它是临时的：
 *     看到「食物 ×1.50」→ 认定食物涨价了 → 囤一柜
 *     → 两天后冲击到期，系数回到 ×1.00，囤的货全砸手里。
 *
 * 本套件守五件事：
 *   ① 冲击时长口径只有一处（core 的常量），界面不许硬编码；
 *   ② 剩余天数的口径在 core（marketShockState），界面只查表；
 *   ③ 行情板必须写出「还剩几天」；
 *   ④ 写出来的天数必须**等于**真正判剩余天数的那个数；
 *   ⑤ 平稳的品类不许写「还剩 0 天」（不谎报、不噪音）。
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');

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
      (listeners[type] || []).forEach(cb => cb(Object.assign(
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

const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.css'), 'utf8');

/* 剥掉注释 —— 注释里可以提这件事，代码里不许有字面量。 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
}
const coreCode = stripComments(coreSrc);
const uiCode = stripComments(uiSrc);

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n      ' + e.message); }
}

/* ══ 载入 core ══════════════════════════════════════════════ */
/* 固定种子的 PRNG。
 *
 * 这个套件以前直接用真 Math.random ——
 * 于是 core 的 advanceDay 里那 15% 的「随机行情事件」
 * 会在断言中间**插一脚**：
 * 断供测试刚设好 `stockout.water = 3`，
 * 走一天时随机事件恰好又给 water 挂了一条 5~7 天的断供，
 * 计数被覆盖成 6，断言「走一天后断供必须剩 2 天」就红了。
 *
 * 这不是缺陷 D83 的问题，是**测试自己**在跟随机赛跑：
 * 它断言的是「倒计时怎么走」，而倒计时不该被
 * 「会不会碰巧新生一条断供」干扰。
 *
 * 现在接管随机源：种子固定 ⇒ 每次跑**完全一样**的随机流，
 * 断言稳定；而「冲击时长必须落在声明的区间里」那条
 * （跑 60 局 × 30 天收集时长）依然能覆盖到各种时长。 */
function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const D83_SEED = 0xD83;

function loadCore() {
  const math = Object.create(Math);
  math.random = makeRnd(D83_SEED);
  const context = vm.createContext({window: {}, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  vm.runInContext(coreSrc, context, {filename: 'wasteland-core.js'});
  return context.window.WastelandCore;
}
/* ══ 载入 ui ════════════════════════════════════════════════ */
function loadUI(Core) {
  const math = Object.create(Math);
  math.random = makeRnd(D83_SEED);
  const context = vm.createContext({window: {}, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  context.window.WastelandCore = Core;
  context.document = {
    head: makeNode('head'), body: makeNode('body'),
    createElement: makeNode, createTextNode: t => ({textContent: t}),
    getElementById: function () { return null; }
  };
  context.window.document = context.document;
  vm.runInContext(uiSrc, context, {filename: 'wasteland-ui.js'});
  return context.window.WastelandUI;
}

const Core = loadCore();
const UI = loadUI(Core);

function renderBoard(market) {
  const container = makeNode('div');
  UI.renderMarketBoard(container, market);
  return {container: container, text: deepText(container)};
}
function baseMarket(over) {
  const m = {
    coefficients: {water: 1, food: 1, material: 1, tech: 1, medicine: 1, equipment: 1,
      alcohol: 1, chemical: 1, illegal: 1, misc: 1, tobacco: 1},
    stockout: {water: 0, food: 0, material: 0, tech: 0, medicine: 0, equipment: 0,
      alcohol: 0, chemical: 0, illegal: 0, misc: 0, tobacco: 0},
    baselines: {},
    pendingShocks: []
  };
  return Object.assign(m, over || {});
}

/* ══ 一、口径只有一处 ═════════════════════════════════════ */
console.log('\n[一] 冲击时长与概率的口径只有一处');

test('D83: MARKET_EVENT_CHANCE 必须定义在 core', function () {
  assert.ok(/var\s+MARKET_EVENT_CHANCE\s*=\s*0?\.\d+/.test(coreCode),
    'core 必须有 MARKET_EVENT_CHANCE');
});

test('D83: 行情事件的判定必须走 MARKET_EVENT_CHANCE', function () {
  const m = coreCode.match(/if\s*\(\s*Math\.random\(\)\s*<\s*([^)]+)\)\s*\{\s*\n\s*var cats=Object\.keys\(market\.coefficients\)/);
  assert.ok(m, '找不到行情事件的判定那一处');
  assert.ok(/MARKET_EVENT_CHANCE/.test(m[1]),
    '行情事件的判定必须走常量 —— 实测：' + m[1]);
});

test('D83: 行情事件的判定不许硬编码 0.15', function () {
  const m = coreCode.match(/if\s*\(\s*Math\.random\(\)\s*<\s*([^)]+)\)\s*\{\s*\n\s*var cats=Object\.keys\(market\.coefficients\)/);
  assert.ok(m, '找不到行情事件的判定那一处');
  assert.ok(!/0\.15/.test(m[1]),
    '判定处不许硬编码 0.15 —— 实测：' + m[1]);
});

test('D83: 两种冲击的时长必须写成常量表', function () {
  assert.ok(/var\s+MARKET_SHOCKS\s*=\s*\{/.test(coreCode),
    'core 必须有 MARKET_SHOCKS 常量表');
  assert.ok(/shortage\s*:\s*\{\s*delta\s*:\s*0\.5\s*,\s*duration\s*:\s*\[\s*3\s*,\s*5\s*\]/.test(coreCode),
    '缺货冲击必须是 delta 0.5 / 持续 3~5 天');
  assert.ok(/surplus\s*:\s*\{\s*delta\s*:\s*-0\.4\s*,\s*duration\s*:\s*\[\s*2\s*,\s*3\s*\]/.test(coreCode),
    '涌入冲击必须是 delta -0.4 / 持续 2~3 天');
});

test('D83: 断供时长必须写成常量', function () {
  assert.ok(/var\s+MARKET_STOCKOUT_DURATION\s*=\s*\[\s*5\s*,\s*7\s*\]/.test(coreCode),
    '断供持续必须是 5~7 天');
  assert.ok(/var\s+MARKET_STOCKOUT_COEF\s*=\s*3\.0/.test(coreCode),
    '断供系数必须写成常量 3.0');
});

test('D83: 冲击的时长必须从常量取（不许内联 _randInt(3,5)）', function () {
  assert.ok(!/_randInt\(3,\s*5\)/.test(coreCode),
    '不许内联 _randInt(3,5) —— 时长口径会跟常量表走散');
  assert.ok(!/_randInt\(2,\s*3\)/.test(coreCode),
    '不许内联 _randInt(2,3)');
  assert.ok(!/_randInt\(5,\s*7\)/.test(coreCode),
    '不许内联 _randInt(5,7)');
});

test('D83: 建冲击时必须用常量表里的 delta', function () {
  /* delta 也得有单一真值 ——
   * 常量表写着 0.5，建冲击时却传 0.9，那张表就是装饰。 */
  assert.ok(/market\.pendingShocks\.push\(_newShock\(cat,\s*MARKET_SHOCKS\.shortage\.delta,\s*dur0\)\)/.test(coreCode),
    '缺货冲击必须用 MARKET_SHOCKS.shortage.delta');
  assert.ok(/market\.pendingShocks\.push\(_newShock\(cat,\s*MARKET_SHOCKS\.surplus\.delta,\s*dur1\)\)/.test(coreCode),
    '涌入冲击必须用 MARKET_SHOCKS.surplus.delta');
});

test('D83: 建冲击的时长必须用常量表里的区间', function () {
  assert.ok(/_randInt\(MARKET_SHOCKS\.shortage\.duration\[0\],MARKET_SHOCKS\.shortage\.duration\[1\]\)/.test(coreCode),
    '缺货时长必须取自常量表');
  assert.ok(/_randInt\(MARKET_SHOCKS\.surplus\.duration\[0\],MARKET_SHOCKS\.surplus\.duration\[1\]\)/.test(coreCode),
    '涌入时长必须取自常量表');
  assert.ok(/_randInt\(MARKET_STOCKOUT_DURATION\[0\],MARKET_STOCKOUT_DURATION\[1\]\)/.test(coreCode),
    '断供时长必须取自常量表');
});

test('D83: 断供系数必须用常量（不许写死 3.0）', function () {
  assert.ok(/market\.coefficients\[cat\]\s*=\s*MARKET_STOCKOUT_COEF/.test(coreCode),
    '断供时系数必须取自 MARKET_STOCKOUT_COEF');
});

test('D83: core 必须导出 marketShockState', function () {
  assert.ok(/marketShockState\s*:\s*marketShockState/.test(coreCode),
    'core 必须导出 marketShockState');
  assert.ok(/function\s+marketShockState/.test(coreCode),
    'core 必须有 marketShockState 这个函数');
});

test('D83: marketShockState 不许抽随机数（PRNG 契约）', function () {
  const idx = coreCode.indexOf('function marketShockState');
  assert.ok(idx > 0, '找不到 marketShockState');
  const body = coreCode.slice(idx, coreCode.indexOf('\n  }', idx));
  assert.ok(!/Math\.random/.test(body),
    '口径函数不许抽随机数 —— PRNG 槽位会被挪动');
});

test('D83: 界面不许自己扫 pendingShocks（口径不许被抄一份）', function () {
  assert.ok(!/pendingShocks/.test(uiCode),
    '界面不许直接读 pendingShocks —— 必须走 core.marketShockState');
});

/* ══ 二、口径函数本身 ═════════════════════════════════════ */
console.log('\n[二] marketShockState 的口径');

test('D83: 冲击的剩余天数就是 duration（递减计数）', function () {
  const m = baseMarket({pendingShocks: [{category: 'food', delta: -0.4, duration: 3, base: 1}]});
  const rec = Core.marketShockState(m).byCategory.food;
  assert.ok(rec, 'food 必须有一条冲击记录');
  assert.strictEqual(rec.days, 3, '剩余天数必须等于 duration —— 实测：' + rec.days);
  assert.strictEqual(rec.direction, 'down', '跌价冲击方向必须是 down');
});

test('D83: 缺货冲击的方向必须是 up', function () {
  const m = baseMarket({pendingShocks: [{category: 'food', delta: 0.5, duration: 4, base: 1}]});
  const rec = Core.marketShockState(m).byCategory.food;
  assert.strictEqual(rec.direction, 'up', '涨价冲击方向必须是 up');
});

test('D83: 断供的剩余天数就是 stockout 的计数', function () {
  const m = baseMarket({stockout: {water: 4}});
  const rec = Core.marketShockState(m).byCategory.water;
  assert.ok(rec, 'water 必须有一条断供记录');
  assert.strictEqual(rec.days, 4, '断供剩余天数必须等于 stockout 计数');
  assert.ok(rec.stockout, '断供记录里必须有 stockout 字段');
  assert.strictEqual(rec.direction, 'up', '断供方向必须是 up');
});

test('D83: 同品类叠多条冲击时方向按净效果算', function () {
  /* +0.5 与 -0.4 叠加 → 净 +0.1，系数 1.1 → 是涨，不是跌。 */
  const m = baseMarket({pendingShocks: [
    {category: 'food', delta: 0.5, duration: 5, base: 1},
    {category: 'food', delta: -0.4, duration: 2, base: 1}
  ]});
  const rec = Core.marketShockState(m).byCategory.food;
  assert.strictEqual(rec.direction, 'up',
    '净效果为正就该说涨 —— 实测：' + rec.direction);
  assert.strictEqual(rec.days, 5,
    '剩余天数取最晚结束的那一条 —— 实测：' + rec.days);
  assert.strictEqual(rec.shocks.length, 2, '两条冲击都要收进来');
});

test('D83: 断供期间方向不许被冲击改写', function () {
  const m = baseMarket({
    stockout: {food: 5},
    pendingShocks: [{category: 'food', delta: -0.4, duration: 2, base: 1}]
  });
  const rec = Core.marketShockState(m).byCategory.food;
  assert.strictEqual(rec.direction, 'up',
    '断供时系数钉在 3.0，方向必须是涨');
});

test('D83: 没有冲击时不得报出任何品类', function () {
  const s = Core.marketShockState(baseMarket());
  assert.strictEqual(s.any, false, '平稳时 any 必须是 false');
  assert.strictEqual(Object.keys(s.byCategory).length, 0, '平稳时不得有任何品类记录');
});

test('D83: 有冲击时 any 必须是 true', function () {
  const m = baseMarket({pendingShocks: [{category: 'food', delta: -0.4, duration: 3, base: 1}]});
  const s = Core.marketShockState(m);
  assert.strictEqual(s.any, true,
    '有冲击时 any 必须是 true —— 界面靠它判断要不要写那一行');
});

test('D83: 断供在时 any 也必须是 true', function () {
  const m = baseMarket({stockout: {water: 2}});
  assert.strictEqual(Core.marketShockState(m).any, true,
    '断供也是行情变化，any 必须是 true');
});

test('D83: 拿不到行情时必须返回可用的空结构（不许返回 null）', function () {
  const s = Core.marketShockState(null);
  assert.ok(s && typeof s === 'object', '必须返回一个对象，不许返回 null');
  assert.ok(s.byCategory && typeof s.byCategory === 'object',
    '必须带 byCategory —— 界面直接读它，返回 null 会崩');
  assert.strictEqual(s.any, false, '空行情的 any 必须是 false');
});

test('D83: 老存档（没有 pendingShocks）不许崩', function () {
  const s = Core.marketShockState({coefficients: {water: 1.5}});
  assert.ok(s && typeof s === 'object', '必须返回一个对象');
  assert.strictEqual(s.any, false, '老存档没有冲击表时不得谎报');
});

test('D83: 传入 null / undefined 不许崩', function () {
  assert.doesNotThrow(function () { Core.marketShockState(null); });
  assert.doesNotThrow(function () { Core.marketShockState(undefined); });
});

test('D83: 剩余天数必须给出回到基准后的系数', function () {
  const m = baseMarket({
    baselines: {food: 1.2},
    pendingShocks: [{category: 'food', delta: 0.5, duration: 3, base: 1.2}]
  });
  const rec = Core.marketShockState(m).byCategory.food;
  assert.strictEqual(rec.baseCoef, 1.2,
    '基线不是 1.0 时必须报真实的基线 —— 实测：' + rec.baseCoef);
});

/* ══ 三、界面上必须写出来 ═════════════════════════════════ */
console.log('\n[三] 界面上必须写出来');

test('D83: 涨价冲击必须写出「还剩几天」', function () {
  const m = baseMarket({
    coefficients: Object.assign(baseMarket().coefficients, {food: 1.5}),
    pendingShocks: [{category: 'food', delta: 0.5, duration: 3, base: 1}]
  });
  const {text} = renderBoard(m);
  assert.ok(/涨价还剩\s*3\s*天/.test(text),
    '必须写出「涨价还剩 3 天」—— 实测：' + text);
});

test('D83: 跌价冲击必须写出「还剩几天」', function () {
  const m = baseMarket({
    coefficients: Object.assign(baseMarket().coefficients, {food: 0.6}),
    pendingShocks: [{category: 'food', delta: -0.4, duration: 2, base: 1}]
  });
  const {text} = renderBoard(m);
  assert.ok(/跌价还剩\s*2\s*天/.test(text),
    '必须写出「跌价还剩 2 天」—— 实测：' + text);
});

test('D83: 断供必须写出「还剩几天」与「之后恢复供应」', function () {
  const m = baseMarket({
    coefficients: Object.assign(baseMarket().coefficients, {water: 3.0}),
    stockout: {water: 5}
  });
  const {text} = renderBoard(m);
  assert.ok(/断供还剩\s*5\s*天/.test(text),
    '必须写出「断供还剩 5 天」—— 实测：' + text);
  assert.ok(/恢复供应/.test(text),
    '必须写明断供结束会恢复供应 —— 实测：' + text);
});

test('D83: 必须写明之后会回到基准', function () {
  const m = baseMarket({
    coefficients: Object.assign(baseMarket().coefficients, {food: 1.5}),
    pendingShocks: [{category: 'food', delta: 0.5, duration: 3, base: 1}]
  });
  const {text} = renderBoard(m);
  assert.ok(/之后回到\s*×1\.00/.test(text),
    '必须写明「之后回到 ×1.00」—— 实测：' + text);
});

test('D83: 回到的基准必须是真的基线（不许写死 1.00）', function () {
  /* 基线不是 1.0 时（理论上钳制区间是 [0.5, 3]），
   * 界面写「之后回到 ×1.00」就是在骗人。 */
  const m = baseMarket({
    coefficients: Object.assign(baseMarket().coefficients, {food: 1.7}),
    baselines: {food: 1.2},
    pendingShocks: [{category: 'food', delta: 0.5, duration: 3, base: 1.2}]
  });
  const {text} = renderBoard(m);
  assert.ok(/之后回到\s*×1\.20/.test(text),
    '必须写真实的基线 ×1.20 —— 实测：' + text);
  assert.ok(!/之后回到\s*×1\.00/.test(text),
    '不许把基线写死成 1.00 —— 实测：' + text);
});

test('D83: 平稳的品类不许写「还剩 0 天」', function () {
  const {text} = renderBoard(baseMarket());
  assert.ok(!/还剩\s*0\s*天/.test(text),
    '平稳的品类不写那行 —— 实测：' + text);
});

test('D83: 平稳的品类不许出现任何冲击字样', function () {
  const {text} = renderBoard(baseMarket());
  assert.ok(!/还剩/.test(text),
    '没有冲击时一个「还剩」都不该有 —— 实测：' + text);
});

test('D83: 界面必须在老存档（没有冲击表）下不崩', function () {
  assert.doesNotThrow(function () {
    renderBoard({coefficients: {water: 1.5}});
  });
});

test('D83: 界面必须在 core 不可用时降级不崩', function () {
  const bare = loadUI(null);
  const container = makeNode('div');
  assert.doesNotThrow(function () {
    bare.renderMarketBoard(container, baseMarket({
      pendingShocks: [{category: 'food', delta: 0.5, duration: 3, base: 1}]
    }));
  });
});

test('D83: 冲击行的样式必须存在（不是死样式）', function () {
  assert.ok(/\.wl-market-card__shock/.test(cssSrc),
    'CSS 里必须有 .wl-market-card__shock —— 整套样式是死的 = 界面其实什么都没画');
});

test('D83: 界面用的类名必须与 CSS 里的对得上', function () {
  /* 类名对不上 = 那一行根本拿不到样式 = 界面看着像没写。
   * 所以这里不许只查「CSS 里有没有 shock 这个类名」，
   * 要查「界面用的**那个**类名，CSS 里真的能命中」。
   *
   * 注意边界：CSS 里同时存在 `.wl-market-card__shock` 时，
   * 写成 `.wl-market-card__shock\b` 是**不够**的 ——
   * `-` 不是单词字符，`__shock-typo` 也能通过那个 \b。
   * 所以这里用「后面不许再跟单词字符或连字符」来卡。 */
  const m = uiCode.match(/el\('small',\s*\{class:\s*'([^']+)'\}\s*,\s*note\)/);
  assert.ok(m, '找不到界面写冲击行的那一处');
  const cls = m[1];
  const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hit = new RegExp('\\.' + esc + '(?![\\w-])').test(cssSrc);
  assert.ok(hit,
    '界面用的类名是 ' + cls + '，但 CSS 里没有能命中它的规则 —— 那一行拿不到样式');
});

test('D83: 界面必须从 core 查表拿口径', function () {
  assert.ok(/marketShockState/.test(uiCode),
    '界面必须走 core.marketShockState');
});

/* ══ 四、行情事件文案也要说时长 ═══════════════════════════ */
console.log('\n[四] 行情事件文案');

test('D83: 行情事件文案必须写出持续天数', function () {
  assert.ok(/出现缺货，价格上涨（持续/.test(coreCode),
    '缺货事件必须写「（持续 N 天）」');
  assert.ok(/大量涌入，价格暴跌（持续/.test(coreCode),
    '涌入事件必须写「（持续 N 天）」');
  assert.ok(/彻底断供，价格飙升（持续/.test(coreCode),
    '断供事件必须写「（持续 N 天）」');
});

test('D83: 事件文案的天数必须用真实时长变量', function () {
  const m = coreCode.match(/出现缺货，价格上涨（持续\s*([^）]+)）/);
  assert.ok(m, '找不到缺货事件的文案');
  assert.ok(/dur0/.test(m[1]),
    '文案里的天数必须是真的那个时长变量 —— 实测：' + m[1]);
});

/* ══ 五、口径与真正判定的一致性 ═══════════════════════════ */
console.log('\n[五] 口径与真正判定一致');

test('D83: 剩余天数必须等于冲击到期前真正走掉的天数', function () {
  /* 这是最关键的一条：界面上写「还剩 3 天」，
   * 那冲击就真的必须是 3 天后到期 —— 否则界面在骗人。 */
  const m = Core.createMarketState();
  const st = {day: 1, market: m, dispatches: [], returnedLoot: [], grid: Core.createGrid(4, 3)};
  m.pendingShocks.push({category: 'food', delta: -0.4, duration: 3, base: 1});
  const rec = Core.marketShockState(m).byCategory.food;
  assert.strictEqual(rec.days, 3, '剩余天数必须是 3');
  /* 走一天 → 剩 2 天 */
  Core.advanceDay(st);
  const rec2 = Core.marketShockState(m).byCategory.food;
  assert.ok(rec2, '冲击还在时必须有记录');
  assert.strictEqual(rec2.days, 2, '走一天后必须剩 2 天 —— 实测：' + rec2.days);
  /* 再走两天 → 冲击到期消失 */
  Core.advanceDay(st);
  Core.advanceDay(st);
  const rec3 = Core.marketShockState(m).byCategory.food;
  assert.ok(!rec3, '冲击到期后必须不再有记录 —— 界面不该再写「还剩几天」');
});

test('D83: 断供剩余天数必须等于真正走掉的天数', function () {
  const m = Core.createMarketState();
  const st = {day: 1, market: m, dispatches: [], returnedLoot: [], grid: Core.createGrid(4, 3)};
  m.stockout.water = 3;
  m.stockoutBaselines = {water: 1};
  m.baselines = {water: 1};
  assert.strictEqual(Core.marketShockState(m).byCategory.water.days, 3);
  Core.advanceDay(st);
  assert.strictEqual(Core.marketShockState(m).byCategory.water.days, 2,
    '走一天后断供必须剩 2 天');
  Core.advanceDay(st);
  Core.advanceDay(st);
  assert.ok(!Core.marketShockState(m).byCategory.water,
    '断供结束后不得再有记录');
});

test('D83: 冲击的时长必须落在声明的区间里', function () {
  /* 随机跑，收集所有**刚创建**的冲击时长，
   * 断言它们都落在 MARKET_SHOCKS 声明的区间内。
   *
   * 注意必须在「创建的那一刻」采样：duration 是**递减**的，
   * 冲击活着的最后一天会变成 1 —— 那时候采到 1 不代表它只持续 1 天。 */
  const seen = {shortage: [], surplus: [], stockout: []};
  for (let seed = 0; seed < 60; seed++) {
    const m = Core.createMarketState();
    const st = {day: 1, market: m, dispatches: [], returnedLoot: [], grid: Core.createGrid(4, 3)};
    let known = [];
    for (let i = 0; i < 30; i++) {
      const stockBefore = {};
      Object.keys(m.stockout).forEach(function (k) { stockBefore[k] = m.stockout[k]; });
      Core.advanceDay(st);
      /* 新建的冲击：不在 known 里的那些。 */
      m.pendingShocks.forEach(function (sh) {
        if (known.indexOf(sh) >= 0) return;
        known.push(sh);
        const key = sh.delta > 0 ? 'shortage' : 'surplus';
        if (seen[key].indexOf(sh.duration) < 0) seen[key].push(sh.duration);
      });
      /* 新建的断供：计数从 0 变成正数的那一天，读它的初始值。 */
      Object.keys(m.stockout).forEach(function (k) {
        var before = stockBefore[k] || 0;
        var now = m.stockout[k];
        if (before === 0 && now > 0 && seen.stockout.indexOf(now) < 0) {
          seen.stockout.push(now);
        }
      });
    }
  }
  const range = Core.MARKET_SHOCKS.shortage.duration;
  assert.ok(seen.shortage.length > 0, '必须真的采到缺货冲击');
  seen.shortage.forEach(function (d) {
    assert.ok(d >= range[0] && d <= range[1],
      '缺货时长 ' + d + ' 落在声明的 [' + range[0] + ',' + range[1] + '] 之外');
  });
  const srange = Core.MARKET_SHOCKS.surplus.duration;
  assert.ok(seen.surplus.length > 0, '必须真的采到涌入冲击');
  seen.surplus.forEach(function (d) {
    assert.ok(d >= srange[0] && d <= srange[1],
      '涌入时长 ' + d + ' 落在声明的 [' + srange[0] + ',' + srange[1] + '] 之外');
  });
  const strange = Core.MARKET_STOCKOUT_DURATION;
  assert.ok(seen.stockout.length > 0, '必须真的采到断供');
  seen.stockout.forEach(function (d) {
    assert.ok(d >= strange[0] && d <= strange[1],
      '断供时长 ' + d + ' 落在声明的 [' + strange[0] + ',' + strange[1] + '] 之外');
  });
});

console.log('\n' + '-'.repeat(56));
console.log('D83 contract: ' + passed + ' pass / ' + failed + ' fail');
console.log('-'.repeat(56));
process.exit(failed ? 1 : 0);
