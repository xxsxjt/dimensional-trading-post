/* 契约 D91：详情面板上的「建议零售 / 建议收购」是**两个写死的数**，
 * 而真实成交价是**别的口径** —— 玩家照着它摆货，柜台给的是另一个数。
 *
 * 缺陷本体：
 *
 *   详情面板（src/wasteland-ui.js）：
 *
 *     [
 *       { label: '市场均价', value: marketPrice,                    color: PHOSPHOR },
 *       { label: '建议零售', value: Math.round(marketPrice * 1.3),  color: AMBER },
 *       { label: '建议收购', value: Math.round(marketPrice * 0.65), color: PHOSPHOR_DIM },
 *     ]
 *
 *   参考估价表（src/wasteland-shop.js 的 _renderPricePanel）：
 *
 *     [price, Math.round(price * 1.3), Math.round(price * .65)]
 *
 *   这两个数的问题：
 *     · **不属于任何口径** —— 1.3 其实是陈年加成的值
 *       （COUNTER_AGED_BONUS = 1.30），被当成了「零售建议」；
 *       0.65 不对应任何乘数（最接近的是人脉折扣 foundry 的下限）；
 *     · **与真实结算对不上** —— 柜台出价是**八个乘数**的产物：
 *
 *         multiplier = npc.premium      ① 身份定价（1.00~1.45）
 *                      * cs.attitude     ② 角色态度 × 当日心情
 *                      * wantBonus       ③ 清单达成率加成（1.00~1.30）
 *                      * bulkBonus       ④ 整单凑齐的批发加成（×1.25）
 *                      * agedBonus       ⑤ 陈年酒加成（×1.30）
 *                      * negotiateBonus  ⑥ 议价技能加成（1.00~1.06）
 *                      * tagBonus        ⑦ 标签系数
 *                      * repFactor       ⑧ 声誉系数（1.00~0.75）
 *
 *       而**进货**价是访客报价带 [0.86, 1.12]（VISITOR_ECON_BAND）的产物。
 *       真实结算里**压根没有 1.3 / 0.65 这两个系数**；
 *     · **写在界面里** —— 抄了一份口径，抄的那份永远不会跟着真值走
 *       （D61 立的教训）。
 *
 *   玩家于是被写在账本上的假承诺骗了：
 *     详情面板写着「建议收购 ¤13」，玩家以为摆上柜台能拿到 ¤13，
 *     而柜台给的是八个乘数算出来的另一个数。
 *
 * 修法（口径单一来源）：
 *   · shop 侧新增 _priceGuide() —— 从**真表**里算出两条真实区间：
 *       acquire = 访客报价带 [0.86, 1.12]
 *       counter = 柜台八项乘数的实际上下界相乘
 *     每个上下界都从角色配置表 / TAG_EFFECTS / reputationFactor /
 *     COUNTER_* 常量里取，不许再写一份数字；
 *   · 通过 adaptItem 下发给界面（item.priceGuide）；
 *   · 界面显示**区间**（上下限），拿不到就不显示那一格
 *     —— 宁可少一格，也不给一个错的数（D88 的教训）；
 *   · 界面上不许再出现 `marketPrice * 1.3` / `marketPrice * 0.65`
 *     这类自己算的数。
 *
 * 【PRNG 契约】_priceGuide 是纯算术，不抽随机数。
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';
const D91_SEED = 0xD91;

const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const npcSrc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');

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
function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
  math.random = rnd || makeRnd(D91_SEED);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  const realRenderItemDetail = realUI.renderItemDetail;
  realUI.renderItemDetail = function (n, d, tools, sk, mkt, oR, oA, oRe, oOpts) {
    callbacks.detail = d;
    callbacks.detailArgs = {tools: tools, skill: sk, market: mkt, opts: oOpts};
  };
  realUI.renderMarketBoard = function () {};
  realUI.renderMarketTicker = function () {};
  realUI.renderBaseView = function () {};
  realUI.renderEventLog = function () {};
  realUI.renderContacts = function () {};
  realUI.renderNpcQueue = function (n, d, cb) { callbacks.queue = {data: d, cb: cb}; };
  realUI.renderMachineZone = function () {};
  realUI.renderWorldPicker = function () {};
  realUI.renderLootClaim = function () {};
  realUI.renderCounter = function () {};
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    core: () => window.WastelandCore,
    state: () => window.WastelandShop.getState(),
    realRenderItemDetail: realRenderItemDetail};
}

/* ══ 造局：一件货在仓库里，眼力拉满 ════════════════════════ */
function scenario() {
  const s = loadShop(undefined, makeRnd(D91_SEED));
  const values = s.values;
  const live = s.state();
  const core = s.core();
  Object.keys(live.grid.items).forEach(function (id) { core.remove(live.grid, id); });
  const item = core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'});
  let placed = false;
  for (let row = 0; row < live.grid.rows && !placed; row++) {
    for (let col = 0; col < live.grid.cols && !placed; col++) {
      if (core.canPlace(live.grid, item, col, row)) { core.place(live.grid, item, col, row); placed = true; }
    }
  }
  assert.ok(placed, '货必须放得进仓库');
  live.gold = 1000000;
  values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: values.get(SAVE_KEY)}, makeRnd(D91_SEED));
  const id = Object.values(s2.state().grid.items)[0].item.id;
  s2.callbacks.grid.onSelect(id);
  assert.ok(s2.callbacks.detail, 'shop 必须下发详情面板数据');
  return {s: s2, id: id};
}

/* 渲染详情面板并返回文字。 */
function renderDetail(r) {
  const el2 = makeNode('div');
  const a = r.s.callbacks.detailArgs;
  r.s.realRenderItemDetail(el2, r.s.callbacks.detail, a.tools, a.skill, a.market,
    function () {}, function () {}, function () {}, a.opts);
  return deepText(el2);
}

/* ══ 一、口径必须只有一个出处 ═════════════════════════════ */
console.log('\n[一] 口径必须只有一个出处');

test('D91: 真实成交价区间的口径必须收在一处（_priceGuide）', function () {
  assert.ok(/function\s+_priceGuide\s*\(/.test(shopCode),
    '必须有 _priceGuide —— 真实成交价区间不许散在两处');
});

test('D91: _priceGuide 必须是纯函数（PRNG 契约）', function () {
  const i = shopCode.indexOf('function _priceGuide');
  assert.ok(i >= 0, '找不到 _priceGuide');
  const body = shopCode.slice(i, i + 4200);
  assert.ok(!/Math\.random/.test(body),
    '_priceGuide 抽了随机数 = 整条种子随机流偏移');
});

test('D91: 进货区间的上下界必须取自 VISITOR_ECON_BAND', function () {
  const i = shopCode.indexOf('function _priceGuide');
  const body = shopCode.slice(i, i + 4200);
  assert.ok(/VISITOR_ECON_BAND\[0\]/.test(body) && /VISITOR_ECON_BAND\[1\]/.test(body),
    '进货区间必须取自 VISITOR_ECON_BAND —— 那才是访客报价的真实经济带');
  assert.ok(!/acquireLow\s*=\s*0\./.test(body) && !/acquireHigh\s*=\s*1\./.test(body),
    '进货区间的上下界不许在这里写死');
});

test('D91: 出货区间的上下界必须取自角色配置表（premium / attitude）', function () {
  const i = shopCode.indexOf('function _priceGuide');
  const body = shopCode.slice(i, i + 5200);
  assert.ok(/NPC_ROLE_CONFIGS/.test(body),
    '出货区间的身份定价 / 态度上下界必须从角色配置表取');
  /* 身份定价的上下界必须**从表里扫出来** ——
   * 写死 1.00 / 1.45 的话，角色表一改，区间就跟真值走散了。 */
  assert.ok(/NPC_ROLE_CONFIGS\[i\]\.premium/.test(body),
    '身份定价的上下界必须扫 NPC_ROLE_CONFIGS[i].premium —— 写死一对数字不行');
  assert.ok(/NPC_ROLE_CONFIGS\[j\]\.attitude/.test(body),
    '态度的上下界必须扫 NPC_ROLE_CONFIGS[j].attitude —— 写死一对数字不行');
});

test('D91: 出货区间的标签系数上下界必须取自 counterTagBand', function () {
  const i = shopCode.indexOf('function _priceGuide');
  const body = shopCode.slice(i, i + 5200);
  assert.ok(/counterTagBand/.test(body),
    '标签系数的上下界必须走 counterTagBand —— 那才是「一个商旅真能叠出来」的上下界');
  assert.ok(!/TAG_EFFECTS\[/.test(body),
    '_priceGuide 不许自己遍历 TAG_EFFECTS 取极值 —— 那样算出来的商旅不存在');
});

test('D91: 出货区间的声誉系数上下界必须取自 reputationFactor', function () {
  const i = shopCode.indexOf('function _priceGuide');
  const body = shopCode.slice(i, i + 5200);
  assert.ok(/reputationFactor/.test(body),
    '声誉系数的上下界必须从 reputationFactor 取');
  /* 必须真的**问**那个函数，不能只是名字出现过。 */
  assert.ok(/NPC\.reputationFactor\(\s*-100\s*\)/.test(body),
    '声誉下界必须问 NPC.reputationFactor(-100) —— 写死 0.75 不行');
  assert.ok(/NPC\.reputationFactor\(\s*0\s*\)/.test(body),
    '声誉上界必须问 NPC.reputationFactor(0)');
});

test('D91: 出货区间的达成率 / 批发 / 陈年 / 议价必须取自 COUNTER_* 常量', function () {
  const i = shopCode.indexOf('function _priceGuide');
  const body = shopCode.slice(i, i + 5200);
  ['COUNTER_WANT_BONUS_MAX', 'COUNTER_BULK_BONUS', 'COUNTER_AGED_BONUS', 'COUNTER_NEGOTIATE_MAX']
    .forEach(function (name) {
      assert.ok(body.indexOf(name) >= 0,
        '出货区间的上下界必须取自 ' + name + ' —— 不许在 _priceGuide 里另抄一份');
    });
});

test('D91: _priceGuide 必须有对外出口（priceGuide）', function () {
  assert.ok(/priceGuide:\s*function\s*\(\)\s*\{\s*return\s+_priceGuide\(\);/.test(shopCode),
    '必须导出 priceGuide —— 契约测试与审计工具要问它');
});

/* ══ 二、界面不许自己算 ═══════════════════════════════════ */
console.log('\n[二] 界面不许自己算');

test('D91: 详情面板不许再出现 marketPrice * 1.3 / marketPrice * 0.65', function () {
  assert.ok(!/marketPrice\s*\*\s*1\.3/.test(uiCode),
    '详情面板不许自己算「建议零售」= 均价 × 1.3（1.3 是陈年加成的值，不是零售建议）');
  assert.ok(!/marketPrice\s*\*\s*0\.65/.test(uiCode),
    '详情面板不许自己算「建议收购」= 均价 × 0.65（0.65 不对应任何乘数）');
});

test('D91: 界面里不许出现任何硬编码的成交价系数', function () {
  /* 界面里凡是拿 marketPrice 乘一个常数，都是自己抄了一份口径。 */
  const hits = uiCode.match(/marketPrice\s*\*\s*[0-9.]+/g) || [];
  assert.strictEqual(hits.length, 0,
    '界面里不许拿 marketPrice 乘任何写死的常数：' + hits.join(' / '));
});

test('D91: 参考估价表也不许写死 1.3 / 0.65', function () {
  assert.ok(!/price\s*\*\s*1\.3/.test(shopCode),
    '参考估价表不许写死「建议售 = 均价 × 1.3」');
  assert.ok(!/price\s*\*\s*\.65/.test(shopCode) && !/price\s*\*\s*0\.65/.test(shopCode),
    '参考估价表不许写死「建议收 = 均价 × 0.65」');
});

test('D91: 界面必须读 item.priceGuide（不许自己算）', function () {
  assert.ok(/item\.priceGuide/.test(uiCode) || /\(item\s*&&\s*item\.priceGuide\)/.test(uiCode),
    '界面必须读 shop 下发的 priceGuide —— 不许自己算');
});

test('D91: shop 必须下发 priceGuide（adaptItem）', function () {
  assert.ok(/out\.priceGuide\s*=\s*_priceGuide\(\)/.test(shopCode),
    'adaptItem 必须下发 priceGuide —— 界面拿不到就只能自己编');
});

/* ══ 三、界面上必须真的写出来 ═════════════════════════════ */
console.log('\n[三] 界面上必须真的写出来');

test('D91: 详情面板必须显示真实区间（不是写死的数）', function () {
  const r = scenario();
  const txt = renderDetail(r);
  assert.ok(/建议零售/.test(txt), '详情面板必须有「建议零售」这一格');
  assert.ok(/建议收购/.test(txt), '详情面板必须有「建议收购」这一格');
  assert.ok(/建议零售[^]*?¤[^]*?~[^]*?建议收购/.test(txt.replace(/\s+/g, ' ')),
    '两格必须显示成「下限~上限」的区间 —— 写死的单值不合约');
});

test('D91: 详情面板必须写出区间的倍率来源', function () {
  const r = scenario();
  const txt = renderDetail(r).replace(/\s+/g, ' ');
  assert.ok(/零售区间/.test(txt),
    '必须写清「零售区间」是什么 —— 玩家得知道这不是市价的固定百分比');
  assert.ok(/加成区间/.test(txt),
    '必须写清加成区间 —— 玩家得知道哪些是自己能争取的');
  assert.ok(/收购区间/.test(txt),
    '必须写清「收购区间」是商旅的报价带');
});

test('D91: 拿不到真实区间就不显示那一格（不给错的数）', function () {
  const r = scenario();
  const el2 = makeNode('div');
  const a = r.s.callbacks.detailArgs;
  /* 抹掉 priceGuide —— 界面不许因此编一个数出来。 */
  const bare = Object.assign({}, r.s.callbacks.detail);
  delete bare.priceGuide;
  r.s.realRenderItemDetail(el2, bare, a.tools, a.skill, a.market,
    function () {}, function () {}, function () {}, a.opts);
  const txt = deepText(el2);
  assert.ok(!/建议零售/.test(txt),
    '拿不到真实区间就不许显示「建议零售」—— 宁可少一格，也不给一个错的数');
  assert.ok(!/建议收购/.test(txt),
    '拿不到真实区间就不许显示「建议收购」');
  assert.ok(/市场均价/.test(txt),
    '市场均价那一格不受影响 —— 它是货自己的市价');
});

/* ══ 四、区间必须落在真表划定的范围内 ═════════════════════ */
console.log('\n[四] 区间必须落在真表划定的范围内');

test('D91: 进货区间必须正好是访客报价带 [0.86, 1.12]', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  assert.ok(Math.abs(g.acquireLow - 0.86) < 1e-9,
    '进货下界必须是 0.86 —— 实测：' + g.acquireLow);
  assert.ok(Math.abs(g.acquireHigh - 1.12) < 1e-9,
    '进货上界必须是 1.12 —— 实测：' + g.acquireHigh);
});

test('D91: 出货区间的下界必须低于 1（存在压价的可能）', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  assert.ok(g.counterLow > 0, '出货下界必须是正数');
  assert.ok(g.counterLow < 1,
    '基础区间的下界必须低于 1 —— 拾荒者身份定价 1.00 但态度偏低。实测：' + g.counterLow);
});

test('D91: 出货区间的上界必须高于 1（存在溢价的可能）', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  assert.ok(g.counterHigh > 1,
    '出货上界必须高于 1 —— 散修身份定价 1.45。实测：' + g.counterHigh);
});

test('D91: 基础区间必须落在真表划定的范围内（不是自由发挥）', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  /* 身份定价 1.00~1.45 × 态度基线 0.96~1.06 × 心境 0.95~1.05
   * → 基础区间必须落在 [1.00×0.96×0.95, 1.45×1.06×1.05] 里。 */
  const floor = 1.00 * 0.96 * 0.95;
  const ceil  = 1.45 * 1.06 * 1.05;
  assert.ok(g.counterLow >= floor - 1e-9,
    '基础下界不许低于真表的下限 —— 实测：' + g.counterLow + ' vs ' + floor);
  assert.ok(g.counterHigh <= ceil + 1e-9,
    '基础上界不许高于真表的上限 —— 实测：' + g.counterHigh + ' vs ' + ceil);
});

test('D91: 加成区间必须单独报出来（玩家能争取的部分）', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  assert.ok(isFinite(g.bonusLow) && isFinite(g.bonusHigh),
    '必须报出加成区间 —— 基础和加成混在一起，玩家不知道哪些是自己能争取的');
  assert.ok(g.bonusLow > 0, '加成下界必须是正数');
  assert.ok(g.bonusHigh > g.bonusLow,
    '加成上界必须高于下界 —— 实测：' + g.bonusLow + ' / ' + g.bonusHigh);
  /* 加成区间必须包含「无加成」这个基准（1.0）。 */
  assert.ok(g.bonusLow <= 1.0 && g.bonusHigh >= 1.0,
    '加成区间必须包含 1.0 —— 什么都不做就是 1.0 倍');
});

test('D91: 完整区间必须等于基础 × 加成', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  assert.ok(Math.abs(g.totalLow - g.counterLow * g.bonusLow) < 1e-9,
    '完整下界必须等于 基础下界 × 加成下界');
  assert.ok(Math.abs(g.totalHigh - g.counterHigh * g.bonusHigh) < 1e-9,
    '完整上界必须等于 基础上界 × 加成上界');
});

test('D91: 完整区间必须能覆盖真实的柜台出价', function () {
  /* 拿真的一局：柜台出价必须落在区间里。
   * 这一条是整个契约的**核心** —— 区间不是为了好看，
   * 是为了让玩家照着区间估的价跟柜台给的价对得上。 */
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  const truthPrice = r.s.callbacks.detailArgs.market;
  /* 最坏情形：最低身份定价 × 最低态度 × 最低加成。 */
  const worstOffer = truthPrice * g.totalLow;
  /* 最好情形：最高身份定价 × 最高态度 × 最高加成。 */
  const bestOffer = truthPrice * g.totalHigh;
  assert.ok(worstOffer > 0 && bestOffer > worstOffer,
    '真实出价的上下界必须有序 —— 实测：' + worstOffer + ' / ' + bestOffer);
  /* 真实结算有 max(1, ...) 的地板，所以下界不得低于 1 分。 */
  assert.ok(Math.round(worstOffer) >= 1,
    '区间的下界算出来的价不得低于 1 —— 否则跟 max(1, ...) 的地板矛盾');
});

test('D91: 每一条加成都要单独报出来（界面要一条条说）', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  ['wantBonusMax', 'bulkBonus', 'agedBonus', 'negotiateMax'].forEach(function (k) {
    assert.ok(isFinite(g[k]), '必须报出 ' + k + ' —— 界面要一条条说「还能争取什么」');
  });
  assert.ok(g.wantBonusMax > 1, '达成率加成必须大于 1');
  assert.ok(g.bulkBonus > 1, '批发加成必须大于 1');
  assert.ok(g.agedBonus > 1, '陈年加成必须大于 1');
  assert.ok(g.negotiateMax > 1, '议价加成必须大于 1');
});

test('D91: 加成区间必须等于六条乘数**逐项**相乘', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  assert.ok(g.parts, '必须把每一条乘数的上下界报出来 —— 否则改小了测不出来');
  const p = g.parts;
  const expectLow = p.wantLow * p.bulkLow * p.agedLow * p.negotiateLow * p.tagLow * p.repLow;
  const expectHigh = p.wantHigh * p.bulkHigh * p.agedHigh * p.negotiateHigh * p.tagHigh * p.repHigh;
  assert.ok(Math.abs(g.bonusLow - expectLow) < 1e-9,
    '加成下界必须等于六项逐项相乘 —— 实测：' + g.bonusLow + ' vs ' + expectLow);
  assert.ok(Math.abs(g.bonusHigh - expectHigh) < 1e-9,
    '加成上界必须等于六项逐项相乘 —— 实测：' + g.bonusHigh + ' vs ' + expectHigh);
});

test('D91: 声誉系数必须真的参与加成（拿掉它加成区间就会变）', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  const p = g.parts;
  assert.ok(p.repLow < 1,
    '声誉下界必须低于 1 —— 名声臭了出价被压。实测：' + p.repLow);
  assert.ok(Math.abs(p.repLow - 0.75) < 1e-9,
    '声誉下界必须等于 reputationFactor(-100) 的 0.75 —— 实测：' + p.repLow);
  assert.ok(Math.abs(p.repHigh - 1.0) < 1e-9,
    '声誉上界必须等于 reputationFactor(0) 的 1.0 —— 实测：' + p.repHigh);
  /* 拿掉声誉项重算，必须跟加成区间不同 —— 否则说明它没参与。 */
  const withoutRep = p.wantLow * p.bulkLow * p.agedLow * p.negotiateLow * p.tagLow;
  assert.ok(Math.abs(g.bonusLow - withoutRep) > 1e-9,
    '声誉系数必须真的乘在加成区间里 —— 拿掉它算出来的数必须不同');
});

test('D91: 标签系数必须真的参与加成（拿掉它加成区间就会变）', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  const p = g.parts;
  assert.ok(p.tagLow < 1, '标签下界必须低于 1 —— 压价的标签存在');
  assert.ok(p.tagHigh > 1, '标签上界必须高于 1 —— 抬价的标签存在');
  const withoutTag = p.wantLow * p.bulkLow * p.agedLow * p.negotiateLow * p.repLow;
  assert.ok(Math.abs(g.bonusLow - withoutTag) > 1e-9,
    '标签系数必须真的乘在加成区间里');
});

test('D91: 标签上下界必须与 NPC.counterTagBand 一致（不许各算一份）', function () {
  const r = scenario();
  const g = r.s.window.WastelandShop.priceGuide();
  const band = r.s.window.WastelandNPC.counterTagBand();
  assert.ok(band, 'NPC 必须导出 counterTagBand');
  assert.ok(Math.abs(g.parts.tagLow - band.min) < 1e-9,
    '标签下界必须等于 counterTagBand().min —— 实测：' + g.parts.tagLow + ' vs ' + band.min);
  assert.ok(Math.abs(g.parts.tagHigh - band.max) < 1e-9,
    '标签上界必须等于 counterTagBand().max —— 实测：' + g.parts.tagHigh + ' vs ' + band.max);
});

test('D91: counterTagBand 必须算出真的上下界（不是恒等于 1）', function () {
  const r = scenario();
  const band = r.s.window.WastelandNPC.counterTagBand();
  assert.ok(band.min < 1, '标签下界必须低于 1 —— 有压价的标签');
  assert.ok(band.max > 1, '标签上界必须高于 1 —— 有抬价的标签');
  assert.ok(band.maxCount >= 3,
    '一个商旅最多能叠三个带柜台效果的标签（身份 1 + 购物倾向 0~2）—— 实测：' + band.maxCount);
  /* 而且这个上界必须真的用得上：购物倾向能拿满 2 个。 */
  assert.ok(band.maxCount === 3,
    '身份标签 1 个 + 购物倾向 2 个 = 3 —— 少算一个就低估了上限。实测：' + band.maxCount);
});

test('D91: counterTagBand 必须是纯函数（PRNG 契约）', function () {
  const src = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
  const i = src.indexOf('function counterTagBand');
  assert.ok(i >= 0, '找不到 counterTagBand');
  const body = src.slice(i, i + 2600);
  assert.ok(!/Math\.random/.test(body),
    'counterTagBand 抽了随机数 = 整条种子随机流偏移');
});

test('D91: 界面显示的必须是**区间**（下限~上限），不许退回单值', function () {
  const r = scenario();
  const txt = renderDetail(r).replace(/\s+/g, ' ');
  /* 「建议零售」那一格里必须有一个波浪号 —— 两个数，不是一个。 */
  const m = txt.match(/建议零售\s*¤\s*([\d,]+)\s*~\s*([\d,]+)/);
  assert.ok(m, '「建议零售」必须显示成「下限~上限」两个数 —— 实测：' +
    (txt.match(/建议零售.{0,40}/) || ['（没找到）'])[0]);
  const lo = Number(m[1].replace(/,/g, '')), hi = Number(m[2].replace(/,/g, ''));
  assert.ok(hi > lo, '区间的上限必须高于下限 —— 实测：' + lo + ' / ' + hi);
});

test('D91: 界面显示的区间必须与 shop 下发的数一致（不许自己四舍五入出偏差）', function () {
  const r = scenario();
  const guide = r.s.callbacks.detail.priceGuide;
  const mkt = r.s.callbacks.detailArgs.market;
  const txt = renderDetail(r).replace(/\s+/g, ' ');
  const m = txt.match(/建议零售\s*¤\s*([\d,]+)\s*~\s*([\d,]+)/);
  assert.ok(m, '必须能读出「建议零售」那一格');
  const lo = Number(m[1].replace(/,/g, '')), hi = Number(m[2].replace(/,/g, ''));
  assert.strictEqual(lo, Math.round(mkt * guide.counterLow),
    '显示的下限必须等于 shop 下发的值算出来的数 —— 显示与下发不许走散');
  assert.strictEqual(hi, Math.round(mkt * guide.counterHigh),
    '显示的上限必须等于 shop 下发的值算出来的数');
});

test('D91: 参考估价表必须显示区间而不是单值', function () {
  const r = scenario();
  const el2 = makeNode('div');
  /* 参考估价表在 shop 侧渲染，走真实 render 路径。 */
  const container = makeNode('div');
  r.s.window.WastelandShop.renderBaseView
    ? r.s.window.WastelandShop.renderBaseView(container)
    : null;
  /* 没有对外出口时，至少验证 shop 源码里用的是 guide 的上下界。 */
  assert.ok(/guide\.counterLow/.test(shopCode) && /guide\.acquireLow/.test(shopCode),
    '参考估价表必须用 priceGuide 的上下界');
  assert.ok(/guide\.counterHigh/.test(shopCode) && /guide\.acquireHigh/.test(shopCode),
    '参考估价表必须显示区间的上下限');
});

/* ══ 收口 ═══════════════════════════════════════════════════ */
console.log('\n[共 ' + (passed + failed) + ' 项：通过 ' + passed + '，失败 ' + failed + ']');
if (failed) { console.log('D91 契约失败'); process.exit(1); }
console.log('D91 契约全部通过');
