/* 契约测试 D77：派遣商旅的标签后果必须看得见。
 *
 * 这条缺陷的形状：
 *   委托人的标签**真的**在跑四件事：
 *     · 高体力 → 体力 ×0.7
 *     · 武装/可靠/不可靠 → 空手率 ∓
 *     · 可靠/不可靠/擅长搜索 → 带回的货品质 ±1
 *     · 擅长XX搜索/搜索:XX → 战利品偏向某个品类（权重 ×2）
 *
 *   但派遣面板上，商旅的芯片**只有名字**。
 *   标签一个字都没有，四条后果一条都没有。
 *   玩家根本不知道「可靠」和「不可靠」的人派出去结果会不同。
 *
 *   更糟的一层：品类偏置在**某些档位会静默失效**。
 *   core 的 _biasPool 在池子里一件该品类的货都没有时直接原样返回 ——
 *   偏置等于没做。而这个事实没有任何地方说：
 *     · 「搜索:医疗」的人派去近郊（那边一件药都没有）= 白搭
 *     · 「搜索:电子」的人派去宗门遗迹 = 白搭
 *
 *   玩家派出去才发现「他跟个普通人带回的没区别」。
 *
 * 本套件守六件事：
 *   ① 派遣后果有**单一真值源**（NPC.dispatchTagSummary）
 *   ② 真值源把四维后果合起来，还带上**逐标签**明细
 *   ③ 面板数据必须把标签与后果下发给界面
 *   ④ 界面上必须**看得见**标签与逐条后果
 *   ⑤ 界面上必须能说「这个专长在这个档位用不上」
 *   ⑥ 档位战利品表的口径必须能被 core 之外的模块问到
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
    addEventListener(t, cb) { (this.__handlers[t] || (this.__handlers[t] = [])).push(cb); },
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
function scene(tags) {
  const s = createSession();
  const live = s.state();
  live.worldId = 'wasteland_nuclear';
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
function panelText(sess) {
  const d = sess.callbacks.dispatchData;
  const host = makeNode('div');
  sess.window.WastelandUI.renderDispatchPanel(host, d, sess.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  return out.join(' | ');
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

/* ══ 一、派遣后果有单一真值源 ══════════════════════════════ */
console.log('\n[一] 派遣后果有单一真值源');

test('D77: 必须存在 dispatchTagSummary 这个合并入口', function () {
  assert.ok(/function dispatchTagSummary\s*\(/.test(npcSrc),
    'npc 模块必须导出 dispatchTagSummary —— 四维后果要合成一处');
  assert.ok(/dispatchTagSummary\s*:\s*dispatchTagSummary/.test(npcSrc),
    'dispatchTagSummary 必须被导出（否则界面拿不到）');
});

test('D77: 真值源必须同时给出四维后果', function () {
  const i = npcSrc.indexOf('function dispatchTagSummary');
  const body = npcSrc.slice(i, i + 3000);
  assert.ok(/staminaFactor/.test(body), '必须给出体力系数');
  assert.ok(/emptyDelta/.test(body), '必须给出空手率偏移');
  assert.ok(/qualityShift/.test(body), '必须给出品质偏移');
  assert.ok(/lootCategories/.test(body), '必须给出擅长品类');
});

test('D77: 真值源必须走已���的四个既有函数（不许另算一套）', function () {
  const i = npcSrc.indexOf('function dispatchTagSummary');
  const body = npcSrc.slice(i, i + 1200);
  assert.ok(/dispatchStaminaFactor\s*\(\s*npc\s*\)/.test(body),
    '体力系数必须调 dispatchStaminaFactor');
  assert.ok(/dispatchEmptyFactor\s*\(\s*npc\s*\)/.test(body),
    '空手率偏移必须调 dispatchEmptyFactor');
  assert.ok(/dispatchQualityFactor\s*\(\s*npc\s*\)/.test(body),
    '品质偏移必须调 dispatchQualityFactor');
  assert.ok(/dispatchLootBias\s*\(\s*npc\s*\)/.test(body),
    '擅长品类必须调 dispatchLootBias');
});

test('D77: 真值源必须带逐标签明细（不只给合计）', function () {
  const i = npcSrc.indexOf('function dispatchTagSummary');
  const body = npcSrc.slice(i, i + 3000);
  assert.ok(/effects/.test(body), '必须给出 effects 明细');
  assert.ok(/kind\s*:\s*'stamina'/.test(body), '明细里要有体力项');
  assert.ok(/kind\s*:\s*'empty'/.test(body), '明细里要有空手率项');
  assert.ok(/kind\s*:\s*'quality'/.test(body), '明细里要有品质项');
  assert.ok(/kind\s*:\s*'loot'/.test(body), '明细里要有品类项');
});

test('D77: 真值源不许抽随机数（PRNG 契约）', function () {
  const i = npcSrc.indexOf('function dispatchTagSummary');
  const body = npcSrc.slice(i, i + 3000);
  assert.ok(!/Math\.random\s*\(/.test(body),
    'dispatchTagSummary 是纯查表 —— 抽随机数会把种子流往后推');
});

test('D77: shop 必须用这个真值源，不许自己算', function () {
  const i = shopSrc.indexOf('function _dispatchTagSummary');
  assert.ok(i > 0, 'shop 必须有 _dispatchTagSummary 包装');
  const body = shopSrc.slice(i, i + 2500);
  assert.ok(/NPC\.dispatchTagSummary\s*\(|NPC && NPC\.dispatchTagSummary/.test(body),
    'shop 的包装必须调 NPC.dispatchTagSummary');
});

/* ══ 二、面板数据必须下发 ══════════════════════════════════ */
console.log('\n[二] 面板数据必须下发');

test('D77: 面板数据必须带每个委托人的标签与后果', function () {
  const s = scene(['可靠', '搜索:医疗']);
  const d = s.callbacks.dispatchData;
  const v = (d.visitors || []).filter(x => x.id === 'npc_0')[0];
  assert.ok(v, '面板数据里必须有这个委托人');
  assert.ok(Array.isArray(v.tags), '必须下发 tags');
  assert.ok(v.tags.indexOf('可靠') >= 0, '必须下发「可靠」这个标签');
  assert.ok(v.tags.indexOf('搜索:医疗') >= 0, '必须下发「搜索:医疗」这个标签');
  assert.ok(v.dispatchTraits, '必须下发 dispatchTraits');
});

test('D77: 下发的后果必须与真值源一致', function () {
  const s = scene(['高体力', '可靠', '搜索:医疗']);
  const d = s.callbacks.dispatchData;
  const v = (d.visitors || []).filter(x => x.id === 'npc_0')[0];
  const t = v.dispatchTraits;
  assert.equal(t.staminaFactor, 0.7, '高体力的体力系数必须是 0.7');
  assert.equal(t.emptyDelta, -0.04, '可靠的空手率偏移必须是 -0.04');
  assert.equal(t.qualityShift, 1, '可靠的品质偏移必须是 +1');
  assert.ok(t.lootCategories.indexOf('medicine') >= 0,
    '搜索:医疗 的擅长品类必须是 medicine —— 实测：' + JSON.stringify(t.lootCategories));
});

test('D77: 下发的逐条明细必须带标签名与文案', function () {
  const s = scene(['武装', '高体力']);
  const d = s.callbacks.dispatchData;
  const v = (d.visitors || []).filter(x => x.id === 'npc_0')[0];
  const eff = v.dispatchTraits.effects || [];
  assert.ok(eff.length >= 2, '武装 + 高体力 必须有两条明细 —— 实测：' + JSON.stringify(eff));
  const byTag = {};
  eff.forEach(e => { byTag[e.tag] = e; });
  assert.ok(byTag['武装'], '明细里必须有「武装」');
  assert.ok(/空手率/.test(byTag['武装'].text), '武装的文案必须说空手率 —— 实测：' + byTag['武装'].text);
  assert.ok(byTag['高体力'], '明细里必须有「高体力」');
  assert.ok(/体力/.test(byTag['高体力'].text), '高体力的文案必须说体力 —— 实测：' + byTag['高体力'].text);
});

test('D77: 品类名必须翻成人话，不许露出英文键', function () {
  const s = scene(['搜索:医疗']);
  const d = s.callbacks.dispatchData;
  const v = (d.visitors || []).filter(x => x.id === 'npc_0')[0];
  const eff = v.dispatchTraits.effects || [];
  const loot = eff.filter(e => e.kind === 'loot')[0];
  assert.ok(loot, '必须有品类项');
  assert.ok(/药品/.test(loot.text),
    'medicine 必须显示成「药品」 —— 实测：' + loot.text);
  assert.ok(!/medicine/.test(loot.text),
    '不许把英文键露给玩家 —— 实测：' + loot.text);
});

test('D77: 阵营标签不许混进个性标签（否则淹掉有后果的标签）', function () {
  const s = scene(['可靠', '执法派', '鉴定专家:material']);
  const d = s.callbacks.dispatchData;
  const v = (d.visitors || []).filter(x => x.id === 'npc_0')[0];
  assert.ok(v.tags.indexOf('可靠') >= 0, '「可靠」必须留下');
  assert.ok(v.tags.indexOf('执法派') === -1, '阵营标签「执法派」必须排掉');
  assert.ok(v.tags.indexOf('鉴定专家:material') === -1, '内部标签必须排掉');
});

/* ══ 三、界面必须看得见 ════════════════════════════════════ */
console.log('\n[三] 界面必须看得见');

test('D77: 面板上必须出现商旅的标签字样', function () {
  const s = scene(['可靠', '搜索:医疗']);
  const all = panelText(s);
  assert.ok(all.indexOf('可靠') >= 0, '面板上必须看得见「可靠」—— 实测：' + all.slice(0, 400));
  assert.ok(all.indexOf('搜索:医疗') >= 0, '面板上必须看得见「搜索:医疗」');
  /* 名字必须**作为标签**出现（.wl-trait-tag 元素），
   * 光看文字里有没有「可靠」不够 ——
   * 后果文案里也会出现标签名（���可靠 → 空手率 -4 个百分点」）。
   * 标签本体是一个独立的徽章元素。 */
  const chips = [];
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, s.callbacks.dispatchData, s.callbacks.dispatch);
  (function walk(node) {
    if (!node) return;
    if (node.className && String(node.className).indexOf('wl-trait-tag') >= 0) {
      chips.push(node.textContent || '');
    }
    (node.children || []).forEach(walk);
  })(host);
  assert.ok(chips.length >= 2, '必须渲染出标签徽章 —— 实测：' + JSON.stringify(chips));
  assert.ok(chips.indexOf('可靠') >= 0, '标签徽章里必须有「可靠」—— 实测：' + JSON.stringify(chips));
  assert.ok(chips.indexOf('搜索:医疗') >= 0, '标签徽章里必须有「搜索:医疗」—— 实测：' + JSON.stringify(chips));
});

test('D77: 面板上必须写出逐条后果', function () {
  const s = scene(['武装', '高体力']);
  const all = panelText(s);
  assert.ok(/他出门带着这些/.test(all),
    '必须有一句总起（说明这些是这个人出门带的）—— 实测：' + all.slice(0, 400));
  assert.ok(/空手率/.test(all), '必须写出空手率后果 —— 实测：' + all.slice(0, 400));
  assert.ok(/-8/.test(all), '武装的 -8 个百分点必须写出来 —— 实测：' + all.slice(0, 400));
  assert.ok(/体力\s*×0\.70/.test(all), '高体力的 ×0.70 必须写出来 —— 实测：' + all.slice(0, 400));
});

test('D77: 面板上必须写出品质后果', function () {
  const s = scene(['可靠']);
  const all = panelText(s);
  assert.ok(/品质\s*\+1/.test(all), '可靠的品质 +1 必须写出来 —— 实测：' + all.slice(0, 400));
});

test('D77: 没有派遣后果的标签必须明说「不影响」', function () {
  const s = scene(['记仇']);
  const all = panelText(s);
  assert.ok(/不影响派遣/.test(all),
    '只有个性标签（无派遣后果）时必须说明它不影响 —— 实测：' + all.slice(0, 400));
});

test('D77: 换人之后后果面板必须跟着换', function () {
  const s = createSession();
  const live = s.state();
  live.worldId = 'wasteland_nuclear';
  live.gold = 100000;
  live.playerSkill = live.playerSkill || {identify: {}, negotiate: 0};
  live.playerSkill.health = 100;
  live.baseState = live.baseState || {};
  live.baseState.fixedSlots = live.baseState.fixedSlots || {};
  live.baseState.fixedSlots.power = {installed: true, level: 1, fuel: 999};
  live.activeView = 'base';
  live.todayNPCs = [
    {id: 'npc_a', name: '可靠佬', label: '拾荒者', intel: false, dispatched: false, activated: false,
     budget: 1000, wants: [], worldId: 'wasteland_nuclear', offers: [], tags: ['可靠']},
    {id: 'npc_b', name: '药罐子', label: '拾荒者', intel: false, dispatched: false, activated: false,
     budget: 1000, wants: [], worldId: 'wasteland_nuclear', offers: [], tags: ['搜索:医疗']}
  ];
  live.dispatches = [];
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-base').onclick();
  const d = sess.callbacks.dispatchData;
  const host = makeNode('div');
  sess.window.WastelandUI.renderDispatchPanel(host, d, sess.callbacks.dispatch);
  const out1 = [];
  collectText(host, out1);
  const before = out1.join(' | ');
  assert.ok(/可靠/.test(before), '初始应显示第一个人的标签');
  /* 点第二颗芯片。
   * 注意：el() 把 data-* 放进 dataset，不是 setAttribute ——
   * 所以这里按 dataset.npc 找，不能用 getAttribute('data-npc')。 */
  let chipB = null;
  (function walk(node) {
    if (!node || chipB) return;
    if (node.tag === 'button' && node.dataset && node.dataset.npc === 'npc_b') { chipB = node; return; }
    (node.children || []).forEach(walk);
  })(host);
  assert.ok(chipB, '必须渲染出第二颗芯片');
  const handlers = chipB.__handlers && chipB.__handlers.click;
  assert.ok(handlers && handlers.length, '芯片必须挂上 click 处理');
  handlers.forEach(fn => fn());  const out2 = [];
  collectText(host, out2);
  const after = out2.join(' | ');
  assert.ok(/搜索:医疗/.test(after), '换人后必须显示第二个人的标签 —— 实测：' + after.slice(0, 400));
});

/* ══ 四、偏置失效必须说出来 ══════════════════════════════════ */
console.log('\n[四] 偏置在某些档位会静默失效 —— 界面必须说');

test('D77: core 必须能回答「这个档位出什么品类」', function () {
  const s = scene([]);
  const core = s.window.WastelandCore;
  assert.ok(typeof core.dispatchLootSpec === 'function',
    'core 必须导出 dispatchLootSpec —— 界面要靠它判断专长派不派得上');
  const spec = core.dispatchLootSpec('midrange');
  assert.ok(spec && spec.allCategories && spec.allCategories.length,
    'midrange 必须报出品类清单 —— 实测：' + JSON.stringify(spec));
  assert.ok(spec.allCategories.indexOf('medicine') >= 0,
    'midrange 的战利品表里有 medicine —— 实测：' + JSON.stringify(spec.allCategories));
  assert.ok(Array.isArray(spec.qualityRange) && spec.qualityRange.length === 2,
    '必须报出品质区间 —— 实测：' + JSON.stringify(spec.qualityRange));
});

test('D77: core 必须能回答「这个品类在这个档位派得上吗」', function () {
  const s = scene([]);
  const core = s.window.WastelandCore;
  assert.ok(typeof core.dispatchTierHasCategory === 'function',
    'core 必须导出 dispatchTierHasCategory');
  assert.equal(core.dispatchTierHasCategory('midrange', 'medicine'), true,
    'midrange 有药品，派得上');
  assert.equal(core.dispatchTierHasCategory('suburb', 'medicine'), false,
    '近郊一件药都没有，派不上');
});

test('D77: 面板数据必须带「按档位 × 按人」的偏置可用性', function () {
  const s = scene(['搜索:医疗']);
  const d = s.callbacks.dispatchData;
  const b = d.tiers.suburb.biasByNpc;
  assert.ok(b, '档位必须带 biasByNpc');
  assert.ok(b['npc_0'], '必须按委托人 id 给出');
  assert.ok(b['npc_0'].dead.indexOf('medicine') >= 0,
    '近郊对「搜索:医疗」必须标记为派不上 —— 实测：' + JSON.stringify(b['npc_0']));
  const b2 = d.tiers.midrange.biasByNpc;
  assert.ok(b2['npc_0'].useful.indexOf('medicine') >= 0,
    '中距离对「搜索:医疗」必须标记为派得上 —— 实测：' + JSON.stringify(b2['npc_0']));
});

test('D77: 面板上必须说出「这个专长在这里用不上」', function () {
  const s = scene(['搜索:医疗']);
  const all = panelText(s);
  assert.ok(/用不上/.test(all),
    '近郊那一行必须说「用不上」 —— 实测：' + all.slice(0, 900));
  assert.ok(/药品/.test(all), '必须点名是哪个专长 —— 实测：' + all.slice(0, 900));
});

test('D77: 派得上的档位不许说「用不上」', function () {
  const s = scene(['搜索:医疗']);
  const d = s.callbacks.dispatchData;
  assert.equal(d.tiers.midrange.biasByNpc['npc_0'].dead.length, 0,
    '中距离不该有派不上的专长');
  /* 按档位行逐行查：只有 biasByNpc 里有 dead 的档位才准出现「用不上」 */
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const metas = [];
  (function walk(node) {
    if (!node) return;
    if (node.className && String(node.className).indexOf('wl-dispatch__dest-meta') >= 0) {
      metas.push(node.textContent || '');
    }
    (node.children || []).forEach(walk);
  })(host);
  assert.ok(metas.length >= 2, '必须渲染出多个档位行 —— 实测：' + metas.length);
  let deadRows = 0;
  metas.forEach(m => { if (m.indexOf('用不上') >= 0) deadRows++; });
  /* 废土三档：suburb（无药）、midrange（有药）、deepzone（有药）
   * → 只有 suburb 那一行该说「用不上」。 */
  assert.equal(deadRows, 1,
    '只有真的派不上的档位才准写「用不上」—— 实测：' + JSON.stringify(metas));
});

test('D77: 偏置失效的判定必须与 _biasPool 同源', function () {
  /* dispatchTierHasCategory 必须查 _DISPATCH_LOOT 同一张表，
   * 而不是另抄一份品类清单。 */
  const i = coreSrc.indexOf('function dispatchTierHasCategory');
  assert.ok(i > 0, '必须存在 dispatchTierHasCategory');
  const body = coreSrc.slice(i, i + 900);
  assert.ok(/_DISPATCH_LOOT/.test(body),
    '必须查 _DISPATCH_LOOT —— 另抄一份清单就会跟 _biasPool 走散');
  assert.ok(/ITEM_CATALOG/.test(body), '必须按目录里的真实品类判定');
});

/* ══ 五、旧存档容错 ════════════════════════════════════════ */
console.log('\n[五] 旧存档与残缺数据必须容错');

test('D77: 老存档里没有 dispatchTraits 也不能崩', function () {
  const s = scene(['可靠']);
  const d = JSON.parse(JSON.stringify(s.callbacks.dispatchData));
  (d.visitors || []).forEach(v => { delete v.dispatchTraits; delete v.tags; });
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  assert.ok(out.join(' | ').length > 0, '旧数据也必须能渲染出来');
});

test('D77: 档位没有 biasByNpc 也不能崩', function () {
  const s = scene(['搜索:医疗']);
  const d = JSON.parse(JSON.stringify(s.callbacks.dispatchData));
  Object.keys(d.tiers).forEach(k => { delete d.tiers[k].biasByNpc; });
  const host = makeNode('div');
  s.window.WastelandUI.renderDispatchPanel(host, d, s.callbacks.dispatch);
  const out = [];
  collectText(host, out);
  assert.ok(out.join(' | ').length > 0, '缺 biasByNpc 也必须能渲染');
});

test('D77: 无标签的商旅不许显示空的后果面板', function () {
  const s = scene([]);
  const all = panelText(s);
  assert.ok(!/他出门带着这些/.test(all),
    '没有标签的人不该有一句「他出门带着这些」—— 实测：' + all.slice(0, 400));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
console.log(failed === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
process.exit(failed === 0 ? 0 : 1);
