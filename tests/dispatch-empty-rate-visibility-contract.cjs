/* 契约测试 D76：派遣的空手率必须是看得见的
 *
 * 这条缺陷的形状（跟 D75 一模一样的族）：
 *   派遣空手率由**三层**决定，而且三层都是**真的在跑**的：
 *     1. 档位基准：近郊 0.12 / 中距离 0.25 / 深入禁区 0.35 / 宗门遗迹 0.30 / 宗门山外 0.10
 *     2. 委托人标签：武装 -0.08 / 可靠 -0.04 / 不可靠 +0.08（D58 接上的）
 *     3. 在线电力等级：每级 -0.04 个百分点
 *
 *   但面板上写的是「¤补给费 · N天」—— **空手率一个字都没有**。
 *   而且 `emptyHanded` 这个字段被传进界面的数据里（shop.js:7021），
 *   界面上**一次都没读**（ui.js 里 0 处）——
 *   「写了没人读」= 这个值对玩家没有任何影响（D74 / D75 的同一族）。
 *
 *   玩家派出之前不知道这趟有三成概率空手；
 *   空手回来了也不知道那是运气还是必然 ——
 *   事件只写「这趟没有带回任何物资（损失 ¤N 补给费）」，
 *   连这趟的概率是多少都不报。
 *
 * 本套件守五件事：
 *   ① 空手率只有一个真值源（_emptyHandedRate，三层都在里面）
 *   ② 结算用的是派出那一刻定下来的那个数（不随电力等级漂移）
 *   ③ 面板上看得见空手率，且随换人动态变化
 *   ④ 空手事件报出这趟的实际空手率
 *   ⑤ emptyHanded 不再是只写不读的字段
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';
const DEFAULT_SEED = 0x5eed76;

function makeNode(tag) {
  const L = {};
  const n = {
    tag: tag || 'div', className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
    appendChild(c) { this.children.push(c); return c; },
    /* 换人时界面会 removeChild 清空档位那一排 —— 桩件得支持。 */
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
    addEventListener(t, cb) { (L[t] || (L[t] = [])).push(cb); },
    setAttribute(k, v) { n.attributes[k] = String(v); }, getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {},
    get firstChild() { return this.children[0] || null; },
    /* 缺陷 D76 的测试要能「点」委托人芯片 —— 把监听器暴露出来。 */
    click() { (L.click || []).forEach(cb => cb({target: n, preventDefault() {}})); },
    _listeners: L
  };
  Object.defineProperty(n, 'textContent', {
    get() { return this.children.map(c => c && c.textContent != null ? c.textContent : '').join(''); },
    set(v) { this.children = (v === '' ? [] : [{textContent: String(v), tag: '#text'}]); }
  });
  n.classList = {add() {}, remove() {}, contains() { return false; }, toggle() {}};
  return n;
}
function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t ^ t)) ^ t;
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
  realUI.renderGrid = function () {};
  realUI.renderItemDetail = function () {};
  realUI.renderCounter = function () {};
  realUI.renderLootClaim = function () {};
  realUI.renderBaseView = function () {};
  /* 派遣面板**真的渲染** —— D76 要验「界面上看得见」。 */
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

/* 造一个场景：几个指定标签的商旅 + 足够的钱 */
function scene(list, powerLevel) {
  const s = createSession();
  const live = s.state();
  live.worldId = 'wasteland_nuclear';
  live.gold = 100000;
  live.playerSkill = live.playerSkill || {identify: {}, negotiate: 0};
  live.playerSkill.health = 100;
  live.baseState = live.baseState || {};
  live.baseState.fixedSlots = live.baseState.fixedSlots || {};
  /* 电力装好但**不在线** —— 基准线干净，测标签修正时不受电力干扰。
   * 传 powerLevel 可以把电力打开（level>0 + 有燃料 = 在线）。 */
  const lvl = powerLevel || 0;
  live.baseState.fixedSlots.power = {installed: true, level: lvl, fuel: lvl > 0 ? 999 : 0};
  live.activeView = 'base';
  live.todayNPCs = (list || [{id: 'npc_0', name: '测试商旅', tags: []}]).map((n, i) => ({
    id: n.id || ('npc_' + i), name: n.name || ('商旅' + i), label: '拾荒者',
    intel: false, dispatched: false, activated: false,
    budget: 1000, wants: [{category: 'water', qty: 1}],
    worldId: 'wasteland_nuclear', offers: [], tags: n.tags || []
  }));
  live.dispatches = [];
  live.gameOver = null;
  live.worldLocked = false;
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-base').onclick();
  return sess;
}

/* 派一次 */
function attempt(list, tierKey, npcId, powerLevel) {
  const s = scene(list, powerLevel);
  const d = s.callbacks.dispatchData;
  if (!d || !d.tiers[tierKey]) return {err: '没有档位 ' + tierKey};
  s.callbacks.dispatch.onSend(tierKey, npcId || 'npc_0');
  const st = s.state();
  const trip = (st.dispatches || [])[0];
  const evs = st.todayEvents || [];
  const okEv = evs.filter(e => e && e.type === 'dispatch');
  return {
    ok: !!trip,
    trip: trip,
    event: okEv.length ? okEv[okEv.length - 1].desc : null,
    events: evs
  };
}

function collectText(node, out) {
  if (!node) return;
  if (node.children) node.children.forEach(c => collectText(c, out));
  const t = node.textContent;
  if (t && t.trim()) out.push(t);
}

const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n      ' + e.message); }
}

/* ══ 一、空手率只有一个真值源 ══════════════════════════════════ */
console.log('\n[一] 空手率只有一个真值源');

test('D76: 空手率必须收在 _emptyHandedRate 一处', function () {
  const i = shopSrc.indexOf('function _emptyHandedRate');
  assert.ok(i > 0, '必须存在 _emptyHandedRate 这个唯一真值源');
  const body = shopSrc.slice(i, i + 2000);
  assert.ok(/emptyHanded/.test(body), '_emptyHandedRate 里必须读档位基准');
  assert.ok(/dispatchEmptyFactor/.test(body), '_emptyHandedRate 里必须吃委托人的标签');
  assert.ok(/DISPATCH_POWER_RELIEF/.test(body), '_emptyHandedRate 里必须吃在线电力的修正');
});

test('D76: 三层修正不许散在别处各算一遍', function () {
  /* 结算路径不许再自己加标签修正 */
  const i = shopSrc.indexOf('function _resolveDispatchReturns');
  assert.ok(i > 0, '必须存在 _resolveDispatchReturns');
  const body = shopSrc.slice(i, i + 2500);
  assert.ok(!/dispatchEmptyFactor\s*\(/.test(body),
    '结算路径不许再自己调 dispatchEmptyFactor —— 标签修正必须只有 _emptyHandedRate 一处');
  assert.ok(/_emptyHandedRate\s*\(/.test(body),
    '结算路径必须调 _emptyHandedRate');
});

test('D76: 空手率必须被夹在地板与 0.95 之间', function () {
  const i = shopSrc.indexOf('function _emptyHandedRate');
  const body = shopSrc.slice(i, i + 2000);
  /* 盯**代码**，不盯注释 —— 注释里也可能写着「0.95」，
   * 变异把代码删了、注释还在，盯注释的断言就抓不住。 */
  assert.ok(/rate\s*<\s*DISPATCH_EMPTY_FLOOR/.test(body),
    '必须守得住下限（代码里要有 rate < DISPATCH_EMPTY_FLOOR）');
  assert.ok(/rate\s*>\s*0\.95/.test(body),
    '必须守得住上限（代码里要有 rate > 0.95）');
});

/* ══ 二、结算用的是派出那一刻定下来的数 ═══════════════════════ */
console.log('\n[二] 结算用的是派出那一刻定下来的数');

test('D76: 派出时必须把空手率存进存档', function () {
  const r = attempt([{id: 'npc_0', tags: ['武装']}], 'suburb');
  assert.ok(r.ok, '必须派得出去');
  assert.equal(typeof r.trip.emptyRate, 'number', '必须记下这趟的空手率');
  assert.equal(typeof r.trip.emptyRateBase, 'number', '必须记下档位基准空手率');
});

test('D76: 「武装」商旅的空手率必须真的低于基准', function () {
  const armed = attempt([{id: 'npc_0', tags: ['武装']}], 'suburb');
  const plain = attempt([{id: 'npc_0', tags: []}], 'suburb');
  assert.ok(armed.trip.emptyRate < plain.trip.emptyRate,
    '「武装」必须真的压低空手率（' + armed.trip.emptyRate + ' vs ' + plain.trip.emptyRate + '）');
  assert.ok(armed.trip.emptyRate < armed.trip.emptyRateBase,
    '「武装」的空手率必须低于档位基准（实际 ' + armed.trip.emptyRate +
    ' / 基准 ' + armed.trip.emptyRateBase + '）');
});

test('D76: 没有标签的人，空手率必须等于档位基准', function () {
  const plain = attempt([{id: 'npc_0', tags: []}], 'midrange');
  /* 中距离基准 0.25 */
  assert.equal(plain.trip.emptyRate, 0.25,
    '没有标签修正时，空手率必须**等于**档位基准 0.25（实际 ' + plain.trip.emptyRate + '）');
});

test('D76: 「不可靠」商旅的空手率必须高于基准', function () {
  const bad = attempt([{id: 'npc_0', tags: ['不可靠']}], 'suburb');
  const plain = attempt([{id: 'npc_0', tags: []}], 'suburb');
  assert.ok(bad.trip.emptyRate > plain.trip.emptyRate,
    '「不可靠」必须真的抬高空手率');
});

test('D76: 结算必须用存档里那个数，不许回来时重算', function () {
  /* 电力等级会变（燃料会耗尽），如果回来时重算，
   * 面板上写的数跟实际判的数就对不上了。 */
  const i = shopSrc.indexOf('function _resolveDispatchReturns');
  const body = shopSrc.slice(i, i + 2500);
  assert.ok(/dispatch\.emptyRate/.test(body),
    '结算必须优先读 dispatch.emptyRate（派出那一刻定下来的）');
});

test('D76: 在线电力必须真的压低空手率', function () {
  /* 电力在线时，每级 -0.04 个百分点。 */
  const noPower = attempt([{id: 'npc_0', tags: []}], 'suburb', 'npc_0', 0);
  const powered = attempt([{id: 'npc_0', tags: []}], 'suburb', 'npc_0', 1);
  assert.ok(powered.trip.emptyRate < noPower.trip.emptyRate,
    '电力在线必须真的压低空手率（' + powered.trip.emptyRate + ' vs ' + noPower.trip.emptyRate + '）');
  /* 近郊基准 0.12，电力 LV1 → -0.04 → 0.08 */
  assert.equal(powered.trip.emptyRate, 0.08,
    '电力 LV1 在线的近郊空手率必须正好是 0.08（实际 ' + powered.trip.emptyRate + '）');
});

test('D76: 电力修正也不能跌破地板', function () {
  /* 近郊基准 0.12，电力 LV2 → -0.08 → 0.04，地板是 0.05 —— 停在地板。 */
  const r = attempt([{id: 'npc_0', tags: []}], 'suburb', 'npc_0', 2);
  assert.equal(r.trip.emptyRate, 0.05,
    '电力修正后必须停在地板 0.05（实际 ' + r.trip.emptyRate + '）');
});

test('D76: 空手率不许跌破地板', function () {
  /* 电力等级拉满（LV5 → -0.20）+ 武装（-0.08）= 0.12 - 0.28 = -0.16
   * 地板是 0.05 —— 不许变成 0，更不许变成负数。 */
  const r = attempt([{id: 'npc_0', tags: ['武装']}], 'suburb', 'npc_0', 5);
  assert.ok(r.trip.emptyRate >= 0.05,
    '空手率不许跌破地板 0.05（实际 ' + r.trip.emptyRate + '）');
  assert.equal(r.trip.emptyRate, 0.05, '叠满修正时必须正好停在地板 0.05');
});

test('D76: 空手率不许超过 0.95', function () {
  /* 不可靠（+0.08）+ 冲动（+0.01）压在最贵的档位上 —— 也到不了 0.95，
   * 但契约要钉住「上限被删」这个变异。 */
  const r = attempt([{id: 'npc_0', tags: ['不可靠']}], 'deepzone');
  assert.ok(r.trip.emptyRate <= 0.95,
    '空手率不许超过 0.95（实际 ' + r.trip.emptyRate + '）');
});

test('D76: 结算路径不许写死一个默认概率', function () {
  const i = shopSrc.indexOf('function _resolveDispatchReturns');
  const body = shopSrc.slice(i, i + 2500);
  assert.ok(!/chance\s*=\s*0\.2\b/.test(body),
    '结算路径不许写死 0.2 —— 必须走 _emptyHandedRate');
});

/* ══ 三、面板上看得见 ══════════════════════════════════════════ */
console.log('\n[三] 面板上看得见');

test('D76: 面板数据必须带档位基准空手率', function () {
  const s = scene([{id: 'npc_0', tags: []}]);
  const d = s.callbacks.dispatchData;
  assert.ok(d && d.tiers, '必须有档位数据');
  const k = Object.keys(d.tiers)[0];
  assert.equal(typeof d.tiers[k].emptyBase, 'number',
    k + ' 档位必须带 emptyBase（档位基准空手率）');
  assert.equal(typeof d.tiers[k].emptyRate, 'number',
    k + ' 档位必须带 emptyRate（当前选中委托人的实际空手率）');
});

test('D76: 面板数据必须能按委托人查各自的空手率', function () {
  const s = scene([
    {id: 'npc_0', name: '甲', tags: ['武装']},
    {id: 'npc_1', name: '乙', tags: []}
  ]);
  const d = s.callbacks.dispatchData;
  const k = Object.keys(d.tiers)[0];
  assert.ok(d.tiers[k].emptyByNpc, k + ' 档位必须带 emptyByNpc');
  assert.equal(typeof d.tiers[k].emptyByNpc.npc_0, 'number', '必须给 npc_0 的空手率');
  assert.equal(typeof d.tiers[k].emptyByNpc.npc_1, 'number', '必须给 npc_1 的空手率');
  assert.ok(d.tiers[k].emptyByNpc.npc_0 < d.tiers[k].emptyByNpc.npc_1,
    '「武装」的甲必须比没标签的乙空手率低');
});

test('D76: 界面上必须写出空手率', function () {
  const s = scene([{id: 'npc_0', tags: []}]);
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, s.callbacks.dispatchData, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  const all = out.join(' | ');
  assert.ok(/空手/.test(all), '界面上必须有「空手」这两个字（实际渲染：' + all.slice(0, 200) + '）');
  assert.ok(/空手\s*\d+%/.test(all),
    '界面上必须写出**百分比**（实际渲染：' + all.slice(0, 300) + '）');
});

test('D76: 界面的空手率必须来自数据，不许写死', function () {
  const s = scene([{id: 'npc_0', tags: []}]);
  const d = JSON.parse(JSON.stringify(s.callbacks.dispatchData));
  d.tiers.suburb.emptyRate = 0.42;
  d.tiers.suburb.emptyByNpc.npc_0 = 0.42;
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  const all = out.join(' | ');
  assert.ok(/42%/.test(all),
    '界面写的空手率必须来自数据（期望出现 42%，实际：' + all.slice(0, 300) + '）');
});

test('D76: 换人以后，空手率那一行必须跟着变', function () {
  const s = scene([
    {id: 'npc_0', name: '甲', tags: ['武装']},
    {id: 'npc_1', name: '乙', tags: []}
  ]);
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, s.callbacks.dispatchData, s.callbacks.dispatch);
  /* 只看**档位那一行**（wl-dispatch__dest-meta）——
   * 整个面板的文字会因为「派谁」那块（D77 的商旅特征面板）而变化，
   * 拿全panel 比对会把这个断言变成空的。 */
  function tierMetas() {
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
  const beforeRows = tierMetas();
  assert.ok(beforeRows.length >= 2, '必须渲染出档位行 —— 实测：' + beforeRows.length);
  const beforeAll = beforeRows.join(' | ');
  /* 甲带「武装」→ 空手率比基准低 8 个百分点；
   * 乙没标签 → 就是基准。两者必须不一样。
   * 用**深入禁区**这一档验（基准 35%）：近郊的基准只有 12%，
   * 减 8 个百分点会撞上下限 5%，数值不直观。 */
  assert.ok(/空手 27%/.test(beforeAll),
    '甲（武装）的深入禁区空手率必须是 35% - 8 = 27% —— 实测：' + beforeAll);
  /* 点第二颗芯片（乙） */
  const chips = findChips(host);
  assert.ok(chips && chips.npc_1, '必须渲染出委托人的芯片');
  chips.npc_1.click();
  const afterAll = tierMetas().join(' | ');
  assert.notEqual(beforeAll, afterAll,
    '换人以后档位那一行必须重画（否则屏上写着甲的空手率，派出去的是乙）');
  assert.ok(/空手 35%/.test(afterAll),
    '乙（无标签）的深入禁区空手率必须是基准 35% —— 实测：' + afterAll);
  assert.ok(/空手/.test(afterAll), '换人以后还是必须有「空手」');
});

/* ══ 四、事件报出实际空手率 ═══════════════════════════════════ */
console.log('\n[四] 事件报出实际空手率');

test('D76: 派遣事件必须报出这趟的空手率', function () {
  const r = attempt([{id: 'npc_0', tags: ['武装']}], 'suburb');
  assert.ok(r.event, '必须有一条派遣事件');
  assert.ok(/空手率/.test(r.event), '事件必须写出「空手率」（实际：' + r.event + '）');
  assert.ok(/%/.test(r.event), '事件必须写出百分比（实际：' + r.event + '）');
  /* 派遣事件里写的那个百分比，必须真的是这趟的数 */
  const m = r.event.match(/空手率\s*(\d+)%/);
  assert.ok(m, '事件里必须能读出百分比');
  assert.equal(Number(m[1]), Math.round(r.trip.emptyRate * 100),
    '事件里写的空手率必须就是这趟实际的数（事件 ' + m[1] + '% vs 实际 ' +
    Math.round(r.trip.emptyRate * 100) + '%）');
});

test('D76: 空手事件必须报出这趟的实际空手率', function () {
  /* 让随机数必然命中空手 */
  let a = 1;
  const rnd = function () { a = (a * 1103515245 + 12345) & 0x7fffffff; return 0.0001; };
  const s = createSession(undefined, rnd);
  const live = s.state();
  live.worldId = 'wasteland_nuclear';
  live.gold = 100000;
  live.playerSkill = live.playerSkill || {identify: {}, negotiate: 0};
  live.playerSkill.health = 100;
  live.baseState = live.baseState || {};
  live.baseState.fixedSlots = live.baseState.fixedSlots || {};
  live.baseState.fixedSlots.power = {installed: true, level: 0, fuel: 0};
  live.activeView = 'base';
  live.todayNPCs = [{id: 'npc_0', name: '测试商旅', intel: false, dispatched: false, activated: false,
    budget: 1000, wants: [{category: 'water', qty: 1}], worldId: 'wasteland_nuclear', offers: [], tags: []}];
  live.dispatches = [];
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, rnd);
  sess.nodes.get('wl-switch-base').onclick();
  sess.callbacks.dispatch.onSend('suburb', 'npc_0');
  /* 把队伍标成归来，然后走一天的结算 —— 让 _resolveDispatchReturns 跑起来 */
  const st = sess.state();
  const trip = (st.dispatches || [])[0];
  assert.ok(trip, '必须派得出去');
  assert.equal(typeof trip.emptyRate, 'number', '必须先记下这趟的空手率');
  const expectPct = Math.round(trip.emptyRate * 100);
  /* 直接把状态推进到「归来」，再结算 */
  const s2 = sess.state();
  s2.dispatches = [Object.assign({}, trip, {status: 'returned', daysRemaining: 0, resolved: false})];
  sess.values.set(SAVE_KEY, JSON.stringify(s2));
  const sess2 = createSession({[SAVE_KEY]: sess.values.get(SAVE_KEY)}, rnd);
  sess2.nodes.get('wl-end-day-btn').onclick();
  const evs = (sess2.state().todayEvents || []);
  const emptyEv = evs.filter(e => e && e.type === 'dispatch_empty');
  assert.ok(emptyEv.length,
    '随机数必然命中空手，所以必须有空手事件（事件列表：' +
    evs.map(e => e && e.type).join(',') + '）');
  const desc = emptyEv[emptyEv.length - 1].desc || '';
  assert.ok(/空手率/.test(desc),
    '空手事件必须报出这趟的空手率（实际：' + desc + '）');
  const m = desc.match(/空手率是\s*(\d+)%/);
  assert.ok(m, '空手事件里必须能读出百分比（实际：' + desc + '）');
  assert.equal(Number(m[1]), expectPct,
    '空手事件写的空手率必须就是这趟实际的数（事件 ' + m[1] + '% vs 实际 ' + expectPct + '%）');
});

/* ══ 五、emptyHanded 不许再是只写不读 ═════════════════════════ */
console.log('\n[五] emptyHanded 不许再是只写不读');

test('D76: 界面必须真的读 emptyHanded（或者读 emptyBase）', function () {
  const reads = (uiSrc.match(/emptyHanded|emptyBase|emptyRate|emptyByNpc/g) || []).length;
  assert.ok(reads > 0,
    'ui.js 里一次都没读空手率 —— 这个值对玩家没有任何影响（D76 的本体）');
});

test('D76: 界面必须写出「省了多少个百分点」', function () {
  const s = scene([{id: 'npc_0', name: '甲', tags: ['武装']}]);
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, s.callbacks.dispatchData, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  const all = out.join(' | ');
  assert.ok(/基准/.test(all),
    '界面必须写出基准空手率（玩家才知道这个人省了多少）（实际：' + all.slice(0, 300) + '）');
});

test('D76: 在途派遣必须显示这趟的空手率', function () {
  const s = scene([{id: 'npc_0', tags: []}]);
  const d = JSON.parse(JSON.stringify(s.callbacks.dispatchData));
  d.dispatches = [{id: 'd1', npcName: '旧队伍', destination: 'suburb', status: 'out',
    daysRemaining: 2, tags: [], emptyRate: 0.19, emptyRateBase: 0.25}];
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  const all = out.join(' | ');
  assert.ok(/19\s*%/.test(all),
    '在途队伍这一行必须写出这趟的空手率 19%（实际：' + all.slice(0, 300) + '）');
});

/* ══ 六、旧存档不许炸 ══════════════════════════════════════════ */
console.log('\n[六] 旧存档必须照常渲染');

test('D76: 没有 emptyRate 的旧存档，界面不许崩', function () {
  const s = scene([{id: 'npc_0', tags: []}]);
  const d = JSON.parse(JSON.stringify(s.callbacks.dispatchData));
  d.dispatches = [{id: 'd1', npcName: '旧队伍', destination: 'suburb', status: 'out',
    daysRemaining: 2, tags: []}];
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  assert.ok(out.length > 0, '必须渲染出东西');
});

/* ── 小工具：在渲染出来的树里找出委托人的芯片 ── */
function findChips(host) {
  const map = {};
  (function walk(n) {
    if (!n) return;
    /* el() 把 data-* 放进 dataset，不放 attributes —— 两边都找。 */
    const key = (n.attributes && n.attributes['data-npc']) ||
               (n.dataset && n.dataset.npc);
    if (key) map[key] = n;
    (n.children || []).forEach(walk);
  })(host);
  return map;
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
console.log('RESULT: ' + (failed ? 'FAIL' : 'PASS'));
process.exit(failed ? 1 : 0);
