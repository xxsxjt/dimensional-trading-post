/* 契约 D86：按件的标签调整（品质门槛七折 / 偏好品类 +6%）在界面上完全看不见。
 *
 * 缺陷本体：
 *
 *   柜台出价里有两条**按件**生效的标签规则（D58 立的，D52 守着「按件不连坐」）：
 *
 *     // ①「指定规格」：品质低于门槛的货按次品价收（七折）
 *     if (tagBonus.qualityFloor > 0) {
 *       var q = (typeof item.quality === 'number') ? item.quality : 3;
 *       if (q < tagBonus.qualityFloor) itemValue *= 0.7;
 *     }
 *     // ② 身份标签的偏好品类：偏好品类里的货按件加成 6%
 *     if (tagBonus.prefer && tagBonus.prefer.indexOf(item.category) !== -1) {
 *       itemValue *= 1.06;
 *     }
 *
 *   机制是真的，界面却一个字都没解释**价格后果**：
 *     · 「只收品质 3 以上的货」—— 只说了**准入**，没说**折价**。
 *       玩家会以为不合格的货他**不收**，
 *       实际上他照收，只按 ×0.70 计价。
 *     · 偏好品类那条（农场主要 food/water/medicine、+6%）
 *       连准入条件都没写 —— 玩家看得见「农场主」三个字，
 *       却不知道它意味着什么，更不知道对味能多拿 6%。
 *
 *   而且这两个系数是**内联写死**在算价循环里的，
 *   界面拿不到 —— 玩家按界面的理解算出来的价跟结算永远对不上。
 *
 * 修法（口径单一来源）：
 *   · npc.js 新增 counterItemAdjustments(npc, item, ctx) ——
 *     两条按件规则唯一的出处，带两个命名常量；
 *   · shop 侧不再自己乘 0.7 / 1.06，改为调用它，
 *     并把逐件结果记进柜台状态 cs.itemAdjustments；
 *   · 界面照单显示：台面上每一件挂自己的调整标记，
 *     面板上说明门槛折价与偏好品类；
 *   · 内嵌 fallback（UI 模块缺失时走的路）显示同样的内容。
 *
 * 【PRNG 契约】counterItemAdjustments 是纯算术，不抽随机数。
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

const npcSrc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.css'), 'utf8');

/* 剥掉注释 —— 注释里可以提这件事（「不许自己算」），代码里不许有字面量。 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
}
const npcCode = stripComments(npcSrc);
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

/* ══ 载入真实模块 ═════════════════════════════════════════ */
/* 柜台出价里有一项**当日心情**（0.95~1.05 的随机滚动）。
 * 比价时必须让两个会话看到**同一条**随机流，否则差异会被心情淹没 ——
 * 量出来的就不是标签的功劳了。
 *
 * 做法：每次建会话都用**同一种子的新** PRNG。
 *   · 种子一样 → 两个会话的随机序列一样 → 心情一样；
 *   · 每次新建 → 上一个会话消耗掉的随机数不会漏进下一个。
 *
 * （不能用常量随机源：createItem 的 id 也是 Math.random 生成的，
 *   常量会让两件货拿到同一个 id，第二件把第一件顶掉。） */
function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const TAG_SEED = 0xD86;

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
  math.random = rnd || makeRnd(TAG_SEED);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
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
  /* 柜台面板必须**真的画出来** ——
   * 契约要验「画出来了什么」，不能只验数据对不对。 */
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

/* 只载入 npc.js —— 纯函数的测试不需要整套 shop */
function loadNpc() {
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  vm.runInContext(fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8'), context,
    {filename: 'wasteland-npc.js'});
  return context.window.WastelandNPC;
}

/* ══ 一、口径必须只有一个出处 ═════════════════════════════ */
console.log('\n[一] 口径必须只有一个出处');

test('D86: npc.js 必须导出 counterItemAdjustments', function () {
  assert.ok(/counterItemAdjustments\s*:\s*counterItemAdjustments/.test(npcCode),
    'npc.js 必须导出 counterItemAdjustments —— 不导出 = shop 只能自己抄一份');
});

test('D86: 两个按件系数必须写成命名常量', function () {
  assert.ok(/var\s+TAG_QUALITY_FLOOR_PENALTY\s*=\s*0\.7/.test(npcCode),
    '门槛折价必须写出来（TAG_QUALITY_FLOOR_PENALTY）');
  assert.ok(/var\s+TAG_PREFER_BONUS\s*=\s*1\.06/.test(npcCode),
    '偏好加成必须写出来（TAG_PREFER_BONUS）');
  assert.ok(/TAG_QUALITY_FLOOR_PENALTY\s*:\s*TAG_QUALITY_FLOOR_PENALTY/.test(npcCode) &&
            /TAG_PREFER_BONUS\s*:\s*TAG_PREFER_BONUS/.test(npcCode),
    '两个常量必须一起导出 —— 界面问不到就答不出「折了多少」');
});

test('D86: shop 不许再自己乘 0.7 / 1.06', function () {
  assert.ok(!/itemValue\s*\*=\s*0\.7/.test(shopCode),
    'shop 里还写死了 0.7 —— 抄一份就会走散');
  assert.ok(!/itemValue\s*\*=\s*1\.06/.test(shopCode),
    'shop 里还写死了 1.06 —— 抄一份就会走散');
});

test('D86: shop 必须调用 counterItemAdjustments', function () {
  assert.ok(/NPC\.counterItemAdjustments/.test(shopCode),
    'shop 必须问 npc.js 的按件调整函数');
});

test('D86: shop 必须**直接**调它（不许绕一层）', function () {
  /* 写成 `var adjust = null || NPC.counterItemAdjustments` 这种
   * 仍然能通过上面的正则，但口径来源已经不是那一个了 ——
   * 所以这里盯住调用的**形状**：必须是
   * 「NPC.counterItemAdjustments ? NPC.counterItemAdjustments(npc, item, {...}) : 兜底」。 */
  assert.ok(/var\s+adjust\s*=\s*NPC\.counterItemAdjustments\s*\?\s*NPC\.counterItemAdjustments\(/.test(shopCode),
    'shop 必须直接调用 NPC.counterItemAdjustments —— 绕一层就可能绕到别的口径上');
  assert.ok(/NPC\.counterItemAdjustments\(npc,\s*item,\s*\{/.test(shopCode),
    '调用必须把 npc 与 item 传进去 —— 少传一个就算的不是那一件');
  assert.ok(/qualityFloor:\s*tagBonus\.qualityFloor/.test(shopCode),
    '门槛必须原样传进去 —— 自己读 npc.tags 就是第二份口径');
  assert.ok(/prefer:\s*tagBonus\.prefer/.test(shopCode),
    '偏好品类必须原样传进去 —— 自己读 npc.tags 就是第二份口径');
});

test('D86: counterItemAdjustments 必须是纯函数（PRNG 契约）', function () {
  const i = npcCode.indexOf('function counterItemAdjustments');
  assert.ok(i >= 0, 'counterItemAdjustments 不见了');
  const body = npcCode.slice(i, i + 1600);
  assert.ok(!/Math\.random/.test(body),
    'counterItemAdjustments 抽了随机数 = 整条种子随机流偏移');
});

/* ══ 二、按件口径本身必须算对 ═════════════════════════════ */
console.log('\n[二] 按件口径本身必须算对');

const npc = loadNpc();

test('D86: 低于门槛的货必须按七折计价', function () {
  const r = npc.counterItemAdjustments({tags:['指定规格']},
    {quality: 1, category: 'material'}, {qualityFloor: 3});
  assert.ok(Math.abs(r.qualityPenalty - 0.7) < 1e-9,
    '品质 1 低于门槛 3，应打七折，实际 ×' + r.qualityPenalty);
  assert.ok(r.belowFloor === true, '必须标出 belowFloor —— 界面要标出这一件');
});

test('D86: 够格的货不许被门槛打折', function () {
  const r = npc.counterItemAdjustments({tags:['指定规格']},
    {quality: 5, category: 'material'}, {qualityFloor: 3});
  assert.ok(Math.abs(r.qualityPenalty - 1.0) < 1e-9,
    '品质 5 高于门槛 3，不该打折，实际 ×' + r.qualityPenalty);
  assert.ok(r.belowFloor === false, '不该标 belowFloor');
});

test('D86: 命中偏好品类的货必须按 +6% 计价', function () {
  const r = npc.counterItemAdjustments({tags:['农场主']},
    {quality: 3, category: 'food'}, {prefer: ['food','water','medicine']});
  assert.ok(Math.abs(r.preferBonus - 1.06) < 1e-9,
    '对味的货应加 6%，实际 ×' + r.preferBonus);
  assert.ok(r.preferred === true, '必须标出 preferred');
});

test('D86: 不对味的货不许拿到偏好加成', function () {
  const r = npc.counterItemAdjustments({tags:['农场主']},
    {quality: 3, category: 'material'}, {prefer: ['food','water','medicine']});
  assert.ok(Math.abs(r.preferBonus - 1.0) < 1e-9,
    '材料不该有偏好加成，实际 ×' + r.preferBonus);
  assert.ok(r.preferred === false, '不该标 preferred');
});

test('D86: 两条规则必须按件连乘', function () {
  const r = npc.counterItemAdjustments({tags:['指定规格','农场主']},
    {quality: 1, category: 'food'}, {qualityFloor: 3, prefer: ['food']});
  assert.ok(Math.abs(r.multiplier - 0.7 * 1.06) < 1e-9,
    '又低又对味应 ×' + (0.7 * 1.06).toFixed(3) + '，实际 ×' + r.multiplier);
});

test('D86: 没有门槛也没有偏好时必须是 ×1.0', function () {
  const r = npc.counterItemAdjustments({tags:[]},
    {quality: 3, category: 'material'}, {});
  assert.ok(Math.abs(r.multiplier - 1.0) < 1e-9, '无规则应 ×1.00，实际 ×' + r.multiplier);
  assert.strictEqual(r.notes.length, 0, '无规则不该有说明行');
});

test('D86: notes 必须报出每一条命中的规则', function () {
  const r = npc.counterItemAdjustments({tags:['指定规格']},
    {quality: 1, category: 'material'}, {qualityFloor: 3});
  assert.ok(r.notes.length >= 1, '被门槛压价必须有一条说明');
  const n = r.notes[0];
  assert.strictEqual(n.key, 'qualityFloor', '说明的 key 必须是 qualityFloor');
  assert.strictEqual(n.tone, 'bad', '被压价的说明必须是 bad 语气');
  assert.ok(Math.abs(Number(n.value) - 0.7) < 1e-9, '说明里必须带真实系数');
});

/* ══ 三、柜台状态必须带上逐件调整 ═════════════════════════ */
console.log('\n[三] 柜台状态必须带上逐件调整');

test('D86: 柜台初始状态必须自带 itemAdjustments', function () {
  assert.ok(/itemAdjustments\s*:\s*\[\]/.test(shopCode),
    'counterState 初始必须自带 itemAdjustments: []');
});

test('D86: 柜台状态必须记下两个按件系数', function () {
  assert.ok(/qualityFloorPenalty/.test(shopCode) && /preferBonus/.test(shopCode),
    '柜台状态必须记下 qualityFloorPenalty 与 preferBonus —— 界面问不到就写不出折了多少');
});

test('D86: 柜台状态必须记下偏好品类列表', function () {
  assert.ok(/tagPrefer/.test(shopCode),
    '柜台状态必须记下 tagPrefer —— 玩家要靠它知道「这批货该卖给谁」');
});

test('D86: evaluateCounterOffer 必须写 cs.itemAdjustments', function () {
  assert.ok(/cs\.itemAdjustments\s*=/.test(shopCode),
    'cs.itemAdjustments 必须被赋值 —— 不写 = 界面没东西可显示');
});

test('D86: 逐件调整必须清空（三个清场点）', function () {
  const clears = (shopCode.match(/cs\.itemAdjustments\s*=\s*\[\]/g) || []).length;
  assert.ok(clears >= 3,
    '柜台有三个清场点（收台面货 / 台面空 / 成交）—— 逐件调整必须都清，实测 ' + clears + ' 处');
});

test('D86: 旧存档必须有迁移兜底', function () {
  assert.ok(/if\s*\(!Array\.isArray\(state\.counterState\.itemAdjustments\)\)/.test(shopCode),
    '旧存档没有 itemAdjustments 字段 = 读档后界面读到 undefined');
  assert.ok(/if\s*\(!Array\.isArray\(state\.counterState\.tagPrefer\)\)/.test(shopCode),
    '旧存档没有 tagPrefer 字段 = 读档后界面读到 undefined');
});

/* ══ 四、界面上必须说出来 ═══════════════════════════════════ */
console.log('\n[四] 界面上必须说出来');

test('D86: 界面必须读柜台下发的逐件调整', function () {
  assert.ok(/itemAdjustments/.test(uiCode),
    '界面必须读 itemAdjustments —— 不读 = 界面自己判断，等于第二份口径');
});

test('D86: 界面必须把逐件调整**传进**槽位渲染', function () {
  /* 只是「读了 itemAdjustments」还不够 ——
   * 界面可能读了却没往槽位上传，于是台面上还是什么都没标。
   * 所以这里盯两处：
   *   ① _counterSlots 的第四个形参必须叫 adjustments；
   *   ② 调用点必须把 s.itemAdjustments 传进去。 */
  const fnIdx = uiCode.indexOf('function _counterSlots');
  assert.ok(fnIdx >= 0, '找不到 _counterSlots');
  const head = uiCode.slice(fnIdx, fnIdx + 260);
  assert.ok(/function\s+_counterSlots\(slots,\s*cb,\s*offset,\s*adjustments\)/.test(head),
    '_counterSlots 必须接住 adjustments 形参 —— 不接 = 逐件调整没地方显示');
  /* 更强：形参必须**真的被遍历**。
   * 光有形参名不够 —— 写成 `([]).forEach(...)` 形参照样在，
   * 但逐件调整一条也读不到。 */
  const body = uiCode.slice(fnIdx, fnIdx + 1400);
  assert.ok(/adjustments\s*\)\s*\?[^;]*adjustments\s*:/.test(body),
    '_counterSlots 必须真的遍历 adjustments —— 不遍历 = 逐件调整读不到');
  assert.ok(/Array\.isArray\(adjustments\)/.test(body),
    '_counterSlots 必须把 adjustments 当数组处理');
  /* 调用点：几处都要传。
   * 注意函数**定义**本身也是一次「调用点」——
   * 它的形参名叫 adjustments 而不是 s.itemAdjustments，
   * 所以要跳过定义那一处。
   *
   * 正则要能跨过嵌套括号（slots.slice(start, end) 里就有一个），
   * 所以手工配平括号，不用 [^)]* 这种偷懒写法。 */
  const callSites = [];
  let idx = 0;
  while ((idx = uiCode.indexOf('_counterSlots(', idx)) >= 0) {
    let depth = 0, end = -1;
    for (let k = idx + '_counterSlots'.length; k < uiCode.length; k++) {
      if (uiCode[k] === '(') depth++;
      else if (uiCode[k] === ')') { depth--; if (depth === 0) { end = k; break; } }
    }
    if (end < 0) break;
    const call = uiCode.slice(idx, end + 1);
    if (!/^_counterSlots\(slots,\s*cb,\s*offset,\s*adjustments\)$/.test(call)) {
      callSites.push(call);
    }
    idx = end + 1;
  }
  assert.ok(callSites.length >= 2, '柜台槽位有多个渲染入口，实际 ' + callSites.length + ' 处');
  callSites.forEach(function (c) {
    assert.ok(/itemAdjustments/.test(c),
      '调用点必须把 s.itemAdjustments 传进去 —— 实测：' + c);
  });
});

test('D86: 界面不许自己判断哪一件被压价', function () {
  /* 界面自己写 `q < s.tagQualityFloor` 就是抄了一份判定 ——
   * 门槛判定只在 npc.js 一处（D61 的教训）。
   *
   * 注意别误伤详情面板里的品质展示（那是 `item.quality <= 5` 这种
   * 画品质小点的判断，跟门槛判定是两回事）。 */
  assert.ok(!/<\s*s\.tagQualityFloor/.test(uiCode),
    '界面不许自己拿品质跟门槛比 —— 那会跟 npc.js 走散');
  assert.ok(!/item\.quality\s*<\s*[^=]/.test(uiCode),
    '界面不许自己拿货的品质做阈值比较 —— 门槛判定只在 npc.js 一处');
  /* 更强的一条：界面上不许出现任何**门槛比较表达式**。
   * 哪怕写成 `q < floor`（变量换了名）也不许 ——
   * 门槛判定只有一个出处，那就是 npc.js 的 counterItemAdjustments。 */
  assert.ok(!/<\s*(s\.)?(qualityFloor|tagQualityFloor|floor)\b/.test(uiCode),
    '界面上不许出现任何门槛比较 —— 门槛判定只在 npc.js 一处');
  /* 而且「够格的照收但只按 ×X 计价」这一句的**开启条件**
   * 必须只由门槛决定 ——
   * 如果条件里混进了别的判断（比如按逐件调整的数量开），
   * 那界面就会在没有门槛时也显示这一句，或者反过来漏掉。 */
  const noteIdx = uiCode.indexOf('不够格的照收');
  assert.ok(noteIdx >= 0, '界面必须写「不够格的照收，但只按 ×X 计价」');
  const condStart = uiCode.lastIndexOf('if (', noteIdx);
  assert.ok(condStart >= 0, '找不到那句的 if');
  const cond = uiCode.slice(condStart, uiCode.indexOf(')', condStart) + 1);
  assert.ok(!/itemAdjustments/.test(cond),
    '那句的开启条件不许混进 itemAdjustments —— 实测：' + cond);
  assert.ok(/tagQualityFloor\s*>\s*0/.test(cond),
    '那句必须由门槛开启 —— 实测：' + cond);
});

test('D86: 界面必须显示门槛折价', function () {
  assert.ok(/只按/.test(uiCode) && /计价/.test(uiCode),
    '界面必须说清「不够格的照收，只按 ×X 计价」—— 只写准入条件等于没写');
});

test('D86: 界面必须显示偏好品类', function () {
  assert.ok(/偏好/.test(uiCode),
    '界面必须说他偏好什么品类 —— 玩家要靠它决定「这批货该卖给谁」');
});

test('D86: 界面必须显示偏好加成', function () {
  assert.ok(/对味|多拿/.test(uiCode),
    '界面必须说清对味的货多拿多少');
});

test('D86: 界面不许兜底写死 0.7 / 1.06', function () {
  assert.ok(!/:\s*0\.7\b/.test(uiCode), '界面不许把门槛折价兜底写死成 0.7');
  assert.ok(!/:\s*1\.06\b/.test(uiCode), '界面不许把偏好加成兜底写死成 1.06');
  assert.ok(!/×0\.7(?![\d])/.test(uiCode), '界面不许把门槛折价写死成字面量');
});

test('D86: 界面必须用柜台下发的系数', function () {
  assert.ok(/qualityFloorPenalty/.test(uiCode),
    '界面必须读 qualityFloorPenalty');
  assert.ok(/preferBonus/.test(uiCode),
    '界面必须读 preferBonus');
});

test('D86: 台面槽位必须挂逐件标记', function () {
  assert.ok(/wl-counter-adjust/.test(uiCode),
    '台面上每一件必须挂自己的调整标记');
});

test('D86: 逐件标记必须真的被挂到槽位上', function () {
  /* 只看类名不够 —— 类名写了但没 append 到槽位上，
   * 界面上还是什么都没有。所以这里盯住「挂上去」这个动作。 */
  const fnIdx = uiCode.indexOf('function _counterSlots');
  assert.ok(fnIdx >= 0, '找不到 _counterSlots');
  const body = uiCode.slice(fnIdx, fnIdx + 1400);
  assert.ok(/_counterAdjustBadge\(/.test(body),
    '槽位渲染必须调 _counterAdjustBadge');
  assert.ok(/slot\.appendChild\(badge\)/.test(body),
    '标记必须挂到槽位上 —— 不挂 = 台面上什么都没标');
  assert.ok(/adjMap\[item\.id\]/.test(body),
    '标记必须按这一件自己的 id 取 —— 按别的取就挂错件了');
});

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

test('D86: 内嵌 fallback 必须显示同样的内容', function () {
  /* 注意要找**函数定义**而不是第一次出现 ——
   * 渲染分发处会先提到这个名字。 */
  const i = shopCode.indexOf('function _renderCounterFallback');
  assert.ok(i > 0, '找不到 _renderCounterFallback');
  const body = shopCode.slice(i, i + 20000);
  assert.ok(/qualityFloorPenalty/.test(body),
    'fallback 必须显示门槛折价 —— 两条路显示的东西必须一样');
  assert.ok(/preferBonus/.test(body),
    'fallback 必须显示偏好加成 —— 两条路显示的东西必须一样');
  /* 光有字段名不够 —— 字段可能只是被读了却没写进界面。
   * 所以这里盯住「写进 wrap」这个动作。 */
  assert.ok(/qfNote\.textContent\s*=/.test(body),
    'fallback 必须真的把门槛折价写进界面');
  assert.ok(/preferNote\.textContent\s*=/.test(body),
    'fallback 必须真的把偏好加成写进界面');
  assert.ok(/wrap\.appendChild\(qfNote\)/.test(body),
    'fallback 必须把门槛折价挂到面板上');
  assert.ok(/wrap\.appendChild\(preferNote\)/.test(body),
    'fallback 必须把偏好加成挂到面板上');
  /* 更强：这两段的**开启条件**必须各自只看自己的字段 ——
   * 条件写成 `false` 或者混进别的判断，界面就少显示一条。 */
  const qfCond = ifConditionAt(body, body.indexOf('qfNote'));
  assert.ok(/cs\.tagQualityFloor\s*>\s*0/.test(qfCond),
    'fallback 的门槛折价必须由门槛开启 —— 实测：' + qfCond);
  assert.ok(/cs\.qualityFloorPenalty/.test(qfCond),
    'fallback 的门槛折价必须由系数可用才显示 —— 实测：' + qfCond);
  const pfCond = ifConditionAt(body, body.indexOf('preferNote'));
  assert.ok(/cs\.tagPrefer/.test(pfCond),
    'fallback 的偏好加成必须由偏好品类开启 —— 实测：' + pfCond);
  assert.ok(/cs\.preferBonus/.test(pfCond),
    'fallback 的偏好加成必须由系数可用才显示 —— 实测：' + pfCond);
});

test('D86: 标记的样式必须存在', function () {
  assert.ok(/\.wl-counter-adjust\b/.test(cssSrc), '逐件标记的样式必须存在');
  assert.ok(/\.wl-counter-adjust__item/.test(cssSrc), '逐件标记的条目样式必须存在');
});

test('D86: 界面用的类名必须跟 CSS 对得上', function () {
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

/* ══ 五、真机上必须真的算对、真的画出来 ═════════════════════ */
console.log('\n[五] 真机上必须真的算对、真的画出来');

/* 造一局：一个商旅（可指定标签）+ 若干件指定 SKU 的货。 */
function scenario(opts) {
  const o = opts || {};
  const s = loadShop(undefined, makeRnd(TAG_SEED));
  const values = s.values;
  const live = s.state();
  const core = s.core();
  Object.keys(live.grid.items).forEach(function (id) { core.remove(live.grid, id); });
  const specs = o.items || [{skuId: 'iron_ingot_1kg', quality: 3}];
  specs.forEach(function (spec) {
    const item = core.createItem(spec.skuId, {
      quality: spec.quality == null ? 3 : spec.quality,
      genuine: true, origin: 'trade'
    });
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
    wants: [], offers: [], activated: false, dispatched: false,
    tags: [], faction: '中立'
  }, o.npc || {})];
  live.gold = 1000000;
  live.counterState = {npcId: null, npc: null, slots: new Array(32).fill(null),
    phase: 'idle', offer: null, attitude: 1.0};
  live._counterItems = {};
  live.worldLocked = false;
  values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: values.get(SAVE_KEY)}, makeRnd(TAG_SEED));
  const ids = Object.values(s2.state().grid.items).map(function (e) { return e.item.id; });
  return {s: s2, ids: ids};
}

/* 摆货上台，返回柜台状态。 */
function negotiate(opts) {
  const r = scenario(opts);
  r.s.callbacks.queue.cb.onActivate('npc_x');
  const put = (opts.put != null) ? opts.put : 1;
  for (let i = 0; i < put; i++) r.s.callbacks.grid.onSelect(r.ids[i]);
  return {s: r.s, st: r.s.state(), cs: r.s.state().counterState, ids: r.ids};
}

test('D86: 摆上一件低品质的货，逐件调整必须报出它被压价', function () {
  const r = negotiate({
    npc: {tags: ['指定规格']},
    items: [{skuId: 'iron_ingot_1kg', quality: 1}],
    put: 1
  });
  const cs = r.cs;
  assert.ok(Array.isArray(cs.itemAdjustments), 'itemAdjustments 必须是数组');
  assert.strictEqual(cs.itemAdjustments.length, 1,
    '摆一件货就该有一行逐件调整，实际 ' + cs.itemAdjustments.length + ' 行');
  const row = cs.itemAdjustments[0];
  assert.strictEqual(row.belowFloor, true, '品质 1 低于门槛 3，必须标 belowFloor');
  assert.ok(Math.abs(row.multiplier - 0.7) < 1e-9,
    '逐件乘数必须是 0.70，实际 ' + row.multiplier);
  assert.ok(row.notes.length >= 1, '必须带一条说明');
});

test('D86: 够格的货逐件调整必须报「没被压价」', function () {
  const r = negotiate({
    npc: {tags: ['指定规格']},
    items: [{skuId: 'iron_ingot_5kg', quality: 5}],
    put: 1
  });
  const row = r.cs.itemAdjustments[0];
  assert.strictEqual(row.belowFloor, false, '品质 5 高于门槛，不该标 belowFloor');
  assert.ok(Math.abs(row.multiplier - 1.0) < 1e-9,
    '逐件乘数必须是 1.00，实际 ' + row.multiplier);
});

test('D86: 偏好品类命中时逐件调整必须报出加成', function () {
  const r = negotiate({
    npc: {tags: ['农场主']},
    items: [{skuId: 'canned_beans', quality: 3}],
    put: 1
  });
  const row = r.cs.itemAdjustments[0];
  assert.strictEqual(row.preferred, true, '豆子是食品，农场主应该偏好');
  assert.ok(Math.abs(row.multiplier - 1.06) < 1e-9,
    '逐件乘数必须是 1.06，实际 ' + row.multiplier);
});

test('D86: 柜台状态必须把偏好品类与系数下发', function () {
  const r = negotiate({
    npc: {tags: ['农场主']},
    items: [{skuId: 'canned_beans', quality: 3}],
    put: 1
  });
  assert.ok(Array.isArray(r.cs.tagPrefer) && r.cs.tagPrefer.length > 0,
    'tagPrefer 必须有值 —— 玩家要靠它知道「卖给谁」');
  assert.ok(r.cs.tagPrefer.indexOf('food') !== -1,
    '农场主的偏好里必须有 food，实际 ' + JSON.stringify(r.cs.tagPrefer));
  assert.ok(Math.abs(r.cs.preferBonus - 1.06) < 1e-9,
    'preferBonus 必须是 1.06，实际 ' + r.cs.preferBonus);
  assert.ok(Math.abs(r.cs.qualityFloorPenalty - 0.7) < 1e-9,
    'qualityFloorPenalty 必须是 0.70，实际 ' + r.cs.qualityFloorPenalty);
});

test('D86: 台面清空后逐件调整必须被清掉', function () {
  const r = negotiate({
    npc: {tags: ['指定规格']},
    items: [{skuId: 'iron_ingot_1kg', quality: 1}],
    put: 1
  });
  assert.ok(r.cs.itemAdjustments.length === 1, '摆货后必须有一行');
  /* 从柜台上取回那一件 —— 走的是柜台自己的取回入口。 */
  r.s.callbacks.counter.onRemoveFromSlot(0);
  const after = r.s.state().counterState;
  assert.strictEqual(after.itemAdjustments.length, 0,
    '取回后逐件调整必须清空 —— 不清 = 界面上还挂着上一件的压价标记');
});

test('D86: 界面必须真的把「只按 ×0.70 计价」画出来', function () {
  const r = negotiate({
    npc: {tags: ['指定规格']},
    items: [{skuId: 'iron_ingot_1kg', quality: 1}],
    put: 1
  });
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
  const text = deepText(el2);
  assert.ok(text.indexOf('×0.70') >= 0,
    '界面必须显示门槛折价 ×0.70，实际文字：' + text.slice(0, 600));
  assert.ok(text.indexOf('只按') >= 0,
    '界面必须说清「只按 ×0.70 计价」，实际文字：' + text.slice(0, 600));
});

test('D86: 界面必须真的把偏好品类画出来', function () {
  const r = negotiate({
    npc: {tags: ['农场主']},
    items: [{skuId: 'canned_beans', quality: 3}],
    put: 1
  });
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
  const text = deepText(el2);
  assert.ok(text.indexOf('偏好') >= 0,
    '界面必须说清他偏好什么品类，实际文字：' + text.slice(0, 600));
  assert.ok(text.indexOf('×1.06') >= 0,
    '界面必须显示偏好加成 ×1.06，实际文字：' + text.slice(0, 600));
});

test('D86: 台面上那一件必须挂自己的调整标记', function () {
  const r = negotiate({
    npc: {tags: ['指定规格']},
    items: [{skuId: 'iron_ingot_1kg', quality: 1}],
    put: 1
  });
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
  const text = deepText(el2);
  assert.ok(text.indexOf('×0.70') >= 0,
    '那一件的槽位上必须挂 ×0.70 的标记，实际文字：' + text.slice(0, 600));
});

test('D86: 门槛折价必须真的是七折（D58 的机制不许被改坏）', function () {
  /* D58 立的规矩：一件次品只压自己那件，同柜的真货一分不少。
   * D86 只是把它**显出来**，不能顺手改掉它的数值。 */
  const withFloor = negotiate({
    npc: {tags: ['指定规格']},
    items: [{skuId: 'iron_ingot_1kg', quality: 1}],
    put: 1
  });
  const without = negotiate({
    npc: {tags: []},
    items: [{skuId: 'iron_ingot_1kg', quality: 1}],
    put: 1
  });
  const ratio = withFloor.cs.offer / without.cs.offer;
  /* 「指定规格」自带 counter:-0.06，所以带门槛的更低是必然的，
   * 但必须低出七折那一档（约 0.94 × 0.7 = 0.658）。 */
  assert.ok(ratio < 0.80,
    '门槛折价必须真的生效（ratio=' + ratio.toFixed(3) + '）');
});

test('D86: 偏好加成必须真的是 +6%（D58 的机制不许被改坏）', function () {
  /* 用**贵**的货来量 ——
   * 便宜的货（豆子 ¤18）在出价取整后，
   * 6% 的差别会被四舍五入吃掉，量出来就只剩标签自带的 +3%。
   * 军用口粮 ¤90：6% 是 ¤5.4，取整后仍能看清差别。 */
  const plain = negotiate({
    npc: {tags: []},
    items: [{skuId: 'ration_pack', quality: 3}],
    put: 1
  });
  const farmer = negotiate({
    npc: {tags: ['农场主']},
    items: [{skuId: 'ration_pack', quality: 3}],
    put: 1
  });
  assert.ok(Math.abs(farmer.cs.itemAdjustments[0].multiplier - 1.06) < 1e-9,
    '逐件乘数必须是 1.06，实际 ' + farmer.cs.itemAdjustments[0].multiplier);
  const ratio = farmer.cs.offer / plain.cs.offer;
  /* 「农场主」自带 counter:+0.03，偏好加成再 +6% → 约 1.09。 */
  assert.ok(ratio > 1.07,
    '偏好加成必须真的生效（ratio=' + ratio.toFixed(3) + '）');
});

/* ══ 六、口径不许分叉 ═════════════════════════════════════ */
console.log('\n[六] 口径不许分叉');

test('D86: 全仓这两个系数只许出现在 npc.js 一处', function () {
  assert.ok(!/itemValue\s*\*=\s*0\.7/.test(shopCode), 'shop 里还有内联的 0.7');
  assert.ok(!/itemValue\s*\*=\s*1\.06/.test(shopCode), 'shop 里还有内联的 1.06');
  /* 界面里也不许写死这两个数 */
  assert.ok(!/0\.70/.test(uiCode), '界面里不许写死 0.70');
  assert.ok(!/1\.06/.test(uiCode), '界面里不许写死 1.06');
});

test('D86: 界面与 shop 必须共用同一个口径函数', function () {
  assert.ok(/NPC\.counterItemAdjustments/.test(shopCode), 'shop 必须问 npc.js');
  assert.ok(/itemAdjustments/.test(uiCode), '界面必须读 shop 下发的结果');
});

/* ══ 收口 ═════════════════════════════════════════════════ */
console.log('');
console.log('D86 契约：' + passed + ' 通过 / ' + (passed + failed) + ' 项');
if (failed) { console.log('失败 ' + failed + ' 项'); process.exit(1); }
console.log('全部通过。');
