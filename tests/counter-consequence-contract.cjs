require('./lib/test-read-gate.cjs');
/* 界门交易行 · 柜台后果契约回归（缺陷 D55 / D56）
 *
 * ── D55：「当场翻脸」只是记事本上的一句话 ──────────────────────
 *
 * confirmCounterSale 以前的顺序是反的：
 *   1. 先 `state.gold += cs.offer`（钱入账）
 *   2. 再逐件算假货的后果
 *   3. 不管后果是什么，都往延迟队列里塞一条 -5 声望
 *   4. outcome === 'face' 时额外记一条「拒绝收货并拂袖而去」
 *
 * 于是记事本上能同时读到两件互相打架的事：
 *   · 「向 X 成交，入账 ¤17。」
 *   · 「【货】被当场识破，X 拒绝收货并拂袖而去。」
 * 而余额 +17，货没了，那 -5 声望还进了延迟队列，几天之后再扣一次。
 *
 * 「当场翻脸」这个后果在实现上只影响了一句记事文案 ——
 * 钱照拿，货照没，声望照扣。
 *
 * 修法：**先算后果，再结算**。
 *   face → 整笔交易作废：货退回仓库，钱不付，声望**立刻** -5，
 *          不进延迟队列。
 *
 * ── D56：无声无息的后果照样扣声望 ──────────────────────────────
 *
 * resolveOutcome 的六种后果里，「没有声张」（silent）
 * 和「不了了之」（nothing）根本不代表任何公开的追责 ——
 * 买家既没声张也没举报，凭什么扣玩家 5 点声望？
 *
 * 而延迟反馈以前是**无条件**入队的。于是「软弱」「健谈」这些性格标签
 * 在后果上全是装饰：不管对方当场翻脸还是闷声不响，一律扣 5 点。
 *
 * 修法：只有**真的会追责**的后果才扣声望。
 *   note / spread / report → 进延迟队列，到期扣 -5。
 *   silent / nothing      → 不扣，也不进队列。
 *
 * 用法：node tests/counter-consequence-contract.cjs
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
    toggle(v,force){const en=force==null?!classes.has(v):!!force;if(en)classes.add(v);else classes.delete(v);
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
    renderMachineZone(n,d){callbacks.machines=d;},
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

/* 造一位商旅 + 摆好货，返回一个可以成交的会话。
 *
 * opts.tags 是商旅的性格标签 —— 它决定 resolveOutcome 的后果：
 *   ['多疑'] → 当场识破概率 0.6 → 'face'
 *   ['守法'] → 0.6 概率 'report'，否则 'note' → 都会追责
 *   ['软弱'] → 恒定 'nothing' → 不追责
 *
 * opts.rnd 是随机源 —— 用来把「当场识破」和「记在心里」都钉死。
 */
function buildSession(opts) {
  const o = opts || {};
  const s = createSession(undefined, o.rnd);
  const core = s.core();
  const ids = [];
  const sess = rewrite(s, function (st) {
    st.gold = 1000000;
    Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
    (o.items || [{quality: 3, genuine: false}]).forEach(function (spec) {
      ids.push(stockOne(st, core, spec.skuId || 'iron_ingot_1kg', spec));
    });
    st.todayNPCs = [{
      id: 'npc_test', name: '测试商旅', label: '测试',
      role: 'collector', faction: '中立', icon: '🏗',
      premium: 1.0, budget: 1000000, attitude: 1.0, tags: o.tags || [],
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
  /* 摆货上柜台。 */
  ids.forEach(function (id, i) {
    sess.callbacks.counter.onSlotDrop({itemId: id, slotIdx: i});
  });
  return {sess: sess, ids: ids};
}

/* 结算事件的类型筛选。 */
function eventsOf(st, type) {
  return (st.todayEvents || []).filter(function (e) { return e.type === type; });
}

/* ═══════════════════════════════════════════════════════════
 * 一、D55：当场翻脸 = 整笔交易作废
 * ═══════════════════════════════════════════════════════════ */

/* 钉死「当场识破」的三步判定：
 *
 *   1. NPC.evaluateTrade 判的是**买家**眼里这件货是什么。
 *      给商旅挂 '鉴定专家:material' 标签 → 走工具鉴定分支，
 *      直接返回 {verdict:'fake', confidence:1}，**一次随机都不消耗** ——
 *      这是把这一段钉死的关键（否则眼力不够时会走「纯随机猜测」，
 *      随机源一变结论就变）。
 *   2. resolveOutcome：'多疑' → 当场识破概率 0.6
 *      random = 0.1 < 0.6 → 'face'（当场翻脸）
 *
 * 之所以用**常量**随机源而不是序列：常量 0.1 让上面每一次随机判定
 * 都落在同一侧，结论永远一致。
 */
const FACE = {tags: ['鉴定专家:material', '多疑'], rnd: () => 0.1};

/* 钉死「记在心里」（会追责）：
 *   1. 工具鉴定 → 'fake'
 *   2. '多疑' 不在；'记仇' 不在；'软弱' 不在；
 *      '守法' → random < 0.6 ? 'report' : 'note'
 *      random = 0.7 → 不小于 0.6 → 'note'（记在心里，会追责）
 *   3. 延迟 = 1 + floor(0.7 × 3) = 3 天
 */
const NOTE = {tags: ['鉴定专家:material', '守法'], rnd: () => 0.7};

/* 钉死「不了了之」（不追责）：
 *   1. 工具鉴定 → 'fake'
 *   2. '软弱' → 恒定返回 'nothing'（与随机无关）
 */
const SILENT = {tags: ['鉴定专家:material', '软弱'], rnd: () => 0.7};

test('D55: a buyer who spots the fake on the spot pays nothing', function () {
  const built = buildSession(Object.assign({items: [{quality: 3, genuine: false}]}, FACE));
  const sess = built.sess;
  const before = sess.state();
  const goldBefore = before.gold;

  sess.callbacks.counter.onConfirm();

  const after = sess.state();
  assert.equal(after.gold, goldBefore,
    'a rejected consignment must not pay out (gold ' + goldBefore + ' → ' + after.gold + ')');
  assert.equal(eventsOf(after, 'counter_sale').length, 0,
    'a rejected consignment must not record a sale');
  assert.equal(eventsOf(after, 'counter_sale_rejected').length, 1,
    'the rejection must be recorded exactly once');
});

test('D55: a rejected consignment gives the goods back', function () {
  const built = buildSession(Object.assign({items: [{quality: 3, genuine: false}]}, FACE));
  const sess = built.sess;
  const itemId = built.ids[0];

  sess.callbacks.counter.onConfirm();

  const after = sess.state();
  assert.ok(after.grid.items[itemId],
    'the refused goods must go back into the warehouse — they cannot vanish');
  assert.equal(after._counterItems && Object.keys(after._counterItems).length, 0,
    'the counter must be emptied after a rejection');
  assert.equal(after.counterState.phase, 'idle',
    'the counter must be reset after a rejection');
  assert.equal(after.counterState.offer, null,
    'the stale offer must be cleared after a rejection');
});

test('D55: a rejection costs reputation right away and never queues a feedback', function () {
  const built = buildSession(Object.assign({items: [{quality: 3, genuine: false}]}, FACE));
  const sess = built.sess;
  const before = sess.state();

  sess.callbacks.counter.onConfirm();

  const after = sess.state();
  assert.equal(after.reputation.overall, before.reputation.overall - 5,
    'being caught on the spot must cost -5 reputation immediately (got ' +
    (after.reputation.overall - before.reputation.overall) + ')');
  assert.equal((after.fbPending || []).length, 0,
    'an on-the-spot rejection must not enter the delayed feedback queue — ' +
    'it is already settled, queuing it would charge the player twice');
});

test('D55: the delayed queue never charges again after a rejection', function () {
  const built = buildSession(Object.assign({items: [{quality: 3, genuine: false}]}, FACE));
  const sess = built.sess;
  const before = sess.state();

  sess.callbacks.counter.onConfirm();
  const afterReject = sess.state();

  /* 推 8 天 —— 延迟反馈最长 3 天，早该到期了。 */
  let rep = afterReject.reputation.overall;
  let fired = 0;
  for (let d = 0; d < 8; d++) {
    sess.nodes.get('wl-end-day-btn').onclick();
    const st = sess.state();
    fired += eventsOf(st, 'feedback').length;
    rep = st.reputation.overall;
  }
  assert.equal(fired, 0,
    'a rejected consignment must never fire a delayed feedback (fired ' + fired + ')');
  assert.equal(rep, afterReject.reputation.overall,
    'the reputation must not move again after the immediate penalty (delta ' +
    (rep - afterReject.reputation.overall) + ')');
});

test('D55: a rejection never reports a completed sale', function () {
  const built = buildSession(Object.assign({
    items: [{quality: 3, genuine: true}, {quality: 3, genuine: false}]
  }, FACE));
  const sess = built.sess;

  sess.callbacks.counter.onConfirm();

  const after = sess.state();
  const rejected = eventsOf(after, 'counter_sale_rejected');
  assert.equal(rejected.length, 1, 'the rejection must be recorded once');
  /* 记事本里不能同时出现「成交」和「拒绝收货」两种互相打架的说法。 */
  assert.equal(eventsOf(after, 'counter_sale').length, 0,
    'the log must not claim a sale that was voided');
  assert.ok(/作废|一分钱没付/.test(rejected[0].desc),
    'the rejection note must say the deal did not go through: ' + rejected[0].desc);
});

test('D55: the source settles the consequence before the money', function () {
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
  const i = src.indexOf('function confirmCounterSale');
  assert.ok(i >= 0, 'confirmCounterSale must exist');
  const body = src.slice(i, i + 6000);
  /* 「先算后果」的标记必须出现在「钱入账」之前。 */
  const outcomeAt = body.indexOf('resolveOutcome');
  const goldAt = body.indexOf('state.gold += earned');
  assert.ok(outcomeAt >= 0, 'the consequence must be resolved inside confirmCounterSale');
  assert.ok(goldAt >= 0, 'the payout must exist inside confirmCounterSale');
  assert.ok(outcomeAt < goldAt,
    'the consequence must be resolved BEFORE the money is paid — ' +
    'otherwise "the buyer refused" can no longer void anything');
});

/* ═══════════════════════════════════════════════════════════
 * 二、D56：只有会追责的后果才扣声望
 * ═══════════════════════════════════════════════════════════ */

test('D56: a buyer who keeps quiet costs no reputation', function () {
  /* '软弱' 的 resolveOutcome 恒定返回 'nothing' ——
   * 买家什么都没说，凭什么扣玩家 5 点声望？ */
  const built = buildSession({
    items: [{quality: 3, genuine: false}],
    tags: SILENT.tags,
    rnd: SILENT.rnd
  });
  const sess = built.sess;
  const before = sess.state();

  sess.callbacks.counter.onConfirm();

  const after = sess.state();
  assert.equal((after.fbPending || []).length, 0,
    'a consequence-free outcome must not enter the delayed feedback queue');
  assert.equal(after.reputation.overall, before.reputation.overall + 2,
    'a sale to a buyer who kept quiet must only credit the normal +2 (got ' +
    (after.reputation.overall - before.reputation.overall) + ')');
});

test('D56: a consequence-free outcome never charges later', function () {
  const built = buildSession({
    items: [{quality: 3, genuine: false}],
    tags: SILENT.tags,
    rnd: SILENT.rnd
  });
  const sess = built.sess;

  sess.callbacks.counter.onConfirm();
  const afterSale = sess.state();

  let rep = afterSale.reputation.overall;
  let fired = 0;
  for (let d = 0; d < 8; d++) {
    sess.nodes.get('wl-end-day-btn').onclick();
    const st = sess.state();
    fired += eventsOf(st, 'feedback').length;
    rep = st.reputation.overall;
  }
  assert.equal(fired, 0,
    'a consequence-free outcome must never fire a feedback (fired ' + fired + ')');
  assert.equal(rep, afterSale.reputation.overall,
    'the reputation must not move at all for a consequence-free outcome (delta ' +
    (rep - afterSale.reputation.overall) + ')');
});

test('D56: a buyer who holds a grudge does queue a feedback', function () {
  /* '守法' + random 0.7 → 'note'（记在心里）—— 会追责，该扣。 */
  const built = buildSession(Object.assign({items: [{quality: 3, genuine: false}]}, NOTE));
  const sess = built.sess;
  const before = sess.state();

  sess.callbacks.counter.onConfirm();

  const after = sess.state();
  assert.equal((after.fbPending || []).length, 1,
    'an outcome that leads to action must enter the delayed feedback queue');
  assert.equal(after.reputation.overall, before.reputation.overall + 2,
    'the sale itself must still credit the normal +2');
});

/* 【窗口为什么是 12000】
 * 这两条是**源码文本**检查，窗口必须够长才能覆盖到真正的判定点。
 * 以前写的是 9000 —— 那时候 fbQueue.add 落在窗口内的第 8900 字附近，
 * 离边界只差几十个字。D61 在这段前面加了长注释（说明为什么分阵营
 * 也要扣），fbQueue.add 就被挤出窗口了，两条测试一起飘红。
 *
 * 但**不该为了迁就窗口去删注释** —— 注释记的是「为什么」，
 * 删了它下一个改代码的人又会踩同一个坑。
 * 正确做法是：窗口按**函数实际长度**取，而不是拍一个魔法数字。
 * 这里取「从 confirmCounterSale 到下一个顶层函数」为止，
 * 窗口跟着函数一起长，永远不会因为加注释而失效。 */
function confirmCounterSaleBody(src) {
  const i = src.indexOf('function confirmCounterSale');
  assert.ok(i > 0, '找不到 confirmCounterSale');
  /* 下一个顶层 function 声明（两个空格缩进）就是函数边界。 */
  const rest = src.slice(i + 1);
  const m = rest.match(/\n  function [A-Za-z_$]/);
  const end = m ? i + 1 + m.index : src.length;
  return src.slice(i, end);
}

test('D56: only actionable outcomes are queued', function () {
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
  const body = confirmCounterSaleBody(src);
  assert.ok(/rec\.outcome\s*===\s*'silent'\s*\|\|\s*rec\.outcome\s*===\s*'nothing'/.test(body),
    'the queueing branch must skip the two consequence-free outcomes explicitly');
  assert.ok(/fbQueue\.add\(feedback,\s*delay\)/.test(body),
    'the delayed feedback must still be queued for actionable outcomes');
});

test('D56: the source no longer queues a feedback unconditionally', function () {
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
  const body = confirmCounterSaleBody(src);
  /* 队列入口必须被**后果判定**把门。
   *
   * 【为什么不用「往前看 N 字」的窗口】
   * 以前是 `body.slice(addAt - 1200, addAt)`。那是个魔法数字：
   * 判定与入队之间隔了多少字，取决于中间有多少注释 ——
   * D61 在中间加了一段说明「为什么分阵营也要扣」的注释，
   * 间隔就涨到 1376，判定被挤出窗口，测试飘红。
   *
   * 但「入队之前 1200 字里有没有判定」本来就不是个稳的判据：
   * 改个注释长度就飘，说明它测的是**排版**不是**逻辑**。
   *
   * 正确判据：**门必须在入队之前**，而且是**提前 return** 形式 ——
   * 「不追责就直接跳过」这件事必须是显式的早退，
   * 不能是「先入队再判断」。
   * 所以这里直接找那个 early-return 判定，并断言它在 addAt 之前。 */
  const addAt = body.indexOf('fbQueue.add(feedback');
  assert.ok(addAt > 0, 'the delayed feedback must still be queued');

  /* 找「不追责就跳过」的那道门：
   *   if (rec.outcome === 'silent' || rec.outcome === 'nothing' ||
   *       rec.outcome === 'forgive') return;
   * 它必须**在入队之前** —— 否则就是「先入队再判断」，
   * 那样不追责的后果照样会进队列、照样会被扣声望。 */
  const gateRe = /rec\.outcome\s*===\s*'silent'[\s\S]{0,200}?return;/;
  const gateMatch = gateRe.exec(body);
  assert.ok(gateMatch,
    'the queueing branch must skip the consequence-free outcomes explicitly');
  assert.ok(gateMatch.index < addAt,
    'the gate must come BEFORE the queueing — otherwise the feedback is queued ' +
    'and only then filtered, which is the unconditional-queue bug all over again');
});

/* ═══════════════════════════════════════════════════════════
 * 三、守恒：钱、货、声望三者必须对得上
 * ═══════════════════════════════════════════════════════════ */

test('conservation: a normal sale moves the goods and pays for them', function () {
  const built = buildSession(Object.assign({items: [{quality: 3, genuine: true}]}, NOTE));
  const sess = built.sess;
  const itemId = built.ids[0];
  const before = sess.state();

  sess.callbacks.counter.onConfirm();

  const after = sess.state();
  assert.ok(after.gold > before.gold,
    'a genuine sale must pay out (gold ' + before.gold + ' → ' + after.gold + ')');
  assert.equal(after.grid.items[itemId], undefined,
    'the sold goods must leave the warehouse');
  assert.equal(after._counterItems && Object.keys(after._counterItems).length, 0,
    'the counter must be emptied');
  assert.equal(after.tradeCount, before.tradeCount + 1,
    'a completed sale must count as a trade');
});

test('conservation: a rejected sale moves nothing but the reputation', function () {
  const built = buildSession(Object.assign({items: [{quality: 3, genuine: false}]}, FACE));
  const sess = built.sess;
  const before = sess.state();

  sess.callbacks.counter.onConfirm();

  const after = sess.state();
  assert.equal(after.gold, before.gold, 'a rejected sale must not move money');
  assert.equal(after.tradeCount, before.tradeCount,
    'a rejected sale must not count as a trade');
  assert.equal(after.reputation.overall, before.reputation.overall - 5,
    'a rejected sale must cost reputation');
});

test('conservation: rejected goods go to the waiting area when the warehouse is full', function () {
  const s = createSession();
  const core = s.core();
  /* 把仓库塞满：铺满所有格位，再塞一件货。 */
  const sess = rewrite(s, function (st) {
    st.gold = 1000000;
    Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
    /* 先用 2x2 的货把仓库铺满 */
    const filler = core.createItem('iron_ingot_1kg', {quality: 1, genuine: true});
    for (let row = 0; row < st.grid.rows; row++) {
      for (let col = 0; col < st.grid.cols; col++) {
        if (core.canPlace(st.grid, filler, col, row)) {
          /* 每件都要独立 id，不能复用同一个 item 对象 */
          const it = core.createItem('iron_ingot_1kg', {quality: 1, genuine: true});
          core.place(st.grid, it, col, row);
        }
      }
    }
    st.todayNPCs = [{
      id: 'npc_test', name: '测试商旅', label: '测试',
      role: 'collector', faction: '中立', icon: '🏗',
      premium: 1.0, budget: 1000000, attitude: 1.0, tags: FACE.tags,
      wants: [{category: 'material', qty: 8}],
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

  /* 仿品是从**待领区**以外拿不到位置的 —— 所以先把它放进仓库的最后一格。
   * 换个思路：直接把它写进柜台槽位，绕开仓库满不满的判定。 */
  const live = sess.state();
  const fakeItem = {
    id: 'fake_rejected', name: '假铁锭', category: 'material', subtype: 'ingot',
    w: 1, h: 1, quality: 3, genuine: false, basePrice: 20, rotated: false,
    origin: 'trade', tags: []
  };
  live._counterItems = {fake_rejected: fakeItem};
  live.counterState.slots[0] = 'fake_rejected';
  live.counterState.phase = 'negotiating';
  live.counterState.offer = 100;
  sess.values.set(SAVE_KEY, JSON.stringify(live));
  const sess2 = createSession({[SAVE_KEY]: sess.values.get(SAVE_KEY)}, FACE.rnd);

  const before = sess2.state();
  const returnedBefore = (before.returnedLoot || []).length;

  sess2.callbacks.counter.onConfirm();

  const after = sess2.state();
  /* 货不能凭空消失：要么进了仓库，要么进了待领区。 */
  const inWarehouse = !!after.grid.items.fake_rejected;
  const inWaiting = (after.returnedLoot || []).some(function (it) { return it.id === 'fake_rejected'; });
  assert.ok(inWarehouse || inWaiting,
    'the refused goods must end up in the warehouse or the waiting area — ' +
    'they cannot vanish (warehouse=' + inWarehouse + ', waiting=' + inWaiting + ')');
  if (!inWarehouse) {
    assert.ok((after.returnedLoot || []).length > returnedBefore,
      'overflow goods must be moved into the waiting area');
    const note = eventsOf(after, 'counter_sale_rejected')[0];
    assert.ok(/待领区/.test(note.desc),
      'the note must tell the player where the goods went: ' + note.desc);
  }
});

/* ═══════════════════════════════════════════════════════════
 * 四、重复结算的守恒
 * ═══════════════════════════════════════════════════════════ */

test('conservation: one fake sale costs exactly one reputation hit', function () {
  const built = buildSession(Object.assign({items: [{quality: 3, genuine: false}]}, NOTE));
  const sess = built.sess;
  const before = sess.state();

  sess.callbacks.counter.onConfirm();

  let st = sess.state();
  let fired = 0;
  for (let d = 0; d < 8; d++) {
    sess.nodes.get('wl-end-day-btn').onclick();
    st = sess.state();
    fired += eventsOf(st, 'feedback').length;
  }
  const delta = st.reputation.overall - before.reputation.overall;
  assert.equal(delta, 2 - 5,
    'one fake sale must cost exactly -5 reputation net (got ' + delta + ')');
  assert.equal(fired, 1,
    'exactly one feedback must fire (got ' + fired + ')');
});

console.log('');
console.log('counter-consequence-contract: ' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
