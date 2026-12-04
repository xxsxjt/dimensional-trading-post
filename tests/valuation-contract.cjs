require('./lib/test-read-gate.cjs');
/* 界门交易行 · 估值一致性契约回归（缺陷 D50 / D51）
 *
 * ── D50：computePrice 的纯度分支漏掉 genuineMult ─────────────
 *
 * computePrice 有两条分支：
 *   纯度分支（puritySystem）：basePrice * purityMult * coeff * brandMult
 *   普通分支：              basePrice * qualityMult * coeff * genuineMult * brandMult
 *
 * 「仿品只值 0.35 倍」是全局一条约定，但纯度分支**没有乘 genuineMult** ——
 * 于是 30 个带 puritySystem 的 sku（water / alcohol / chemical 三个大类
 * 的每一件）仿品和真货**一个价**。
 *
 * 这不是某条规则的例外，是同一条规则写漏了半边。
 *
 * ── D51：参考估价面板按 computePrice 标价 ────────────────────
 *
 * D41 修过「货架标价 / 柜台出价 / 详情面板均价」三处，
 * 但**漏了「参考估价」面板**（仓库下方那张「货物 / 均价 / 建议售 / 建议收」表）。
 *
 * 那里用的是裸的 computePrice，于是仿品的均价只有同款真货的三成，
 * 同一张表里并排显示：
 *
 *   铁锭1kg   20  26  13     ← 真货
 *   铁锭1kg    7   9   5     ← 仿品
 *
 * 玩家扫一眼表格就知道自己手上哪件是假的 —— 鉴定白送。
 *
 * 用法：node tests/valuation-contract.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

let passed = 0, failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name);
    console.log('    ' + (e && e.message ? e.message : e));
    if (e && e.stack) {
      console.log('    ' + e.stack.split('\n').slice(1, 4).join('\n    '));
    }
  }
}

/* ══ 沙箱 ═══════════════════════════════════════════════════ */
function makeNode(tag) {
  const listeners = {}, classes = new Set();
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'', textContent:'',
    appendChild(child){this.children.push(child);return child;},
    addEventListener(type,cb){(listeners[type]||(listeners[type]=[])).push(cb);},
    setAttribute(key,value){this.attributes[key]=String(value);},
    getAttribute(key){return this.attributes[key]||null;},
    querySelectorAll(){return [];}, remove(){}, focus(){}
  };
  node.classList = {
    add(v){classes.add(v);node.className=[...classes].join(' ');},
    remove(v){classes.delete(v);node.className=[...classes].join(' ');},
    contains(v){return classes.has(v);},
    toggle(v,force){const en=force==null?!classes.has(v):!!force;en?classes.add(v):classes.delete(v);
      node.className=[...classes].join(' ');return en;}
  };
  return node;
}
const modules = ['wasteland-core','wasteland-npc','wasteland-shop'];

function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const DEFAULT_SEED = 0x5eed1e;

function createSession(seed, rnd) {
  const values = new Map(Object.entries(seed||{})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    body: makeNode('body'),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage:{
    getItem:k=>values.get(k)||null, setItem:(k,v)=>values.set(k,String(v)), removeItem:k=>values.delete(k)}};
  const ui = {
    renderGrid(n,d,cb){callbacks.grid=cb;callbacks.gridData=d;},
    renderCounter(n,d,cb){callbacks.counter=cb;callbacks.counterData=d;},
    renderMarketBoard(n,d){callbacks.market=d;},
    renderItemDetail(n,d,cb,skill,price,rot,app){callbacks.detail={item:d,skill:skill,price:price,onAppraise:app};},
    renderAuction(n,d,cb){callbacks.auction={data:d,cb};},
    renderMarketTicker(){}, renderBaseView(n,d,cb,o){callbacks.base=d;callbacks.baseOpts=o;},
    renderEventLog(n,d,a){callbacks.events=d;callbacks.archive=a;},
    renderContacts(n,d,o,cb){callbacks.contacts={data:d,offers:o,cb};},
    renderNpcQueue(n,d,cb){callbacks.queue={data:d,cb};},
    renderMachineZone(n,d,cb){callbacks.machines={data:d,cb};},
    renderDispatchPanel(n,d,cb){callbacks.dispatch=d;},
    renderWorldPicker(n,d,cb){callbacks.worlds={data:d,cb};},
    renderLootClaim(n,i,cb){callbacks.loot={items:i,cb};}
  };
  window.WastelandUI = ui;
  const math = Object.create(Math);
  math.random = rnd || makeRnd(DEFAULT_SEED);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of modules) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks, rnd: math.random,
    core(){ return window.WastelandCore; },
    state(){ return window.WastelandShop.getState(); }
  };
}

function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}

function deepText(node) {
  if (!node) return '';
  return [node.textContent || '', ...(node.children || []).map(deepText)].filter(Boolean).join(' ');
}

/* 把参考估价面板拆成「行」。
 *
 * 不能用正则去文本里刨数字 —— 货名本身就带数字（「铁锭**1**kg」），
 * 抓到的第一个数字是货名里的，不是均价。
 * 而且沙箱的 innerHTML='' 不会真的清 children（那是浏览器的行为），
 * 渲染几次就会叠几张表 —— 所以取**最后一张** tbody。
 */
function panelRows(panel) {
  if (!panel) return [];
  /* 面板的子节点是 <table>，table 下面才是 thead / tbody。
   * 而且沙箱的 innerHTML='' 不会真的清 children ——
   * 渲染几次就会叠好几张表，所以取**最后一张**。 */
  const tables = (panel.children || []).filter(function (c) { return c.tag === 'table'; });
  const table = tables[tables.length - 1];
  if (!table) return [];
  const tbody = (table.children || []).filter(function (c) { return c.tag === 'tbody'; })[0];
  if (!tbody) return [];
  return (tbody.children || []).map(function (tr) {
    const tds = (tr.children || []).filter(function (c) { return c.tag === 'td'; });
    return {
      name: deepText(tds[0] || null),
      price: Number(deepText(tds[1] || null)),
      sell:  Number(deepText(tds[2] || null)),
      buy:   Number(deepText(tds[3] || null))
    };
  });
}

function readSrc(file) {
  return fs.readFileSync(path.join(root, 'src', file), 'utf8');
}

/* 放一件指定 SKU 的货进仓库，返回那件货的 id。 */
function stockOne(st, core, skuId, opts) {
  const o = opts || {};
  const item = core.createItem(skuId, {
    quality: o.quality == null ? 3 : o.quality,
    genuine: o.genuine == null ? true : o.genuine,
    origin: o.origin || 'trade',
    appraised: o.appraised,
    appraisal: o.appraisal
  });
  for (let row = 0; row < st.grid.rows; row++) {
    for (let col = 0; col < st.grid.cols; col++) {
      if (core.canPlace(st.grid, item, col, row)) {
        core.place(st.grid, item, col, row);
        return item.id;
      }
    }
  }
  return null;
}

/* ══ D50：纯度分支必须也乘 genuineMult ═════════════════════ */

test('D50: the catalog actually contains purity-system items (the test is not vacuous)', function () {
  const s = createSession();
  const catalog = s.core().ITEM_CATALOG || {};
  const puritySkus = Object.keys(catalog).filter(function (id) { return catalog[id].puritySystem; });
  assert.ok(puritySkus.length > 0,
    'there must be purity-system items, otherwise D50 cannot be reproduced');
  /* 三个大类都要在里头 —— 水、酒、化学品。 */
  const cats = {};
  puritySkus.forEach(function (id) { cats[catalog[id].category] = true; });
  ['water', 'alcohol', 'chemical'].forEach(function (cat) {
    assert.ok(cats[cat], 'the ' + cat + ' category must contain purity-system items');
  });
});

test('D50: a fake purity-system item is worth less than a genuine one', function () {
  const s = createSession();
  const core = s.core();
  const market = s.state().market;
  const catalog = core.ITEM_CATALOG || {};
  const puritySkus = Object.keys(catalog).filter(function (id) { return catalog[id].puritySystem; });
  const offenders = [];
  puritySkus.forEach(function (id) {
    const opts = {origin: 'test', quality: 3, purity: 3};
    const real = core.computePrice(market, core.createItem(id, Object.assign({}, opts, {genuine: true})));
    const fake = core.computePrice(market, core.createItem(id, Object.assign({}, opts, {genuine: false})));
    if (!(fake < real)) offenders.push(id + ' (real ¤' + real + ', fake ¤' + fake + ')');
  });
  assert.equal(offenders.length, 0,
    'every purity-system item must discount a fake: ' + offenders.join(', '));
});

test('D50: every catalog item discounts a fake by exactly the 0.35 factor', function () {
  const s = createSession();
  const core = s.core();
  const market = s.state().market;
  const catalog = core.ITEM_CATALOG || {};
  const offenders = [];
  Object.keys(catalog).forEach(function (id) {
    const def = catalog[id];
    const opts = {origin: 'test', quality: 3};
    if (def.puritySystem) opts.purity = 3;
    const real = core.computePrice(market, core.createItem(id, Object.assign({}, opts, {genuine: true})));
    const fake = core.computePrice(market, core.createItem(id, Object.assign({}, opts, {genuine: false})));
    /* 口径：仿品 = round(真货 * 0.35)。
     * 允许 ±1 的取整误差（两次 Math.round 叠加）。 */
    if (Math.abs(fake - Math.round(real * 0.35)) > 1) {
      offenders.push(id + ' (real ¤' + real + ', fake ¤' + fake + ')');
    }
  });
  assert.equal(offenders.length, 0,
    'the fake discount must be uniform across the whole catalog: ' + offenders.join(', '));
});

test('D50: the purity branch and the normal branch use the same genuine factor', function () {
  /* 静态护栏：genuineMult 必须被提到分支**之前**，
   * 否则两条路径随时可能再走散（这正是 D50 的形状）。 */
  const src = readSrc('wasteland-core.js');
  const fn = src.slice(src.indexOf('function computePrice'));
  const chunk = fn.slice(0, fn.indexOf('\n  }'));
  const genuineAt = chunk.indexOf('genuineMult');
  const purityAt = chunk.indexOf('if(item.puritySystem)');
  assert.ok(genuineAt > 0 && purityAt > 0, 'computePrice must declare both');
  assert.ok(genuineAt < purityAt,
    'the genuine factor must be computed before the purity branch, so both paths share it');
});

/* ══ D51：参考估价面板不许泄底 ═════════════════════════════ */

test('D51: the reference price panel prices a fake on the genuine scale', function () {
  const s0 = createSession();
  const core = s0.core();
  let id = null;
  const s = rewrite(s0, function (st) {
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: false, quality: 3});
  });
  assert.ok(id, 'the fake item must be placed');

  s.nodes.get('wl-switch-shop').onclick();
  const rows = panelRows(s.nodes.get('wl-price-panel'));
  assert.ok(rows.length > 0, 'the reference panel must have rows');

  const row = rows.filter(function (r) { return r.name.indexOf('铁锭1kg') !== -1; })[0];
  assert.ok(row, 'the fake item must be listed: ' + JSON.stringify(rows));

  const market = s.state().market;
  const fakePrice = core.computePrice(market,
    core.createItem('iron_ingot_1kg', {quality: 3, genuine: false, origin: 'trade'}));
  const fairPrice = core.computePrice(market,
    core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'}));

  assert.ok(row.price > fakePrice * 1.2,
    'the reference panel must not show the discounted fake price (shown ¤' + row.price +
    ', fake ¤' + fakePrice + ', fair ¤' + fairPrice + ')');
  assert.ok(Math.abs(row.price - fairPrice) <= 1,
    'the reference panel must show the genuine-scale price (shown ¤' + row.price +
    ', fair ¤' + fairPrice + ')');
});

test('D51: the reference panel shows the same price for a fake and a genuine twin', function () {
  /* 同一张表里并排摆一件真货和一件同款仿品 ——
   * 如果面板按 computePrice 标价，两行的均价会一高一低，
   * 玩家一眼就看出哪件是假的。 */
  const s0 = createSession();
  const core = s0.core();
  const s = rewrite(s0, function (st) {
    stockOne(st, core, 'iron_ingot_1kg', {genuine: true, quality: 3});
    stockOne(st, core, 'iron_ingot_1kg', {genuine: false, quality: 3});
  });
  s.nodes.get('wl-switch-shop').onclick();
  const rows = panelRows(s.nodes.get('wl-price-panel'));
  const iron = rows.filter(function (r) { return r.name.indexOf('铁锭1kg') !== -1; });
  assert.ok(iron.length >= 2,
    'both items must show up in the reference panel: ' + JSON.stringify(rows));
  const prices = iron.map(function (r) { return r.price; });
  const distinct = Array.from(new Set(prices));
  assert.equal(distinct.length, 1,
    'a fake and a genuine twin must be priced identically in the reference panel, got: ' +
    JSON.stringify(prices));
});

test('D51: the reference panel uses the genuine-scale price helper', function () {
  /* 静态护栏：面板必须走 _genuineScalePrice，
   * 不许直接用 computePrice（那正是泄底的根源）。
   *
   * 判据不是「有没有出现 computePrice」——
   * 正确的写法本来就要用：
   *     item.genuine === false ? _genuineScalePrice(item) : Core.computePrice(...)
   * 判据是「**假货分支**有没有被绕过」：
   * 只要 panel 里有 computePrice，就必须有 genuine === false 的守卫，
   * 并且假货那一支走的是 _genuineScalePrice。 */
  const src = readSrc('wasteland-shop.js');
  const fn = src.slice(src.indexOf('function _renderPricePanel'));
  const chunk = fn.slice(0, fn.indexOf('\n  }'));
  assert.ok(/_genuineScalePrice/.test(chunk),
    'the reference panel must price counterfeits on the genuine scale');
  assert.ok(/genuine\s*===\s*false/.test(chunk),
    'the reference panel must branch on the counterfeit flag');

  /* 假货分支必须落在 _genuineScalePrice 上，而不是裸的 computePrice。
   * 写法是三元的，而且 `?` 与 `:` 各自换行（项目里的缩进风格），
   * 所以正则要允许跨行。 */
  const ternary = chunk.match(
    /genuine\s*===\s*false\s*\?([\s\S]*?):([\s\S]*?);/);
  assert.ok(ternary,
    'the reference panel must price counterfeits through a ternary guard: ' + chunk.slice(0, 400));
  assert.ok(/_genuineScalePrice/.test(ternary[1]),
    'the counterfeit branch must use _genuineScalePrice, got: ' + ternary[1].trim());
  assert.ok(/Core\.computePrice/.test(ternary[2]),
    'the genuine branch must use computePrice, got: ' + ternary[2].trim());
});

test('D51: the panel helper is shared with the detail panel', function () {
  /* 详情面板和参考估价面板必须用**同一个**口径 ——
   * 两处各算各的，早晚有一处会走散。 */
  const src = readSrc('wasteland-shop.js');
  const helper = src.slice(src.indexOf('function _genuineScalePrice'));
  assert.ok(helper.indexOf('Core.computePrice(state.market, twin)') !== -1,
    'the genuine-scale helper must recompute with genuine=true');
  assert.ok(/genuine:\s*true/.test(helper),
    'the helper twin must be marked genuine');
});

/* ══ 收口 ═══════════════════════════════════════════════════ */
console.log('');
console.log('passed ' + passed + ', failed ' + failed);
if (failed) process.exit(1);
