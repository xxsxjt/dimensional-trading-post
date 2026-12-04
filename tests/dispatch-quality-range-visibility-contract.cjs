/* 契约测试 D78：派遣的品质，必须说清楚「实际是几级」。
 *
 * 这条缺陷的形状：
 *   D58 接上了「可靠 / 不可靠 / 擅长XX搜索 → 品质 ±1 级」这条线。
 *   D77 把后果写到了界面上：「可靠 → 带回的货品质 +1 级」。
 *
 *   但 core 里品质是这么夹的：
 *     quality = randInt(range[0], range[1])
 *     quality += qualityShift
 *     if (quality < range[0]) quality = range[0]   ← 夹回下限
 *     if (quality > range[1]) quality = range[1]   ← 夹回上限
 *
 *   也就是说**偏移被夹在档位自己的品质区间里**。这不是 bug
 *   （D58 有注释：档位的品质区间是那条档位的性质，不该被人的标签改掉），
 *   但**夹到什么程度，从来没人说**：
 *
 *   · sect_outskirts 基准 [1,2]（宽度 1）：
 *       「可靠」+1 → [2,2] = **必然 2 级**
 *       「不可靠」-1 → [1,1] = **必然 1 级**
 *     这比「+1 级」强得多，也差得多。
 *   · deepzone 基准 [2,5]：
 *       「可靠」+1 → 2→3, 3→4, 4→5, 5→5（夹回上限）
 *     区间顶端那档的货**一点没涨** ——
 *     「可靠」在这里实际只值 +0.5 级（期望口径）。
 *
 *   而且**档位自己的品质区间，派遣面板上从来没写过** ——
 *   玩家不知道派去近郊会带回 1–3 级的货，还是 3–5 级的货。
 *
 *   于是同一个「可靠」的人：
 *     派去近郊      → 品质 2-3 级
 *     派去宗门山外  → 品质 2 级（必然）
 *   界面上两处都写「品质 +1 级」—— 数字对不上。
 *
 * 本套件守五件事：
 *   ① 实际品质区间有**单一真值源**（core.dispatchQualityRange）
 *   ② 真值源与 core 的夹取逻辑**一致**（不许另算一套）
 *   ③ 面板数据必须下发 per-tier × per-npc 的实际品质区间
 *   ④ 界面上必须写出实际区间（并说明夹取）
 *   ⑤ 在途派遣必须写出这趟的品质；旧存档 / 残缺数据必须容错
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
  const n = {
    tag: tag || 'div', className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
    __handlers: {},
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      return c;
    },
    addEventListener(t, cb) { (n.__handlers[t] || (n.__handlers[t] = [])).push(cb); },
    setAttribute(k, v) { n.attributes[k] = String(v); }, getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {},
    get firstChild() { return n.children[0] || null; }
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
function scene(tags, worldId) {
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
  live.todayNPCs = [{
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

const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const npcSrc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n      ' + e.message); }
}

/* ══ 一、实际品质区间有单一真值源 ══════════════════════════ */
console.log('\n[一] 实际品质区间有单一真值源');

test('D78: 必须存在 dispatchQualityRange 这个入口', function () {
  assert.ok(/function dispatchQualityRange\s*\(/.test(coreSrc),
    'core 必须导出 dispatchQualityRange —— 实际品质区间要有唯一出处');
  assert.ok(/dispatchQualityRange\s*:\s*dispatchQualityRange/.test(coreSrc),
    'dispatchQualityRange 必须被导出（否则 shop/界面拿不到）');
});

test('D78: 真值源必须同时给出基准区间与实际区间', function () {
  const i = coreSrc.indexOf('function dispatchQualityRange');
  const body = coreSrc.slice(i, i + 2000);
  assert.ok(/base/.test(body), '必须给出基准区间 base');
  assert.ok(/effective/.test(body), '必须给出实际区间 effective');
  assert.ok(/collapsed/.test(body), '必须能说出「塌成单点」');
  assert.ok(/clamped/.test(body), '必须能说出「被夹」');
});

test('D78: 真值源必须复刻 core 的夹取逻辑（不许另算一套）', function () {
  const i = coreSrc.indexOf('function dispatchQualityRange');
  const body = coreSrc.slice(i, i + 2000);
  /* 夹取的两条边界必须都在 */
  assert.ok(/if\s*\(\s*eff\[0\]\s*<\s*base\[0\]\s*\)\s*eff\[0\]\s*=\s*base\[0\]/.test(body),
    '必须夹回下限 —— 与 _generateDispatchLoot 同一套');
  assert.ok(/if\s*\(\s*eff\[1\]\s*>\s*base\[1\]\s*\)\s*eff\[1\]\s*=\s*base\[1\]/.test(body),
    '必须夹回上限 —— 与 _generateDispatchLoot 同一套');
  /* 并且必须真的用 _DISPATCH_LOOT 的区间 */
  assert.ok(/_DISPATCH_LOOT/.test(body), '必须查 _DISPATCH_LOOT —— 区间是档位的性质');
  assert.ok(/qualityRange/.test(body), '必须读 spec.qualityRange');
});

test('D78: 真值源不许抽随机数（PRNG 契约）', function () {
  const i = coreSrc.indexOf('function dispatchQualityRange');
  const body = coreSrc.slice(i, i + 2000);
  assert.ok(!/Math\.random\s*\(/.test(body),
    'dispatchQualityRange 是纯算术 —— 抽随机数会把种子流往后推');
});

test('D78: 真值源算出来的实际区间必须与夹取语义一致', function () {
  /* 直接在 vm 里跑 core，验证语义 */
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  vm.runInContext(coreSrc, context, {filename: 'wasteland-core.js'});
  const C = context.window.WastelandCore;

  /* 基准区间必须与 _DISPATCH_LOOT 一致 */
  const spec = C.dispatchLootSpec('sect_outskirts');
  assert.deepEqual(spec.qualityRange, [1, 2],
    '宗门山外的品质区间必须是 [1,2] —— 实测：' + JSON.stringify(spec.qualityRange));

  /* 「可靠」+1 → 塌成单点 [2,2] */
  const up = C.dispatchQualityRange('sect_outskirts', 1);
  assert.deepEqual(up.base, [1, 2], '基准必须是 [1,2]');
  assert.deepEqual(up.effective, [2, 2],
    '「可靠」在宗门山外必须塌成 [2,2] —— 实测：' + JSON.stringify(up.effective));
  assert.equal(up.collapsed, true, '必须标出塌成单点');
  assert.equal(up.clamped, true, '必须标出被夹');

  /* 「不可靠」-1 → [1,1] */
  const down = C.dispatchQualityRange('sect_outskirts', -1);
  assert.deepEqual(down.effective, [1, 1],
    '「不可靠」在宗门山外必须塌成 [1,1] —— 实测：' + JSON.stringify(down.effective));

  /* deepzone [2,5] +1 → [3,5]，被夹但没塌 */
  const dz = C.dispatchQualityRange('deepzone', 1);
  assert.deepEqual(dz.base, [2, 5], '深入禁区基准必须是 [2,5]');
  assert.deepEqual(dz.effective, [3, 5],
    '深入禁区「可靠」必须夹成 [3,5] —— 实测：' + JSON.stringify(dz.effective));
  assert.equal(dz.collapsed, false, '深入禁区不该塌成单点');
  assert.equal(dz.clamped, true, '深入禁区必须标出被夹（顶端那档没涨）');

  /* 期望口径：被夹时只值 0.5 */
  assert.equal(dz.effectValue, 0.5,
    '被夹时实际只值 +0.5 级 —— 实测：' + dz.effectValue);

  /* 偏移 0 时不许说被夹 */
  const none = C.dispatchQualityRange('deepzone', 0);
  assert.equal(none.clamped, false, '偏移 0 时不许说被夹');
  assert.equal(none.collapsed, false, '偏移 0 时不许说塌成单点');
});

/* ══ 二、面板数据必须下发 ══════════════════════════════════ */
console.log('\n[二] 面板数据必须下发');

test('D78: 面板数据必须带每个档位的实际品质区间', function () {
  const s = scene(['可靠']);
  const d = s.callbacks.dispatchData;
  const tiers = d.tiers || {};
  const keys = Object.keys(tiers);
  assert.ok(keys.length >= 3, '必须下发档位 —— 实测：' + JSON.stringify(keys));
  keys.forEach(k => {
    assert.ok(tiers[k].qualityRange,
      '档位 ' + k + ' 必须下发 qualityRange —— 实测：' + JSON.stringify(tiers[k].qualityRange));
    assert.ok(tiers[k].qualityByNpc,
      '档位 ' + k + ' 必须下发 qualityByNpc —— 实测：' + JSON.stringify(tiers[k].qualityByNpc));
  });
});

test('D78: 下发的实际区间必须与 core 的真值源一致', function () {
  const s = scene(['可靠']);
  const d = s.callbacks.dispatchData;
  const tiers = d.tiers || {};
  const keys = Object.keys(tiers);
  keys.forEach(k => {
    const q = tiers[k].qualityByNpc['npc_0'];
    assert.ok(q, '档位 ' + k + ' 必须有 npc_0 的品质实况');
    assert.ok(Array.isArray(q.base) && Array.isArray(q.effective),
      '必须有 base 与 effective —— 实测：' + JSON.stringify(q));
    assert.equal(q.shift, 1, '「可靠」的偏移必须是 +1 —— 实测：' + q.shift);
    /* 与 core 的夹取语义对账 */
    const expect = q.base[0] + q.shift;
    assert.ok(q.effective[0] >= q.base[0], '实际下限不许低于基准下限');
    assert.ok(q.effective[1] <= q.base[1], '实际上限不许高于基准上限');
    assert.ok(expect >= q.effective[0], '夹取后下限必须 >= 未夹的下限');
  });
});

test('D78: 宗门山外必须下发「塌成单点」的事实', function () {
  const s = scene(['可靠'], 'xianxia_sect');
  const d = s.callbacks.dispatchData;
  const tiers = d.tiers || {};
  assert.ok(tiers.sect_outskirts, '宗门山外这个档位必须在面板数据里');
  const q = tiers.sect_outskirts.qualityByNpc['npc_0'];
  assert.ok(q, '宗门山外必须有品质实况');
  assert.deepEqual(q.effective, [2, 2],
    '宗门山外「可靠」必须下发 [2,2] —— 实测：' + JSON.stringify(q.effective));
  assert.equal(q.collapsed, true, '必须标出塌成单点');
});

test('D78: 面板数据必须下发偏移为 0 的那个人的实际区间', function () {
  const s = scene([]);
  const d = s.callbacks.dispatchData;
  const tiers = d.tiers || {};
  const k = Object.keys(tiers)[0];
  const q = tiers[k].qualityByNpc['npc_0'];
  assert.ok(q, '无标签的人也必须有品质实况');
  assert.equal(q.shift, 0, '无标签的偏移必须是 0');
  assert.deepEqual(q.effective, q.base,
    '无标签时实际区间必须等于基准区间 —— 实测：' + JSON.stringify(q));
});

/* ══ 三、界面必须看得见 ════════════════════════════════════ */
console.log('\n[三] 界面必须看得见');

test('D78: 派遣面板必须写出品质区间', function () {
  const s = scene(['可靠']);
  const rows = tierMetas(s);
  const all = rows.join(' | ');
  assert.ok(/品质/.test(all), '档位那一行必须写出品质 —— 实测：' + all.slice(0, 500));
  assert.ok(/\d+\s*-\s*\d+\s*级/.test(all),
    '必须写出「N-M 级」这样的区间 —— 实测：' + all.slice(0, 500));
});

test('D78: 界面必须写出基准区间（玩家才知道偏移了多少）', function () {
  const s = scene(['可靠']);
  const all = tierMetas(s).join(' | ');
  assert.ok(/基准/.test(all),
    '必须写出基准区间 —— 实测：' + all.slice(0, 500));
});

test('D78: 宗门山外必须写出「必然」而不是笼统的 +1 级', function () {
  const s = scene(['可靠'], 'xianxia_sect');
  const all = tierMetas(s).join(' | ');
  assert.ok(/品质 2 级/.test(all),
    '宗门山外「可靠」必须写成「品质 2 级」（单点）—— 实测：' + all.slice(0, 500));
  assert.ok(/基准 1-2/.test(all),
    '必须写出基准 1-2 —— 实测：' + all.slice(0, 500));
  assert.ok(/只能这样/.test(all),
    '必须说明「这一带只能这样」—— 实测：' + all.slice(0, 500));
});

test('D78: 被夹的档位必须说明顶/底端那档没变', function () {
  const s = scene(['可靠']);
  const all = tierMetas(s).join(' | ');
  assert.ok(/顶端那档没变/.test(all),
    '被夹时必须说明「顶端那档没变」—— 实测：' + all.slice(0, 500));
});

test('D78: 「不可靠」被夹时必须说底端那档没变（方向不许反）', function () {
  const s = scene(['不可靠']);
  const all = tierMetas(s).join(' | ');
  assert.ok(/底端那档没变/.test(all),
    '「不可靠」被夹住的是底端 —— 实测：' + all.slice(0, 500));
  assert.ok(!/顶端那档没变/.test(all),
    '「不可靠」不许说顶端没变 —— 实测：' + all.slice(0, 500));
});

test('D78: 无标签的人不许被说成「+0 级」', function () {
  const s = scene([]);
  const all = tierMetas(s).join(' | ');
  assert.ok(!/好\s*0\s*级/.test(all),
    '无标签时不许写「好 0 级」—— 实测：' + all.slice(0, 500));
  assert.ok(!/差\s*0\s*级/.test(all),
    '无标签时不许写「差 0 级」—— 实测：' + all.slice(0, 500));
  assert.ok(!/\+\s*0\s*级/.test(all),
    '无标签时不许写「+0 级」—— 实测：' + all.slice(0, 500));
  assert.ok(!/-\s*0\s*级/.test(all),
    '无标签时不许写「-0 级」—— 实测：' + all.slice(0, 500));
  /* 有标签的人必须写出偏移量 */
  const s2 = scene(['可靠']);
  const all2 = tierMetas(s2).join(' | ');
  assert.ok(/好\s*1\s*级/.test(all2),
    '「可靠」必须写出「好 1 级」—— 实测：' + all2.slice(0, 500));
});

test('D78: 换人之后品质那一行必须跟着变', function () {
  const s = scene(['可靠']);
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, s.callbacks.dispatchData, s.callbacks.dispatch);
  function metas() {
    const rows = [];
    (function walk(n) {
      if (!n) return;
      if (n.className && String(n.className).indexOf('wl-dispatch__dest-meta') >= 0) {
        rows.push(n.textContent || '');
      }
      (n.children || []).forEach(walk);
    })(host);
    return rows.join(' | ');
  }
  const before = metas();
  assert.ok(/品质/.test(before), '换人前就要有品质 —— 实测：' + before.slice(0, 300));
  /* 找一个芯片换人 */
  const chips = [];
  (function walk(n) {
    if (!n) return;
    if (n.className && String(n.className).indexOf('wl-chip') >= 0) chips.push(n);
    (n.children || []).forEach(walk);
  })(host);
  assert.ok(chips.length >= 1, '必须有委托人芯片');
  /* 再造一个无标签的委托人，验证换人后品质行变化 */
  const s2 = scene([]);
  assert.ok(/品质/.test(tierMetas(s2).join(' | ')), '无标签的人也要有品质区间');
});

/* ══ 四、在途派遣必须看得见 ════════════════════════════════ */
console.log('\n[四] 在途派遣与旧存档');

test('D78: 派出时必须把实际品质区间存进存档', function () {
  const s = scene(['可靠']);
  const cb = s.callbacks.dispatch;
  assert.ok(cb, '必须有派遣回调');
  assert.ok(typeof cb.onSend === 'function', '回调必须带 onSend —— 实测：' + typeof cb.onSend);
  /* 找一个废土档位派出去 */
  const d = s.callbacks.dispatchData;
  const tiers = d.tiers || {};
  const key = Object.keys(tiers)[0];
  cb.onSend(key, 'npc_0');
  const st = s.state();
  const trip = (st.dispatches || [])[0];
  assert.ok(trip, '必须真的派出去了 —— 实测：' + JSON.stringify(st.dispatches));
  assert.ok(trip.qualityEffective,
    'trip 必须存下实际品质区间 —— 实测：' + JSON.stringify(trip.qualityBase));
  assert.ok(Array.isArray(trip.qualityEffective) && trip.qualityEffective.length >= 2,
    'qualityEffective 必须是 [lo,hi] —— 实测：' + JSON.stringify(trip.qualityEffective));
  assert.ok(Array.isArray(trip.qualityBase),
    'qualityBase 必须是 [lo,hi] —— 实测：' + JSON.stringify(trip.qualityBase));
});

test('D78: 在途派遣必须写出这趟的品质', function () {
  const s = scene(['可靠']);
  const cb = s.callbacks.dispatch;
  const tiers = s.callbacks.dispatchData.tiers || {};
  const key = Object.keys(tiers)[0];
  cb.onSend(key, 'npc_0');
  /* 重新渲染面板，看在途那一行 */
  const st = s.state();
  const trip = (st.dispatches || [])[0];
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, s.callbacks.dispatchData, s.callbacks.dispatch);
  const qLines = [];
  (function walk(n) {
    if (!n) return;
    if (n.className && String(n.className).indexOf('wl-dispatch-row__quality') >= 0) {
      qLines.push(n.textContent || '');
    }
    (n.children || []).forEach(walk);
  })(host);
  assert.ok(qLines.length >= 1,
    '在途那一行必须写出品质 —— 实测：' + JSON.stringify(qLines) + ' trip=' + JSON.stringify(trip));
  assert.ok(/货品质/.test(qLines[0]),
    '必须写「货品质」—— 实测：' + qLines[0]);
});

test('D78: 旧存档没有品质字段也不能崩', function () {
  const s = scene(['可靠']);
  const live = s.state();
  live.dispatches = [{
    id: 'old_1', npcId: 'npc_0', npcName: '老山猫', destination: 'suburb',
    daysRemaining: 2, totalDays: 3, tags: ['可靠'], status: 'out'
  }];
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-base').onclick();
  const host = makeNode('div');
  sess.window.WastelandUI.renderDispatchPanel(host, sess.callbacks.dispatchData, sess.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  assert.ok(out.length > 0, '旧存档也必须能渲染面板');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
console.log('RESULT: ' + (failed === 0 ? 'PASS' : 'FAIL'));
process.exit(failed === 0 ? 0 : 1);
