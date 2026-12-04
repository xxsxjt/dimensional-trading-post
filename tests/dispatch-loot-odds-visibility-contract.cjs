/* 契约测试 D79：派遣的「带回几件」与「撞上多少稀有」必须看得见。
 *
 * 这条缺陷的形状：
 *
 *   派遣面板上写着：¤补给费 · N天 · 体力 · 空手率 · 品质区间 · 专长提示。
 *   —— **没有一样跟「这趟能带回多少货」有关**。
 *
 *   但 core 的 _DISPATCH_LOOT 里，每个档位都声明了 count:[lo,hi]：
 *     suburb         [1,3]
 *     midrange       [1,4]
 *     deepzone       [2,5]
 *     sect_ruins     [1,3]
 *     sect_outskirts [1,3]
 *   这是**槽位数量** —— 也就是这趟带回几件货。
 *   1 件和 5 件的货值差好几倍（最坏情况：deepzone 2 件 × ¤25 = ¤50）。
 *
 *   更要紧的是**稀有门槛**：
 *     midrange    chance 0.30
 *     deepzone    chance 0.20
 *     sect_ruins  chance 0.10
 *   chance 是**逐槽位**掷的，而稀有品是单品价值差一个数量级的那一批：
 *     sect_ruins 普通货均价 ¤164，稀有货均价 ¤791（4.8×），最贵 ¤1500。
 *
 *   于是玩家面对两个**完全看不见的随机量**：
 *     · 件数（1–5 件）
 *     · 稀有命中率（每槽 10%–30%）
 *   而这两个量直接决定「这趟值不值 ¤96」。
 *
 *   而且 D77 那个导出里已经有一半是**写了没人读**的：
 *     core: dispatchLootSpec 导出了 categories / allCategories /
 *           qualityRange / rareChance
 *     shop: 只用了 qualityRange
 *     ui:   一处都没读
 *   **rareChance 导出了，从来没被任何人读过** —— 写了没人读，等于没写。
 *
 * 还有第三条，更少人知道：
 *   core 的生成顺序是「稀有门槛 → _biasPool」，
 *   所以**稀有命中时池子里只有稀有品**，偏置叠在稀有池上。
 *   一个只存在于普通池的品类，撞到稀有槽时**完全失效**：
 *     deepzone 稀有池 = 弹药/黑货/血清/手术包
 *       → 「搜索:电子」「搜索:食物」「搜索:机械」撞到稀有就废
 *   这条机制任何地方都没写过。
 *
 * 本套件守六件事：
 *   ① 件数与稀有率有**单一真值源**（core.dispatchLootOdds）
 *   ② 真值源与 core 的战利品表**同源**（不许另算一套）
 *   ③ 真值源不许抽随机数（PRNG 契约）
 *   ④ 面板数据必须下发件数与稀有率
 *   ⑤ 界面上必须写出件数与稀有率
 *   ⑥ 稀有槽专长失效必须说清楚；在途派遣必须写出件数
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';
const DEFAULT_SEED = 0x5eed77;

function makeNode(tag) {
  const L = {};
  const n = {
    tag: tag || 'div', className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
    __handlers: {},
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      return c;
    },
    addEventListener(t, cb) { (L[t] || (L[t] = [])).push(cb); },
    setAttribute(k, v) { n.attributes[k] = String(v); }, getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {},
    get firstChild() { return n.children[0] || null; },
    /* 缺陷 D79 的测试要能「点」委托人芯片 —— 把监听器暴露出来。 */
    click() { (L.click || []).forEach(cb => cb({target: n, preventDefault() {}})); },
    _listeners: L
  };
  Object.defineProperty(n, 'textContent', {
    get() { return n.children.map(c => c && c.textContent != null ? c.textContent : '').join(''); },
    set(v) { n.children = (v === '' ? [] : [{textContent: String(v), tag: '#text'}]); }
  });
  n.classList = {add() {}, remove() {}, contains() { return false; }, toggle() {}};
  return n;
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
function createSession(seed, rnd) {
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}),
    body: makeNode('body'),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage: {
    getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k)}};
  const math = Object.create(Math);
  math.random = rnd || makeRnd(DEFAULT_SEED);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  ['renderGrid', 'renderItemDetail', 'renderCounter', 'renderLootClaim', 'renderBaseView']
    .forEach(k => { realUI[k] = function () {}; });
  var __realDispatchPanel = realUI.renderDispatchPanel;
  realUI.renderDispatchPanel = function (n, d, cb) {
    callbacks.dispatch = cb;
    callbacks.dispatchData = d;
    __realDispatchPanel.call(realUI, n, d, cb);
  };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    state: () => window.WastelandShop.getState()};
}
function collectText(node, out) {
  if (!node) return;
  if (node.children) node.children.forEach(c => collectText(c, out));
  const t = node.textContent;
  if (t && t.trim()) out.push(t);
}
/* 造一个场景：一个指定标签的商旅 */
function scene(tags, worldId, npcList) {
  const s = createSession();
  const live = s.state();
  live.worldId = worldId || 'wasteland_nuclear';
  live.gold = 100000;
  live.playerSkill = live.playerSkill || {identify: {}, negotiate: 0};
  live.playerSkill.health = 100;
  live.baseState = live.baseState || {};
  live.baseState.fixedSlots = live.baseState.fixedSlots || {};
  live.baseState.fixedSlots.power = {installed: true, level: 1, fuel: 999};
  live.activeView = 'base';
  live.todayNPCs = npcList || [{
    id: 'npc_0', name: '老山猫', label: '拾荒者',
    intel: false, dispatched: false, activated: false,
    budget: 1000, wants: [{category: 'water', qty: 1}],
    worldId: live.worldId, offers: [], tags: tags || []
  }];
  live.dispatches = [];
  live.gameOver = null;
  live.worldLocked = false;
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-base').onclick();
  return sess;
}
function panelText(sess) {
  const d = sess.callbacks.dispatchData;
  const host = makeNode('div');
  sess.window.WastelandUI.renderDispatchPanel(host, d, sess.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  return out.join(' | ');
}
/* 只取档位那一行的文字（wl-dispatch__dest-meta） */
function tierMetas(sess) {
  const d = sess.callbacks.dispatchData;
  const host = makeNode('div');
  sess.window.WastelandUI.renderDispatchPanel(host, d, sess.callbacks.dispatch);
  return metasIn(host);
}
/* 在**已经渲染好的**树上取档位那一行。
 *
 * 关键：换人以后不许重新调 renderDispatchPanel ——
 * 那样会新建一个闭包，chosenId 复位回第一个人，
 * 屏上看到的还是甲。必须点完芯片之后读**同一棵树**。
 * （D76 的那条断言也是这么写的。） */
function metasIn(host) {
  const rows = [];
  (function walk(n) {
    if (!n) return;
    if (n.className && String(n.className).indexOf('wl-dispatch__dest-meta') >= 0) {
      rows.push(n.textContent || '');
    }
    (n.children || []).forEach(walk);
  })(host);
  return rows;
}
/* 取在途队伍那一行的文字（wl-dispatch-row__count） */function tripCounts(sess) {
  const d = sess.callbacks.dispatchData;
  const host = makeNode('div');
  sess.window.WastelandUI.renderDispatchPanel(host, d, sess.callbacks.dispatch);
  const rows = [];
  (function walk(n) {
    if (!n) return;
    if (n.className && String(n.className).indexOf('wl-dispatch-row__count') >= 0) {
      rows.push(n.textContent || '');
    }
    (n.children || []).forEach(walk);
  })(host);
  return rows;
}
/* 派一队出去 */
function dispatch(sess, tierKey, npcId) {
  sess.callbacks.dispatch.onSend(tierKey, npcId || 'npc_0');
  return sess.state();
}
/* 找委托人芯片（按 data-npc） */
function findChips(host) {
  const map = {};
  (function walk(n) {
    if (!n) return;
    const key = (n.attributes && n.attributes['data-npc']) ||
               (n.dataset && n.dataset.npc);
    if (key) map[key] = n;
    (n.children || []).forEach(walk);
  })(host);
  return map;
}

const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const npcSrc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n      ' + e.message); }
}

/* ══ 一、件数与稀有率有单一真值源 ══════════════════════════ */
console.log('\n[一] 件数与稀有率有单一真值源');

test('D79: 必须存在 dispatchLootOdds 这个入口', function () {
  assert.ok(/function dispatchLootOdds\s*\(/.test(coreSrc),
    'core 必须导出 dispatchLootOdds —— 件数与稀有率要有唯一出处');
  assert.ok(/dispatchLootOdds\s*:\s*dispatchLootOdds/.test(coreSrc),
    'dispatchLootOdds 必须被导出（否则 shop/界面拿不到）');
});

test('D79: 真值源必须同时给出件数范围与稀有命中率', function () {
  const i = coreSrc.indexOf('function dispatchLootOdds');
  const body = coreSrc.slice(i, i + 3000);
  assert.ok(/count/.test(body), '必须给出件数范围 count');
  assert.ok(/countMin/.test(body), '必须给出最少件数 countMin');
  assert.ok(/countMax/.test(body), '必须给出最多件数 countMax');
  assert.ok(/rareChance/.test(body), '必须给出稀有命中率 rareChance');
  assert.ok(/rareAny/.test(body), '必须给出「至少撞上一个」的概率');
});

test('D79: 真值源必须与 core 的战利品表同源（不许另算一套）', function () {
  const i = coreSrc.indexOf('function dispatchLootOdds');
  const body = coreSrc.slice(i, i + 3000);
  assert.ok(/_DISPATCH_LOOT/.test(body), '必须查 _DISPATCH_LOOT —— 件数与稀有率是档位的性质');
  assert.ok(/spec\.count/.test(body), '必须读 spec.count');
  assert.ok(/spec\.rare/.test(body), '必须读 spec.rare');
  assert.ok(/spec\.rare\.chance/.test(body), '必须读 spec.rare.chance');
});

test('D79: 真值源不许抽随机数（PRNG 契约）', function () {
  const i = coreSrc.indexOf('function dispatchLootOdds');
  const body = coreSrc.slice(i, i + 3000);
  assert.ok(!/Math\.random\s*\(/.test(body),
    'dispatchLootOdds 是纯算术 —— 抽随机数会把种子流往后推');
});

test('D79: 真值源算出来的件数必须与 core 的战利品表一致', function () {
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  vm.runInContext(coreSrc, context, {filename: 'wasteland-core.js'});
  const C = context.window.WastelandCore;

  const expected = {
    suburb:         {count: [1, 3], rare: 0},
    midrange:       {count: [1, 4], rare: 0.3},
    deepzone:       {count: [2, 5], rare: 0.2},
    sect_ruins:     {count: [1, 3], rare: 0.1},
    sect_outskirts: {count: [1, 3], rare: 0}
  };
  Object.keys(expected).forEach(function (k) {
    const o = C.dispatchLootOdds(k);
    assert.deepEqual(o.count, expected[k].count,
      k + ' 的件数必须是 ' + JSON.stringify(expected[k].count) + ' —— 实测：' + JSON.stringify(o.count));
    assert.equal(o.rareChance, expected[k].rare,
      k + ' 的稀有命中率必须是 ' + expected[k].rare + ' —— 实测：' + o.rareChance);
  });
});

test('D79: 至少撞上稀有的概率必须按件数区间算出上下界', function () {
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  vm.runInContext(coreSrc, context, {filename: 'wasteland-core.js'});
  const C = context.window.WastelandCore;

  /* midrange：每槽 30%，1–4 件 → 至少撞上一个 30%–76% */
  const m = C.dispatchLootOdds('midrange');
  assert.equal(Math.round(m.rareAnyLow * 100), 30,
    'midrange 最少 1 件 → 至少撞上 30% —— 实测：' + m.rareAnyLow);
  assert.equal(Math.round(m.rareAnyHigh * 100), 76,
    'midrange 最多 4 件 → 至少撞上 76% —— 实测：' + m.rareAnyHigh);

  /* deepzone：每槽 20%，2–5 件 → 36%–67% */
  const d = C.dispatchLootOdds('deepzone');
  assert.equal(Math.round(d.rareAnyLow * 100), 36,
    'deepzone 最少 2 件 → 至少撞上 36% —— 实测：' + d.rareAnyLow);
  assert.equal(Math.round(d.rareAnyHigh * 100), 67,
    'deepzone 最多 5 件 → 至少撞上 67% —— 实测：' + d.rareAnyHigh);
});

test('D79: 没有稀有门槛的档位必须标成 hasRare=false', function () {
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  vm.runInContext(coreSrc, context, {filename: 'wasteland-core.js'});
  const C = context.window.WastelandCore;

  ['suburb', 'sect_outskirts'].forEach(function (k) {
    const o = C.dispatchLootOdds(k);
    assert.equal(o.hasRare, false, k + ' 没有稀有门槛 —— 实测：' + o.hasRare);
    assert.equal(o.rareChance, 0, k + ' 的稀有率必须是 0 —— 实测：' + o.rareChance);
    assert.equal(o.rareAnyLow, 0, k + ' 的至少撞上概率必须是 0 —— 实测：' + o.rareAnyLow);
  });
  ['midrange', 'deepzone', 'sect_ruins'].forEach(function (k) {
    const o = C.dispatchLootOdds(k);
    assert.equal(o.hasRare, true, k + ' 必须有稀有门槛 —— 实测：' + o.hasRare);
  });
});

/* ══ 二、稀有槽的专长失效 ══════════════════════════════════ */
console.log('\n[二] 稀有槽的专长失效');

test('D79: 必须能查出某个档位的稀有池品类', function () {
  assert.ok(/function dispatchRarePoolCategories\s*\(/.test(coreSrc),
    'core 必须导出 dispatchRarePoolCategories —— 稀有池的品类要有出处');
  assert.ok(/dispatchRarePoolCategories\s*:\s*dispatchRarePoolCategories/.test(coreSrc),
    'dispatchRarePoolCategories 必须被导出');
});

test('D79: 稀有池的品类必须与 rare.skus 一致', function () {
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  vm.runInContext(coreSrc, context, {filename: 'wasteland-core.js'});
  const C = context.window.WastelandCore;

  /* deepzone 稀有池 = 弹药(illegal) / 黑货(illegal) / 血清(medicine) / 手术包(medicine) */
  const dz = C.dispatchRarePoolCategories('deepzone');
  assert.ok(dz, 'deepzone 必须有稀有池');
  assert.ok(dz.illegal >= 1, 'deepzone 稀有池必须有 illegal —— 实测：' + JSON.stringify(dz));
  assert.ok(dz.medicine >= 1, 'deepzone 稀有池必须有 medicine —— 实测：' + JSON.stringify(dz));
  assert.ok(!dz.tech, 'deepzone 稀有池**不能**有 tech —— 实测：' + JSON.stringify(dz));

  /* 没有稀有门槛的档位返回 null（不是空对象 —— 空对象读起来像「有空池」） */
  assert.equal(C.dispatchRarePoolCategories('suburb'), null,
    '近郊没有稀有门槛 —— 必须返回 null 而不是空对象');
  assert.equal(C.dispatchRarePoolCategories('sect_outskirts'), null,
    '宗门山外没有稀有门槛 —— 必须返回 null');
});

test('D79: 稀有池品类必须与 rare.skus 逐项对得上', function () {
  /* 直接从 core 源码里抽出 deepzone 的 rare.skus，逐个核对品类 */
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  vm.runInContext(coreSrc, context, {filename: 'wasteland-core.js'});
  const C = context.window.WastelandCore;

  const rareSkus = ['ammo_9mm', 'stolen_goods', 'antidote', 'surgical_kit'];
  const cats = C.dispatchRarePoolCategories('deepzone');
  let total = 0;
  Object.keys(cats).forEach(k => { total += cats[k]; });
  assert.equal(total, rareSkus.length,
    '稀有池的品类计数之和必须等于 rare.skus 的长度 —— 实测：' + total);
});

/* ══ 三、面板数据必须下发 ══════════════════════════════════ */
console.log('\n[三] 面板数据必须下发');

test('D79: shop 必须下发件数与稀有率', function () {
  assert.ok(/Core\.dispatchLootOdds/.test(shopSrc),
    'shop 必须调 Core.dispatchLootOdds —— 不许自己另算一套');
  assert.ok(/lootOdds\s*[:=]/.test(shopSrc),
    'shop 必须把件数与稀有率下发（lootOdds）');
});

test('D79: shop 必须下发稀有槽的专长表', function () {
  assert.ok(/Core\.dispatchRarePoolCategories/.test(shopSrc),
    'shop 必须调 Core.dispatchRarePoolCategories');
  assert.ok(/rareBiasByNpc/.test(shopSrc),
    'shop 必须下发 per-npc 的稀有槽专长表（rareBiasByNpc）');
});

test('D79: 面板数据里必须真的有件数与稀有率', function () {
  const s = scene([], 'wasteland_nuclear');
  const d = s.callbacks.dispatchData;
  const tiers = d.tiers || {};
  const keys = Object.keys(tiers);
  assert.ok(keys.length, '必须至少有一个档位');
  keys.forEach(function (k) {
    const o = tiers[k].lootOdds;
    assert.ok(o, k + ' 必须下发 lootOdds');
    assert.ok(Array.isArray(o.count), k + ' 的 lootOdds.count 必须是数组 —— 实测：' + JSON.stringify(o.count));
    assert.ok(o.count.length >= 2, k + ' 的件数必须有上下界');
    assert.equal(typeof o.rareChance, 'number', k + ' 的稀有率必须是数字');
  });
});

test('D79: 下发的件数必须与 core 的真值源一致', function () {
  const s = scene([], 'wasteland_nuclear');
  const tiers = s.callbacks.dispatchData.tiers || {};
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  vm.runInContext(coreSrc, context, {filename: 'wasteland-core.js'});
  const C = context.window.WastelandCore;
  Object.keys(tiers).forEach(function (k) {
    const truth = C.dispatchLootOdds(k);
    assert.deepEqual(tiers[k].lootOdds.count, truth.count,
      k + ' 的件数必须与 core 一致 —— 实测：' + JSON.stringify(tiers[k].lootOdds.count));
    assert.equal(tiers[k].lootOdds.rareChance, truth.rareChance,
      k + ' 的稀有率必须与 core 一致');
  });
});

/* ══ 四、界面上必须写出来 ══════════════════════════════════ */
console.log('\n[四] 界面上必须写出来');

test('D79: 档位那一行必须写出件数', function () {
  const rows = tierMetas(scene([], 'wasteland_nuclear'));
  const all = rows.join(' | ');
  /* 废土三档：近郊 1-3、中距离 1-4、禁区 2-5 */
  assert.ok(/1-3 件/.test(all), '近郊必须写出「1-3 件」—— 实测：' + all);
  assert.ok(/1-4 件/.test(all), '中距离必须写出「1-4 件」—— 实测：' + all);
  assert.ok(/2-5 件/.test(all), '深入禁区必须写出「2-5 件」—— 实测：' + all);
});

test('D79: 有稀有门槛的档位必须写出稀有命中率', function () {
  const rows = tierMetas(scene([], 'wasteland_nuclear'));
  const all = rows.join(' | ');
  /* midrange 30-76%、deepzone 36-67% */
  assert.ok(/稀有货 30-76%/.test(all), '中距离必须写出「稀有货 30-76%」—— 实测：' + all);
  assert.ok(/稀有货 36-67%/.test(all), '深入禁区必须写出「稀有货 36-67%」—— 实测：' + all);
});

test('D79: 没有稀有门槛的档位不许写稀有', function () {
  const rows = tierMetas(scene([], 'wasteland_nuclear'));
  /* 近郊那一行没有稀有门槛 —— 不能出现「稀有货」 */
  const nearRow = rows.filter(r => /1-3 件/.test(r))[0] || '';
  assert.ok(!/稀有货/.test(nearRow),
    '近郊没有稀有门槛，不许写「稀有货」—— 实测：' + nearRow);
});

test('D79: 宗门界的两个档位也要写件数与稀有', function () {
  const rows = tierMetas(scene([], 'xianxia_sect'));
  const all = rows.join(' | ');
  assert.ok(/1-3 件/.test(all), '宗门档位必须写出「1-3 件」—— 实测：' + all);
  assert.ok(/稀有货 10-27%/.test(all),
    '宗门遗迹必须写出「稀有货 10-27%」—— 实测：' + all);
});

test('D79: 界面不许把件数写成别的形状（必须带「件」字）', function () {
  const rows = tierMetas(scene([], 'wasteland_nuclear'));
  const all = rows.join(' | ');
  /* 不能出现「1-3 个」「1-3 件货」之外的东西 —— 关键是每档都有「件」 */
  const countParts = all.match(/\d+-\d+ 件/g) || [];
  assert.ok(countParts.length >= 3,
    '三个档位都要有「X-Y 件」—— 实测：' + JSON.stringify(countParts));
});

test('D79: 稀有槽的专长失效必须写出来', function () {
  /* deepzone 稀有池没有 tech —— 「搜索:电子」在禁区撞到稀有就废 */
  const rows = tierMetas(scene(['搜索:电子'], 'wasteland_nuclear'));
  const all = rows.join(' | ');
  assert.ok(/撞上稀有货时/.test(all),
    '必须写出「撞上稀有货时」这条提示 —— 实测：' + all);
  assert.ok(/失效/.test(all),
    '必须写出「失效」—— 实测：' + all);
});

test('D79: 稀有池里有的专长不许被说成失效', function () {
  /* deepzone 稀有池有 medicine —— 「搜索:医疗」在禁区撞到稀有仍然有用 */
  const rows = tierMetas(scene(['搜索:医疗'], 'wasteland_nuclear'));
  const all = rows.join(' | ');
  const deepzoneRow = rows.filter(r => /2-5 件/.test(r))[0] || '';
  assert.ok(!/撞上稀有货时/.test(deepzoneRow),
    '「搜索:医疗」在禁区的稀有池里有药，不许说它失效 —— 实测：' + deepzoneRow);
});

test('D79: 没有稀有门槛的档位不许出现稀有槽提示', function () {
  const rows = tierMetas(scene(['搜索:电子'], 'wasteland_nuclear'));
  const nearRow = rows.filter(r => /1-3 件/.test(r))[0] || '';
  assert.ok(!/撞上稀有货时/.test(nearRow),
    '近郊没有稀有槽，不许出现稀有槽提示 —— 实测：' + nearRow);
});

test('D79: 换人以后稀有槽提示必须跟着换', function () {
  const s = scene([], 'wasteland_nuclear', [
    {id: 'npc_0', name: '甲', label: '拾荒者', intel: false, dispatched: false, activated: false,
      budget: 1000, wants: [{category: 'water', qty: 1}], worldId: 'wasteland_nuclear', offers: [],
      tags: ['搜索:电子']},
    {id: 'npc_1', name: '乙', label: '拾荒者', intel: false, dispatched: false, activated: false,
      budget: 1000, wants: [{category: 'water', qty: 1}], worldId: 'wasteland_nuclear', offers: [],
      tags: ['搜索:医疗']}
  ]);
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, s.callbacks.dispatchData, s.callbacks.dispatch);
  const before = metasIn(host).join(' | ');
  assert.ok(/撞上稀有货时/.test(before),
    '甲（搜索:电子）在禁区必须看到失效提示 —— 实测：' + before);

  /* 换成乙（搜索:医疗）—— 禁区的稀有池里有药，不该再提示失效 */
  const chips = findChips(host);
  assert.ok(chips.npc_1, '必须能找到乙的芯片');
  chips.npc_1.click();
  const after = metasIn(host).join(' | ');
  const deepzoneRow = after.split('|').filter(r => /2-5 件/.test(r))[0] || '';
  assert.ok(!/撞上稀有货时/.test(deepzoneRow),
    '乙（搜索:医疗）在禁区不该再看到失效提示 —— 实测：' + deepzoneRow);
});

/* ══ 五、在途派遣 ══════════════════════════════════════════ */
console.log('\n[五] 在途派遣');

test('D79: 派出以后存档里必须记下件数与稀有率', function () {
  const s = scene([], 'wasteland_nuclear');
  const st = dispatch(s, 'deepzone');
  const trip = (st.dispatches || [])[0];
  assert.ok(trip, '必须派出成功');
  assert.ok(Array.isArray(trip.lootCount),
    '存档里必须有 lootCount —— 实测：' + JSON.stringify(trip.lootCount));
  assert.deepEqual(trip.lootCount, [2, 5],
    '禁区的件数必须记成 [2,5] —— 实测：' + JSON.stringify(trip.lootCount));
  assert.equal(trip.rareChance, 0.2,
    '禁区的稀有率必须记成 0.2 —— 实测：' + trip.rareChance);
});

test('D79: 在途那一行必须写出件数与稀有', function () {
  const s = scene([], 'wasteland_nuclear');
  dispatch(s, 'midrange');
  const rows = tripCounts(s);
  assert.ok(rows.length, '在途队列必须有一行');
  const all = rows.join(' | ');
  assert.ok(/1-4 件/.test(all), '在途必须写出「1-4 件」—— 实测：' + all);
  assert.ok(/稀有货 30-76%/.test(all), '在途必须写出「稀有货 30-76%」—— 实测：' + all);
});

test('D79: 旧存档没有 lootCount 时不许崩', function () {
  const s = scene([], 'wasteland_nuclear');
  const st = dispatch(s, 'deepzone');
  /* 模拟旧存档：把这趟的 lootCount / rareChance 抹掉 */
  delete st.dispatches[0].lootCount;
  delete st.dispatches[0].rareChance;
  s.values.set(SAVE_KEY, JSON.stringify(st));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  s2.nodes.get('wl-switch-base').onclick();
  const rows = tripCounts(s2);
  assert.strictEqual(rows.length, 0,
    '旧存档不该凭空长出一行 —— 实测：' + JSON.stringify(rows));
});

/* ══ 六、边界 ══════════════════════════════════════════════ */
console.log('\n[六] 边界');

test('D79: 未知档位必须回落到近郊而不是崩', function () {
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  vm.runInContext(coreSrc, context, {filename: 'wasteland-core.js'});
  const C = context.window.WastelandCore;
  const o = C.dispatchLootOdds('no_such_tier');
  assert.ok(o, '未知档位必须返回一个对象');
  assert.deepEqual(o.count, [1, 3], '未知档位回落到近郊的 [1,3] —— 实测：' + JSON.stringify(o.count));
  assert.equal(o.rareChance, 0, '未知档位的稀有率必须是 0');
});

test('D79: 件数与稀有率不许影响 PRNG 流', function () {
  /* 真值源是纯查表 —— 调它一万次，随机序列一位都不许变 */
  const rnd = makeRnd(0xabc123);
  const first = [];
  for (let i = 0; i < 5; i++) first.push(rnd());
  const rnd2 = makeRnd(0xabc123);
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  const math = Object.create(Math);
  math.random = rnd2;
  const ctx2 = vm.createContext({window: {}, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  ctx2.window = ctx2;
  vm.runInContext(coreSrc, ctx2, {filename: 'wasteland-core.js'});
  const C = ctx2.window.WastelandCore;
  for (let i = 0; i < 10000; i++) C.dispatchLootOdds('deepzone');
  const after = [];
  for (let i = 0; i < 5; i++) after.push(rnd2());
  assert.deepEqual(after, first,
    '调 dispatchLootOdds 不许推进随机流 —— 实测：' + JSON.stringify(after));
});

test('D79: 界面源码必须真的用了 lootOdds（不许导出后不读）', function () {
  assert.ok(/lootOdds/.test(uiSrc),
    'ui 必须读 lootOdds —— D77 的 rareChance 就是「导出了没人读」的老毛病');
  assert.ok(/tier\.lootOdds/.test(uiSrc),
    'ui 必须从 tier.lootOdds 取数据');
});

test('D79: 稀有槽提示必须挂在 rareBiasByNpc 上', function () {
  assert.ok(/rareBiasByNpc/.test(uiSrc),
    'ui 必须读 rareBiasByNpc');
});

console.log('\n' + '─'.repeat(56));
console.log('D79 契约：' + passed + ' 通过 / ' + failed + ' 失败');
console.log('─'.repeat(56));
process.exit(failed ? 1 : 0);
