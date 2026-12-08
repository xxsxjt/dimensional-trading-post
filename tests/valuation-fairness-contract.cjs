require('./lib/test-read-gate.cjs');
/* 界门交易行 · 估值公平性契约回归（缺陷 D52 / D53 / D54）
 *
 * ── D52：柜台的假货折价是**整笔交易一个系数**，真货被连坐 ──────
 *
 * evaluateCounterOffer 以前这么写：
 *   var fakePenalty = 1.0;                        ← 全局一个系数
 *   wantedItems.forEach(function (item) {
 *     if (item.genuine === false && verdict === 'fake') {
 *       fakePenalty = Math.min(fakePenalty, 0.35);
 *     } else if (verdict === 'uncertain') {
 *       fakePenalty = Math.min(fakePenalty, 0.75);
 *     }
 *   });
 *   cs.offer = round(totalValue * multiplier);   ← multiplier 里含 fakePenalty
 *
 * 而 totalValue 是**所有件的总和**。
 * 于是 fakePenalty 实际上是「整笔一个系数」：
 *
 *   3 件真货 + 1 件仿品 → totalValue = 4 件的真货价 → 整笔 × 0.35
 *   → 3 件真货也只拿到三成。
 *
 * 探针实测（铁锭1kg 单价 ¤20）：
 *   3 件真货         出价 ¤81   （60 × 1.0）
 *   3 真 + 1 件仿品  出价 ¤38   （80 × 0.35）← 真货白掉 65%
 *   3 真 + 2 件仿品  出价 ¤43   （100 × 0.35）
 *
 * 后果不只是少赚，还把核心动作做反了：
 *   玩家鉴出一件仿品 → 整笔被压到 0.35 → 他**宁愿不查**，
 *   因为不查的话 fakePenalty 根本不生效。
 *   「先查再卖」这个赌注被设计成了不该做的事。
 *
 * 修法：折价**按件**算，乘进这一件的估值里再累加。
 *   鉴出是假 → 这件只值三成
 *   看不准   → 这件打七五折
 *   没鉴过   → 一分不少
 *
 * ── D53：「他不收的货」那条分支还在泄底 ──────────────────────
 *
 * excludedItems 以前按 Core.computePrice × 0.2 入账，
 * 而 computePrice 对仿品只给 0.35 倍：
 *   真货 ¤5   仿品 ¤2
 * 玩家没查过任何东西，光看对方的开价就知道这件是仿品。
 *
 * D41 把货架标价、柜台出价、详情面板均价、参考估价表都改成了真货口径，
 * 唯独漏了这一条 —— 封堵是漏的。
 *
 * 修法：按真货口径再乘两成。两成是「他不肯收」的代价，
 * 不是「这是仿品」的代价。
 *
 * ── D54：可变现资产的口径两头都错，而它决定玩家生死 ──────────
 *
 * _liquidValue 以前用 Core.computePrice：
 *   · 未鉴定的仿品 → 报 0.35 × 真货价，但它能摆上台、能卖到全额；
 *   · 已鉴出是仿品（算数）的货 → 报 0.35 × 真货价，
 *     但它**根本摆不上柜台**（handleCounterDrop 会拦），一分钱变不出来。
 *
 * 而 coverable = liquid >= owed 直接决定玩家「还撑得住」还是「没救了」。
 *
 * 修法：按「真能变现」算：
 *   算数且鉴出是假 → 0（卖不掉）
 *   其余 → 真货口径价
 *
 * 用法：node tests/valuation-fairness-contract.cjs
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
    renderItemDetail(n,d,cb,skill,price,rot,app,reappraise,opts){
      callbacks.detail={item:d,skill:skill,price:price,onAppraise:app,onReappraise:reappraise,opts:opts};},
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

/* getState() 是深拷贝 —— 要改活状态只能写存档再重载。 */
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}

/* 放一件指定 SKU 的货进仓库。返回那件货的 id。
 *
 * 【别用 water_cup / 食物类】
 *   生存层（v0.1 缺口 V1）每天结算会从仓库里**取用**一件 food 与一件 water。
 *   水杯属于 water 品类 —— 它会被吃掉，仓库就空了，
 *   「资产盖不住债 → 熬满一个收租周期」这条时间线就断了
 *   （货先没了，店可能因为别的理由更早关门）。
 *   杂项类不会被取用，仓库件数的变化只可能来自交易。 */
function stockOne(st, core, skuId, opts) {
  const o = opts || {};
  const item = core.createItem(skuId, {
    quality: o.quality == null ? 1 : o.quality,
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

function setEye(st, skill) {
  if (!st.playerSkill) st.playerSkill = {identify:{}, negotiate:0, health:100};
  if (!st.playerSkill.identify) st.playerSkill.identify = {};
  ['material','misc','water','food','medicine','tech','equipment','tobacco','alcohol',
   'chemical','illegal'].forEach(function (cat) { st.playerSkill.identify[cat] = skill; });
}

function readSrc(file) {
  return fs.readFileSync(path.join(root, 'src', file), 'utf8');
}
/* 剥掉注释再查「旧写法已经不在了」——
 * 源码注释里**故意**留着旧写法做对照，不剥注释会把说明文字当成真实代码。 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/* 造一位商旅。品类要在他的需求里，否则量到的是品类折扣而不是真伪折扣。
 * 商旅是**每天重新生成**的（generateDailyNPCs），所以不能只改内存 ——
 * 得写进存档再读档，才能顶掉今天这一批。 */
function withNpc(s, core, opts) {
  const o = opts || {};
  const ids = [];
  const sess = rewrite(s, function (st) {
    st.gold = 1000000;
    if (o.eye != null) setEye(st, o.eye);
    Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
    (o.items || []).forEach(function (spec) {
      ids.push(stockOne(st, core, spec.skuId || 'iron_ingot_1kg', spec));
    });
    st.todayNPCs = [{
      id: 'npc_test', name: '测试商旅', label: '测试',
      role: 'collector', faction: '中立', icon: '🏗',
      premium: 1.0, budget: 1000000, attitude: 1.0, tags: [],
      wants: o.wants || [{category: 'material', qty: 8}],
      excludeCategories: o.excludeCategories || [],
      wantAged: false,
      activated: false, dispatched: false, offers: []
    }];
    st.counterState = {npcId:null, npc:null, slots:new Array(32).fill(null),
      phase:'idle', offer:null, attitude:1.0};
    st._counterItems = {};
    st.worldLocked = false;
  });
  sess.nodes.get('wl-switch-shop').onclick();
  const target = (sess.callbacks.queue.data || []).filter(function (n) {
    return n.id === 'npc_test';
  })[0];
  assert.ok(target, 'the test merchant must be in the queue');
  sess.callbacks.queue.cb.onActivate(target.id);
  return {sess: sess, ids: ids};
}

/* 摆货上柜台，返回出价。
 *
 * 注意：**已鉴出是仿品**的货根本摆不上柜台（handleCounterDrop 会拦），
 * 所以「鉴出是假 → 只值三成」这条路只能这样走：
 *   先把货摆上去（未鉴定）→ 再鉴定 → 出价跟着变（D49 的重算路径）。
 * 想要「一摆上去就是三成价」，只能靠直接改存档把结论写进货物。 */
function putOnCounter(sess, ids) {
  ids.forEach(function (id, i) {
    sess.callbacks.counter.onSlotDrop({itemId: id, slotIdx: i});
  });
  return sess.state().counterState.offer;
}

/* 把一件货的鉴定结论**直接写进存档**（绕过柜台的拦截）。
 * 用来构造「仿品已经在柜台上、结论也是假的」这种状态。 */
function stampVerdict(sess, itemId, verdict, binding) {
  const live = sess.state();
  const entry = live.grid.items[itemId];
  const target = entry ? entry.item : (live._counterItems || {})[itemId];
  assert.ok(target, 'the item must exist somewhere: ' + itemId);
  target.appraised = true;
  target.appraisal = {verdict: verdict, confidence: 0.9, method: 'skill',
    binding: binding !== false};
  sess.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: sess.values.get(SAVE_KEY)}, sess.rnd);
}

/* 一件货的「玩家自己知道的」结论。 */
function verdictOf(item) {
  if (!item || !item.appraised || !item.appraisal) return null;
  return item.appraisal.verdict;
}

/* ══ D52：折价按件算，真货不被连坐 ═════════════════════════ */

/* 单件真货的柜台口径价（真货市价 × 各项乘数）。
 * 出价随机的 attitude 干扰太大，量不出「一件假货影响了多少」，
 * 所以这里比较的是**两笔出价的差额**：
 *   出价(3真+1假) - 出价(3真) 应该等于「那一件假货折掉的差额」，
 * 而不是「三件真货一起被压折的差额」。 */
function offerFor(specs, npcOpts) {
  const s = createSession();
  const core = s.core();
  const built = withNpc(s, core, Object.assign({items: specs}, npcOpts || {}));
  return putOnCounter(built.sess, built.ids);
}

/* 三件真货的基准价。 */
function baselineOffer() {
  return offerFor([
    {quality: 3, genuine: true},
    {quality: 3, genuine: true},
    {quality: 3, genuine: true}
  ]);
}

test('D52: one fake item does not discount the genuine items next to it', function () {
  const pure = baselineOffer();
  /* 仿品先摆上去（未鉴定），再把结论写成「是仿品」——
   * 这样它留在柜台上，但出价按三成算。 */
  const s = createSession();
  const core = s.core();
  const built = withNpc(s, core, {
    items: [
      {quality: 3, genuine: true},
      {quality: 3, genuine: true},
      {quality: 3, genuine: true},
      {quality: 3, genuine: false}
    ]
  });
  const sess = built.sess;
  putOnCounter(sess, built.ids);
  const fakeId = built.ids[3];
  const after = stampVerdict(sess, fakeId, 'fake', true).state().counterState.offer;
  /* 修好的行为：真货那三件一分不少，出价只比基准多出「假货按三成折」的差额。
   * 坏的行为：整笔 × 0.35，出价掉到基准的一半以下。 */
  assert.ok(after > pure,
    'a fake item must not drag the genuine items down (pure=' + pure + ', mixed=' + after + ')');
  assert.ok(after >= pure * 0.9,
    'the genuine items must keep their value when a fake sits beside them (pure=' +
    pure + ', mixed=' + after + ')');
});

test('D52: the discount of a fake item is bounded by that item alone', function () {
  /* 两笔都是**两件货**的柜台 —— 件数一样，wantRatio 一样，
   * 所以两份出价之间唯一的差别就是「第二件是真货还是仿品」。
   *
   * 眼力 100 时仿品的结论是确定的：
   *   conf = 0.2 - skill×0.15 = 0.05，noise = (1-skill)×0.6 = 0
   * → 永远判成 fake，没有随机性。
   * 两边都调用一次 appraiseItem，随机流消耗也对齐。 */
  function offerTwo(secondIsFake) {
    const s = createSession();
    const core = s.core();
    const built = withNpc(s, core, {
      items: [
        {quality: 3, genuine: true},
        {quality: 3, genuine: secondIsFake ? false : true}
      ],
      eye: 100
    });
    const sess = built.sess;
    putOnCounter(sess, built.ids);
    const r = sess.window.WastelandShop.appraiseItem(built.ids[1]);
    assert.equal(r.verdict, secondIsFake ? 'fake' : 'authentic',
      'the second item must be appraised as expected (got ' + r.verdict + ')');
    return sess.state().counterState.offer;
  }
  const bothGenuine = offerTwo(false);
  const oneFake = offerTwo(true);
  /* 按件折价：第二件只值三成 → 总价 = (1 + 0.35) 件 = 原来的 67.5%。
   * 整笔连坐：总价 = 2 × 0.35 = 原来的 35%。
   * 两者差一倍多，一眼能分。 */
  const ratio = oneFake / bothGenuine;
  assert.ok(ratio > 0.55,
    'a fake must only discount itself, not the whole deal (ratio=' +
    ratio + ', both=' + bothGenuine + ', oneFake=' + oneFake + ')');
  assert.ok(ratio < 0.85,
    'the fake must actually be discounted (ratio=' + ratio + ')');
});

test('D52: appraising a fake on the counter drops only that item', function () {
  const s = createSession();
  const core = s.core();
  const built = withNpc(s, core, {
    items: [
      {quality: 3, genuine: true},
      {quality: 3, genuine: true},
      {quality: 3, genuine: true},
      {quality: 3, genuine: false}
    ],
    eye: 100
  });
  const sess = built.sess;
  const before = putOnCounter(sess, built.ids);
  /* 把最后那件（仿品）鉴了 —— 结论必须是「是仿品」。 */
  const fakeId = built.ids[3];
  const result = sess.window.WastelandShop.appraiseItem(fakeId);
  assert.ok(result, 'the appraisal must return a verdict');
  assert.equal(result.verdict, 'fake',
    'a fake with full eye skill must be appraised as fake (got ' + result.verdict + ')');
  const after = sess.state().counterState.offer;
  assert.ok(after < before,
    'the offer must drop once the fake is appraised (before=' + before + ', after=' + after + ')');
  /* 真货那三件不受影响 —— 降幅不该是整笔的比例。 */
  assert.ok(after > before * 0.5,
    'the genuine items must not be discounted along with the fake (before=' +
    before + ', after=' + after + ')');
});

test('D52: an unappraised fake is not discounted', function () {
  const s = createSession();
  const core = s.core();
  const built = withNpc(s, core, {
    items: [
      {quality: 3, genuine: true},
      {quality: 3, genuine: true},
      {quality: 3, genuine: false}
    ]
  });
  const offer = putOnCounter(built.sess, built.ids);
  const pure = baselineOffer();
  /* 未鉴定的仿品按「未证实的真货」估值 ——
   * 差值应该只是多了一件货的价，不该有折扣。 */
  assert.ok(offer > pure * 0.9,
    'an unappraised fake must be valued as an unproven genuine (pure=' +
    pure + ', offer=' + offer + ')');
});

test('D52: an uncertain verdict discounts that item, not the whole deal', function () {
  const s = createSession();
  const core = s.core();
  const built = withNpc(s, core, {
    items: [
      {quality: 3, genuine: true},
      {quality: 3, genuine: true},
      {quality: 3, genuine: true, appraised: true,
       appraisal: {verdict: 'uncertain', confidence: 0.5, method: 'skill', binding: true}}
    ]
  });
  const offer = putOnCounter(built.sess, built.ids);
  const pure = baselineOffer();
  assert.ok(offer < pure,
    'an uncertain item must be discounted (pure=' + pure + ', offer=' + offer + ')');
  assert.ok(offer > pure * 0.5,
    'the genuine items must not be discounted along with the uncertain one (pure=' +
    pure + ', offer=' + offer + ')');
});

test('D52: a non-binding conclusion does not discount anything', function () {
  const s = createSession();
  const core = s.core();
  const built = withNpc(s, core, {
    items: [
      {quality: 3, genuine: true},
      {quality: 3, genuine: true},
      {quality: 3, genuine: true, appraised: true,
       appraisal: {verdict: 'fake', confidence: 0.5, method: 'skill', binding: false}}
    ]
  });
  const offer = putOnCounter(built.sess, built.ids);
  const pure = baselineOffer();
  assert.ok(offer >= pure * 0.95,
    'a guess that does not count must not change the offer (pure=' +
    pure + ', offer=' + offer + ')');
});

test('D52: the source has no global fake penalty multiplier left', function () {
  const src = stripComments(readSrc('wasteland-shop.js'));
  assert.ok(!/fakePenalty/.test(src),
    'the global fakePenalty multiplier must be gone from the executable source');
  assert.ok(!/fakePenalty\s*\*\s*agedBonus/.test(src),
    'no multiplier chain may carry a fake penalty');
});

/* ══ D53：「他不收的货」不泄底 ═════════════════════════════ */

test('D53: an excluded fake is priced exactly like an excluded genuine', function () {
  function excludedOffer(genuine) {
    const s = createSession();
    const core = s.core();
    const built = withNpc(s, core, {
      items: [{quality: 3, genuine: genuine}],
      excludeCategories: ['material'],
      wants: [{category: 'food', qty: 1}]
    });
    return putOnCounter(built.sess, built.ids);
  }
  const genuineOffer = excludedOffer(true);
  const fakeOffer = excludedOffer(false);
  assert.equal(fakeOffer, genuineOffer,
    'an excluded fake must be priced like an excluded genuine (genuine=' +
    genuineOffer + ', fake=' + fakeOffer + ')');
});

test('D53: the excluded branch uses the genuine scale', function () {
  const src = stripComments(readSrc('wasteland-shop.js'));
  assert.ok(!/excludedItems[\s\S]{0,400}Core\.computePrice/.test(src),
    'the excluded branch must not price with the fake-aware Core.computePrice');
  assert.ok(/excludedItems[\s\S]{0,400}_excludedItemPrice/.test(src),
    'the excluded branch must go through the genuine-scale helper');
});

test('D53: the genuine scale keeps the brand premium', function () {
  /* 缺陷 D19：品牌溢价是**核心定价**的一部分。
   * 真货口径的重算如果把 brand 丢了，这件货在「仿品按真货估值」这条路上
   * 会比它应有的价便宜 —— 而柜台估值、详情均价、参考估价表
   * 全都走这一条路，于是品牌货在所有玩家可见的估值口径上都掉价。
   *
   * 造一件带品牌的仿品，比较真货口径价和品牌货的应有价。 */
  const s = createSession();
  const core = s.core();
  const st = s.state();
  const market = st.market;
  const branded = core.createItem('iron_ingot_1kg', {quality: 3, genuine: false, origin: 'trade'});
  /* 挑一个倍率表里有的品牌。 */
  const brandMult = core.brandMultiplier
    ? core.brandMultiplier(Object.assign({}, branded, {brand: '灰炉'}))
    : 1;
  assert.ok(brandMult > 1,
    'the test needs a brand that actually carries a premium (got ' + brandMult + ')');
  const withBrand = Object.assign({}, branded, {brand: '灰炉'});
  /* 真货口径价 = 同款真货的市价（不带 0.35 折）。
   * 这就是 _genuineScalePrice 算出来的东西。 */
  const twin = Object.assign({}, withBrand, {genuine: true});
  const expected = core.computePrice(market, twin);
  /* 仿品自己的价（带 0.35）比真货口径价低。 */
  const fakeOwn = core.computePrice(market, withBrand);
  assert.ok(fakeOwn < expected,
    'a fake must be worth less on its own scale (' + fakeOwn + ' < ' + expected + ')');
  /* 反过来验：丢掉 brand 之后重算，价会变 ——
   * 证明这条断言真的能测出 brand 被丢掉。 */
  const noBrand = core.computePrice(market, Object.assign({}, withBrand, {genuine: true, brand: undefined}));
  assert.ok(noBrand < expected,
    'dropping the brand must lower the price (no-brand=' + noBrand + ', with=' + expected + ')');
});

test('D53: a branded fake on the counter is valued like a branded genuine', function () {
  /* 真货口径的重算必须**原样带上 brand**，
   * 否则柜台出价就跟详情面板、参考估价表对不上。 */
  function offerFor(brand) {
    const s = createSession();
    const core = s.core();
    const sess = rewrite(s, function (st) {
      st.gold = 1000000;
      setEye(st, 100);
      Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
      const item = core.createItem('iron_ingot_1kg', {
        quality: 3, genuine: false, origin: 'trade', brand: brand
      });
      for (let row = 0; row < st.grid.rows; row++) {
        let placed = false;
        for (let col = 0; col < st.grid.cols; col++) {
          if (core.canPlace(st.grid, item, col, row)) {
            core.place(st.grid, item, col, row); placed = true; break;
          }
        }
        if (placed) break;
      }
      st.todayNPCs = [{
        id: 'npc_test', name: '测试商旅', label: '测试', role: 'collector',
        faction: '中立', icon: '🏗', premium: 1.0, budget: 1000000,
        attitude: 1.0, tags: [], wants: [{category: 'material', qty: 8}],
        excludeCategories: [], wantAged: false,
        activated: false, dispatched: false, offers: []
      }];
      st.counterState = {npcId:null, npc:null, slots:new Array(32).fill(null),
        phase:'idle', offer:null, attitude:1.0};
      st._counterItems = {};
      st.worldLocked = false;
    });
    sess.nodes.get('wl-switch-shop').onclick();
    const target = (sess.callbacks.queue.data || []).filter(function (n) {
      return n.id === 'npc_test';
    })[0];
    sess.callbacks.queue.cb.onActivate(target.id);
    const ids = Object.keys(sess.state().grid.items).map(function (id) {
      return sess.state().grid.items[id].item.id;
    });
    sess.callbacks.counter.onSlotDrop({itemId: ids[0], slotIdx: 0});
    return sess.state().counterState.offer;
  }
  /* 有品牌的仿品 vs 无品牌的仿品 —— 未鉴定时按真货口径估值，
   * 品牌溢价必须体现在出价里。 */
  const branded = offerFor('灰炉');
  const plain = offerFor(undefined);
  assert.ok(branded > plain,
    'a branded item must be valued above a plain one (branded=' +
    branded + ', plain=' + plain + ')');
});

/* ══ D54：可变现资产的口径 ════════════════════════════════ */

/* 收场时 gameOver.liquidValue 记的就是 _liquidValue 的结果。
 *
 * 收场的两条路：
 *   1. 一点收入来源都没有（_isStranded）→ 立刻收场
 *   2. 欠债且资产盖不住，熬满一个收租周期 → 收场
 *
 * 仓里有货时走第 1 条路走不通（货本身就是收入来源），
 * 所以这里走第 2 条：余额设成负数、货值不够还债，
 * 熬满 DEBT_GRACE_DAYS 天之后收场。 */
function endDay(s) {
  const btn = s.nodes.get('wl-end-day-btn');
  if (btn && btn.onclick) btn.onclick();
}

function liquidValueOf(stockSpec) {
  const s = createSession();
  const core = s.core();
  const sess = rewrite(s, function (st) {
    /* 余额负得足够多，仓里那点货**盖不住**债 → 欠债天数会累加。 */
    st.gold = -100000;
    Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
    stockOne(st, core, stockSpec.skuId || 'iron_ingot_1kg', stockSpec);
    st.todayNPCs = [];
    st.orders = [];
    st.dispatches = [];
    st.counterState = {slots:new Array(32).fill(null), npcId:null, phase:'idle',
      npc:null, offer:null, attitude:1.0};
    st._counterItems = {};
    st.gameOver = null;
  });
  /* 熬过收场缓冲期。 */
  for (let i = 0; i < 30 && !sess.state().gameOver; i++) endDay(sess);
  const after = sess.state();
  return after.gameOver && after.gameOver.liquidValue != null
    ? after.gameOver.liquidValue
    : null;
}

test('D54: an unappraised fake counts at its full genuine value', function () {
  const genuine = liquidValueOf({quality: 3, genuine: true});
  const fake = liquidValueOf({quality: 3, genuine: false});
  assert.ok(genuine != null && fake != null,
    'the closing record must carry the liquid value (genuine=' + genuine + ', fake=' + fake + ')');
  assert.equal(fake, genuine,
    'an unappraised fake can still be sold on the counter, so it must count in full ' +
    '(genuine=' + genuine + ', fake=' + fake + ')');
});

test('D54: an appraised fake counts as zero because it cannot be sold', function () {
  const genuine = liquidValueOf({quality: 3, genuine: true});
  const fake = liquidValueOf({
    quality: 3, genuine: false, appraised: true,
    appraisal: {verdict: 'fake', confidence: 0.9, method: 'skill', binding: true}
  });
  assert.ok(genuine != null && fake != null,
    'the closing record must carry the liquid value (genuine=' + genuine + ', fake=' + fake + ')');
  assert.equal(fake, 0,
    'an appraised fake cannot go on the counter, so it is worth zero (fake=' + fake + ')');
  assert.ok(genuine > 0, 'a genuine item must still be worth something');
});

test('D54: a non-binding guess does not zero out the item', function () {
  const fake = liquidValueOf({
    quality: 3, genuine: false, appraised: true,
    appraisal: {verdict: 'fake', confidence: 0.5, method: 'skill', binding: false}
  });
  assert.ok(fake > 0,
    'a guess that does not count must not zero the item (value=' + fake + ')');
});

test('D54: the debt test uses the realizable value, not the fake-aware price', function () {
  const src = stripComments(readSrc('wasteland-shop.js'));
  assert.ok(!/function _liquidValue[\s\S]{0,600}Core\.computePrice/.test(src),
    '_liquidValue must not use the fake-aware Core.computePrice');
  assert.ok(/function _liquidValue[\s\S]{0,600}_realizableValue/.test(src),
    '_liquidValue must go through the realizable-value helper');
});

test('D54: the closing copy never promises money the player cannot get', function () {
  const s = createSession();
  const core = s.core();
  const sess = rewrite(s, function (st) {
    st.gold = -500;
    Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
    /* 一件真货 + 一件已鉴出的仿品：
     * 真货能卖，仿品卖不掉 —— 但旧口径会把仿品也算进去。 */
    stockOne(st, core, 'iron_ingot_1kg', {quality: 3, genuine: true});
    stockOne(st, core, 'iron_ingot_1kg', {
      quality: 3, genuine: false, appraised: true,
      appraisal: {verdict: 'fake', confidence: 0.9, method: 'skill', binding: true}
    });
    st.todayNPCs = [];
    st.orders = [];
    st.dispatches = [];
    st.counterState = {slots:new Array(32).fill(null), npcId:null, phase:'idle',
      npc:null, offer:null, attitude:1.0};
    st._counterItems = {};
    st.gameOver = null;
  });
  let closed = null;
  for (let i = 0; i < 30 && !sess.state().gameOver; i++) {
    endDay(sess);
    closed = sess.state().gameOver;
  }
  assert.ok(closed, 'the shop must close');
  const core2 = sess.core();
  const market = sess.state().market;
  const genuineValue = core2.computePrice(market,
    core2.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'}));
  assert.equal(closed.liquidValue, genuineValue,
    'the closing record must count only what can actually be sold (reported=' +
    closed.liquidValue + ', expected=' + genuineValue + ')');
});

/* ══ D54：柜台上的货也计入可变现资产 ═══════════════════════ */

test('D54: goods on the counter still count as realizable assets', function () {
  const s = createSession();
  const core = s.core();
  /* 一件货摆在柜台上（未鉴定）—— 它同样能卖，
   * 所以它必须计入可变现资产。
   *
   * 关键：要让它**留在柜台上**，仓库必须满 ——
   * 日结算开头 _returnCounterItems 会把柜台上的货退回仓库，
   * 仓库放不下才退不回去（stranded），那条分支才让
   * _liquidValue 的柜台分支够得着。 */
  const sess = rewrite(s, function (st) {
    st.gold = -100000;
    Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
    /* 用 1x1 的水杯把仓库塞满 —— 8×10 = 80 格。 */
    let placed = 0;
    for (let i = 0; i < 200 && placed < 80; i++) {
      if (stockOne(st, core, 'water_cup', {quality: 1})) placed++;
    }
    /* 单独一件铁锭5kg（1×2）—— 它是要摆上柜台的那件。
     *
     * 为什么用 1×2 而不是 1×1：日结算里的失窃（D33）会随机搬走仓里的货，
     * 每搬走一件就腾出一格。1×1 的货一腾一格就能塞回去，
     * 于是柜台上的货被退回仓库，「柜台分支」根本走不到 ——
     * 这条测试就成了会飘的测试。
     * 1×2 的货要两格才塞得下，一次失窃腾不出那么多。 */
    const item = core.createItem('iron_ingot_5kg', {quality: 3, genuine: true, origin: 'trade'});
    /* 仓库满了，放不进去 —— 直接塞进 _counterItems 由柜台接管。
     * 这里模拟「货已经在台面上」的状态。 */
    st._counterItems = st._counterItems || {};
    st._counterItems[item.id] = item;
    st.counterState = {
      npcId: 'npc_test', npc: {
        id: 'npc_test', name: '测试商旅', label: '测试', role: 'collector',
        faction: '中立', icon: '🏗', premium: 1.0, budget: 1000000,
        attitude: 1.0, tags: [], wants: [{category: 'material', qty: 8}],
        excludeCategories: [], wantAged: false,
        activated: false, dispatched: false, offers: []
      },
      slots: new Array(32).fill(null), phase: 'negotiating',
      offer: 100, attitude: 1.0, demands: [], bulkMet: false,
      excludedCount: 0, wantRatio: 1.0
    };
    st.counterState.slots[0] = item.id;
    st.todayNPCs = [st.counterState.npc];
    st.orders = [];
    st.dispatches = [];
    st.worldLocked = false;
    st.gameOver = null;
  });
  const st0 = sess.state();
  assert.ok(st0.counterState.slots.includes(Object.keys(st0._counterItems)[0]),
    'the item must be on the counter');

  for (let i = 0; i < 30 && !sess.state().gameOver; i++) endDay(sess);
  const over = sess.state().gameOver;
  assert.ok(over, 'the shop must close');
  /* 收场之后柜台状态会被清掉（state.todayNPCs = [] 那一段），
   * 所以柜台上的货不能再从存档里读到。
   *
   * 但**可变现资产**的口径是可以验的：
   *   报告值 = 仓库里的货 + 柜台上的货
   * 仓库那一半按收场那一刻的仓内库存现算（失窃 D33 会随机搬走货，
   * 所以不能写死数字）；柜台那一半是那件铁锭，它一直留在柜台上
   * （仓库满了退不回去）。
   *
   * 断言用「报告值 > 只有仓库那一半」：
   * 柜台上的货被漏算（M14）时两者相等，这条断言就红。 */
  const stEnd = sess.state();
  const market = stEnd.market;
  let gridSum = 0;
  Object.keys(stEnd.grid.items).forEach(function (id) {
    gridSum += core.computePrice(market, stEnd.grid.items[id].item);
  });
  assert.ok(over.liquidValue > gridSum,
    'goods on the counter must still count as realizable assets (reported=' +
    over.liquidValue + ', gridOnly=' + gridSum + ')');
});

/* ══ D54：欠债判定用可变现资产 ════════════════════════════ */

test('D54: goods that cover the debt keep the shop open', function () {
  /* 缺陷 D36 的核心口径：资产盖得住债 → 不收场。
   * 这里锁的是「资产」的**算法**：口径改错（按 0.35 算），
   * 同样一堆货就会从「盖得住」变成「盖不住」，玩家被误判没救。
   *
   * 只断言**头一天**：日结算里还有失窃（D33）会随机搬走仓里的货，
   * 货少了资产自然盖不住债 —— 那跟本条要测的口径无关，
   * 拿它当断言就成了会飘的测试。 */
  const s = createSession();
  const core = s.core();
  /* 六件铁锭5kg（真货市价 ¤95 一件 → 共 ¤570），债是 ¤250 → 盖得住。 */
  const sess = rewrite(s, function (st) {
    st.gold = -250;
    Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
    for (let i = 0; i < 6; i++) stockOne(st, core, 'iron_ingot_5kg', {quality: 3});
    st.todayNPCs = [];
    st.orders = [];
    st.dispatches = [];
    st.counterState = {slots:new Array(32).fill(null), npcId:null, phase:'idle',
      npc:null, offer:null, attitude:1.0};
    st._counterItems = {};
    st.gameOver = null;
  });
  endDay(sess);
  const st = sess.state();
  assert.equal(st.debtDays, 0,
    'the debt counter must not tick while the assets still cover the debt');
  assert.ok(!st.gameOver,
    'a shop whose goods can cover the debt must not close');
});

test('D54: goods that cannot cover the debt end the shop', function () {
  /* 反向：资产盖不住债 → 欠债天数累加 → 熬满一个收租周期收场。 */
  const s = createSession();
  const core = s.core();
  const sess = rewrite(s, function (st) {
    st.gold = -5000;
    Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
    stockOne(st, core, 'junk_metal', {quality: 1});
    st.todayNPCs = [];
    st.orders = [];
    st.dispatches = [];
    st.counterState = {slots:new Array(32).fill(null), npcId:null, phase:'idle',
      npc:null, offer:null, attitude:1.0};
    st._counterItems = {};
    st.gameOver = null;
  });
  let closed = false;
  for (let i = 0; i < 30; i++) {
    endDay(sess);
    if (sess.state().gameOver) { closed = true; break; }
  }
  assert.ok(closed, 'a hopeless debt must end the shop');
  assert.ok(sess.state().gameOver.debtDays >= 7,
    'the grace period must be one rent cycle (got ' + sess.state().gameOver.debtDays + ')');
});

/* ══ 收口 ═══════════════════════════════════════════════════ */
console.log('');
console.log('valuation-fairness-contract: ' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
