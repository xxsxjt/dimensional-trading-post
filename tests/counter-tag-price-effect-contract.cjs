/* 契约测试 D74：柜台标签的价格后果必须看得见
 *
 * 这条缺陷的形状：
 *   标签**确实**影响出价（tagBonus.multiplier 真的进了出价公式），
 *   但玩家在柜台上**看不到**它改了多少 ——
 *   界面只摆标签的**名字**，不摆它的**价格后果**。
 *
 *   跟 D62（声誉系数）是同一族：
 *   D62 修了声誉那一半（cs.repFactor 读出来显示了），
 *   标签这一半当时被落下了 ——
 *   cs.tagMultiplier 写了三处、**一处都没被读过**。
 *
 * 本套件守四件事：
 *   ① 每个标签的贡献必须能被拆出来（breakdown）
 *   ② breakdown 必须真的进到柜台状态里
 *   ③ 界面必须把它显示出来（数字来自 breakdown，不许写死）
 *   ④ 界面显示的乘数必须与 NPC 侧算出来的一致（不许各算各的）
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';
const DEFAULT_SEED = 0x5eed74;

function makeNode() {
  const L = {};
  const n = {
    tag: 'div', className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, cb) { (L[t] || (L[t] = [])).push(cb); },
    setAttribute(k, v) { n.attributes[k] = String(v); }, getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {}
  };
  Object.defineProperty(n, 'textContent', {
    get() { return n.children.map(c => c && c.textContent != null ? c.textContent : '').join(''); },
    set(v) { n.children = (v === '' ? [] : [{textContent: String(v), tag: '#text'}]); }
  });
  n.classList = {add() {}, remove() {}, contains() { return false; }, toggle() { return false; }};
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
    head: makeNode(), createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}),
    body: makeNode(),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode()); return nodes.get(id); }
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
  realUI.renderLootClaim = function () {};
  realUI.renderBaseView = function () {};
  /* 柜台面板要**真的渲染**（D74 要验「界面上看得见」）。
   * 但渲染路径会被 render() 调用，所以这里把它挪到
   * __realRenderCounter 上，测试直接调那个。 */
  var __realRenderCounter = realUI.renderCounter;
  realUI.renderCounter = function (n, d, cb) {
    callbacks.counter = cb;
    callbacks.counterData = d;
    __realRenderCounter(n, d, cb);
  };
  realUI.renderNpcQueue = function (n, data, cb) { callbacks.queue = {data: data, cb: cb}; };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    core: () => window.WastelandCore, npc: () => window.WastelandNPC, shop: () => window.WastelandShop,
    state: () => window.WastelandShop.getState()};
}

/* 造一个带着指定标签的测试商旅，并让它上台 */
function activateMerchant(tags, label) {
  const s = createSession();
  const live = s.state();
  live.todayNPCs = [{
    id: 'npc_test', name: '测试商旅', label: label || '测试',
    world: 'wasteland_nuclear', role: 'collector', faction: '中立', icon: '🏗',
    premium: 1.0, budget: 1000000, attitude: 1.0, tags: tags,
    wants: [{category: 'material', qty: 8}],
    excludeCategories: [], wantAged: false,
    activated: false, dispatched: false, offers: []
  }];
  live.counterState = {npcId: null, npc: null, slots: new Array(32).fill(null),
    phase: 'idle', offer: null, attitude: 1.0};
  live._counterItems = {};
  live.worldLocked = false;
  s.values.set(SAVE_KEY, JSON.stringify(live));

  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  sess.nodes.get('wl-switch-shop').onclick();
  const target = (sess.callbacks.queue.data || []).filter(function (n) {
    return n.id === 'npc_test';
  })[0];
  assert.ok(target, '测试商旅必须在队列里');
  sess.callbacks.queue.cb.onActivate(target.id);
  return sess;
}

function collectText(node, out) {
  if (!node) return;
  if (node.children) node.children.forEach(c => collectText(c, out));
  const t = node.textContent;
  if (t && t.trim()) out.push(t);
}

/* 造一份能直接喂给 renderCounter 的数据：
 * counterState 里 npc/npcId 必须齐全，否则界面会走「暂无商旅」那条路。 */
function counterViewData(sess) {
  const st = sess.state();
  const cs = st.counterState || {};
  return Object.assign({}, cs, {
    slots: cs.slots || [],
    npc: cs.npc || (st.todayNPCs || [])[0] || {},
    npcId: cs.npcId || ((st.todayNPCs || [])[0] ? (st.todayNPCs || [])[0].id : null),
    phase: cs.phase === 'idle' && (st.todayNPCs || []).length ? 'negotiating' : cs.phase
  });
}

const npcSrc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n      ' + e.message); }
}

function tagsWithCounter() {
  const out = [];
  const re = /'([^']+)':\s*\{[^}]*?counter:\s*(-?[\d.]+)/g;
  let m;
  while ((m = re.exec(npcSrc))) out.push({tag: m[1], counter: parseFloat(m[2])});
  return out;
}

console.log('\n[一] 每个标签的贡献必须能拆出来');

test('D74 TAG_EFFECTS 里带 counter 的标签都能被拆出贡献', function () {
  const tags = tagsWithCounter();
  assert.ok(tags.length >= 10,
    '至少要有 10 个带 counter 的标签才谈得上「拆贡献」— ' + tags.length);
});

test('D74 NPC.counterTagBonus 必须返回 breakdown', function () {
  const s = createSession();
  const NPC = s.npc();
  assert.ok(NPC.counterTagBonus, 'counterTagBonus 必须存在');
  const r = NPC.counterTagBonus({tags: ['批发买家'], budget: 500},
    {items: [], wantRatio: 1.0});
  assert.ok(Array.isArray(r.breakdown),
    'counterTagBonus must return an array breakdown');
  assert.equal(r.breakdown.length, 1,
    '一个标签 → 一条贡献 — ' + r.breakdown.length);
  assert.equal(r.breakdown[0].tag, '批发买家');
  assert.equal(r.breakdown[0].counter, -0.10);
});

test('D74 breakdown 的每一条都必须对得上 TAG_EFFECTS', function () {
  const s = createSession();
  const NPC = s.npc();
  const r = NPC.counterTagBonus({tags: ['批发买家', '急于购买'], budget: 500},
    {items: [], wantRatio: 1.0});
  assert.equal(r.breakdown.length, 2);
  /* 口径统一：每一行的 counter 都是偏移量，乘数 = 1 + counter。
   * 所以把各条连乘，必须正好等于总乘数。 */
  let expected = 1.0;
  r.breakdown.forEach(function (b) { expected *= (1 + b.counter); });
  assert.ok(Math.abs(expected - r.multiplier) < 1e-9,
    'breakdown 的累乘必须等于总乘数 — ' + expected + ' vs ' + r.multiplier);
});

test('D74 没有带 counter 的标签时 breakdown 为空', function () {
  const s = createSession();
  const NPC = s.npc();
  const r = NPC.counterTagBonus({tags: ['可靠'], budget: 500},
    {items: [], wantRatio: 1.0});
  assert.ok(Array.isArray(r.breakdown));
  assert.equal(r.breakdown.length, 0,
    '没有价格贡献的标签不该出现在 breakdown 里 — ' + r.breakdown.length);
});

test('D74 只买套装没凑齐时，折扣也必须报出来', function () {
  /* 「只买套装」的零散收购折扣不是标签的固有属性 ——
   * 同一个标签，凑齐整单时不打折，没凑齐时打折。
   *
   * 不报的话，界面上列出来的乘数加起来跟实际出价对不上 ——
   * 玩家按列出来的数算出来的价是错的。 */
  const s = createSession();
  const NPC = s.npc();
  const full = NPC.counterTagBonus({tags: ['只买套装']}, {items: [], wantRatio: 1.0});
  const partial = NPC.counterTagBonus({tags: ['只买套装']}, {items: [], wantRatio: 0.5});

  /* 凑齐时不打折 */
  assert.ok(full.multiplier < 1.0, '「只买套装」本身的 counter 是 -0.12');
  const setRows = full.breakdown.filter(b => b.isMultiplier);
  assert.equal(setRows.length, 0,
    '凑齐整单时不该有零散收购折扣那一条 — ' + JSON.stringify(full.breakdown));

  /* 没凑齐时必须有折扣那一条 */
  const partialSet = partial.breakdown.filter(b => b.isMultiplier);
  assert.equal(partialSet.length, 1,
    '没凑齐整单时必须报出折扣那一条 — ' + JSON.stringify(partial.breakdown));
  /* 口径统一：每一行的 counter 都是偏移量，乘数 = 1 + counter。 */
  const setMult = 1 + partialSet[0].counter;
  assert.ok(setMult < 1.0, '折扣的乘数必须小于 1 — ' + setMult);
  assert.ok(setMult >= 0.72 - 1e-9,
    '折扣有 0.72 的地板 — ' + setMult);
});

test('D74 breakdown 的累乘必须等于总乘数（含整单折扣）', function () {
  const s = createSession();
  const NPC = s.npc();
  const r = NPC.counterTagBonus({tags: ['只买套装', '批发买家']},
    {items: [], wantRatio: 0.5});
  let expected = 1.0;
  r.breakdown.forEach(function (b) { expected *= (1 + b.counter); });
  assert.ok(Math.abs(expected - r.multiplier) < 1e-9,
    'breakdown 的累乘必须等于总乘数 — ' + expected + ' vs ' + r.multiplier);
});

console.log('\n[二] breakdown 必须真的进到柜台状态里');

test('D74 柜台状态里必须有 tagBreakdown 字段', function () {
  const s = createSession();
  const cs = s.state().counterState;
  assert.ok(Array.isArray(cs.tagBreakdown),
    '柜台初始状态必须有 tagBreakdown 数组');
  assert.equal(cs.tagBreakdown.length, 0);
});

test('D74 新开局的柜台状态必须自带 tagBreakdown（不许靠迁移补）', function () {
  /* 这一条是 M11 的守门断言。
   *
   * 为什么要单独盯：迁移那行会把缺字段的存档补上，
   * 于是「初始状态里漏了这个字段」这件事被**掩盖**了 ——
   * 删掉初始状态里的字段，迁移照样把它补上，测试照样绿。
   *
   * 但新开局**不经过迁移**，所以初始状态漏字段 =
   * 新档的柜台上少一个字段（界面读它是 undefined）。
   *
   * 查法：不存档、直接读刚进游戏的初始状态，
   * 并且**绕过迁移**去比对源码里的初始声明。 */
  const shopSrcLocal = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
  const i = shopSrcLocal.indexOf('counterState: {');
  assert.ok(i > 0, '必须能找到初始 counterState');
  /* 从 counterState: { 往后找第一个闭合的 } 之前的这段 */
  const head = shopSrcLocal.slice(i, i + 1200);
  const closeAt = head.indexOf('repFactor');
  assert.ok(closeAt > 0, '必须能找到初始状态的结尾标记');
  const block = head.slice(0, closeAt);
  assert.ok(/tagBreakdown\s*:\s*\[\]/.test(block),
    '初始 counterState 必须自带 tagBreakdown: [] —— ' +
    '不能指望迁移来补（新开局不经过迁移）');
});

test('D74 旧存档必须能补出 tagBreakdown（不许读档后崩）', function () {
  /* 这一条是 M12 的守门断言。
   *
   * 造一个**没有** tagBreakdown 的旧存档，读档之后
   * 它必须被补上 —— 界面读它才不会是 undefined。 */
  const s = createSession();
  const live = s.state();
  delete live.counterState.tagBreakdown;
  s.values.set(SAVE_KEY, JSON.stringify(live));

  const sess = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
  const cs = sess.state().counterState;
  assert.ok(Array.isArray(cs.tagBreakdown),
    '旧存档读档后必须补出 tagBreakdown 数组');
  assert.equal(cs.tagBreakdown.length, 0);
});

test('D74 商旅上台后 tagBreakdown 必须有内容', function () {
  const sess = activateMerchant(['批发买家']);
  const cs = sess.state().counterState;
  assert.ok(Array.isArray(cs.tagBreakdown), '上台后 tagBreakdown 必须还是数组');
  assert.ok(cs.tagBreakdown.length >= 1,
    '带 counter 标签的商旅上台后 breakdown 必须有内容 — ' + JSON.stringify(cs.tagBreakdown));
  assert.equal(cs.tagBreakdown[0].tag, '批发买家');
  assert.equal(cs.tagBreakdown[0].counter, -0.10);
});

test('D74 换商旅时 tagBreakdown 必须被清空重来', function () {
  const sess = activateMerchant(['批发买家']);
  assert.equal(sess.state().counterState.tagBreakdown.length, 1);
  /* 换成没有 counter 标签的商旅 */
  const live = sess.state();
  live.todayNPCs = [{
    id: 'npc_test2', name: '乙商旅', label: '乙',
    world: 'wasteland_nuclear', role: 'collector', faction: '中立', icon: '🏗',
    premium: 1.0, budget: 1000000, attitude: 1.0, tags: ['可靠'],
    wants: [{category: 'material', qty: 8}],
    excludeCategories: [], wantAged: false,
    activated: false, dispatched: false, offers: []
  }];
  sess.values.set(SAVE_KEY, JSON.stringify(live));
  const sess2 = createSession({[SAVE_KEY]: sess.values.get(SAVE_KEY)});
  sess2.nodes.get('wl-switch-shop').onclick();
  const target = (sess2.callbacks.queue.data || []).filter(function (n) {
    return n.id === 'npc_test2';
  })[0];
  assert.ok(target, '乙商旅必须在队列里');
  sess2.callbacks.queue.cb.onActivate(target.id);
  assert.equal(sess2.state().counterState.tagBreakdown.length, 0,
    '换人之后上一个的标签贡献必须清掉 — ' +
    JSON.stringify(sess2.state().counterState.tagBreakdown));
});

test('D74 商旅下台后 tagBreakdown 必须被清空', function () {
  /* M6 的守门断言。
   *
   * 场景：玩家点「收回货物」把商旅请下去。
   * 柜台会清场（_returnCounterItems），但**商旅上台时摆上的
   * tagBreakdown 必须跟着一起清** ——
   * 否则下一个商旅还没上台，柜台上就挂着上一个的价格后果。
   *
   * 这条断言盯的是「清场」这个动作，
   * 不是「上台时重算」—— 后者会掩盖前者的缺失。 */
  const sess = activateMerchant(['批发买家']);
  assert.equal(sess.state().counterState.tagBreakdown.length, 1,
    '商旅上台后必须有标签贡献');

  /* 点「收回货物」 */
  const cb = sess.callbacks.counter;
  assert.ok(cb && cb.onCancel, '柜台回调必须有 onCancel');
  cb.onCancel();

  const after = sess.state().counterState;
  assert.equal(after.tagBreakdown.length, 0,
    '商旅下台后 tagBreakdown 必须清空 — ' + JSON.stringify(after.tagBreakdown));
});

test('D74 成交之后 tagBreakdown 必须被清空', function () {
  /* M6b 的守门断言 —— 走的是**成交**那条清场路径
   * （_resetCounterState），跟「收回货物」不是同一个函数。 */
  const sess = activateMerchant(['批发买家']);
  /* 往台面上摆一件货，好让成交能发生 */
  const live = sess.state();
  const item = {id: 'it_1', name: '测试货', category: 'material', quality: 3,
    genuine: true, basePrice: 100, w: 1, h: 1, rotated: false, origin: 'trade', tags: []};
  /* 货要先在仓库里（柜台是从仓库取货的） */
  live.grid.items = live.grid.items || {};
  live.grid.items.it_1 = {item: item};
  live._counterItems = {};
  sess.values.set(SAVE_KEY, JSON.stringify(live));

  const sess2 = createSession({[SAVE_KEY]: sess.values.get(SAVE_KEY)});
  sess2.nodes.get('wl-switch-shop').onclick();
  const target = (sess2.callbacks.queue.data || []).filter(function (n) {
    return n.id === 'npc_test';
  })[0];
  assert.ok(target, '测试商旅必须在队列里');
  sess2.callbacks.queue.cb.onActivate(target.id);
  assert.equal(sess2.state().counterState.tagBreakdown.length, 1,
    '上台后必须有标签贡献');

  /* 摆货（走真实的 onSlotDrop 路径，货在仓库里） */
  const cb2 = sess2.callbacks.counter;
  assert.ok(cb2 && cb2.onSlotDrop, '柜台回调必须有 onSlotDrop');
  cb2.onSlotDrop({itemId: 'it_1', slotIdx: 0});
  assert.equal(sess2.state().counterState.slots[0], 'it_1',
    '货必须真的摆上台面');
  assert.ok(sess2.state().counterState.offer != null,
    '摆货后必须报出价');

  /* 成交 */
  const cb3 = sess2.callbacks.counter;
  assert.ok(cb3 && cb3.onConfirm, '柜台回调必须有 onConfirm');
  cb3.onConfirm();

  const after = sess2.state().counterState;
  assert.equal(after.tagBreakdown.length, 0,
    '成交之后 tagBreakdown 必须清空 — ' + JSON.stringify(after.tagBreakdown));
});

console.log('\n[三] 界面必须把它显示出来');

test('D74 柜台面板必须显示标签的价格后果', function () {
  const sess = activateMerchant(['批发买家']);
  const captured = [];
  const container = makeNode();
  const data = counterViewData(sess);
  sess.window.WastelandUI.renderCounter(container, data, {});
  collectText(container, captured);
  const text = captured.join(' | ');
  assert.ok(/批发买家/.test(text),
    '柜台面板必须出现标签名 — ' + text.slice(0, 400));
  assert.ok(/0\.9/.test(text),
    '柜台面板必须出现这个标签的乘数（批发买家 = ×0.90）— ' + text.slice(0, 400));
});

test('D74 界面显示的乘数必须与 NPC 侧算出来的一致', function () {
  const sess = activateMerchant(['批发买家']);
  const NPC = sess.npc();
  const r = NPC.counterTagBonus({tags: ['批发买家']}, {items: [], wantRatio: 1.0});
  const expected = (1 + r.breakdown[0].counter).toFixed(2);
  const captured = [];
  const container = makeNode();
  /* 用真实上台状态的 breakdown，但把它换成一个「只有 breakdown」的极简对象，
   * 验的是「界面显示的乘数 = NPC 侧算出来的乘数」 */
  const data = counterViewData(sess);
  data.tagBreakdown = r.breakdown;
  sess.window.WastelandUI.renderCounter(container, data, {});
  collectText(container, captured);
  const text = captured.join(' | ');
  assert.ok(text.indexOf(expected) >= 0,
    '界面必须显示 NPC 侧算出的乘数 ' + expected + ' — ' + text.slice(0, 400));
});

test('D74 多个标签的价格后果必须逐条列出来', function () {
  const sess = activateMerchant(['批发买家', '急于购买']);
  const captured = [];
  const container = makeNode();
  const data = counterViewData(sess);
  sess.window.WastelandUI.renderCounter(container, data, {});
  collectText(container, captured);
  const text = captured.join(' | ');
  assert.ok(/0\.90/.test(text), '必须显示批发买家 ×0.90 — ' + text.slice(0, 400));
  assert.ok(/1\.10/.test(text), '必须显示急于购买 ×1.10 — ' + text.slice(0, 400));
});

console.log('\n[四] 不许写死');

test('D74 界面不许自己抄一份标签乘数表', function () {
  const i = uiSrc.indexOf('tagBreakdown');
  assert.ok(i > 0, '界面必须读 tagBreakdown');
  /* 只看渲染那一段：从 tagBreakdown 到下一个 appendChild 块结束 */
  const body = uiSrc.slice(i, i + 900);
  assert.ok(!/批发买家|急于购买|只买套装/.test(body),
    '界面不许硬编码标签名 — 那会跟 TAG_EFFECTS 走散');
  assert.ok(/1\s*\+\s*c/.test(body),
    '界面必须按「1 + counter」算乘数，与 NPC 侧同一套算法');
  assert.ok(!/1\.10|0\.90/.test(body),
    '界面不许硬编码乘数数字');
});

test('D74 fallback 渲染器也要显示标签后果', function () {
  /* 找的是**函数定义**，不是调用点 */
  const i = shopSrc.indexOf('function _renderCounterFallback');
  assert.ok(i > 0, '必须有 fallback 渲染器定义');
  const body = shopSrc.slice(i, i + 6000);
  assert.ok(/tagBreakdown/.test(body),
    'fallback 也必须显示标签的价格后果');
  assert.ok(/1\s*\+\s*c/.test(body),
    'fallback 必须按「1 + counter」算乘数');
});

test('D74 源码里不许再有「只写不读」的 tagMultiplier', function () {
  const writes = (shopSrc.match(/cs\.tagMultiplier\s*=/g) || []).length;
  const reads = (shopSrc.match(/cs\.tagMultiplier/g) || []).length - writes;
  assert.ok(writes > 0, 'cs.tagMultiplier 必须存在');
  assert.ok(reads > 0,
    'cs.tagMultiplier 写了 ' + writes + ' 处却一处都没被读过 —— D74 的本体');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
console.log('RESULT: ' + (failed ? 'FAIL' : 'PASS'));
process.exit(failed ? 1 : 0);
