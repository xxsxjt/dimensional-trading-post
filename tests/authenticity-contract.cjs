require('./lib/test-read-gate.cjs');
/* 界门交易行 · 真伪鉴定契约回归（缺陷 D41 / D42 / D43）
 *
 * ── D41：假货被界面直接标出来 ────────────────────────────────
 * 假货的真相以前是**白送**的：
 *   · 仓库格子上直接画 ⚠
 *   · 详情面板直接写「仿品」
 *   · 商旅货架上的货直接标「来路可疑」
 *
 * 于是玩家**永远不需要鉴定** —— 长眼睛就能看出真假。
 * 连带一整套机制全成了死代码：
 *   · playerSkill.identify（升到 100 也只是让 NPC 少赔点）
 *   · NPC.evaluateTrade（鉴定专家标签、抛硬币、噪声模型）
 *   · fakePenalty（假货压价到 0.35）
 *
 * 而且商旅那边还额外漏了一次：报价是用 computePrice 算的，
 * 而 computePrice 对假货只给 0.35 倍 ——
 * 仿品标 ¤5、真货标 ¤15，玩家只要会看价格就知道哪件是假的。
 *
 * 修法：
 *   · item 真伪不再送到界面上，改为「玩家自己鉴出来的结论」
 *     （appraised / appraisal.verdict）
 *   · 玩家花一次「鉴定」动作才拿到结论
 *   · 仿品按**真货的市价**报价，标价不再泄底
 *
 * ── D42：item.notes 是死字段 ────────────────────────────────
 * D32 补了备注块的**渲染**（.wl-detail__notes / __notes-label /
 * __notes-body 这套 CSS 早就是为它写的），但**没有任何一处写过 notes** ——
 * 它创建时恒为 ''。现在鉴定结论要写进去。
 *
 * ── D43：鉴定/议价技能界面完全不可见 ──────────────────────
 * 界面里「鉴定」「技能」「议价」三个词一次都没出现过，
 * 玩家不知道自己在练什么，「交易即练习」这条成长线等于不存在。
 *
 * 用法：node tests/authenticity-contract.cjs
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

/* 固定种子的随机数。
 * 鉴定结论本身带随机性，所以断言要么钉死种子，要么用「统计性质」来断
 * （比如「技能越高判对越多」），不能断言某一次的具体结论。 */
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

/* getState() 是深拷贝 —— 要改活状态只能写存档再重载。 */
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}

function endDay(s) {
  const btn = s.nodes.get('wl-end-day-btn');
  if (btn && btn.onclick) btn.onclick();
}

/* 放一件指定 SKU 的货进仓库。返回那件货的 id。 */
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

/* 开局那几件「自己铺的底」是确定真货、已鉴定的。
 * 找测试件时必须避开它们 —— 否则断言量到的是 starter 而不是被测对象。 */
function findTestItem(st, pred) {
  return Object.keys(st.grid.items).filter(function (id) {
    const it = st.grid.items[id].item;
    if (!it) return false;
    if (it.origin === 'trade' && it.quality === 1 && it.expiry == null) {
      /* starter 是 quality 3；这里只粗筛，具体交给 pred */
    }
    return pred(it, id);
  });
}

/* 加载**真正的** UI 模块。
 * 会话里的 window.WastelandUI 是测试自己塞的桩，一个字都不画。
 * 断言「界面上看得见」必须拿真渲染器来验。 */
function loadRealUI(core) {
  const uiWindow = {document: {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    body: makeNode('body'),
    getElementById(id){ return makeNode('div'); }
  }};
  uiWindow.WastelandCore = core;
  const uiContext = vm.createContext({window:uiWindow, document:uiWindow.document,
    console, Math, Date, JSON, Object, Array, String, Number, Boolean, parseInt, parseFloat, isNaN});
  vm.runInContext(fs.readFileSync(path.join(root, 'src', 'wasteland-ui.js'), 'utf8'), uiContext,
    {filename: 'wasteland-ui.js'});
  return uiWindow.WastelandUI;
}

/* 深读 DOM 文本。UI 是用 createElement 拼出来的，innerHTML 拿不到文字。 */
function deepText(node) {
  if (!node) return '';
  return [node.textContent || '', ...(node.children || []).map(deepText)].filter(Boolean).join(' ');
}

/* 源码级静态护栏：某些约定必须写死在代码里，不能靠运行时碰运气。 */
function readSrc(file) {
  return fs.readFileSync(path.join(root, 'src', file), 'utf8');
}


/* ══ D41：一、真伪不能白送 ═══════════════════════════════ */

/* 界面上拿到的货，不许带 genuine —— 真相必须玩家自己查出来。 */
test('D41: the grid payload never carries the raw genuine flag', function () {
  const s = createSession();
  const cells = s.callbacks.gridData && s.callbacks.gridData.cells;
  assert.ok(Array.isArray(cells) && cells.length, 'the grid must have cells');
  cells.forEach(function (c) {
    assert.ok(!('genuine' in c),
      'a grid cell must not carry the raw genuine flag — the truth is appraised, not given: ' + JSON.stringify(c));
  });
});

test('D41: the item detail payload never carries the raw genuine flag', function () {
  const s = createSession();
  const core = s.core();
  let fakeId = null;
  const s2 = rewrite(s, function (st) {
    fakeId = stockOne(st, core, 'iron_ingot_1kg', {genuine: false});
  });
  assert.ok(fakeId, 'the probe must have put a fake in the warehouse');

  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(fakeId);
  const d = s2.callbacks.detail;
  assert.ok(d, 'the detail panel must render');
  assert.ok(!('genuine' in d.item),
    'the detail payload must not carry the raw genuine flag: ' + JSON.stringify(d.item));
  assert.equal(d.item.appraised, false, 'an unappraised item must be marked unappraised');
  assert.equal(d.item.fake, false, 'an unappraised item must not be flagged as fake');
  assert.equal(d.item.appraisal, null, 'an unappraised item has no appraisal');
});

test('D41: the source has no leftover read of item.genuine in the UI', function () {
  /* 注释里可以提到 item.genuine（那是在解释「以前是怎么错的」），
   * 但**代码**里不许再读它 —— 那是真相白送的入口。
   * 所以先把注释剥掉再查。 */
  const uiSrc = readSrc('wasteland-ui.js')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const directReads = uiSrc.match(/\b(item|offer|cell)\.genuine\b/g);
  assert.ok(!directReads,
    'the UI must not read item.genuine / offer.genuine any more — found: ' + JSON.stringify(directReads));
});

test('D41: the shop hands the UI a payload without the raw genuine flag', function () {
  const shopSrc = readSrc('wasteland-shop.js');
  assert.ok(/delete out\.genuine/.test(shopSrc),
    'adaptItem must delete the raw genuine flag before handing the item to the UI');
  assert.ok(/_publicAuthenticity/.test(shopSrc),
    'the shop must gate authenticity behind the player\'s own appraisal');
});

/* ══ D41：二、仿品的报价不许泄底 ═══════════════════════════ */

/* 详情面板上的「市场均价」是最容易泄底的一处：
 * Core.computePrice 对假货只给 0.35 倍，
 * 玩家不用鉴定，看一眼价格就知道自己手上这件是假的。
 * 仿品必须按**真货市价**显示。 */
test('D41: the detail panel prices a fake on the genuine scale', function () {
  const s = createSession();
  const core = s.core();
  const market = s.state().market;
  let fakeId = null;
  const s2 = rewrite(s, function (st) {
    fakeId = stockOne(st, core, 'iron_ingot_1kg', {genuine: false});
  });
  assert.ok(fakeId, 'the probe must have put a fake in the warehouse');

  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(fakeId);
  const shown = s2.callbacks.detail.price;
  assert.ok(typeof shown === 'number' && shown > 0,
    'the detail panel must show a market price: ' + JSON.stringify(shown));

  const fakePrice = core.computePrice(market,
    core.createItem('iron_ingot_1kg', {quality: 1, genuine: false, origin: 'trade'}));
  const fairPrice = core.computePrice(market,
    core.createItem('iron_ingot_1kg', {quality: 1, genuine: true, origin: 'trade'}));
  assert.ok(fakePrice < fairPrice,
    'the core pricing function still discounts a fake (¤' + fakePrice + ' vs ¤' + fairPrice + ')');
  assert.ok(shown > fakePrice * 1.2,
    'the detail panel must not show the discounted fake price (shown ¤' + shown +
    ', fake ¤' + fakePrice + ', fair ¤' + fairPrice + ')');
});

test('D41: a fake visitor offer is priced exactly like a genuine one', function () {
  const s = createSession();
  const core = s.core();
  const market = s.state().market;

  const realItem = core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'});
  const fakeItem = core.createItem('iron_ingot_1kg', {quality: 3, genuine: false, origin: 'trade'});
  const realPrice = core.computePrice(market, realItem);
  const fakePrice = core.computePrice(market, fakeItem);
  assert.ok(fakePrice < realPrice,
    'the core pricing function still discounts a fake (¤' + fakePrice + ' vs ¤' + realPrice + ')');

  const q = s.callbacks.queue;
  assert.ok(q && Array.isArray(q.data) && q.data.length, 'there must be visitors today');
  let offers = [];
  q.data.forEach(function (npc) { offers = offers.concat(npc.offers || []); });
  assert.ok(offers.length, 'the visitors must bring offers');

  /* 每件报价都必须按**真货市价**定 —— 旧口径下仿品会落在 0.35 倍那一档。 */
  offers.forEach(function (offer) {
    const probe = core.createItem(offer.skuId, {quality: offer.quality, genuine: true, origin: 'trade'});
    const fairPrice = core.computePrice(market, probe);
    assert.ok(offer.listPrice >= fairPrice * 0.9,
      'offer ' + offer.skuId + ' must be priced on the genuine scale: ¤' +
      offer.listPrice + ' vs fair ¤' + fairPrice);
  });
});

test('D41: visitor offers never expose the authenticity flag', function () {
  const s = createSession();
  const q = s.callbacks.queue;
  assert.ok(q && Array.isArray(q.data), 'the visitor queue must exist');
  q.data.forEach(function (npc) {
    (npc.offers || []).forEach(function (offer) {
      assert.ok(!('genuine' in offer),
        'a visitor offer must not carry the genuine flag: ' + JSON.stringify(offer));
    });
  });
});

test('D41: the offer generator prices fakes on the genuine scale', function () {
  const shopSrc = readSrc('wasteland-shop.js');
  /* 报价探针必须按真货建，而且**只建一个** —— 多建一件就多消耗一次
   * Math.random()（_uid 里调了），会把整条种子随机流往后推，
   * 让依赖固定种子的测试随机地多出一次夜间失窃。 */
  assert.ok(/probe = Core\.createItem\(skuId, \{ quality: quality, genuine: true/.test(shopSrc),
    'the offer probe must be built as a genuine item');
  const fakeBlock = shopSrc.match(/if \(!genuine\)\s*\{[^}]*createItem[^}]*\}/);
  assert.ok(!fakeBlock,
    'the fake branch must not build a second probe item — it would shift the seeded RNG stream');
});

/* ══ D41：三、鉴定动作本身 ═══════════════════════════════ */

test('D41: appraising an item records a verdict on the item', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const res = s2.window.WastelandShop.appraiseItem(id);
  assert.ok(res, 'appraising must return a verdict');
  assert.ok(['authentic','fake','uncertain'].indexOf(res.verdict) !== -1,
    'the verdict must be one of the three documented values: ' + JSON.stringify(res));
  assert.equal(typeof res.confidence, 'number', 'the verdict must carry a confidence');
  assert.ok(res.confidence >= 0 && res.confidence <= 1, 'the confidence must be a 0..1 fraction');

  const after = s2.state().grid.items[id].item;
  assert.equal(after.appraised, true, 'the item must be marked appraised');
  assert.ok(after.appraisal, 'the item must carry the appraisal');
  assert.equal(after.appraisal.verdict, res.verdict, 'the stored verdict must match the returned one');
});

test('D41: appraising is idempotent — a second look does not reroll the verdict', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const first = s2.window.WastelandShop.appraiseItem(id);
  const second = s2.window.WastelandShop.appraiseItem(id);
  assert.deepEqual(second, first, 'the verdict must be stable once recorded');
});

test('D41: an appraised fake is flagged as fake in the UI payload', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: false, appraised: true,
      appraisal: {verdict: 'fake', confidence: 0.9, method: 'skill'}});
  });
  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(id);
  const d = s2.callbacks.detail;
  assert.equal(d.item.fake, true, 'an appraised fake must be flagged as fake');
  assert.equal(d.item.appraisal.verdict, 'fake', 'the appraisal must reach the UI');
});

test('D41: the detail panel offers an appraisal action on an unappraised item', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: false});
  });
  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(id);
  const d = s2.callbacks.detail;
  assert.equal(typeof d.onAppraise, 'function', 'the detail panel must receive an appraisal callback');
  const res = d.onAppraise(id);
  assert.ok(res && res.verdict, 'the callback must actually appraise the item: ' + JSON.stringify(res));
  assert.equal(s2.state().grid.items[id].item.appraised, true,
    'the item must be appraised after the callback runs');
});

/* ══ D41：四、鉴定结论会影响卖价 ═══════════════════════════ */

test('D41: an uncertain appraisal is valued below an unappraised one on the counter', function () {
  const s = createSession();
  const core = s.core();

  /* 造一位**专收材料**的商旅 —— 货的品类必须在他的需求里，
   * 否则出价公式走的是「他不收的货只给两成」那条分支，
   * 量到的就不是真伪折扣而是品类折扣。
   *
   * 商旅是**每天重新生成**的（generateDailyNPCs），所以不能只改内存 ——
   * 得写进存档再读档，才能顶掉今天这一批。 */
  function counterOffer(spec) {
    let id = null;
    const base = createSession();
    const sess = rewrite(base, function (st) {
      st.gold = 100000;
      id = stockOne(st, core, 'iron_ingot_1kg', {
        genuine: spec.genuine, appraised: spec.appraised, appraisal: spec.appraisal});
      st.todayNPCs = [{
        id: 'npc_test_material', name: '测试商旅', label: '工地采购',
        role: 'collector', faction: '中立', icon: '🏗',
        premium: 1.0, budget: 100000, attitude: 1.0, tags: [],
        wants: [{category: 'material', qty: 2}],
        excludeCategories: [], wantAged: false,
        activated: false, dispatched: false, offers: []
      }];
    });

    sess.nodes.get('wl-switch-shop').onclick();
    const npcs = sess.callbacks.queue.data || [];
    const target = npcs.filter(function (n) { return n.id === 'npc_test_material'; })[0];
    assert.ok(target, 'the test merchant must be in the queue');
    sess.callbacks.queue.cb.onActivate(target.id);
    assert.ok(sess.state().counterState.npcId, 'the visitor must be at the counter');
    sess.callbacks.counter.onSlotDrop({itemId: id, slotIdx: 0});
    const st2 = sess.state();
    assert.ok(st2.counterState.offer > 0,
      'the counter must make an offer (offer=' + st2.counterState.offer +
      ', slots=' + JSON.stringify(st2.counterState.slots.filter(Boolean)) +
      ', counterItems=' + JSON.stringify(Object.keys(st2._counterItems || {})) +
      ', id=' + id + ', gridItems=' + Object.keys(st2.grid.items).length +
      ', rows=' + st2.grid.rows + 'x' + st2.grid.cols + ')');
    return st2.counterState.offer;
  }

  /* 「已鉴出是假」的货**根本摆不上柜台**（handleCounterDrop 会拦下，
   * 见上面那条 counter_fake_blocked 测试），所以「鉴出是假 → 卖得更低」
   * 这条路径在柜台上是走不到的。
   *
   * 真正能走到估值、且真伪已知的是「看不准」：
   * appraisal.verdict === 'uncertain' → fakePenalty 0.75，
   * 比没鉴过的 1.0 低，但比 0.35 高。 */
  const unappraised = counterOffer({genuine: false});
  const uncertain = counterOffer({genuine: false, appraised: true,
    appraisal: {verdict: 'uncertain', confidence: 0.45, method: 'skill'}});
  assert.ok(uncertain < unappraised,
    'an uncertain appraisal must be valued below an unappraised one (¤' + uncertain + ' vs ¤' + unappraised + ')');
});

test('D41: the counter refuses a fake the player has already appraised', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    st.gold = 100000;
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: false, appraised: true,
      appraisal: {verdict: 'fake', confidence: 0.9, method: 'skill'}});
  });
  s2.nodes.get('wl-switch-shop').onclick();
  const npc = (s2.callbacks.queue.data || [])[0];
  s2.callbacks.queue.cb.onActivate(npc.id);
  s2.callbacks.counter.onSlotDrop({itemId: id, slotIdx: 0});
  const st = s2.state();
  assert.ok(!st.counterState.slots.includes(id),
    'an appraised fake must not be accepted onto the counter');
  assert.ok((st.todayEvents || []).some(function (e) { return e.type === 'counter_fake_blocked'; }),
    'the refusal must be reported to the player');
  assert.ok(st.grid.items[id], 'the refused item must stay in the warehouse');
});

/* ══ D41：五、技能真的影响鉴定准确率 ═════════════════════ */

test('D41: the appraisal accuracy improves with the identify skill', function () {
  const s = createSession();
  const core = s.core();

  function accuracyAt(skill) {
    let right = 0, N = 120;
    for (let i = 0; i < N; i++) {
      const isFake = (i % 2) === 1;
      let id = null;
      const sess = rewrite(s, function (st) {
        st.gold = 100000;
        st.playerSkill.identify = st.playerSkill.identify || {};
        st.playerSkill.identify.material = skill;
        st.playerSkill.identify.misc = skill;
        id = stockOne(st, core, 'iron_ingot_1kg', {genuine: !isFake});
      });
      const res = sess.window.WastelandShop.appraiseItem(id);
      if (!res) continue;
      if (isFake && res.verdict === 'fake') right++;
      if (!isFake && res.verdict === 'authentic') right++;
    }
    return right / N;
  }

  const rookie = accuracyAt(0);
  const expert = accuracyAt(100);
  assert.ok(expert > rookie,
    'an expert must appraise better than a rookie (' + (expert*100).toFixed(0) +
    '% vs ' + (rookie*100).toFixed(0) + '%)');
  assert.ok(expert >= 0.85,
    'an expert must appraise accurately most of the time, got ' + (expert*100).toFixed(0) + '%');
});

/* ══ D42：备注要真的写进去 ═══════════════════════════════ */

test('D42: appraising writes the conclusion into the item notes', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const res = s2.window.WastelandShop.appraiseItem(id);
  const after = s2.state().grid.items[id].item;
  assert.ok(after.notes && after.notes.length, 'the notes must not stay empty');
  assert.ok(after.notes.indexOf('鉴定') !== -1,
    'the notes must record the appraisal: ' + JSON.stringify(after.notes));
  assert.ok(after.notes.indexOf(String(Math.round(res.confidence * 100))) !== -1,
    'the notes must record the confidence: ' + JSON.stringify(after.notes));
});

test('D42: the notes are rendered in the detail panel', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  s2.window.WastelandShop.appraiseItem(id);

  const UI = loadRealUI(s2.core());
  const container = makeNode('div');
  const item = s2.state().grid.items[id].item;
  UI.renderItemDetail(container, {
    id: item.id, name: item.name, type: item.category, category: item.category,
    icon: item.icon, quality: item.quality, appraised: item.appraised,
    appraisal: item.appraisal, notes: item.notes
  }, [], 30, 100, function () {}, function () {});
  const text = deepText(container);
  assert.ok(text.indexOf('备注') !== -1, 'the notes block must be rendered: ' + text.slice(0, 300));
  assert.ok(text.indexOf('鉴定') !== -1, 'the appraisal conclusion must be visible: ' + text.slice(0, 300));
});

test('D42: something in the source writes the notes', function () {
  const coreSrc = readSrc('wasteland-core.js');
  const shopSrc = readSrc('wasteland-shop.js');
  const writes = (coreSrc + shopSrc).match(/\.notes\s*=/g);
  assert.ok(writes && writes.length >= 1,
    'something must write item.notes — otherwise it is a dead field');
});

/* ══ D43：技能要看得见 ═══════════════════════════════════ */

test('D43: the base panel receives the identify and negotiate skills', function () {
  const s = createSession();
  s.nodes.get('wl-switch-base').onclick();
  const skills = s.callbacks.baseOpts && s.callbacks.baseOpts.skills;
  assert.ok(skills, 'the base panel must receive a skills payload');
  assert.ok(skills.identify && typeof skills.identify === 'object',
    'the payload must carry the per-category identify skills');
  assert.equal(typeof skills.negotiate, 'number', 'the payload must carry the negotiate skill');
});

test('D43: the base panel renders the skills', function () {
  const s = createSession();
  const UI = loadRealUI(s.core());
  const container = makeNode('div');
  UI.renderBaseView(container, {
    fixedSlots: {}, facilities: [], timers: {}, freeGrid: []
  }, function () {}, {
    gold: 100, day: 3, theftCount: 0,
    skills: {identify: {material: 12, medicine: 5}, negotiate: 7}
  });
  const text = deepText(container);
  assert.ok(text.indexOf('手艺') !== -1 || text.indexOf('议价') !== -1,
    'the base panel must show the skills block: ' + text.slice(0, 500));
  assert.ok(text.indexOf('议价') !== -1, 'the negotiation skill must be shown: ' + text.slice(0, 500));
  assert.ok(text.indexOf('12') !== -1, 'the identify skill value must be shown: ' + text.slice(0, 500));
});

test('D43: the UI source mentions the skills at all', function () {
  const uiSrc = readSrc('wasteland-ui.js');
  ['手艺', '议价', '鉴定'].forEach(function (word) {
    assert.ok(uiSrc.indexOf(word) !== -1,
      'the UI must mention 「' + word + '」 — the skills have to be visible somewhere');
  });
});

/* ══ 存档迁移 ═══════════════════════════════════════════════ */

test('D41: an old save without appraisal fields loads as unappraised', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: false});
    delete st.grid.items[id].item.appraised;
    delete st.grid.items[id].item.appraisal;
  });
  const item = s2.state().grid.items[id].item;
  assert.equal(item.appraised, false, 'an old save must load as unappraised');
  assert.equal(item.appraisal, null, 'an old save must load with no appraisal');
});

test('D41: an old save does not hand the truth to the player for free', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: false});
    delete st.grid.items[id].item.appraised;
    delete st.grid.items[id].item.appraisal;
  });
  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(id);
  const d = s2.callbacks.detail;
  assert.equal(d.item.fake, false, 'an old save must not reveal the fake status');
  assert.ok(!('genuine' in d.item), 'an old save must not leak the genuine flag');
});

/* ══ 收口 ═══════════════════════════════════════════════════ */
console.log('');
console.log('passed ' + passed + ', failed ' + failed);
if (failed) process.exit(1);
