require('./lib/test-read-gate.cjs');
/* 界门交易行 · 鉴定链契约回归（缺陷 D47 / D48 / D49）
 *
 * ── D47：真货被误判成仿品 → 永久死锁 ────────────────────────
 *
 * 死锁链条（探针 50 实测）：
 *   1. appraiseItem 里 `if (item.appraised && item.appraisal) return` —— 一次定终身；
 *   2. 眼力为 0 时结论是**纯噪声** conf = 0.5 + (rand-0.5)*0.6，
 *      真货和仿品拿到的分布完全一样（83 真 / 74 假 / 143 看不准 对 同样数字），
 *      却照样产出 25.8% 的「是仿品」这种**硬结论**；
 *   3. handleCounterDrop 拦下 verdict==='fake' 的货；
 *   4. 柜台上架是唯一出货渠道，也没有丢弃/翻案入口；
 *   → 玩家拿到一件**真货**，却因为自己眼力不足被判死刑，且无任何出路。
 *
 * 顺带查清一件事：skill ≥ 10 那一支里真货的 conf 下界是 0.545 > 0.35，
 * 也就是**真货永远不可能被判成仿品** —— 死锁完全来自「没练过眼力」这一支。
 *
 * 修法（不改判定模型，只改「结论算不算数」）：
 *   · 眼力没练出来时如实说「看不准」，结论 binding=false；
 *   · binding=false 的结论不拦柜台、不改卖价（等价于没查）；
 *   · binding=true 的结论才当依据（这一支本来就准）；
 *   · 玩家可以「再看一眼」翻案，但要花体力、一次比一次贵。
 *
 * ── D48：APPRAISE_COST 是死常量，「代价是体力」没落地 ────────
 *
 * 以前 `var APPRAISE_COST = 0;` 在全文只出现一次 ——
 * 把它改成 5 也不会有任何行为变化，是个纯死常量。
 * 而旁边注释写着「代价是时间（体力）与技能」，
 * 实际上鉴定既不花钱也不花体力。
 *
 * 修法：第一次看免费（鉴定必须人人能起步），
 *       「再看一眼」按次数收体力 —— 错判能翻案，但翻案不免费。
 *
 * ── D49：柜台上的货改了结论，出价不重算 ─────────────────────
 *
 * appraiseItem 写完结论就 saveGame + render，**不重算柜台出价**。
 * 于是：柜台上摆着一件货 → 玩家把它鉴了 → 结论是仿品
 *   → 出价纹丝不动（仿品本该只值 35%）
 *   → 玩家按原价成交，白丢 65% 的价差，界面一句提示都没有。
 * 而且台面槽位只画图标和名字，既看不出查没查过，也没法在成交前补查。
 *
 * 用法：node tests/appraisal-contract.cjs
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

/* 设置玩家眼力（鉴定技能）。 */
function setEye(st, skill) {
  if (!st.playerSkill) st.playerSkill = {identify:{}, negotiate:0, health:100};
  if (!st.playerSkill.identify) st.playerSkill.identify = {};
  st.playerSkill.identify.material = skill;
  st.playerSkill.identify.misc = skill;
  st.playerSkill.identify.water = skill;
  st.playerSkill.identify.food = skill;
  st.playerSkill.identify.medicine = skill;
  st.playerSkill.identify.tech = skill;
  st.playerSkill.identify.equipment = skill;
  st.playerSkill.identify.tobacco = skill;
  st.playerSkill.identify.alcohol = skill;
}

function setStamina(st, value) {
  if (!st.playerSkill) st.playerSkill = {identify:{}, negotiate:0, health:100};
  st.playerSkill.health = value;
}

/* 加载**真正的** UI 模块。 */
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

function deepText(node) {
  if (!node) return '';
  return [node.textContent || '', ...(node.children || []).map(deepText)].filter(Boolean).join(' ');
}

function readSrc(file) {
  return fs.readFileSync(path.join(root, 'src', file), 'utf8');
}
/* 剥掉注释再查「旧写法已经不在了」——
 * 源码注释里**故意**留着旧写法做对照，不剥注释会把说明文字当成真实代码。 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/* 造一位**专收材料**的商旅 —— 货的品类必须在���的需求里，
 * 否则出价公式走的是「他不收的货只给两成」那条分支，
 * 量到的就不是真伪折扣而是品类折扣。
 * 商旅是**每天重新生成**的（generateDailyNPCs），所以不能只改内存 ——
 * 得写进存档再读档，才能顶掉今天这一批。 */
function withMaterialNpc(s, core, opts) {
  const o = opts || {};
  let id = null;
  const sess = rewrite(s, function (st) {
    st.gold = 100000;
    if (o.stamina != null) setStamina(st, o.stamina);
    if (o.eye != null) setEye(st, o.eye);
    if (o.item) {
      id = stockOne(st, core, o.skuId || 'iron_ingot_1kg', o.item);
    }
    st.todayNPCs = [{
      id: 'npc_test_material', name: '测试商旅', label: '工地采购',
      role: 'collector', faction: '中立', icon: '🏗',
      premium: 1.0, budget: 100000, attitude: 1.0, tags: [],
      wants: [{category: 'material', qty: 2}],
      excludeCategories: [], wantAged: false,
      activated: false, dispatched: false, offers: []
    }];
  });
  return {sess: sess, id: id};
}

function activateTestNpc(sess) {
  sess.nodes.get('wl-switch-shop').onclick();
  const npcs = sess.callbacks.queue.data || [];
  const target = npcs.filter(function (n) { return n.id === 'npc_test_material'; })[0];
  assert.ok(target, 'the test merchant must be in the queue');
  sess.callbacks.queue.cb.onActivate(target.id);
  assert.ok(sess.state().counterState.npcId, 'the visitor must be at the counter');
  return target;
}

/* ══ D47：一、眼力不足时，结论不算数 ═══════════════════════ */

test('D47: an untrained appraisal is marked non-binding', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 0);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const res = s2.window.WastelandShop.appraiseItem(id);
  assert.ok(res, 'appraising must return a verdict');
  assert.equal(res.binding, false,
    'an untrained look must be marked non-binding — it carries no information: ' + JSON.stringify(res));
  assert.equal(res.verdict, 'uncertain',
    'an untrained look must say "uncertain" — a hard verdict here is noise: ' + JSON.stringify(res));
});

test('D47: a trained appraisal is marked binding', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const res = s2.window.WastelandShop.appraiseItem(id);
  assert.ok(res, 'appraising must return a verdict');
  assert.equal(res.binding, true,
    'a trained look must be binding: ' + JSON.stringify(res));
  assert.equal(res.verdict, 'authentic',
    'a trained look must get a genuine item right: ' + JSON.stringify(res));
});

test('D47: an untrained appraisal must never condemn a genuine item', function () {
  const s = createSession();
  const core = s.core();
  /* 跑很多次，确认**一件真货都不会**被判成仿品。 */
  let condemned = 0;
  for (let i = 0; i < 40; i++) {
    let id = null;
    const sess = rewrite(s, function (st) {
      setEye(st, 0);
      id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
    });
    const res = sess.window.WastelandShop.appraiseItem(id);
    if (res && res.verdict === 'fake') condemned++;
  }
  assert.equal(condemned, 0,
    'an untrained look must never say "this is a fake" — that bricked genuine goods forever');
});

test('D47: an untrained look must not stop the player from selling the goods', function () {
  const s = createSession();
  const core = s.core();
  const setup = withMaterialNpc(s, core, {
    eye: 0,
    item: {genuine: true}
  });
  const sess = setup.sess;
  assert.ok(setup.id, 'the probe item must be in the warehouse');

  /* 先鉴定一次（眼力 0 → 结论不算数）。 */
  const res = sess.window.WastelandShop.appraiseItem(setup.id);
  assert.ok(res && res.binding === false,
    'the untrained verdict must be non-binding: ' + JSON.stringify(res));

  activateTestNpc(sess);
  sess.callbacks.counter.onSlotDrop({itemId: setup.id, slotIdx: 0});
  const st = sess.state();
  assert.ok(st.counterState.slots.includes(setup.id),
    'a genuine item must NOT be bricked by the player\'s own untrained guess');
  assert.ok(st.counterState.offer > 0,
    'the counter must make an offer for the genuine item: ' + st.counterState.offer);
});

test('D47: a binding fake verdict still blocks the counter', function () {
  const s = createSession();
  const core = s.core();
  const setup = withMaterialNpc(s, core, {
    eye: 60,
    item: {genuine: false, appraised: true,
      appraisal: {verdict: 'fake', confidence: 0.9, method: 'skill', binding: true}}
  });
  const sess = setup.sess;
  activateTestNpc(sess);
  sess.callbacks.counter.onSlotDrop({itemId: setup.id, slotIdx: 0});
  const st = sess.state();
  assert.ok(!st.counterState.slots.includes(setup.id),
    'a conclusive fake verdict must still keep the goods off the counter');
  assert.ok((st.todayEvents || []).some(function (e) { return e.type === 'counter_fake_blocked'; }),
    'the refusal must be reported to the player');
  assert.ok(st.grid.items[setup.id], 'the refused item must stay in the warehouse');
});

test('D47: a non-binding fake verdict does not block the counter', function () {
  const s = createSession();
  const core = s.core();
  const setup = withMaterialNpc(s, core, {
    eye: 0,
    item: {genuine: true, appraised: true,
      appraisal: {verdict: 'fake', confidence: 0.2, method: 'skill', binding: false}}
  });
  const sess = setup.sess;
  activateTestNpc(sess);
  sess.callbacks.counter.onSlotDrop({itemId: setup.id, slotIdx: 0});
  const st = sess.state();
  assert.ok(st.counterState.slots.includes(setup.id),
    'a non-binding guess must not brick the goods');
});

test('D47: the appraisal records how many times the player looked', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 0);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const shop = s2.window.WastelandShop;
  shop.appraiseItem(id);
  const after = s2.state().grid.items[id].item;
  assert.equal(after.appraisalAttempts, 1,
    'the item must record that one look happened: ' + JSON.stringify(after.appraisalAttempts));
});

test('D47: the player can ask for a second look', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    setStamina(st, 100);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const shop = s2.window.WastelandShop;
  assert.equal(typeof shop.reappraiseItem, 'function',
    'the shop must expose a re-appraisal action — otherwise a wrong call is final');
  const first = shop.appraiseItem(id);
  const second = shop.reappraiseItem(id);
  assert.ok(second && second.verdict, 'the re-appraisal must return a verdict: ' + JSON.stringify(second));
  const after = s2.state().grid.items[id].item;
  assert.equal(after.appraisalAttempts, 2,
    'the second look must be counted: ' + JSON.stringify(after.appraisalAttempts));
  assert.ok(first && second, 'both verdicts must be returned');
});

test('D47: a re-appraisal costs stamina', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    setStamina(st, 100);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const shop = s2.window.WastelandShop;
  shop.appraiseItem(id);
  const before = s2.state().playerSkill.health;
  shop.reappraiseItem(id);
  const after = s2.state().playerSkill.health;
  assert.ok(after < before,
    'a re-appraisal must cost stamina (before ' + before + ', after ' + after + ')');
});

test('D47: a re-appraisal with too little stamina changes nothing', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    setStamina(st, 0);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const shop = s2.window.WastelandShop;
  const first = shop.appraiseItem(id);
  const second = shop.reappraiseItem(id);
  assert.deepEqual(second, first,
    'without the stamina to pay, the verdict must stand');
  const after = s2.state().grid.items[id].item;
  assert.equal(after.appraisalAttempts, 1,
    'a failed re-appraisal must not count as a look: ' + JSON.stringify(after.appraisalAttempts));
});

test('D47: the player cannot re-appraise forever', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 100);
    setStamina(st, 100);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const shop = s2.window.WastelandShop;
  shop.appraiseItem(id);
  for (let i = 0; i < 12; i++) {
    s2.values.set(SAVE_KEY, JSON.stringify(s2.state()));
    const sess = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)}, s2.rnd);
    sess.window.WastelandShop.reappraiseItem(id);
    s2.values.set(SAVE_KEY, JSON.stringify(sess.state()));
  }
  const sess = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)}, s2.rnd);
  const after = sess.state().grid.items[id].item;
  assert.ok(after.appraisalAttempts <= 8,
    'the number of looks must be capped — unlimited re-rolls would make the skill meaningless: ' +
    after.appraisalAttempts);
});

/* 上一条只量了「次数别涨太猛」，没量「上限真的会挡住」。
 * 这里钉死上限本身：超过上限之后，复核**不再改结论、不再计数**。
 *
 * 体力必须给得**够多** —— 否则循环会先卡在体力上，
 * 上限那道闸门根本没被走到，测试就成了摆设。
 * 而要给到「够多」，光把体力调高还不够：
 * 复核费用一次比一次贵（8/14/20/26…），
 * 20 次复核要花掉一百六十几点体力 —— 所以给十万，
 * 让**唯一**能停住循环的理由只剩下那道上限。 */
test('D47: the re-appraisal cap really stops the player', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 100);
    setStamina(st, 100000);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const shop = s2.window.WastelandShop;
  shop.appraiseItem(id);

  /* 一口气复核到上限为止，记录每一次复核之后的次数。
   *
   * 注意：getState() 返回的是**深拷贝** —— 每次复核都要写回存档再重载，
   * 而且必须把**这一轮**的结果带进下一轮。
   * 早先这里一直写回最初的 s2.state()，
   * 于是每一轮都把上一轮的进度抹掉了，
   * 循环其实只跑了一次 —— 上限那道闸门根本没被走到，
   * 删掉上限的变异也就抓不住。 */
  let live = s2.state();
  const counts = [];
  let lastVerdict = null;
  for (let i = 0; i < 20; i++) {
    s2.values.set(SAVE_KEY, JSON.stringify(live));
    const sess = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)}, s2.rnd);
    const res = sess.window.WastelandShop.reappraiseItem(id);
    live = sess.state();
    counts.push(live.grid.items[id].item.appraisalAttempts);
    if (counts[counts.length - 1] !== counts[counts.length - 2]) lastVerdict = res && res.verdict;
  }
  const maxSeen = Math.max.apply(null, counts);
  assert.ok(maxSeen > 0, 'some re-appraisals must have happened');
  /* 体力必须还富着 —— 否则是体力停住了循环，不是上限停住的。 */
  assert.ok(live.playerSkill.health > 1000,
    'stamina must not be what stopped the loop: ' + live.playerSkill.health);

  /* 上限之内，次数必须**每次都涨**（不能偷偷卡住）。 */
  assert.equal(counts[0], 2, 'the first re-appraisal must count: ' + counts.join(','));
  assert.ok(maxSeen >= 4,
    'the player must be able to look several times — one look is not a re-appraisal: ' +
    counts.join(','));
  /* 到了上限之后，次数不许再涨，结论不许再变。 */
  assert.ok(maxSeen <= 6,
    'the cap must be a real cap, not "it grew but not that fast": ' + maxSeen);

  s2.values.set(SAVE_KEY, JSON.stringify(live));
  const sess = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)}, s2.rnd);
  const res = sess.window.WastelandShop.reappraiseItem(id);
  const item = sess.state().grid.items[id].item;
  assert.equal(item.appraisalAttempts, maxSeen,
    'past the cap the look counter must stop: ' + item.appraisalAttempts + ' vs ' + maxSeen);
  assert.equal(res && res.verdict, lastVerdict,
    'past the cap the verdict must stand: ' + JSON.stringify(res));
});

test('D47: the re-appraisal cost grows with the number of looks', function () {
  const shopSrc = readSrc('wasteland-shop.js');
  assert.ok(/function\s+_appraisalRetryCost/.test(shopSrc),
    'there must be a function that prices a re-appraisal');
  assert.ok(/APPRAISE_RETRY_COST\s*\+\s*APPRAISE_RETRY_STEP\s*\*\s*Math\.max/.test(shopSrc),
    'the re-appraisal cost must grow with the number of looks');
});

/* ══ D48：鉴定的代价要真的落地 ═══════════════════════════ */

/* M3 抓的是这一条：appraiseItem 的「已鉴定就直接返回」闸门
 * 一旦不看 binding，玩家就**再也不能用同一个动作拿到新结论**。
 * 表现是：眼力没练出来时的那句「看不准」会**永久粘在货上**，
 * 玩家练成了眼力也改不回来 —— 除非另外开了「再看一眼」那条路。
 * 所以这里量的是：眼力练出来之后，再走 appraiseItem 必须拿到**新**的结论。 */
test('D47: once the eye is trained, a plain appraisal yields a fresh verdict', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 0);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const first = s2.window.WastelandShop.appraiseItem(id);
  assert.equal(first.binding, false,
    'an untrained look must not count: ' + JSON.stringify(first));
  assert.equal(first.verdict, 'uncertain',
    'an untrained look must say "unsure": ' + JSON.stringify(first));

  /* 眼力练出来了，再走一次普通的鉴定。 */
  s2.values.set(SAVE_KEY, JSON.stringify(s2.state()));
  const sess = rewrite(createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)}, s2.rnd), function (st) {
    setEye(st, 60);
  });
  const second = sess.window.WastelandShop.appraiseItem(id);
  assert.equal(second.binding, true,
    'a trained look must count: ' + JSON.stringify(second));
  assert.notEqual(second.verdict, 'uncertain',
    'a trained look must not stay stuck on "unsure" — the eye improved, the verdict must too: ' +
    JSON.stringify(second));
});

test('D47: a binding verdict is stable — a second look does not reroll it', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const shop = s2.window.WastelandShop;
  const first = shop.appraiseItem(id);
  const second = shop.appraiseItem(id);
  assert.deepEqual(second, first,
    'a conclusive verdict must be stable — the player may ask for a second look explicitly');
  const after = s2.state().grid.items[id].item;
  assert.equal(after.appraisalAttempts, 1,
    'the plain appraisal must not consume a look on a conclusive verdict: ' +
    JSON.stringify(after.appraisalAttempts));
});

test('D47: a non-binding verdict must not depress the price', function () {
  const s = createSession();
  const core = s.core();

  /* 两件同品类的货：一件鉴出了「看不准」（不算数），一件没鉴过。
   * 它们的柜台出价必须**一样** ——
   * 不算数的结论等于没查，拿它压价 25% 就是拿噪声当依据。
   * 于是「眼力差的人卖货天生少赚」，而他根本没法改善，
   * 因为练习正是鉴定技能唯一的来源。 */
  function offerWith(appraisal) {
    const base = createSession();
    let id = null;
    const sess = rewrite(base, function (st) {
      st.gold = 100000;
      setEye(st, 60);
      id = stockOne(st, core, 'iron_ingot_1kg', {
        genuine: false, appraised: appraisal ? true : undefined,
        appraisal: appraisal || undefined
      });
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
    sess.callbacks.queue.cb.onActivate(target.id);
    sess.callbacks.counter.onSlotDrop({itemId: id, slotIdx: 0});
    return sess.state().counterState.offer;
  }

  const unappraised = offerWith(null);
  const nonBinding = offerWith({verdict: 'uncertain', confidence: 0.5, method: 'skill', binding: false});
  assert.ok(unappraised > 0 && nonBinding > 0,
    'both counter offers must be real (unappraised ¤' + unappraised + ', non-binding ¤' + nonBinding + ')');
  assert.equal(nonBinding, unappraised,
    'a non-binding verdict must be valued exactly like no verdict at all ' +
    '(¤' + nonBinding + ' vs ¤' + unappraised + ')');
});

test('D48: APPRAISE_COST is no longer a dead constant', function () {
  const shopSrc = readSrc('wasteland-shop.js');
  const uses = shopSrc.match(/APPRAISE_COST\b/g) || [];
  assert.ok(uses.length >= 2,
    'APPRAISE_COST must be *used* somewhere, not just declared: ' + uses.length + ' occurrence(s)');
  /* 光有第二次出现还不够 —— 注释里提一句也算。
   * 所以要在**剥掉注释之后**再数一次。 */
  const body = stripComments(shopSrc);
  const live = body.match(/APPRAISE_COST\b/g) || [];
  assert.ok(live.length >= 2,
    'APPRAISE_COST must be used in real code, not just mentioned in a comment: ' +
    live.length + ' live occurrence(s)');
});

test('D48: the first appraisal is free', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    setStamina(st, 100);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  const before = s2.state().playerSkill.health;
  s2.window.WastelandShop.appraiseItem(id);
  const after = s2.state().playerSkill.health;
  assert.equal(after, before,
    'the first appraisal must be free — otherwise a rookie cannot start learning');
});

test('D48: the source wires a stamina cost into the appraisal chain', function () {
  const shopSrc = readSrc('wasteland-shop.js');
  const body = stripComments(shopSrc);
  assert.ok(/_spendStamina\(/.test(body),
    'the appraisal chain must actually spend stamina');
  assert.ok(/APPRAISE_RETRY_COST|APPRAISE_RETRY_STEP/.test(body),
    'the stamina cost must come from a named constant');
});

test('D48: the stamina cost is announced to the player', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    setStamina(st, 100);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  s2.window.WastelandShop.appraiseItem(id);
  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(id);
  const d = s2.callbacks.detail;
  assert.ok(d, 'the detail panel must render');
  const UI = loadRealUI(s2.core());
  const container = makeNode('div');
  UI.renderItemDetail(container, d.item, [], 60, 100, function () {}, function () {},
    function () {}, {retryCost: 8, bindingSkill: 1});
  const text = deepText(container);
  assert.ok(text.indexOf('体力') !== -1,
    'the panel must say what a second look costs: ' + text.slice(0, 400));
});

/* ══ D49：柜台上的货改了结论，出价必须重算 ═════════════════ */

test('D49: appraising an item on the counter refreshes the offer', function () {
  const s = createSession();
  const core = s.core();
  const setup = withMaterialNpc(s, core, {
    eye: 60,
    item: {genuine: false}   /* 仿品，但还没查 */
  });
  const sess = setup.sess;
  activateTestNpc(sess);
  sess.callbacks.counter.onSlotDrop({itemId: setup.id, slotIdx: 0});

  const before = sess.state().counterState.offer;
  assert.ok(before > 0, 'the counter must make an offer: ' + before);

  /* 现在把它鉴成仿品 —— 出价必须掉下来。 */
  sess.window.WastelandShop.appraiseItem(setup.id);
  const after = sess.state().counterState.offer;
  assert.ok(after < before,
    'the offer must drop once the fake is appraised (before ¤' + before + ', after ¤' + after + ')');
});

test('D49: re-appraising an item on the counter refreshes the offer', function () {
  const s = createSession();
  const core = s.core();
  const setup = withMaterialNpc(s, core, {
    eye: 60,
    stamina: 100,
    item: {genuine: false}
  });
  const sess = setup.sess;
  activateTestNpc(sess);
  sess.callbacks.counter.onSlotDrop({itemId: setup.id, slotIdx: 0});

  const before = sess.state().counterState.offer;
  sess.window.WastelandShop.appraiseItem(setup.id);
  const after = sess.state().counterState.offer;
  assert.ok(after < before,
    'the offer must drop once the fake is appraised (before ¤' + before + ', after ¤' + after + ')');
});

test('D49: the counter payload carries the appraisal state of each slot', function () {
  const s = createSession();
  const core = s.core();
  const setup = withMaterialNpc(s, core, {
    eye: 60,
    item: {genuine: true}
  });
  const sess = setup.sess;
  activateTestNpc(sess);
  sess.callbacks.counter.onSlotDrop({itemId: setup.id, slotIdx: 0});
  sess.window.WastelandShop.appraiseItem(setup.id);

  const data = sess.callbacks.counterData;
  assert.ok(data && Array.isArray(data.slots), 'the counter payload must carry the slots');
  const slot = data.slots.filter(Boolean)[0];
  assert.ok(slot, 'the placed item must be in the payload');
  assert.equal(slot.appraised, true,
    'the slot must carry the appraisal state: ' + JSON.stringify(slot.appraisal));
  assert.ok(slot.appraisal && slot.appraisal.binding !== undefined,
    'the slot must carry whether the verdict counts: ' + JSON.stringify(slot.appraisal));
  assert.equal(slot.appraisal.binding, true,
    'a trained look on the counter must report as binding: ' + JSON.stringify(slot.appraisal));
});

test('D49: the counter payload carries the player\'s eye and the retry price', function () {
  const s = createSession();
  const core = s.core();
  const setup = withMaterialNpc(s, core, {
    eye: 60,
    item: {genuine: true}
  });
  const sess = setup.sess;
  activateTestNpc(sess);
  sess.callbacks.counter.onSlotDrop({itemId: setup.id, slotIdx: 0});
  const data = sess.callbacks.counterData;
  assert.ok(typeof data.reappraiseCost === 'number' && data.reappraiseCost > 0,
    'the counter payload must carry the re-appraisal price: ' + JSON.stringify(data.reappraiseCost));
  assert.ok(typeof data.bindingSkill === 'number' && data.bindingSkill >= 0 && data.bindingSkill <= 100,
    'the counter payload must carry the eye threshold: ' + JSON.stringify(data.bindingSkill));
  const slot = data.slots.filter(Boolean)[0];
  assert.ok(slot && typeof slot.identifySkill === 'number' && slot.identifySkill === 60,
    'each slot must carry the player\'s eye for its category: ' + JSON.stringify(slot));
});

test('D49: the counter panel shows the appraisal state of the goods on it', function () {
  const s = createSession();
  const core = s.core();
  const setup = withMaterialNpc(s, core, {
    eye: 60,
    item: {genuine: true}
  });
  const sess = setup.sess;
  activateTestNpc(sess);
  sess.callbacks.counter.onSlotDrop({itemId: setup.id, slotIdx: 0});
  sess.window.WastelandShop.appraiseItem(setup.id);

  const UI = loadRealUI(sess.core());
  const container = makeNode('div');
  const data = sess.callbacks.counterData;
  UI.renderCounter(container, data, {
    onConfirm(){}, onRemoveFromSlot(){}, onCancel(){},
    onAppraiseItem(){}, onReappraiseItem(){}
  });
  const text = deepText(container);
  assert.ok(text.indexOf('台面上的货 · 鉴定') !== -1,
    'the counter must head the appraisal panel with what it is: ' + text.slice(0, 600));
  assert.ok(text.indexOf('看着是真货') !== -1,
    'the counter must report the appraisal state of the goods on it: ' + text.slice(0, 600));
  assert.ok(text.indexOf('未鉴定') === -1,
    'the counter must not still claim the goods are unappraised: ' + text.slice(0, 600));
});

/* 未鉴定的货摆在台面上时，界面必须说「未鉴定」并给一个查一下的入口 ——
 * 「成交前才查」恰恰是最容易晚的一步。 */
test('D49: an unappraised item on the counter says so and offers a check', function () {
  const s = createSession();
  const core = s.core();
  const setup = withMaterialNpc(s, core, {
    eye: 60,
    item: {genuine: true}
  });
  const sess = setup.sess;
  activateTestNpc(sess);
  sess.callbacks.counter.onSlotDrop({itemId: setup.id, slotIdx: 0});

  const UI = loadRealUI(sess.core());
  const container = makeNode('div');
  const data = sess.callbacks.counterData;
  UI.renderCounter(container, data, {
    onConfirm(){}, onRemoveFromSlot(){}, onCancel(){},
    onAppraiseItem(){}, onReappraiseItem(){}
  });
  const text = deepText(container);
  assert.ok(text.indexOf('未鉴定') !== -1,
    'the counter must say the goods on it were never appraised: ' + text.slice(0, 600));
  assert.ok(text.indexOf('查一下') !== -1,
    'the counter must offer to appraise the goods on it: ' + text.slice(0, 600));
});

test('D49: the source recomputes the counter offer after an appraisal', function () {
  const shopSrc = readSrc('wasteland-shop.js');
  assert.ok(/function\s+_refreshCounterOfferAfterAppraisal/.test(shopSrc),
    'there must be a function that refreshes the offer after an appraisal');
  const body = stripComments(shopSrc);
  const fn = body.match(/function\s+_refreshCounterOfferAfterAppraisal[\s\S]{0,1200}?\n  \}/);
  assert.ok(fn && /evaluateCounterOffer\(\)/.test(fn[0]),
    'the refresh function must actually re-evaluate the offer');
  /* 两处鉴定入口都要调用它。 */
  const calls = body.match(/_refreshCounterOfferAfterAppraisal\(item\)/g) || [];
  assert.ok(calls.length >= 2,
    'both the first appraisal and the re-appraisal must refresh the offer: ' + calls.length + ' call(s)');
});

/* ══ 界面：结论要看得懂 ═════════════════════════════════ */

test('D47: the detail panel says whether the verdict counts', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  s2.window.WastelandShop.appraiseItem(id);
  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(id);
  const d = s2.callbacks.detail;

  const UI = loadRealUI(s2.core());
  const container = makeNode('div');
  UI.renderItemDetail(container, d.item, [], 60, 100, function () {}, function () {},
    function () {}, {retryCost: 8, bindingSkill: 1});
  const text = deepText(container);
  assert.ok(text.indexOf('算数') !== -1,
    'the panel must say whether the look counts: ' + text.slice(0, 400));
  assert.ok(text.indexOf('眼力') !== -1,
    'the panel must show the player\'s eye: ' + text.slice(0, 400));
});

test('D47: an untrained player is told the truth about their eyes', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 0);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  s2.window.WastelandShop.appraiseItem(id);
  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(id);
  const d = s2.callbacks.detail;

  const UI = loadRealUI(s2.core());
  const container = makeNode('div');
  UI.renderItemDetail(container, d.item, [], 0, 100, function () {}, function () {},
    function () {}, {retryCost: 8, bindingSkill: 1});
  const text = deepText(container);
  assert.ok(text.indexOf('不算数') !== -1,
    'the panel must mark an untrained look as not counting: ' + text.slice(0, 400));
  assert.ok(text.indexOf('看不出真假') !== -1,
    'the panel must explain why the untrained look fails: ' + text.slice(0, 400));
});

test('D47: the detail panel offers a second-look button once the eye is trained', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  s2.window.WastelandShop.appraiseItem(id);
  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(id);
  const d = s2.callbacks.detail;
  assert.equal(typeof d.onReappraise, 'function',
    'the detail panel must receive a re-appraisal callback');

  const UI = loadRealUI(s2.core());
  const container = makeNode('div');
  UI.renderItemDetail(container, d.item, [], 60, 100, function () {}, function () {},
    function () {}, {retryCost: 8, bindingSkill: 1});
  const text = deepText(container);
  assert.ok(text.indexOf('再看一眼') !== -1,
    'the panel must offer a second look: ' + text.slice(0, 400));
});

test('D47: the shop hands the panel a re-appraisal callback', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  s2.window.WastelandShop.appraiseItem(id);
  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(id);
  const d = s2.callbacks.detail;
  assert.equal(typeof d.onReappraise, 'function',
    'the shop must wire a re-appraisal callback into the detail panel');
  const res = d.onReappraise(id);
  assert.ok(res && res.verdict, 'the callback must actually re-appraise: ' + JSON.stringify(res));
});

test('D47: the confidence is labelled as the probability the goods are genuine', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: true});
  });
  s2.window.WastelandShop.appraiseItem(id);
  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.grid.onSelect(id);
  const d = s2.callbacks.detail;

  const UI = loadRealUI(s2.core());
  const container = makeNode('div');
  UI.renderItemDetail(container, d.item, [], 60, 100, function () {}, function () {},
    function () {}, {retryCost: 8, bindingSkill: 1});
  const text = deepText(container);
  assert.ok(text.indexOf('真货可能') !== -1,
    'the panel must say the confidence is the chance the goods are genuine: ' + text.slice(0, 400));
});

test('D47: an old save without a binding flag keeps its old semantics', function () {
  const s = createSession();
  const core = s.core();
  let id = null;
  const s2 = rewrite(s, function (st) {
    setEye(st, 60);
    id = stockOne(st, core, 'iron_ingot_1kg', {genuine: false, appraised: true,
      appraisal: {verdict: 'fake', confidence: 0.9, method: 'skill'}});
  });
  /* 老存档里的结论没有 binding 字段 —— 那时的结论一律按「算数」处理。 */
  const setup = withMaterialNpc(s2, core, {eye: 60});
  const sess = setup.sess;
  activateTestNpc(sess);
  sess.callbacks.counter.onSlotDrop({itemId: id, slotIdx: 0});
  const st = sess.state();
  assert.ok(!st.counterState.slots.includes(id),
    'an old conclusive fake verdict must still block the counter');
});

test('D47: the source has a binding gate on the counter', function () {
  const shopSrc = stripComments(readSrc('wasteland-shop.js'));
  assert.ok(/_appraisalBinding/.test(shopSrc),
    'there must be a helper that decides whether a verdict counts');
  assert.ok(/_appraisalBinding\(entry\.item\)/.test(shopSrc),
    'the counter gate must consult that helper');
});

/* ══ 收口 ═══════════════════════════════════════════════════ */
console.log('');
console.log('passed ' + passed + ', failed ' + failed);
process.exit(failed ? 1 : 0);
