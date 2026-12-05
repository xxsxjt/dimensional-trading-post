/* 探针 D91：详情面板的「建议零售 / 建议收购」是**两个写死的数**，
 * 而柜台出价是**八个乘数**的产物 —— 两边对不上。
 *
 * 详情面板的价格块（src/wasteland-ui.js）：
 *
 *   [
 *     { label: '市场均价', value: marketPrice,                    color: PHOSPHOR },
 *     { label: '建议零售', value: Math.round(marketPrice * 1.3),  color: AMBER },
 *     { label: '建议收购', value: Math.round(marketPrice * 0.65), color: PHOSPHOR_DIM },
 *   ]
 *
 * 而柜台出价（src/wasteland-shop.js 的 evaluateCounterOffer）是：
 *
 *   cs.offer = max(1, min(npc.budget, round(totalValue * multiplier)))
 *
 *   multiplier = npc.premium          ① 角色定价基线（1.00~1.45）
 *                * cs.attitude         ② 角色态度基线 × 当日心情（±5%）
 *                * wantBonus           ③ 清单达成率加成（1.00~1.30）
 *                * bulkBonus           ④ 整单凑齐的批发加成（×1.25）
 *                * agedBonus           ⑤ 陈年酒加成（×1.30）
 *                * negotiateBonus      ⑥ 议价技能加成（1.00~1.06）
 *                * tagBonus.multiplier ⑦ 标签系数（D74 已可见）
 *                * repFactor           ⑧ 声誉系数（D62 已可见）
 *
 *   而 totalValue 又是**按件**算的：
 *   truthPrice × 按件折价（真 1.0 / 假 0.35 / 看不准 0.75）
 *
 * 于是详情面板上那两个「建议」数：
 *   · 与真实出价**没有任何关系**（乘数里根本没有 1.3 / 0.65 这两个）；
 *   · 写在**界面**里（不是 shop 下发的）—— 抄了一份口径；
 *   · 玩家照着「建议收购 ¤X」摆货，结果柜台给的是另一个数。
 *
 * 具体地说：1.3 这个数其实**是**陈年加成的值（COUNTER_AGED_BONUS = 1.30），
 * 0.65 也不对应任何乘数（最接近的是 npc.premium 的下限 1.00 与
 * wantBonus 的 1.00~1.30 组合）——
 * 也就是说这两个数是**误用**了别处的常量语义，
 * 在玩家的账本上写下了一个假的承诺。
 *
 * 跑法：node tools/probe/detail-price-suggestion-divergence-probe.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..', '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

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
const SEED = 0xD91;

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
  math.random = rnd || makeRnd(SEED);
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

/* 一局：一件货、眼力拉满。 */
function scenario() {
  const s = loadShop(undefined, makeRnd(SEED));
  const values = s.values;
  const live = s.state();
  const core = s.core();
  Object.keys(live.grid.items).forEach(function (id) { core.remove(live.grid, id); });
  const item = core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'});
  let placed = false;
  for (let row = 0; row < live.grid.rows && !placed; row++) {
    for (let col = 0; col < live.grid.cols && !placed; col++) {
      if (core.canPlace(live.grid, item, col, col)) { core.place(live.grid, item, col, col); placed = true; }
    }
  }
  assert.ok(placed, '货必须放得进仓库');
  live.playerSkill = live.playerSkill || {};
  live.playerSkill.identify = live.playerSkill.identify || {};
  ['material','misc','water','food','medicine','tech','equipment','tobacco','alcohol','chemical','illegal']
    .forEach(function (c) { live.playerSkill.identify[c] = 100; });
  live.gold = 1000000;
  values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: values.get(SAVE_KEY)}, makeRnd(SEED));
  const id = Object.values(s2.state().grid.items)[0].item.id;
  s2.callbacks.grid.onSelect(id);
  return {s: s2, id: id};
}

console.log('=== D91 探针：详情面板的建议价与真实柜台价对不上 ===\n');

console.log('[一] 详情面板上写的三个数');
{
  const r = scenario();
  const el2 = makeNode('div');
  const dargs = r.s.callbacks.detailArgs;
  r.s.realRenderItemDetail(el2, r.s.callbacks.detail, dargs.tools, dargs.skill, dargs.market, null,
    function () {}, function () {}, dargs.opts);
  const txt = deepText(el2);
  console.log('  面板文字（价格块附近）：',
    txt.replace(/\s+/g, ' ').match(/市场均价.{0,120}/)?.[0] || txt.slice(0, 300));
  const m = txt.match(/市场均价\D*([\d,]+)[\s\S]*?建议零售\D*([\d,]+)[\s\S]*?建议收购\D*([\d,]+)/);
  if (m) {
    const avg = Number(m[1].replace(/,/g, ''));
    const retail = Number(m[2].replace(/,/g, ''));
    const buy = Number(m[3].replace(/,/g, ''));
    console.log('  均价=' + avg + ' 建议零售=' + retail + ' 建议收购=' + buy);
    console.log('  零售/均价 = ' + (retail / avg).toFixed(3));
    console.log('  收购/均价 = ' + (buy / avg).toFixed(3));
  }
}

console.log('\n[二] 柜台真实出价是多少');
{
  const r = scenario();
  const Shop = r.s.window.WastelandShop;
  /* 摆一个商旅上台，把这件货摆上柜台，看真实出价。 */
  r.s.state().todayNPCs = [{
    id: 'npc_x', name: '测试商旅', label: '测试商旅', role: 'trader',
    budget: 1000000, premium: 1.0, attitude: 1.0,
    wants: [{category: 'material', qty: 8}], excludeCategories: [],
    offers: [], activated: false, dispatched: false, tags: [], faction: '中立'
  }];
  Shop.getState();
  /* 重新载入带商旅的存档 */
  const live = r.s.state();
  live.todayNPCs = [{
    id: 'npc_x', name: '测试商旅', label: '测试商旅', role: 'trader',
    budget: 1000000, premium: 1.0, attitude: 1.0,
    wants: [{category: 'material', qty: 8}], excludeCategories: [],
    offers: [], activated: false, dispatched: false, tags: [], faction: '中立'
  }];
  r.s.values.set(SAVE_KEY, JSON.stringify(live));
  const r2 = loadShop({[SAVE_KEY]: r.s.values.get(SAVE_KEY)}, makeRnd(SEED));
  const Shop2 = r2.window.WastelandShop;
  r2.callbacks.queue.cb.onActivate('npc_x');
  const id = Object.values(r2.state().grid.items)[0].item.id;
  /* 摆上柜台 —— 走真路径（onDrop 那条）。 */
  r2.callbacks.grid.cb ? r2.callbacks.grid.cb.onDrop({itemId: id}) : null;
  const cs = r2.state().counterState;
  console.log('  柜台状态 offer =', cs.offer);
  console.log('  八项分解 =', JSON.stringify(cs.priceBreakdown));
}

console.log('\n[三] 源码里的两个写死的数');
{
  const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
  const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
  const hits = uiSrc.match(/marketPrice\s*\*\s*[\d.]+/g) || [];
  console.log('  界面里 marketPrice * X 的写法：', hits.length ? hits.join(' / ') : '（无）');
  console.log('  shop 下发这两个「建议」数了吗？',
    /suggestRetail|suggestBuy|retailPrice|buyPrice/.test(shopSrc) ? '下了' : '没下 —— 界面自己算的');
  console.log('  shop 里有对应的常量吗？',
    /RETAIL.*=|BUY.*=|SUGGEST.*=/.test(shopSrc) ? '有' : '没有 —— 1.3 / 0.65 是界面里的孤儿');
}

console.log('\n[四] 这两个数对应的是谁');
{
  const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
  const m = shopSrc.match(/COUNTER_AGED_BONUS\s*=\s*([\d.]+)/);
  console.log('  COUNTER_AGED_BONUS（陈年加成）=', m ? m[1] : '??');
  console.log('  → 界面上的 1.3 其实是**陈年酒加成**的值，被当成了「零售建议」');
  const m2 = shopSrc.match(/COUNTER_PREMIUM_DEFAULT\s*=\s*([\d.]+)/);
  console.log('  COUNTER_PREMIUM_DEFAULT（身份定价兜底）=', m2 ? m2[1] : '??');
  console.log('  → 而 0.65 不对应任何乘数（最接近的是身份定价 1.00 与达成率 1.00~1.30）');
}

console.log('\n=== 收口 ===');
console.log('当前: 详情面板的建议零售 / 建议收购是界面自己写死的两个数');
console.log('结果: 与真实柜台出价（八个乘数 × 按件折价）对不上 —— 玩家照着它摆货，柜台给的是另一个数');
console.log('下一步: 这两个数要么由 shop 下发（真口径），要么就别在界面上写');
