/* 契约 D85：酒会越放越值钱，这笔「越放越赚」在界面上完全看不见。
 *
 * 缺陷本体：
 *
 *   core 的 computePrice 对纯度类酒有一条独立分支：
 *
 *     if(item.puritySystem){
 *       var base = item.basePrice*purityMult*coeff*brandMult*genuineMult;
 *       if(item.agedDays!=null && item.agedDays>0){
 *         var ageMult = Math.min(3, 1+item.agedDays*0.01);
 *         base = base*ageMult;
 *       }
 *       return Math.round(base);
 *     }
 *
 *   也就是：**酒每放一天估值涨 1%，涨到 200 天封顶 ×3**。
 *
 *   而界面上只有一行「陈年天数：N 天」——
 *   玩家知道放了 40 天，却不知道这 40 天让它**贵了 40%**，
 *   更不知道涨到哪儿为止。
 *
 *   后果（具体到钱，威士忌 basePrice 200）：
 *     放 0 天   → ¤200
 *     放 30 天  → ¤260（+30%）  ← 玩家不知道
 *     放 100 天 → ¤400（+100%） ← 玩家更不知道
 *     放 200 天 → ¤600（封顶 ×3）← 玩家完全不知道有封顶
 *
 *   于是「这瓶酒再放二十天值不值」这个决策根本没法回答。
 *
 * 修法（口径单一来源）：
 *   ① core 把老化规则提成一个纯函数 agingMultiplier(item) 并导出，
 *      computePrice 用它算 —— 规则只有这一处；
 *   ② shop 的 adaptItem 把这份口径带出来（item.aging）；
 *   ③ 界面显示三样：每天涨多少、封顶多少、还差几天到顶；
 *   ④ 界面不许自己重写公式 —— 抄一份就会走散（D61 的教训）。
 *
 * 【PRNG 契约】agingMultiplier 是纯算术，不抽随机数。
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.css'), 'utf8');

/* 剥掉注释 —— 注释里可以提这件事，代码里不许有字面量 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
}
const coreCode = stripComments(coreSrc);
const shopCode = stripComments(shopSrc);
const uiCode = stripComments(uiSrc);

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n      ' + e.message); }
}

/* ══ 沙箱 ══════════════════════════════════════════════════ */
function makeNode(tag) {
  const listeners = {}, classes = new Set();
  const node = {
    tag, className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '', textContent: '',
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
      node.className = [...classes].join(' '); return en;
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

/* ══ 载入真实模块 ════════════════════════════════════════ */
function loadAll(seed) {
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
  const realUI = window.WastelandUI;
  /* 保留真实的详情渲染器 —— 契约要验「真的画出来了什么」，
   * 不能只验数据对不对。 */
  const realRenderItemDetail = realUI.renderItemDetail;
  const realRenderLootClaim = realUI.renderLootClaim;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  realUI.renderItemDetail = function (n, d) { callbacks.detail = d; };
  realUI.renderMarketBoard = function (n, d) { callbacks.market = d; };
  realUI.renderMarketTicker = function () {};
  realUI.renderBaseView = function (n, d, cb) { callbacks.base = d; callbacks.baseOpts = cb; };
  realUI.renderEventLog = function (n, d, a) { callbacks.events = d; callbacks.archive = a; };
  realUI.renderContacts = function (n, d, o, cb) { callbacks.contacts = {data: d, offers: o, cb: cb}; };
  realUI.renderNpcQueue = function (n, d, cb) { callbacks.queue = {data: d, cb: cb}; };
  realUI.renderMachineZone = function (n, d, cb) { callbacks.machines = {data: d, cb: cb}; };
  realUI.renderWorldPicker = function (n, d, cb) { callbacks.worlds = {data: d, cb: cb}; };
  realUI.renderLootClaim = function (n, i, cb) { callbacks.loot = {items: i, cb: cb}; };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    realRenderItemDetail: realRenderItemDetail,
    realRenderLootClaim: realRenderLootClaim,
    core: () => window.WastelandCore,
    state: () => window.WastelandShop.getState()};
}

/* 只载入 core —— 老化口径的纯函数测试不需要整套 shop */
function loadCore() {
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  vm.runInContext(fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8'), context,
    {filename: 'wasteland-core.js'});
  return context.window.WastelandCore;
}

/* ══ 一、core 必须把老化规则提成单一真值源 ═════════════════ */
console.log('\n[一] core 必须把老化规则提成单一真值源');

test('D85: core 必须导出 agingMultiplier（界面与结算的唯一口径）', function () {
  assert.ok(/agingMultiplier\s*:\s*agingMultiplier/.test(coreCode),
    'core 必须导出 agingMultiplier —— 不导出 = 界面只能自己抄一份');
});

test('D85: 老化规则必须写成命名常量（不许内联数字）', function () {
  assert.ok(/var\s+AGING_RATE\s*=\s*0\.01/.test(coreCode), 'AGING_RATE 必须写出来');
  assert.ok(/var\s+AGING_CAP\s*=\s*3\.0/.test(coreCode), 'AGING_CAP 必须写出来');
  assert.ok(/var\s+AGING_CAP_DAYS\s*=\s*200/.test(coreCode), 'AGING_CAP_DAYS 必须写出来');
  assert.ok(/AGING_RATE\s*:\s*AGING_RATE/.test(coreCode) &&
            /AGING_CAP\s*:\s*AGING_CAP/.test(coreCode) &&
            /AGING_CAP_DAYS\s*:\s*AGING_CAP_DAYS/.test(coreCode),
    '三个常量必须一起导出 —— 界面问不到封顶天数就答不出「还差几天」');
});

test('D85: computePrice 必须走 agingMultiplier（不许自己再算一遍）', function () {
  const fnIdx = coreCode.indexOf('function computePrice');
  assert.ok(fnIdx >= 0, 'computePrice 不见了');
  const fn = coreCode.slice(fnIdx, fnIdx + 1200);
  assert.ok(/agingMultiplier\(/.test(fn), 'computePrice 必须调用 agingMultiplier');
  assert.ok(!/Math\.min\(\s*3\s*,\s*1\s*\+\s*item\.agedDays\s*\*\s*0\.01/.test(fn),
    'computePrice 里不许再内联写死老化公式 —— 抄一份就会走散');
});

test('D85: core 里不许再出现内联的老化公式', function () {
  assert.ok(!/Math\.min\(\s*3\s*,\s*1\s*\+\s*item\.agedDays\s*\*\s*0\.01/.test(coreCode),
    '老化公式还内联在某处 —— 必须只有 agingMultiplier 一处');
});

test('D85: agingMultiplier 必须是纯函数（PRNG 契约）', function () {
  const fnIdx = coreCode.indexOf('function agingMultiplier');
  assert.ok(fnIdx >= 0, 'agingMultiplier 不见了');
  const fn = coreCode.slice(fnIdx, fnIdx + 900);
  assert.ok(!/Math\.random/.test(fn), 'agingMultiplier 抽了随机数 = 整条种子随机流偏移');
});

/* ══ 二、老化口径本身必须算对 ═════════════════════════════ */
console.log('\n[二] 老化口径本身必须算对');

const core = loadCore();

test('D85: 老化倍率必须每天 +1%', function () {
  assert.ok(Math.abs(core.agingMultiplier({agedDays: 40}).mult - 1.40) < 1e-9,
    '40 天应是 ×1.40，实际 ×' + core.agingMultiplier({agedDays: 40}).mult);
});

test('D85: 老化倍率必须封顶在 ×3', function () {
  assert.ok(Math.abs(core.agingMultiplier({agedDays: 500}).mult - 3.0) < 1e-9,
    '500 天应是 ×3.00，实际 ×' + core.agingMultiplier({agedDays: 500}).mult);
});

test('D85: 封顶后必须报 capped（界面要写「到顶了」）', function () {
  assert.ok(core.agingMultiplier({agedDays: 200}).capped === true, '200 天应到顶');
  assert.ok(core.agingMultiplier({agedDays: 199}).capped === false, '199 天还没到顶');
});

test('D85: 必须报还差几天到顶', function () {
  const a = core.agingMultiplier({agedDays: 0});
  assert.ok(a.daysToCap === 200, '0 天应差 200 天到顶，实际 ' + a.daysToCap);
  const b = core.agingMultiplier({agedDays: 190});
  assert.ok(b.daysToCap === 10, '190 天应差 10 天到顶，实际 ' + b.daysToCap);
  const c = core.agingMultiplier({agedDays: 300});
  assert.ok(c.daysToCap === 0, '已到顶应报 0 天');
});

test('D85: 没陈过的货倍率必须是 1.0', function () {
  assert.ok(Math.abs(core.agingMultiplier({agedDays: 0}).mult - 1.0) < 1e-9, '0 天应是 ×1.00');
  assert.ok(Math.abs(core.agingMultiplier({}).mult - 1.0) < 1e-9, '没有 agedDays 也应是 ×1.00');
});

test('D85: 负数天数不许算出负倍率', function () {
  const r = core.agingMultiplier({agedDays: -50});
  assert.ok(r.mult >= 1.0, '负天数应是 ×1.00，实际 ×' + r.mult);
});

/* ══ 三、结算必须真的按老化倍率涨 ═════════════════════════ */
console.log('\n[三] 结算必须真的按老化倍率涨');

test('D85: 同一瓶酒放 40 天必须真的贵 40%', function () {
  const market = core.createMarketState();
  const mk = function (days) {
    const it = core.createItem('whisky_700', {quality: 3, genuine: true, origin: 'salvage'});
    it.agedDays = days;
    return it;
  };
  const p0 = core.computePrice(market, mk(0));
  const p40 = core.computePrice(market, mk(40));
  assert.ok(p0 === 200, '0 天威士忌应值 ¤200，实际 ¤' + p0);
  assert.ok(p40 === 280, '40 天威士忌应值 ¤280，实际 ¤' + p40);
});

test('D85: 封顶后价格不许再涨', function () {
  const market = core.createMarketState();
  const mk = function (days) {
    const it = core.createItem('whisky_700', {quality: 3, genuine: true, origin: 'salvage'});
    it.agedDays = days;
    return it;
  };
  const p200 = core.computePrice(market, mk(200));
  const p400 = core.computePrice(market, mk(400));
  assert.ok(p200 === 600, '200 天应值 ¤600，实际 ¤' + p200);
  assert.ok(p400 === 600, '400 天仍是 ¤600，实际 ¤' + p400);
});

test('D85: 老化只影响纯度类（无 agedDays 字段的货不许涨）', function () {
  const market = core.createMarketState();
  const it = core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'salvage'});
  it.agedDays = 100;
  const base = core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'salvage'});
  assert.ok(core.computePrice(market, it) === core.computePrice(market, base),
    '非酒类不许因为 agedDays 涨价');
});

/* ══ 四、shop 必须把口径带给界面 ═════════════════════════ */
console.log('\n[四] shop 必须把口径带给界面');

test('D85: adaptItem 必须带上 aging', function () {
  assert.ok(/aging\s*:\s*Core\.agingMultiplier\s*\?\s*Core\.agingMultiplier\(item\)/.test(shopCode),
    'adaptItem 必须把 aging 带出来 —— 不带 = 界面没东西可显示');
});

test('D85: shop 不许自己算老化倍率（口径不许被抄一份）', function () {
  assert.ok(!/agedDays\s*\*\s*0\.01/.test(shopCode),
    'shop 里自己算了一遍老化公式 = 早晚跟 core 走散');
  assert.ok(!/Math\.min\(\s*3\s*,\s*1\s*\+/.test(shopCode),
    'shop 里内联了老化封顶公式 —— 必须只问 core');
});

/* ══ 五、界面必须把这笔钱说出来 ═══════════════════════════ */
console.log('\n[五] 界面必须把这笔钱说出来');

test('D85: 界面必须显示陈年涨价（倍率）', function () {
  assert.ok(/陈年涨价/.test(uiCode),
    '详情面板必须有一行「陈年涨价」—— 只写天数不够，玩家不知道值多少钱');
});

test('D85: 界面必须显示每天涨多少', function () {
  assert.ok(/每放一天涨/.test(uiCode),
    '界面必须说清每天涨百分之几 —— 不说 = 「再放二十天值不值」没法回答');
});

test('D85: 界面必须显示封顶在哪儿', function () {
  assert.ok(/封顶/.test(uiCode), '界面必须说清封顶倍率');
});

test('D85: 界面必须说还差几天到顶', function () {
  assert.ok(/再放\s*|到顶/.test(uiCode), '界面必须说清离封顶还有几天');
});

test('D85: 界面必须读 core 的口径，不许自己写死数字', function () {
  /* 界面写死 0.01 / 3 / 200 就会跟 core 走散 ——
   * core 改了封顶，界面还写着「封顶 ×3.00」。 */
  assert.ok(/item\.aging/.test(uiCode), '界面必须读 item.aging');
  const start = uiCode.indexOf('var aging = item.aging');
  assert.ok(start >= 0, '界面必须从 item.aging 取口径');
  const agingBlock = uiCode.slice(start, start + 1400);
  /* 兜底值写成 0.01 / 3 / 200 也是写死 ——
   * core 的 rate/cap 变了，兜底值不会跟着变。 */
  assert.ok(!/aging\.rate\s*\)\s*\?\s*aging\.rate\s*:\s*0\.01/.test(agingBlock),
    '界面不许把每天涨幅兜底写死成 0.01 —— 必须用 aging.rate');
  assert.ok(!/aging\.cap\s*\)\s*\?\s*aging\.cap\s*:\s*3\b/.test(agingBlock),
    '界面不许把封顶兜底写死成 3 —— 必须用 aging.cap');
  assert.ok(!/aging\.daysToCap\s*\)\s*\?\s*aging\.daysToCap\s*:\s*\d/.test(agingBlock),
    '界面不许把到顶天数兜底写死 —— 必须用 aging.daysToCap');
  /* 界面里不许出现任何硬编码的老化数字 */
  const hardRate = agingBlock.match(/aging\.rate\s*\)\s*\?\s*aging\.rate\s*:\s*([0-9.]+)/);
  const hardCap = agingBlock.match(/aging\.cap\s*\)\s*\?\s*aging\.cap\s*:\s*([0-9.]+)/);
  assert.ok(!hardRate, '界面不许兜底写死老化涨幅');
  assert.ok(!hardCap, '界面不许兜底写死老化封顶');
  /* 更强的一条：必须**直接**取 core 的字段，不能自己另赋值。
   * 写成 `var agRate = 0.01;` 一样是抄了一份。 */
  assert.ok(/var\s+agRate\s*=\s*aging\.rate\s*;/.test(agingBlock),
    '每天涨幅必须直接取 aging.rate —— 不许自己赋值');
  assert.ok(/var\s+agCap\s*=\s*aging\.cap\s*;/.test(agingBlock),
    '封顶必须直接取 aging.cap —— 不许自己赋值');
});

test('D85: core 改了涨幅，界面显示必须跟着变（不许各写一份）', function () {
  /* 这是最强的一条：把 core 的每天涨幅从 1% 改成 5%，
   * 界面显示的「每天涨百分之几」必须跟着变成 5%。
   * 界面要是自己写死，这一条就红了。 */
  const modCore = coreSrc.replace(/var\s+AGING_RATE\s*=\s*0\.01/, 'var AGING_RATE = 0.05');
  assert.ok(modCore !== coreSrc, '改常量的手法失效了 —— 测试本身要更新');
  const ctx = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  vm.runInContext(modCore, ctx, {filename: 'wasteland-core.js'});
  const modCoreApi = ctx.window.WastelandCore;
  assert.ok(Math.abs(modCoreApi.agingMultiplier({agedDays: 40}).mult - 3.0) < 1e-9,
    '改完常量后 core 自己的口径必须是 ×3.00（40 天 ×5%）');

  /* 用改过的 core 跑一遍真实界面渲染 */
  const s = loadAll();
  const coreMod = s.core();
  /* 把 core 的口径换掉：直接把 agingMultiplier 换成新常量口径 */
  const origAging = coreMod.agingMultiplier;
  coreMod.agingMultiplier = function (item) {
    const r = origAging(item);
    return Object.assign({}, r, {mult: Math.min(3, 1 + (r.days || 0) * 0.05), rate: 0.05});
  };
  const item = {
    id: 'x', name: '威士忌700ml', type: 'alcohol', quality: 3, agedDays: 40,
    basePrice: 200, category: 'alcohol', puritySystem: true, purity: 3,
    brand: null, expiry: null, origin: 'salvage', genuine: true
  };
  const adapted = Object.assign({}, item, {aging: coreMod.agingMultiplier(item)});
  const el2 = makeNode('div');
  s.realRenderItemDetail(el2, adapted, [], 50, 300, null, null, null, {});
  const text = deepText(el2);
  assert.ok(text.indexOf('每放一天涨 5%') >= 0,
    'core 的涨幅改成 5% 后，界面必须显示 5% —— 实际文字：' + text.slice(0, 400));
});

test('D85: 到顶之后界面必须说「到顶了」', function () {
  assert.ok(/已经到顶/.test(uiCode),
    '到顶之后必须说清楚「再放也不涨」—— 不说 = 玩家还在傻等');
});

test('D85: 待领区也必须显示老化倍率', function () {
  const lootIdx = uiCode.indexOf("sub += ' · 陈年 '");
  assert.ok(lootIdx >= 0, '待领区的陈年天数不见了');
  const around = uiCode.slice(lootIdx, lootIdx + 600);
  assert.ok(/agingMultiplier/.test(around),
    '待领区必须显示估值倍率 —— 只写天数等于没写');
});

test('D85: 待领区真实画出来的文字必须带倍率', function () {
  /* 只查源码不够 —— 源码里写了不等于画出来了。
   * 这里真的渲染一次待领区，读它的文字。 */
  const s = loadAll();
  const loot = {
    id: 'loot_x', name: '威士忌700ml', type: 'alcohol', quality: 3,
    agedDays: 40, expiry: null, brand: null, icon: '🥃'
  };
  const el2 = makeNode('div');
  s.realRenderLootClaim(el2, [loot], function () {});
  const text = deepText(el2);
  assert.ok(text.indexOf('陈年 40 天') >= 0, '待领区必须显示陈年天数，实际：' + text.slice(0, 300));
  assert.ok(text.indexOf('×1.40') >= 0,
    '待领区必须显示老化后的估值倍率（×1.40），实际：' + text.slice(0, 300));
});

test('D85: 老化的样式必须存在（不是死样式）', function () {
  assert.ok(/\.wl-detail__aging\b/.test(cssSrc), '老化说明块的样式必须存在');
  assert.ok(/\.wl-detail__aging-label/.test(cssSrc), '老化说明块的标题样式必须存在');
  assert.ok(/\.wl-detail__aging-body/.test(cssSrc), '老化说明块的正文样式必须存在');
});

test('D85: 界面用的类名必须跟 CSS 对得上', function () {
  const used = [];
  const re = /wl-detail__aging[\w-]*/g;
  let m;
  while ((m = re.exec(uiCode)) !== null) used.push(m[0]);
  assert.ok(used.length > 0, '界面必须用到老化说明块的类名');
  /* 每个用到的类名都必须在 CSS 里真的存在 ——
   * 类名打错一个字（__aging-typo），CSS 就拿不到样式，
   * 那一块看起来就像没写。 */
  used.forEach(function (cls) {
    const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.ok(new RegExp('\\.' + esc + '(?![\\w-])').test(cssSrc),
      '类名 ' + cls + ' 在 CSS 里没有对应样式 —— 那一块拿不到样式，看着像没写');
  });
  /* 反过来：CSS 里的老化块类名也必须被界面用到 ——
   * 样式写了没人用 = 死样式（界面其实什么都没画）。
   * 只查「块」本身（.wl-detail__aging），不查 __label / __body ——
   * 后者是块内部的零件，块用了它们就算用了。 */
  const cssBlocks = [];
  const cre = /\.wl-detail__aging(?![\w-])/g;
  let cm;
  while ((cm = cre.exec(cssSrc)) !== null) cssBlocks.push(cm[0]);
  cssBlocks.forEach(function (cls) {
    const bare = cls.replace(/^\./, '');
    assert.ok(used.indexOf(bare) >= 0,
      'CSS 里的 ' + cls + ' 界面没用到 —— 那是死样式');
  });
});

/* ══ 六、界面画出来的必须真的说清了这笔钱 ═════════════════ */
console.log('\n[六] 界面画出来的必须真的说清了这笔钱');

/* 造一件陈了 40 天的酒，放进仓库，点开它 —— 看真实渲染出来的那块 */
function agedWhisky(days) {
  const s = loadAll();
  const live = s.state();
  const c = s.core();
  Object.keys(live.grid.items).forEach(function (id) { c.remove(live.grid, id); });
  const item = c.createItem('whisky_700', {quality: 3, genuine: true, origin: 'salvage'});
  item.agedDays = days;
  let placed = false;
  for (let row = 0; row < live.grid.rows && !placed; row++) {
    for (let col = 0; col < live.grid.cols && !placed; col++) {
      if (c.canPlace(live.grid, item, col, row)) { c.place(live.grid, item, col, row); placed = true; }
    }
  }
  assert.ok(placed, '货必须放得进仓库');
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadAll({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  const id = Object.values(s2.state().grid.items)[0].item.id;
  s2.callbacks.grid.onSelect(id);
  return s2;
}

test('D85: 详情面板必须真的渲染出「每天涨多少」', function () {
  const s = agedWhisky(40);
  const d = s.callbacks.detail;
  assert.ok(d, '详情面板没有被渲染');
  assert.ok(/aging/.test(JSON.stringify(Object.keys(d))), 'adaptItem 必须带出 aging');
  assert.ok(d.aging && Math.abs(d.aging.mult - 1.4) < 1e-9,
    'aging.mult 必须是 1.40，实际 ' + (d.aging && d.aging.mult));
  assert.ok(d.aging.days === 40, 'aging.days 必须是 40');
  assert.ok(d.aging.rate === 0.01, 'aging.rate 必须是 0.01');
  assert.ok(d.aging.cap === 3, 'aging.cap 必须是 3');
  assert.ok(d.aging.daysToCap === 160, 'aging.daysToCap 必须是 160，实际 ' + d.aging.daysToCap);
});

test('D85: 界面上真实画出来的文字必须提到涨幅与封顶', function () {
  const s = agedWhisky(40);
  /* 用真实的 UI 模块渲染一次详情面板，读它的文字 */
  const detailEl = makeNode('div');
  s.realRenderItemDetail(detailEl, s.callbacks.detail, [], 50, 280, null, null, null, {});
  const text = deepText(detailEl);
  assert.ok(text.indexOf('陈年涨价') >= 0, '真实渲染里必须有「陈年涨价」，实际文字：' + text.slice(0, 400));
  assert.ok(text.indexOf('每放一天涨') >= 0, '真实渲染里必须有「每放一天涨」');
  assert.ok(text.indexOf('封顶') >= 0, '真实渲染里必须有「封顶」');
  assert.ok(text.indexOf('再放 160 天到顶') >= 0,
    '真实渲染里必须写出「再放 160 天到顶」，实际文字：' + text.slice(0, 500));
});

test('D85: 没陈过的酒不许显示涨价（不谎报）', function () {
  const s = agedWhisky(0);
  assert.ok(!s.callbacks.detail.aging || s.callbacks.detail.aging.mult === 1,
    '0 天的酒不该有涨价');
});

/* ══ 七、口径不许分叉 ═════════════════════════════════════ */
console.log('\n[七] 口径不许分叉');

test('D85: 全仓的老化公式只许有一处', function () {
  const files = [
    ['core', coreCode], ['shop', shopCode], ['ui', uiCode]
  ];
  files.forEach(function (pair) {
    const hits = (pair[1].match(/agedDays\s*\*\s*0\.01/g) || []).length;
    assert.ok(hits === 0, pair[0] + ' 里还有 ' + hits + ' 处内联的老化公式');
  });
  /* 唯一一处必须在 core 的 agingMultiplier 里 */
  assert.ok(/1\s*\+\s*days\s*\*\s*AGING_RATE/.test(coreCode),
    'core 的 agingMultiplier 必须用 AGING_RATE 算 —— 公式的唯一出处');
});

test('D85: 界面与 core 必须共用同一个口径函数', function () {
  assert.ok(/Core\.agingMultiplier/.test(shopCode), 'shop 必须问 core');
  assert.ok(/coreRef2\s*&&\s*coreRef2\.agingMultiplier/.test(uiCode),
    '待领区必须问 core 的 agingMultiplier');
});

/* ══ 收口 ═════════════════════════════════════════════════ */
console.log('');
console.log('D85 契约：' + passed + ' 通过 / ' + (passed + failed) + ' 项');
if (failed) { console.log('失败 ' + failed + ' 项'); process.exit(1); }
console.log('全部通过。');
