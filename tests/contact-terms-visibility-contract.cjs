/* 契约 D92：人脉的**合约条款**看不见 —— 折扣带与解锁门槛都是隐形数字。
 *
 * 缺陷本体：
 *
 *   人脉的合约写在 shop 的 CONTACT_DEFS 里：
 *
 *     { id:'brewery',  discount:[0.72,0.88], minRep: 20, minTrades: 6 }
 *     { id:'pharmacy', discount:[0.68,0.85], minRep: 25, minTrades: 8 }
 *     { id:'tobacco',  discount:[0.70,0.86], minRep: 15, minTrades: 5 }
 *     { id:'foundry',  discount:[0.65,0.80], minRep: 10, minTrades: 4 }
 *     { id:'cannery',  discount:[0.75,0.90], minRep: 10, minTrades: 3 }
 *
 *   而 _contactUnitCost 取的是**中点**（(lo + hi) / 2）。
 *
 *   界面上呢？只有一句：
 *
 *     '尚未打通 · 需要更高声誉与更多成交'
 *     '预付 ¤X / 件 · 市价 ¤Y'
 *
 *   玩家因此答不出三个问题：
 *
 *   ① 「这条合约的折扣**带**是多少」——
 *      看不见。而这五条的中点分别是
 *      0.80 / 0.765 / 0.78 / 0.725 / 0.825，
 *      「灰炉五金最便宜」是**唯一值得比较的数**，它一个字都没写。
 *
 *   ② 「我付的是中点还是下界」——
 *      看不见。玩家以为「折扣 0.72」就是付 72%，
 *      实际付的是 80%。
 *
 *   ③ 「这条渠道我差多少才能打通」——
 *      看不见。界面只说「需要更高声誉与更多成交」，
 *      **不给数**：不知道差 1 声誉还是差 40。
 *      一条锁着的渠道变成了**没有尽头的墙**。
 *
 * 修法（口径单一来源）：
 *   · shop 侧新增**纯函数** _contactMid（折扣中点的唯一算法）、
 *     _contactTerms（折扣带 + 两道门槛）、_contactProgress（当前值 + 还差多少）；
 *   · contacts 列表**逐条**下发 contact.terms 与 contact.progress；
 *   · 界面写清：
 *     「尚未打通 · 需要 声誉 20（现在 17，还差 3）· 成交 6 笔（现在 4，还差 2 笔）」
 *     「折扣带 ×72~×88（按中点 ×80 结算）」
 *   · 界面**不许自己算**中点、**不许自己找**门槛表。
 *
 * 【PRNG 契约】三个函数都是纯查表 + 纯算术，不抽随机数。
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';
const D92_SEED = 0xD92;

const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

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
      (listeners[type] || []).forEach(cb => cb(Object.assign(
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
  return node;
}
function deepText(node) {
  if (!node) return '';
  return [node.textContent || '', ...(node.children || []).map(deepText)].filter(Boolean).join(' ');
}
function makeRnd(seed0) {
  let seed = seed0 >>> 0 || 1;
  return function () {
    seed ^= seed << 13; seed >>>= 0;
    seed ^= seed >>> 17;
    seed ^= seed << 5; seed >>>= 0;
    return seed / 4294967296;
  };
}

/* 加载**真正**的 UI 模块。
 *
 * 会话里的 window.WastelandUI 是测试自己塞的**桩**，
 * 它只把数据记到 callbacks 里，一个字都不画。
 * 断言「界面上看得见」必须拿真渲染器来验，
 * 否则测的只是「数据传到了」，不是「玩家看得见」。
 *
 * UI 模块要单独开一个 VM 上下文：它自己带 document 与样式注入，
 * 跟游戏逻辑那份上下文分开才不互相污染。 */
function loadRealUI(core) {
  const uiWindow = {document: {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}),
    body: makeNode('body'),
    getElementById(id) { return makeNode('div'); }
  }};
  uiWindow.WastelandCore = core;
  const uiContext = vm.createContext({window: uiWindow, document: uiWindow.document,
    console, Math, Date, JSON, Object, Array, String, Number, Boolean, parseInt, parseFloat, isNaN});
  vm.runInContext(fs.readFileSync(path.join(root, 'src', 'wasteland-ui.js'), 'utf8'), uiContext,
    {filename: 'wasteland-ui.js'});
  return uiWindow.WastelandUI;
}

const modules = ['wasteland-core', 'wasteland-npc', 'wasteland-shop'];
function createSession(seed, random) {
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}),
    body: makeNode('body'),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage: {
    getItem: k => values.get(k) || null,
    setItem: (k, v) => values.set(k, String(v)),
    removeItem: k => values.delete(k)
  }};
  const ui = {
    renderGrid(n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; },
    renderCounter(n, d, cb) { callbacks.counter = cb; callbacks.counterData = d; },
    renderMarketBoard(n, d) { callbacks.market = d; },
    renderItemDetail(n, d) { callbacks.detail = d; },
    renderAuction(n, d, cb) { callbacks.auction = {data: d, cb}; },
    renderMarketTicker() {},
    renderBaseView(n, d) { callbacks.base = d; },
    renderEventLog(n, d) { callbacks.events = d; },
    renderContacts(n, d, o, cb) { callbacks.contacts = {data: d, offers: o, cb}; },
    renderNpcQueue(n, d, cb) { callbacks.queue = {data: d, cb}; },
    renderMachineZone(n, d) { callbacks.machines = d; },
    renderWorldPicker(n, d, cb) { callbacks.worlds = {data: d, cb}; },
    renderLootClaim(n, i, cb) { callbacks.loot = {items: i, cb}; }
  };
  window.WastelandUI = ui;
  const math = Object.create(Math);
  if (random) math.random = random;
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of modules) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  assert.ok(window.WastelandShop.enter());
  return {
    window, values, nodes, callbacks, _rnd: random,
    endDay() { nodes.get('wl-end-day-btn').onclick(); },
    state() { return window.WastelandShop.getState(); }
  };
}

/* 改存档后重开一局。state 是内存对象，改完必须写回 localStorage 才生效。 */
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s._rnd);
}

/* ══ 造局 ═══════════════════════════════════════════════════ */
/* 人脉全部锁着 —— 这样解锁门槛那一条才看得见。 */
function scenario(mutate) {
  let s = createSession(undefined, makeRnd(D92_SEED));
  s = rewrite(s, function (live) {
    live.contacts = (live.contacts || []).map(function (c) {
      return Object.assign({}, c, {unlocked: false, since: null});
    });
    if (mutate) mutate(live);
  });
  return s;
}

/* 打开基地视图（人脉面板在那儿），并用**真** UI 渲染，返回面板文字。 */
function renderContacts(s) {
  s.nodes.get('wl-switch-base').onclick();
  const panel = s.callbacks.contacts;
  assert.ok(panel, 'shop 必须下发人脉列表');
  const realUI = loadRealUI(s.window.WastelandCore);
  const el2 = makeNode('div');
  realUI.renderContacts(el2, panel.data, panel.offers, panel.cb);
  return deepText(el2);
}

/* ══ 一、口径必须只有一处 ═══════════════════════════════════ */
console.log('\n[一] 口径必须只有一处');

test('D92: 合约条款的口径必须收在一处（_contactTerms）', function () {
  assert.ok(/function\s+_contactTerms\s*\(/.test(shopCode),
    '折扣带与门槛的口径不许散在两处');
});

test('D92: 解锁进度的口径必须收在一处（_contactProgress）', function () {
  assert.ok(/function\s+_contactProgress\s*\(/.test(shopCode),
    '「还差多少」的口径不许散在两处');
});

test('D92: 三个口径函数都必须是纯函数（PRNG 契约）', function () {
  ['_contactMid', '_contactTerms', '_contactProgress'].forEach(function (fn) {
    const i = shopCode.indexOf('function ' + fn);
    assert.ok(i >= 0, '找不到 ' + fn);
    assert.ok(!/Math\.random/.test(shopCode.slice(i, i + 1600)),
      fn + ' 抽了随机数 = 整条种子随机流偏移');
  });
});

test('D92: 折扣带必须取自 CONTACT_DEFS 的 discount（不许写死）', function () {
  const i = shopCode.indexOf('function _contactTerms');
  const body = shopCode.slice(i, i + 1600);
  assert.ok(/def\.discount\[0\]/.test(body) && /def\.discount\[1\]/.test(body),
    '折扣带的两条边必须取自 def.discount —— 写死就与合约表走散了');
});

test('D92: 中点算法必须只有一处（_contactMid），两处都调它', function () {
  /* _contactUnitCost 与 _contactTerms 都要调 _contactMid ——
   * 抄一份算法就会走散（今天一样，明天改一边就静默地不一致了）。 */
  assert.ok(/function\s+_contactMid\s*\(/.test(shopCode), '必须有一个 _contactMid');
  ['_contactUnitCost', '_contactTerms'].forEach(function (fn) {
    const i = shopCode.indexOf('function ' + fn);
    assert.ok(i >= 0, '找不到 ' + fn);
    const body = shopCode.slice(i, i + 1600);
    assert.ok(/_contactMid\s*\(/.test(body),
      fn + ' 必须调 _contactMid —— 不许自己再算一遍中点');
  });
  /* _contactMid 里必须真的写出中点公式。 */
  const midDef = shopCode.match(/function\s+_contactMid[\s\S]{0,800}?\n  \}/);
  assert.ok(midDef && /\(\s*\w+\s*\+\s*\w+\s*\)\s*\/\s*2/.test(midDef[0]),
    '_contactMid 里必须写出中点公式');
  /* 而且源码里不许出现第二份中点公式。 */
  const formulas = shopCode.match(/\(\s*\w+\s*\+\s*\w+\s*\)\s*\/\s*2/g) || [];
  assert.strictEqual(formulas.length, 1,
    '全仓只许有一份中点公式 —— 实测：' + formulas.length + ' 份');
});

test('D92: 解锁门槛必须取自 CONTACT_DEFS（不许写死）', function () {
  const i = shopCode.indexOf('function _contactProgress');
  const body = shopCode.slice(i, i + 1600);
  assert.ok(/def\.minRep/.test(body), '声誉门槛必须取自 def.minRep');
  assert.ok(/def\.minTrades/.test(body), '成交笔数门槛必须取自 def.minTrades');
});

test('D92: 当前声誉 / 成交笔数必须取自真实状态', function () {
  const i = shopCode.indexOf('function _contactProgress');
  const body = shopCode.slice(i, i + 1600);
  assert.ok(/state\.reputation/.test(body), '当前声誉必须取自 state.reputation');
  assert.ok(/state\.tradeCount/.test(body), '当前成交笔数必须取自 state.tradeCount');
});

test('D92: shop 必须逐条下发 terms 与 progress', function () {
  assert.ok(/terms:\s*_contactTerms\(/.test(shopCode),
    'contacts 列表必须下发 terms —— 界面拿不到就只能自己编');
  assert.ok(/progress:\s*_contactProgress\(/.test(shopCode),
    'contacts 列表必须下发 progress');
});

/* ══ 二、界面不许自己算 ═══════════════════════════════════ */
console.log('\n[二] 界面不许自己算');

test('D92: 界面不许自己算折扣中点', function () {
  assert.ok(!/\(\s*\w+\s*\+\s*\w+\s*\)\s*\/\s*2/.test(uiCode),
    '界面不许自己算中点 —— 那又是一份口径（D91 的教训）');
});

test('D92: 界面不许自己找门槛表', function () {
  assert.ok(!/CONTACT_DEFS/.test(uiCode),
    '界面不许知道 CONTACT_DEFS —— 门槛表在 shop 手里');
});

test('D92: 界面必须读 shop 下发的 terms 与 progress', function () {
  assert.ok(/contact\.terms/.test(uiCode), '界面必须读 contact.terms');
  assert.ok(/contact\.progress/.test(uiCode), '界面必须读 contact.progress');
});

test('D92: 界面不许写死任何折扣带（不许有 72 / 88 这类字面量）', function () {
  const offenders = [];
  ['72', '88', '68', '85', '65', '80'].forEach(function (n) {
    const re = new RegExp('discount[^\\n]{0,40}\\b' + n + '\\b');
    if (re.test(uiCode)) offenders.push(n);
  });
  assert.strictEqual(offenders.length, 0,
    '界面不许写死折扣带上的数：' + offenders.join(', '));
});

/* ══ 三、界面上必须真的写出来 ═════════════════════════════ */
console.log('\n[三] 界面上必须真的写出来');

test('D92: 人脉卡上必须写出折扣带', function () {
  const txt = renderContacts(scenario()).replace(/\s+/g, ' ');
  assert.ok(/折扣带/.test(txt),
    '必须写出「折扣带」—— 玩家要知道自己签的是一条带区间的合约');
  assert.ok(/×\d+~×\d+/.test(txt),
    '折扣带必须写成「×lo~×hi」两个数 —— 实测：' + txt.slice(0, 400));
});

test('D92: 必须写清按中点结算（不是下界）', function () {
  const txt = renderContacts(scenario()).replace(/\s+/g, ' ');
  assert.ok(/中点/.test(txt),
    '必须写清「按中点结算」—— 玩家默认以为付的是下界');
});

test('D92: 锁着的人脉必须写出解锁门槛的数', function () {
  const txt = renderContacts(scenario()).replace(/\s+/g, ' ');
  assert.ok(/声誉 \d+/.test(txt),
    '必须写出要多少声誉 —— 实测：' + txt.slice(0, 500));
  assert.ok(/成交 \d+ 笔/.test(txt),
    '必须写出要多少笔成交');
});

test('D92: 锁着的人脉必须写出现在是多少、还差多少', function () {
  const txt = renderContacts(scenario()).replace(/\s+/g, ' ');
  assert.ok(/现在 \d+/.test(txt),
    '必须写出现在是多少 —— 只写门槛是「差 1」还是「差 40」还是分不清');
  assert.ok(/还差 \d+/.test(txt),
    '必须写出还差多少 —— 一条没有尽头的墙没法行动');
});

test('D92: 旧的模糊文案必须不再出现', function () {
  const txt = renderContacts(scenario());
  assert.ok(!/需要更高声誉与更多成交/.test(txt),
    '「需要更高声誉与更多成交」不许再出现 —— 它一个字数都不给');
});

test('D92: 已达标的那一项要写明「已达标」（不是笼统的还差）', function () {
  /* 声誉已经够、成交笔数不够的局面。 */
  const txt = renderContacts(scenario(function (live) {
    live.reputation = Object.assign({}, live.reputation, {overall: 30});
    live.tradeCount = 0;
  })).replace(/\s+/g, ' ');
  assert.ok(/已达标/.test(txt),
    '已经满足的那一道门槛要写明「已达标」—— 实测：' + txt.slice(0, 600));
});

test('D92: 达标时不能再写「还差」（那是错的）', function () {
  const txt = renderContacts(scenario(function (live) {
    live.reputation = Object.assign({}, live.reputation, {overall: 30});
    live.tradeCount = 0;
  })).replace(/\s+/g, ' ');
  /* 声誉 30 ≥ 所有门槛的最高值 25 → 声誉那一项不许写「还差」。 */
  const repSeg = txt.match(/声誉 \d+（现在 \d+[^）]*）/);
  assert.ok(repSeg, '找不到声誉那一段 —— 实测：' + txt.slice(0, 600));
  assert.ok(!/还差/.test(repSeg[0]),
    '声誉已经够了还写「还差」就是错的 —— 实测：' + repSeg[0]);
});

test('D92: 成交笔数不够时必须写「还差 N 笔」', function () {
  const txt = renderContacts(scenario(function (live) {
    live.reputation = Object.assign({}, live.reputation, {overall: 30});
    live.tradeCount = 0;
  })).replace(/\s+/g, ' ');
  const tradeSeg = txt.match(/成交 \d+ 笔（现在 \d+[^）]*）/);
  assert.ok(tradeSeg, '找不到成交那一段 —— 实测：' + txt.slice(0, 600));
  assert.ok(/还差 \d+ 笔/.test(tradeSeg[0]),
    '成交笔数不够必须写「还差 N 笔」—— 实测：' + tradeSeg[0]);
});

/* ══ 四、界面显示的数必须与下发的一致 ═════════════════════ */
console.log('\n[四] 界面显示的数必须与下发的一致');

test('D92: 显示的折扣带必须与 shop 下发的逐字一致', function () {
  const s = scenario();
  s.nodes.get('wl-switch-base').onclick();
  const list = s.callbacks.contacts.data;
  const txt = renderContacts(s).replace(/\s+/g, ' ');
  assert.ok(list && list.length, 'shop 必须下发人脉列表');
  list.forEach(function (contact) {
    const t = contact.terms;
    if (!t) return;
    const needle = '×' + Math.round(t.discountLow * 100) + '~×' + Math.round(t.discountHigh * 100);
    assert.ok(txt.indexOf(needle) >= 0,
      '「' + contact.name + '」的折扣带 ' + needle + ' 必须出现在界面上 —— 显示与下发不许走散');
  });
});

test('D92: 显示的门槛必须与 shop 下发的逐字一致', function () {
  const s = scenario();
  s.nodes.get('wl-switch-base').onclick();
  const list = s.callbacks.contacts.data;
  const txt = renderContacts(s).replace(/\s+/g, ' ');
  list.forEach(function (contact) {
    const p = contact.progress;
    if (!p || !isFinite(p.repNeed)) return;
    const needle = '声誉 ' + p.repNeed;
    assert.ok(txt.indexOf(needle) >= 0,
      '「' + contact.name + '」的声誉门槛 ' + needle + ' 必须出现在界面上');
  });
});

test('D92: 全部五条人脉都必须有条款（不许漏发）', function () {
  const s = scenario();
  s.nodes.get('wl-switch-base').onclick();
  const list = s.callbacks.contacts.data;
  assert.ok(list.length >= 5, '人脉至少五条 —— 实测：' + list.length);
  list.forEach(function (contact) {
    assert.ok(contact.terms, '「' + contact.name + '」必须下发 terms');
    assert.ok(contact.progress, '「' + contact.name + '」必须下发 progress');
    assert.ok(isFinite(contact.terms.discountLow) && isFinite(contact.terms.discountHigh),
      '「' + contact.name + '」的折扣带必须有两个数');
    assert.ok(contact.terms.discountLow < contact.terms.discountHigh,
      '「' + contact.name + '」的折扣带下界必须低于上界');
    assert.ok(contact.terms.discountLow > 0 && contact.terms.discountHigh <= 1,
      '「' + contact.name + '」的折扣带必须落在 (0, 1]');
  });
});

test('D92: 中点必须落在折扣带之内', function () {
  const s = scenario();
  s.nodes.get('wl-switch-base').onclick();
  s.callbacks.contacts.data.forEach(function (contact) {
    const t = contact.terms;
    if (!t) return;
    assert.ok(t.discountMid >= t.discountLow && t.discountMid <= t.discountHigh,
      '「' + contact.name + '」的中点必须落在带内');
  });
});

test('D92: 中点必须与实扣价一致（看到的价就是付的价）', function () {
  /* 下单实扣走 _contactUnitCost(def, listPrice)，
   * 面板上写的「按中点 ×80 结算」走 _contactTerms 的 discountMid。
   * 两者必须是同一个数 —— 不许界面说一套、扣款走另一套。 */
  const s = scenario(function (live) {
    live.contacts = (live.contacts || []).map(function (c) {
      return Object.assign({}, c, {unlocked: true, since: 1});
    });
  });
  s.nodes.get('wl-switch-base').onclick();
  const panel = s.callbacks.contacts;
  assert.ok(panel && panel.offers, '必须拿到人脉报价');
  Object.keys(panel.offers).forEach(function (id) {
    const entry = panel.offers[id];
    const contact = panel.data.find(function (c) { return c.id === id; });
    if (!contact || !contact.terms) return;
    entry.items.forEach(function (it) {
      const expect = Math.max(1, Math.round(it.listPrice * contact.terms.discountMid));
      assert.strictEqual(it.unitCost, expect,
        '「' + contact.name + '」的 ' + it.name + ' 实扣 ¤' + it.unitCost +
        ' 与中点 ×' + contact.terms.discountMid + ' 算出的 ¤' + expect + ' 不一致');
    });
  });
});

/* ══ 五、下发的数必须与合约表逐字对得上 ═══════════════════ */
console.log('\n[五] 下发的数必须与合约表逐字对得上');

/* 直接从源码里把 CONTACT_DEFS 解析出来 ——
 * 契约不跟「实现的输出」对齐，要跟**合约表本身**对齐。
 * 否则实现把折扣带写死成 0.72/0.88（所有五条一样），
 * 测试拿实现的输出去比实现，永远绿。 */
function parseContactDefs(src) {
  const i = src.indexOf('var CONTACT_DEFS = [');
  assert.ok(i >= 0, '找不到 CONTACT_DEFS');
  const body = src.slice(i, src.indexOf('];', i));
  const out = [];
  const re = /\{\s*id:\s*'([^']+)'[^{}]*\}/g;
  let m;
  while ((m = re.exec(body))) {
    const chunk = m[0];
    const d = chunk.match(/discount:\s*\[\s*([\d.]+)\s*,\s*([\d.]+)\s*\]/);
    const r = chunk.match(/minRep:\s*(\d+)/);
    const t = chunk.match(/minTrades:\s*(\d+)/);
    if (d && r && t) {
      out.push({id: m[1], lo: Number(d[1]), hi: Number(d[2]), minRep: Number(r[1]), minTrades: Number(t[1])});
    }
  }
  return out;
}
const CONTACT_DEFS = parseContactDefs(shopSrc);

test('D92: 必须能解析出全部五条合约（测试自身的地基）', function () {
  assert.strictEqual(CONTACT_DEFS.length, 5,
    '必须解析出五条合约 —— 实测：' + CONTACT_DEFS.length);
});

test('D92: 下发的折扣带必须与合约表逐字对得上', function () {
  const s = scenario();
  s.nodes.get('wl-switch-base').onclick();
  const list = s.callbacks.contacts.data;
  assert.ok(list && list.length, 'shop 必须下发人脉列表');
  list.forEach(function (contact) {
    const def = CONTACT_DEFS.find(function (d) { return d.id === contact.id; });
    assert.ok(def, '找不到合约「' + contact.id + '」');
    assert.ok(contact.terms, '「' + contact.name + '」必须下发 terms');
    assert.strictEqual(contact.terms.discountLow, def.lo,
      '「' + contact.name + '」的折扣下界必须等于合约表的 ' + def.lo);
    assert.strictEqual(contact.terms.discountHigh, def.hi,
      '「' + contact.name + '」的折扣上界必须等于合约表的 ' + def.hi);
  });
});

test('D92: 下发的门槛必须与合约表逐字对得上', function () {
  const s = scenario();
  s.nodes.get('wl-switch-base').onclick();
  s.callbacks.contacts.data.forEach(function (contact) {
    const def = CONTACT_DEFS.find(function (d) { return d.id === contact.id; });
    assert.ok(def, '找不到合约「' + contact.id + '」');
    assert.ok(contact.progress, '「' + contact.name + '」必须下发 progress');
    assert.strictEqual(contact.progress.repNeed, def.minRep,
      '「' + contact.name + '」的声誉门槛必须等于合约表的 ' + def.minRep);
    assert.strictEqual(contact.progress.tradesNeed, def.minTrades,
      '「' + contact.name + '」的成交门槛必须等于合约表的 ' + def.minTrades);
  });
});

test('D92: 五条合约的折扣带不许都一样（写死会被抓出来）', function () {
  const s = scenario();
  s.nodes.get('wl-switch-base').onclick();
  const bands = s.callbacks.contacts.data.map(function (c) {
    return c.terms.discountLow + '-' + c.terms.discountHigh;
  });
  assert.strictEqual(new Set(bands).size, 5,
    '五条合约的折扣带必须各不相同 —— 实测：' + JSON.stringify(bands));
});

test('D92: 五条合约的门槛不许都一样（写死会被抓出来）', function () {
  const s = scenario();
  s.nodes.get('wl-switch-base').onclick();
  const reps = s.callbacks.contacts.data.map(function (c) { return c.progress.repNeed; });
  const trades = s.callbacks.contacts.data.map(function (c) { return c.progress.tradesNeed; });
  assert.ok(new Set(reps).size >= 3,
    '声誉门槛必须各不相同 —— 实测：' + JSON.stringify(reps));
  assert.ok(new Set(trades).size >= 3,
    '成交门槛必须各不相同 —— 实测：' + JSON.stringify(trades));
});

/* ══ 六、当前值必须是真的 ═════════════════════════════════ */
console.log('\n[六] 当前值必须是真的');

test('D92: 下发的当前声誉必须等于存档里的声誉', function () {
  const s = scenario(function (live) {
    live.reputation = Object.assign({}, live.reputation, {overall: 7});
  });
  s.nodes.get('wl-switch-base').onclick();
  s.callbacks.contacts.data.forEach(function (contact) {
    assert.strictEqual(contact.progress.rep, 7,
      '「' + contact.name + '」的当前声誉必须是 7 —— 实测：' + contact.progress.rep);
  });
});

test('D92: 下发的当前成交笔数必须等于存档里的成交笔数', function () {
  const s = scenario(function (live) {
    live.tradeCount = 4;
  });
  s.nodes.get('wl-switch-base').onclick();
  s.callbacks.contacts.data.forEach(function (contact) {
    assert.strictEqual(contact.progress.trades, 4,
      '「' + contact.name + '」的当前成交笔数必须是 4 —— 实测：' + contact.progress.trades);
  });
});

test('D92: 「还差声誉」必须等于门槛减当前（不许恒为 0）', function () {
  const s = scenario(function (live) {
    live.reputation = Object.assign({}, live.reputation, {overall: 3});
  });
  s.nodes.get('wl-switch-base').onclick();
  s.callbacks.contacts.data.forEach(function (contact) {
    const p = contact.progress;
    assert.strictEqual(p.repLeft, Math.max(0, p.repNeed - p.rep),
      '「' + contact.name + '」的还差声誉必须等于门槛减当前 —— 实测：' + p.repLeft);
  });
  /* 而且必须真的有非零值 —— 全 0 等于「什么都没算」。 */
  const lefts = s.callbacks.contacts.data.map(function (c) { return c.progress.repLeft; });
  assert.ok(lefts.some(function (v) { return v > 0; }),
    '至少一条要真的算出「还差多少」—— 实测：' + JSON.stringify(lefts));
});

test('D92: 「还差成交」必须等于门槛减当前（不许恒为 0）', function () {
  const s = scenario(function (live) {
    live.tradeCount = 1;
  });
  s.nodes.get('wl-switch-base').onclick();
  const lefts = s.callbacks.contacts.data.map(function (c) { return c.progress.tradesLeft; });
  s.callbacks.contacts.data.forEach(function (contact) {
    const p = contact.progress;
    assert.strictEqual(p.tradesLeft, Math.max(0, p.tradesNeed - p.trades),
      '「' + contact.name + '」的还差成交必须等于门槛减当前 —— 实测：' + p.tradesLeft);
  });
  assert.ok(lefts.some(function (v) { return v > 0; }),
    '至少一条要真的算出「还差多少」—— 实测：' + JSON.stringify(lefts));
});

/* ══ 七、逐行也要写（已打通的渠道） ═══════════════════════ */
console.log('\n[七] 逐行也要写（已打通的渠道）');

test('D92: 已打通的渠道，每一条货的行上也要写折扣带', function () {
  const s = scenario(function (live) {
    live.contacts = (live.contacts || []).map(function (c) {
      return Object.assign({}, c, {unlocked: true, since: 1});
    });
  });
  s.nodes.get('wl-switch-base').onclick();
  const panel = s.callbacks.contacts;
  const realUI = loadRealUI(s.window.WastelandCore);
  const el2 = makeNode('div');
  realUI.renderContacts(el2, panel.data, panel.offers, panel.cb);

  /* 按卡片拆开看。
   *
   * 每张卡的结构：
   *   · 抬头（head）—— 写一次折扣带；
   *   · 每一条货（wl-contact-order）—— 每行再写一次。
   *
   * 以前只数「折扣带」出现的总次数 —— 抬头就有五次，
   * 逐行那条断了也照样绿。必须**按卡片**数：
   * 一张有 N 件货的卡，必须出现 1 + N 次。 */
  const cards = (el2.children || []).filter(function (c) {
    return c.className && /wl-contact/.test(c.className) && !/wl-contact--locked/.test(c.className);
  });
  assert.ok(cards.length, '必须渲染出已打通的卡片');

  cards.forEach(function (card) {
    const contactId = panel.data.find(function (c) { return c.unlocked; }).id;
    const items = (panel.offers[contactId] && panel.offers[contactId].items) || [];
    const rows = (card.children || []).filter(function (c) {
      return c.className && /wl-contact-order/.test(c.className);
    });
    assert.ok(rows.length >= items.length,
      '卡片必须渲染出每一行货 —— 实测：' + rows.length + ' 行 / ' + items.length + ' 件');
    /* 抬头一次 + 每行一次。 */
    const hits = (deepText(card).match(/折扣带/g) || []).length;
    assert.strictEqual(hits, 1 + rows.length,
      '这张卡必须写 1（抬头）+ ' + rows.length + '（每行）次折扣带 —— 实测：' + hits);
    /* 而且每一行都得自己带一条完整的带。 */
    rows.forEach(function (row) {
      const rt = deepText(row);
      assert.ok(/折扣带 ×\d+~×\d+/.test(rt),
        '每一行都必须写折扣带 —— 实测：' + rt);
    });
  });
});

test('D92: 逐行的折扣带必须与抬头一致（不许各写一份口径）', function () {
  const s = scenario(function (live) {
    live.contacts = (live.contacts || []).map(function (c) {
      return Object.assign({}, c, {unlocked: true, since: 1});
    });
  });
  const txt = renderContacts(s).replace(/\s+/g, ' ');
  const hits = txt.match(/折扣带 ×\d+~×\d+（按中点 ×\d+ 结算）/g) || [];
  assert.ok(hits.length >= 2, '抬头与逐行都要写完整的折扣带 —— 实测：' + hits.length);
  /* 所有出现的「折扣带」必须只有一种数值组合 ——
   * 说明抬头与逐行取的是同一份 terms（而不是各算一份）。 */
  const shapes = new Set(hits.map(function (h) { return h.replace(/×\d+/g, '×N'); }));
  assert.strictEqual(shapes.size, 1,
    '抬头与逐行的折扣带格式必须一致 —— 实测：' + JSON.stringify([...shapes]));
});

/* ══ 八、够不着的那一项必须写「还差」 ═════════════════════ */
console.log('\n[八] 够不着的那一项必须写「还差」');

test('D92: 声誉不够时，声誉那一项必须写「还差」', function () {
  const txt = renderContacts(scenario(function (live) {
    live.reputation = Object.assign({}, live.reputation, {overall: 3});
  })).replace(/\s+/g, ' ');
  const repSeg = txt.match(/声誉 \d+（现在 \d+[^）]*）/);
  assert.ok(repSeg, '找不到声誉那一段 —— 实测：' + txt.slice(0, 600));
  assert.ok(/还差 \d+/.test(repSeg[0]),
    '声誉不够时必须写「还差 N」—— 实测：' + repSeg[0]);
});

test('D92: 成交不够时，成交那一项必须写「还差 N 笔」', function () {
  const txt = renderContacts(scenario(function (live) {
    live.tradeCount = 1;
  })).replace(/\s+/g, ' ');
  const tradeSeg = txt.match(/成交 \d+ 笔（现在 \d+[^）]*）/);
  assert.ok(tradeSeg, '找不到成交那一段 —— 实测：' + txt.slice(0, 600));
  assert.ok(/还差 \d+ 笔/.test(tradeSeg[0]),
    '成交不够时必须写「还差 N 笔」—— 实测：' + tradeSeg[0]);
});

/* ══ 收口 ═══════════════════════════════════════════════════ */
console.log('\n[共 ' + (passed + failed) + ' 项：通过 ' + passed + '，失败 ' + failed + ']');
if (failed) { console.log('D92 契约失败'); process.exit(1); }
console.log('D92 契约全部通过');
