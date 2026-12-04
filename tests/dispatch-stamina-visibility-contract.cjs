/* 契约测试 D75：派遣的体力代价必须是看得见的、算得准的
 *
 * 这条缺陷的形状：
 *   派遣要扣体力（playerSkill.health），扣的量是 15 + 2×天数，
 *   标签「高体力」打 0.7 折。这套机制是**真的**在跑。
 *
 *   但它有三个洞：
 *
 *   洞一：**折扣兑现不了**。
 *     前置检查用**基准**成本（29），实际扣费用**折扣后**的成本（20）。
 *     于是体力 20~28 的「高体力」商旅明明扣得起，却被基准值挡住，
 *     还被告知「需要 29 点体力」。
 *     折扣最大的那个人，恰恰是最容易派不出去的那个。
 *
 *   洞二：**报错文案在说谎**。
 *     它报的是基准值，跟他真派成时会被扣的数对不上。
 *
 *   洞三：**面板上根本没有体力这一项**。
 *     派遣按钮旁边只写「¤补给费 · N天」，
 *     玩家点下去可能被弹回来一句「需要 29 点体力」——
 *     而他从来没被告知过这要 29 点体力。
 *
 *   外加：`trip.staminaCost` 写进存档，全仓读它的地方 = 0 ——
 *   「这趟花了多少体力」记下来了，没人看（D74 的同一族）。
 *
 * 本套件守五件事：
 *   ① 体力成本只有一个真值源（_dispatchStaminaCost）
 *   ② 前置检查与实际扣费是**同一个数**
 *   ③ 「高体力」的折扣真的兑现（实测下限，不是纸面推导）
 *   ④ 报错文案报的就是会扣的那个数
 *   ⑤ 面板上看得见体力代价，且 staminaCost 不再是只写不读
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';
const DEFAULT_SEED = 0x5eed75;

function makeNode(tag) {
  const L = {};
  const n = {
    tag: tag || 'div', className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, cb) { (L[t] || (L[t] = [])).push(cb); },
    setAttribute(k, v) { n.attributes[k] = String(v); }, getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {},
    get firstChild() { return this.children[0] || null; }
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
  realUI.renderGrid = function () {};
  realUI.renderItemDetail = function () {};
  realUI.renderCounter = function () {};
  realUI.renderLootClaim = function () {};
  realUI.renderBaseView = function () {};
  /* 派遣面板**真的渲染** —— D75 要验「界面上看得见」，
   * 所以这里保留原版渲染器，只把数据与回调抓出来。 */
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

/* 造一个场景：一个指定标签的商旅 + 指定体力 + 足够的钱 */
function scene(tags, health, gold) {
  const s = createSession();
  const live = s.state();
  live.worldId = 'wasteland_nuclear';
  live.gold = gold == null ? 100000 : gold;
  live.playerSkill = live.playerSkill || {identify: {}, negotiate: 0};
  live.playerSkill.health = health;
  live.baseState = live.baseState || {};
  live.baseState.fixedSlots = live.baseState.fixedSlots || {};
  live.baseState.fixedSlots.power = {installed: true, level: 1, fuel: 999};
  live.activeView = 'base';
  live.todayNPCs = [{
    id: 'npc_0', name: '测试商旅', label: '拾荒者',
    intel: false, dispatched: false, activated: false,
    budget: 1000, wants: [{category: 'water', qty: 1}],
    worldId: 'wasteland_nuclear', offers: [], tags: tags || []
  }];
  live.dispatches = [];
  live.gameOver = null;
  live.worldLocked = false;
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-base').onclick();
  return sess;
}

/* 派一次，返回 {ok, trip, staminaLeft, failMsg, event} */
function attempt(tags, health, tierKey) {
  const s = scene(tags, health);
  const d = s.callbacks.dispatchData;
  if (!d || !d.tiers[tierKey]) return {err: '没有档位 ' + tierKey};
  s.callbacks.dispatch.onSend(tierKey, 'npc_0');
  const st = s.state();
  const trip = (st.dispatches || [])[0];
  const evs = st.todayEvents || [];
  const failEv = evs.filter(e => e && /体力/.test(e.label || '') || (e && /体力/.test(e.desc || '')));
  const okEv = evs.filter(e => e && e.type === 'dispatch');
  return {
    ok: !!trip,
    trip: trip,
    staminaLeft: st.playerSkill ? st.playerSkill.health : null,
    failMsg: failEv.length ? failEv[failEv.length - 1].label + ' / ' + failEv[failEv.length - 1].desc : null,
    event: okEv.length ? okEv[okEv.length - 1].desc : null
  };
}

/* 二分：实测「派得出去」的体力下限 */
function minStaminaFor(tags, tierKey) {
  let lo = 0, hi = 120;
  if (!attempt(tags, hi, tierKey).ok) return null;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (attempt(tags, mid, tierKey).ok) hi = mid;
    else lo = mid + 1;
  }
  return lo;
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

/* ══ 一、体力成本只有一个真值源 ══════════════════════════════ */
console.log('\n[一] 体力成本只有一个真值源');

test('D75: 体力公式必须收在 _dispatchStaminaCost 一处', function () {
  const i = shopSrc.indexOf('function _dispatchStaminaCost');
  assert.ok(i > 0, '必须存在 _dispatchStaminaCost 这个唯一真值源');
  const body = shopSrc.slice(i, i + 2500);
  assert.ok(/STAMINA_DISPATCH_COST/.test(body),
    '_dispatchStaminaCost 里必须有基准公式');
  assert.ok(/dispatchStaminaFactor/.test(body),
    '_dispatchStaminaCost 里必须乘标签系数');
});

test('D75: 折扣系数必须被夹在 (0, 1] 之间', function () {
  /* 系数来自数据（TAG_EFFECTS），万一有一条写错成 1.5，
   * 派遣就会比基准更贵 —— 那不是「折扣」，是涨价。
   * 所以这里必须有一道夹取。 */
  const i = shopSrc.indexOf('function _dispatchStaminaCost');
  const body = shopSrc.slice(i, i + 2500);
  assert.ok(/factor\s*<=\s*0/.test(body) && /factor\s*>\s*1/.test(body),
    '折扣系数必须被夹在 (0, 1] 之间 —— 超过 1 就成了涨价');
});

test('D75: 实付体力至少是 1 点（折扣再狠也不是免费）', function () {
  const i = shopSrc.indexOf('function _dispatchStaminaCost');
  const body = shopSrc.slice(i, i + 2500);
  assert.ok(/Math\.max\s*\(\s*1\s*,/.test(body),
    '实付体力必须至少 1 点');
});

test('D75: sendDispatch 里不许再自己算一遍基准成本', function () {
  const i = shopSrc.indexOf('function sendDispatch');
  assert.ok(i > 0, '必须有 sendDispatch');
  const body = shopSrc.slice(i, i + 6000);
  /* 基准公式的形状：`STAMINA_DISPATCH_COST + ... STAMINA_DISPATCH_DAY_COST`
   * 不许在 sendDispatch 里再出现一次 —— 那是两处口径的根源。 */
  const direct = /STAMINA_DISPATCH_COST/.test(body);
  assert.ok(!direct,
    'sendDispatch 里直接引用 STAMINA_DISPATCH_COST = 又一处口径，必须走 _dispatchStaminaCost');
});

test('D75: sendDispatch 必须调用 _dispatchStaminaCost', function () {
  const i = shopSrc.indexOf('function sendDispatch');
  const body = shopSrc.slice(i, i + 6000);
  assert.ok(/_dispatchStaminaCost\s*\(/.test(body),
    'sendDispatch 必须调用 _dispatchStaminaCost 拿体力成本');
});

/* ══ 二、前置检查与实际扣费是同一个数 ════════════════════════ */
console.log('\n[二] 前置检查与实际扣费必须是同一个数');

test('D75: 体力检查必须用折扣后的实际值，不是基准值', function () {
  const i = shopSrc.indexOf('function sendDispatch');
  const body = shopSrc.slice(i, i + 6000);
  /* 检查条件必须挂在 .actual 上 */
  assert.ok(/_stamina\(\)\s*<\s*staminaCost\.actual/.test(body),
    '体力检查必须用 staminaCost.actual（实付值），不能用基准值');
  /* 扣费也必须用同一个值 */
  assert.ok(/_spendStamina\s*\(\s*staminaCost\.actual\s*\)/.test(body),
    '扣体力必须用 staminaCost.actual —— 检查和扣费必须是同一个数');
});

test('D75: 高体力商旅的体力下限必须真的低于基准', function () {
  /* 实测，不是纸面推导。
   * 修之前：无标签下限 = 高体力下限 = 基准值（折扣 0）。 */
  const plain = minStaminaFor([], 'deepzone');
  const strong = minStaminaFor(['高体力'], 'deepzone');
  assert.ok(plain != null && strong != null, '两个下限都要能测出来');
  assert.ok(strong < plain,
    '「高体力」必须真的降低体力门槛（基准 ' + plain + '，高体力 ' + strong +
    '）—— 修之前两者相等，折扣完全兑现不了');
});

test('D75: 高体力商旅的体力下限必须等于折扣后的实付值', function () {
  const base = 15 + 2 * 7;              /* deepzone 7 天 */
  const expect = Math.max(1, Math.round(base * 0.7));
  const strong = minStaminaFor(['高体力'], 'deepzone');
  assert.equal(strong, expect,
    '高体力的体力下限必须正好是折扣后的 ' + expect + ' 点（实付值），不是基准 ' + base + ' 点');
});

test('D75: 各档位的高体力折扣都要兑现', function () {
  const tiers = [['suburb', 1], ['midrange', 3], ['deepzone', 7]];
  tiers.forEach(function (pair) {
    const key = pair[0], days = pair[1];
    const base = 15 + 2 * days;
    const expect = Math.max(1, Math.round(base * 0.7));
    const strong = minStaminaFor(['高体力'], key);
    assert.equal(strong, expect,
      key + ' 档位的高体力下限应为 ' + expect + '，实测 ' + strong);
  });
});

/* ══ 三、报错文案说的是会扣的那个数 ══════════════════════════ */
console.log('\n[三] 报错文案必须报实付值');

test('D75: 体力不足的提示必须报实付值，不能报基准值', function () {
  const i = shopSrc.indexOf('function sendDispatch');
  const body = shopSrc.slice(i, i + 6000);
  const m = body.match(/需要\s*'\s*\+\s*staminaCost\.(\w+)/);
  assert.ok(m, '体力不足的提示必须报 staminaCost 上的某个字段');
  assert.equal(m[1], 'actual',
    '提示必须报 staminaCost.actual（真会扣的数），不能报 base');
});

test('D75: 提示里的数必须与实际被扣的数一致（实测）', function () {
  /* 体力刚好差一点时：提示报的数 + 现有体力 必须正好等于实付值，
   * 否则玩家按提示准备体力也还是派不出去。 */
  const base = 15 + 2 * 7;
  const actual = Math.max(1, Math.round(base * 0.7));   /* 20 */
  const s = scene(['高体力'], actual - 1);
  s.callbacks.dispatch.onSend('deepzone', 'npc_0');
  const st = s.state();
  const failEv = (st.todayEvents || []).filter(e => e && /体力/.test(e.label || ''));
  assert.ok(failEv.length, '体力不够时必须有提示');
  const msg = failEv[failEv.length - 1].desc || '';
  assert.ok(msg.indexOf(String(actual)) >= 0,
    '提示里必须出现实付值 ' + actual + '，实际文案：' + msg);
  assert.ok(msg.indexOf(String(base)) < 0 || msg.indexOf('基准') >= 0,
    '提示里不许把基准值 ' + base + ' 当成需求量（除非明说是基准）');
});

test('D75: 提示里的数必须与真派成时被扣的数相等', function () {
  /* 同一个数，两条路径：提示说的 == 实际扣的 */
  const base = 15 + 2 * 7;
  const actual = Math.max(1, Math.round(base * 0.7));
  const failMsg = attempt(['高体力'], actual - 1, 'deepzone').failMsg;
  assert.ok(failMsg, '必须有提示');
  assert.ok(failMsg.indexOf(String(actual)) >= 0,
    '提示必须说 ' + actual + ' 点 —— 实测：' + failMsg);

  const ok = attempt(['高体力'], actual, 'deepzone');
  assert.ok(ok.ok, '体力正好够时必须派得出去');
  assert.equal(ok.trip.staminaCost, actual,
    '实际被扣的必须是 ' + actual + ' 点');
});

/* ══ 四、面板上看得见 ════════════════════════════════════════ */
console.log('\n[四] 派遣面板必须显示体力代价');

test('D75: 面板数据必须带每个档位的体力代价', function () {
  const s = scene(['高体力'], 100);
  const d = s.callbacks.dispatchData;
  assert.ok(d, '派遣面板必须被渲染');
  const keys = Object.keys(d.tiers || {});
  assert.ok(keys.length, '必须有档位');
  keys.forEach(function (k) {
    const t = d.tiers[k];
    assert.equal(typeof t.stamina, 'number',
      k + ' 档位必须带 stamina（实付体力）');
    assert.equal(typeof t.staminaBase, 'number',
      k + ' 档位必须带 staminaBase（基准体力）');
  });
});

test('D75: 面板数据必须带当前体力', function () {
  const s = scene(['可靠'], 63);
  const d = s.callbacks.dispatchData;
  assert.equal(d.stamina, 63, '面板必须把当前体力传给界面');
  assert.equal(typeof d.staminaMax, 'number', '面板必须带体力上限');
});

test('D75: 面板数据必须能按委托人查各自的体力代价', function () {
  const s = createSession();
  const live = s.state();
  live.worldId = 'wasteland_nuclear';
  live.gold = 100000;
  live.playerSkill = {identify: {}, negotiate: 0, health: 100};
  live.baseState.fixedSlots = {power: {installed: true, level: 1, fuel: 999}};
  live.activeView = 'base';
  live.todayNPCs = [
    {id: 'npc_a', name: '普通商旅', label: '拾荒者', intel: false, dispatched: false,
     activated: false, budget: 1000, wants: [{category: 'water', qty: 1}],
     worldId: 'wasteland_nuclear', offers: [], tags: []},
    {id: 'npc_b', name: '壮汉商旅', label: '拾荒者', intel: false, dispatched: false,
     activated: false, budget: 1000, wants: [{category: 'water', qty: 1}],
     worldId: 'wasteland_nuclear', offers: [], tags: ['高体力']}
  ];
  live.dispatches = [];
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-base').onclick();
  const d = sess.callbacks.dispatchData;
  const t = d.tiers['suburb'];
  assert.ok(t.staminaByNpc, '档位必须带 staminaByNpc 表');
  assert.equal(t.staminaByNpc['npc_a'], 17, '普通商旅的近郊体力应为 17');
  assert.equal(t.staminaByNpc['npc_b'], 12, '高体力商旅的近郊体力应为 12');
});

test('D75: 面板渲染出来的文字里必须有「体力」', function () {
  const s = scene(['可靠'], 100);
  const d = s.callbacks.dispatchData;
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  const all = out.join(' | ');
  assert.ok(all.indexOf('体力') >= 0,
    '派遣面板上必须出现「体力」两个字 —— 实测：' + all);
  assert.ok(all.indexOf('当前体力') >= 0,
    '面板必须显示当前体力 —— 实测：' + all);
});

test('D75: 档位那一行必须写出这个档位的体力数', function () {
  const s = scene(['可靠'], 100);
  const d = s.callbacks.dispatchData;
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  const all = out.join(' | ');
  assert.ok(/体力\s*17/.test(all),
    '近郊档位旁边必须写出体力 17 —— 实测：' + all);
});

test('D75: 界面写的体力数必须来自数据，不许写死', function () {
  /* 把面板数据里的体力数换成一个别的值，
   * 界面显示的数必须跟着变 —— 写死的话它不会变。 */
  const s = scene(['可靠'], 100);
  const d = JSON.parse(JSON.stringify(s.callbacks.dispatchData));
  d.tiers.suburb.stamina = 42;
  d.tiers.suburb.staminaBase = 99;
  delete d.tiers.suburb.staminaByNpc;
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  const all = out.join(' | ');
  assert.ok(/体力\s*42/.test(all),
    '界面必须显示面板数据给的体力数 42 —— 实测：' + all);
  assert.ok(!/体力\s*17/.test(all),
    '界面不许写死 17 —— 实测：' + all);
});

test('D75: 高体力的人在面板上必须看到省了多少', function () {
  const s = scene(['高体力'], 100);
  const d = s.callbacks.dispatchData;
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  const all = out.join(' | ');
  /* 缺陷 D76 之后，界面上会同时出现「空手率」的「基准」和「体力」的「基准」。
   * 所以这里必须盯住**体力那个**的基准数（近郊 17），
   * 光看有没有「基准」两个字会被空手率那句蒙混过关。 */
  assert.ok(/体力\s*\d+（基准\s*17/.test(all),
    '面板必须写出体力的基准值 17，玩家才知道自己省了多少 —— 实测：' + all);
  assert.ok(/省\s*5/.test(all),
    '面板必须写出省了 5 点 —— 实测：' + all);
});

test('D75: 体力不够的档位，按钮必须禁掉', function () {
  /* 体力 10，近郊要 17 —— 界面必须提前说清楚，
   * 而不是等玩家点了才被弹回来。 */
  const s = scene(['可靠'], 10);
  const d = s.callbacks.dispatchData;
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  /* 找那个写着「近郊」的按钮 */
  let btn = null;
  (function walk(node) {
    if (!node || btn) return;
    if (node.tag === 'button' && node.textContent === '近郊') { btn = node; return; }
    (node.children || []).forEach(walk);
  })(host);
  assert.ok(btn, '必须渲染出近郊按钮');
  assert.equal(btn.disabled, true, '体力不够时近郊按钮必须禁掉');
});

test('D75: 体力够的时候，按钮必须可点', function () {
  const s = scene(['可靠'], 100);
  const d = s.callbacks.dispatchData;
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  let btn = null;
  (function walk(node) {
    if (!node || btn) return;
    if (node.tag === 'button' && node.textContent === '近郊') { btn = node; return; }
    (node.children || []).forEach(walk);
  })(host);
  assert.ok(btn, '必须渲染出近郊按钮');
  assert.equal(btn.disabled, false, '体力够时按钮必须可点');
});

/* ══ 五、staminaCost 不再是只写不读 ════════════════════════ */
console.log('\n[五] staminaCost 不许再是只写不读的字段');

test('D75: trip.staminaCost 必须有地方读它', function () {
  const all = shopSrc + uiSrc;
  const writes = (all.match(/\.staminaCost\s*=/g) || []).length;
  const reads = (all.match(/\.staminaCost/g) || []).length - writes;
  assert.ok(writes > 0, 'staminaCost 必须被写进存档');
  assert.ok(reads > 0,
    'staminaCost 写了 ' + writes + ' 处却一处都没被读过 —— 这正是缺陷本体');
});

test('D75: 界面必须显示在途队伍已经耗掉的体力', function () {
  const s = scene(['可靠'], 100);
  s.callbacks.dispatch.onSend('suburb', 'npc_0');
  const d = s.callbacks.dispatchData;
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  const all = out.join(' | ');
  assert.ok(/已耗体力/.test(all),
    '在途队伍必须显示「已耗体力」—— 实测：' + all);
});

test('D75: 派遣事件必须说出消耗了多少体力', function () {
  const r = attempt(['可靠'], 100, 'suburb');
  assert.ok(r.ok, '必须派得出去');
  assert.ok(r.event && /体力/.test(r.event),
    '派遣事件必须写出体力消耗 —— 实测：' + r.event);
});

test('D75: 派遣事件必须写出高体力省了多少', function () {
  const r = attempt(['高体力'], 100, 'suburb');
  assert.ok(r.ok, '必须派得出去');
  assert.ok(r.event && /省/.test(r.event),
    '高体力的派遣事件必须说明省了多少 —— 实测：' + r.event);
});

test('D75: 存档里必须记下基准值与系数', function () {
  const r = attempt(['高体力'], 100, 'suburb');
  assert.ok(r.ok, '必须派得出去');
  assert.equal(r.trip.staminaBase, 17, '必须记下基准体力 17');
  assert.equal(r.trip.staminaFactor, 0.7, '必须记下折扣系数 0.7');
});

/* ══ 六、旧存档不许炸 ═══════════════════════════════════════ */
console.log('\n[六] 旧存档必须照常渲染');

test('D75: 没有 staminaCost 的旧存档，界面不许崩', function () {
  const s = createSession();
  const live = s.state();
  live.worldId = 'wasteland_nuclear';
  live.gold = 1000;
  live.playerSkill = {identify: {}, negotiate: 0, health: 100};
  live.baseState.fixedSlots = {power: {installed: true, level: 1, fuel: 999}};
  live.activeView = 'base';
  live.todayNPCs = [];
  live.dispatches = [{id: 'old_1', npcId: 'npc_x', npcName: '老队伍', destination: 'suburb',
                      daysRemaining: 1, totalDays: 1, status: 'out'}];
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-base').onclick();
  const d = sess.callbacks.dispatchData;
  assert.ok(d, '旧存档也必须能渲染出派遣面板');
  const host = makeNode('div');
  sess.window.WastelandUI.renderDispatchPanel(host, d, sess.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  assert.ok(out.join(' | ').indexOf('老队伍') >= 0, '旧队伍必须显示');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
console.log('RESULT: ' + (failed ? 'FAIL' : 'PASS'));
process.exit(failed ? 1 : 0);
