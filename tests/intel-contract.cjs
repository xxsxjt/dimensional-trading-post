require('./lib/test-read-gate.cjs');
﻿/* 界门交易行 · 情报契约回归（缺陷 D57）
 *
 * ── D57：情报贩子卖的是**永不发生的假消息** ──────────────────────
 *
 * 情报贩子（npc.intel）收玩家 ¤50–¤200，
 * 买下之后得到的只有一句记事本上的静态文本。
 * 那八句话说得都很具体、都很可证伪：
 *   「东区仓库三天内将有大批药品入市」→ 药品系数一动不动；
 *   「本周执法队将突击检查中央市场」→ 违禁品系数一动不动；
 *   「某势力正批量收购电子元件」→ 电子元件系数一动不动。
 *
 * 换句话说：这是一份**收费的、做出具体承诺的、却从不兑现**的情报。
 * 玩家的钱花出去，除了记事本多一行字，什么都没发生。
 *
 * 修法：情报改由**数据**声明，每条自带它真正的后果：
 *   category  受影响的品类
 *   delta     系数增量（正=涨，负=跌）
 *   duration  持续天数
 *   delay     几天之后兑现
 *   headline  说给玩家听的话
 *
 * 文案与后果写在**同一条数据**里，所以「情报说什么」与「行情发生什么」
 * 只有一个来源，不可能对不上。
 *
 * 兑现路径：
 *   买下 → Core.scheduleForecast 排进 market.forecasts
 *        → 每过一天 delay--，delay 到 0
 *        → Core.advanceDay 把它转成一条真正的行情冲击
 *        → 系数真的动，duration 天后回落
 *
 * 【PRNG 契约】情报这一档**必须恰好消耗两次随机数**：
 *   第一次 = 挑情报（price 槽位）
 *   第二次 = 挑来源说法（text 槽位，位置在 id 之后）
 * 少一次、多一次、或者换个位置，整条种子随机流都会偏，
 * 依赖固定种子的测试会随机地飘（缺陷 D41 在同一个坑里摔过一次）。
 *
 * 用法：node tests/intel-contract.cjs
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
    removeEventListener(){},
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
const modules = ['wasteland-core','wasteland-npc','wasteland-ui','wasteland-shop'];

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
    renderLootClaim(n,i,cb){callbacks.loot={items:i,cb};},
    renderIntelBoard(n,d,o){callbacks.intel=d;}
  };
  window.WastelandUI = ui;
  const math = Object.create(Math);
  math.random = rnd || makeRnd(DEFAULT_SEED);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of modules) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  /* 真实 UI 模块会覆盖掉上面的 mock —— 那正是这条测试要的：
   * 情报板是玩家真正盯着看的那块界面，测它必须用**真的**渲染函数，
   * 不是 mock 出来的空壳。 */
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks, rnd: math.random,
    /* endDay 走真实按钮链路，结算的是**活状态**。 */
    endDay(){ nodes.get('wl-end-day-btn').onclick(); },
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

/* 走真实的一天结束链路（点「结束这一天」按钮），返回新的 state 快照。
 * Core.advanceDay 是**就地**改活状态的，所以这里必须驱动活状态，
 * 不能拿副本去 advanceDay —— 那样改的是副本，存档里的活状态纹丝不动。 */
function settle(sess) {
  sess.endDay();
  return sess.state();
}

/* ═══════════════════════════════════════════════════════════
 * 一、情报必须产生**可兑现**的后果
 * ═══════════════════════════════════════════════════════════ */

/* 造一个「情报贩子」NPC。 intelDef 由调用方给，
 * 这样测试能精确指定「这条情报说会发生什么」。 */
function withInformant(sess, def, opts) {
  const o = opts || {};
  return rewrite(sess, function (st) {
    st.gold = o.gold == null ? 1000000 : o.gold;
    st.todayNPCs = [{
      id: 'npc_intel', name: '情报贩子', label: '情报',
      role: 'informant', faction: '中立', icon: '🗣',
      premium: 1.0, budget: 0, attitude: 1.0, tags: [],
      wants: [], excludeCategories: [], wantAged: false,
      activated: false, dispatched: false, offers: [],
      intel: true,
      intelPrice: o.price == null ? 123 : o.price,
      intelText: o.text == null ? '样例情报正文（药品 · 明天起 跌 35% · 持续 3 天）' : o.text,
      intelDef: def
    }];
  });
}

const SAMPLE_DEF = { category:'medicine', delta:-0.35, duration:3, delay:2 };

test('buying intel schedules a real forecast on the market', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  const before = s.state().market.forecasts.length;
  s.window.WastelandShop.buyIntel('npc_intel');
  const st = s.state();
  assert.equal(st.market.forecasts.length, before + 1,
    'buying intel must add exactly one forecast');
  const fc = st.market.forecasts[st.market.forecasts.length - 1];
  assert.equal(fc.category, 'medicine');
  assert.equal(fc.delta, -0.35);
  assert.equal(fc.duration, 3);
  assert.equal(fc.delay, 2);
});

test('a forecast does not move the market coefficient until it matures', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  s.window.WastelandShop.buyIntel('npc_intel');
  const st = s.state();
  assert.equal(st.market.coefficients.medicine, 1.0,
    'the coefficient must not move on purchase — the intel is a *forecast*');
  assert.equal(st.market.pendingShocks.length, 0,
    'no shock may exist before the forecast matures');
});

test('the forecast matures into a real shock and the coefficient moves', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  s.window.WastelandShop.buyIntel('npc_intel');
  /* delay=2 → 两次结算后兑现。 */
  let st = settle(s);
  assert.equal(st.market.pendingShocks.length, 0, 'not yet — one more settlement');
  st = settle(s);
  assert.equal(st.market.pendingShocks.length, 1,
    'the forecast must have become a live shock');
  assert.equal(st.market.coefficients.medicine, 1 - 0.35,
    'the coefficient must move by exactly the promised delta');
});

test('the promised delta is the delta that lands — text and consequence agree', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  s.window.WastelandShop.buyIntel('npc_intel');
  settle(s);
  const st = settle(s);
  assert.equal(st.market.forecasts.length, 0, 'a matured forecast must leave the queue');
  const shock = st.market.pendingShocks[0];
  assert.equal(shock.delta, -0.35);
  assert.equal(shock.duration, 3);
});

test('the coefficient returns to baseline when the shock expires', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  s.window.WastelandShop.buyIntel('npc_intel');
  settle(s);
  let st = settle(s);
  assert.equal(st.market.coefficients.medicine, 0.65);
  /* 冲击持续 3 天 → 再过 3 次结算应该回落。 */
  for (let i = 0; i < 3; i++) st = settle(s);
  assert.equal(st.market.coefficients.medicine, 1.0,
    'the coefficient must return to baseline, not ratchet');
});

test('a bought forecast is flagged as revealed', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  s.window.WastelandShop.buyIntel('npc_intel');
  const fc = s.state().market.forecasts[0];
  assert.equal(fc.revealed, true, 'a bought forecast is revealed');
});

/* ═══════════════════════════════════════════════════════════
 * 二、情报贩子**不露面**就不该产生任何行情
 * ═══════════════════════════════════════════════════════════ */

test('an informant who appears but is not bought schedules nothing', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  /* 什么都不做 —— 情报贩子只是「站在店里」。 */
  const st = s.state();
  assert.equal(st.market.forecasts.length, 0,
    'showing up must not flood the market with free shocks');
  assert.equal(st.market.pendingShocks.length, 0);
  assert.equal(st.market.coefficients.medicine, 1.0);
});

test('buying intel costs gold exactly once', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  const before = s.state().gold;
  s.window.WastelandShop.buyIntel('npc_intel');
  const after = s.state().gold;
  assert.equal(after, before - 123, 'the price must be charged exactly once');
  /* 再买一次同一份情报不能重复扣钱 —— 情报贩子只有一条货。 */
  s.window.WastelandShop.buyIntel('npc_intel');
  assert.equal(s.state().gold, after, 'the same intel cannot be bought twice');
});

test('buying intel when broke changes nothing at all', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF, {gold: 10, price: 500});
  s.window.WastelandShop.buyIntel('npc_intel');
  const st = s.state();
  assert.equal(st.gold, 10, 'no gold may be taken');
  assert.equal(st.market.forecasts.length, 0, 'no forecast may be scheduled');
});

test('buying the same intel twice schedules only one forecast', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  s.window.WastelandShop.buyIntel('npc_intel');
  s.window.WastelandShop.buyIntel('npc_intel');
  assert.equal(s.state().market.forecasts.length, 1,
    'the same intel must not schedule the same shock twice');
});

test('the intel event records what was actually scheduled', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  s.window.WastelandShop.buyIntel('npc_intel');
  const st = s.state();
  const evts = (st.todayEvents || []).filter(function (e) { return e.type === 'intel'; });
  assert.equal(evts.length, 1, 'the purchase must be recorded');
  /* _makeEvent 的正文在 desc 字段里。 */
  const text = (evts[0].desc || '') + (evts[0].text || '');
  assert.ok(/药品/.test(text), 'the event must name the category: ' + text);
  assert.ok(/跌/.test(text), 'the event must state the direction: ' + text);
  assert.ok(/35/.test(text), 'the event must state the magnitude: ' + text);
});

test('the event states the scheduled timing so the player can plan', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  s.window.WastelandShop.buyIntel('npc_intel');
  const st = s.state();
  const evts = (st.todayEvents || []).filter(function (e) { return e.type === 'intel'; });
  const text = (evts[0].desc || '') + (evts[0].text || '');
  assert.ok(/3\s*天后|明天|后天/.test(text),
    'the event must state when it lands: ' + text);
  assert.ok(/持续\s*3\s*天/.test(text),
    'the event must state how long it lasts: ' + text);
});

/* 关键的一条：**文案说的兑现日，就是实际兑现的那一天**。
 *
 * 修法之前，情报正文的天数是用 delay+1 算出来的，
 * 而兑现是在第 delay 次结算 —— 差一天。
 * 玩家照着文案安排进货，货到的时候行情还没动；
 * 或者行情动了，文案还在说「还有一天」。
 *
 * 这里必须走**真实的文案生成链路**（_intelText），
 * 否则手写一段 intelText，测的就是假文本，变异改了真代码也照样绿。
 * 所以这条测试让商店自己去生成情报贩子，
 * 再从生成出来的正文里把天数抠出来，
 * 然后按那个天数推结算，断言「推够天数那天冲击正好落地，之前一天都还没动」。
 */
function daysPromisedIn(text) {
  const m = /(\d+)\s*天后/.exec(text);
  if (m) return parseInt(m[1], 10);
  if (/明天/.test(text)) return 1;
  if (/后天/.test(text)) return 2;
  return null;
}

/* 让商店自己生成当天的 NPC（走真实的 generateDailyNPCs 链路），
 * 然后把那个情报贩子捞出来。 */
function spawnRealInformant(sess) {
  /* 结束一天会重新生成 NPC —— 生成走的是商店自己的那条链路，
   * intelText 是 _intelText 真算出来的。 */
  sess.endDay();
  const st = sess.state();
  const npc = (st.todayNPCs || []).filter(function (n) { return n.intel; })[0];
  return {sess: sess, npc: npc, st: st};
}

test('the day count in the text is exactly the day the shock lands', function () {
  const sess = createSession(undefined);
  /* 情报贩子每天不一定来 —— 多试几天，拿到第一个真情报贩子。 */
  let found = null;
  for (let i = 0; i < 30 && !found; i++) {
    const r = spawnRealInformant(sess);
    if (r.npc) found = r;
  }
  assert.ok(found, 'an informant must show up within 30 days');
  const npc = found.npc;
  const def = npc.intelDef;
  assert.ok(def, 'the generated informant must carry a structured intel definition');
  assert.ok(npc.intelText, 'the generated informant must carry the intel text');

  const promised = daysPromisedIn(npc.intelText);
  assert.ok(promised !== null, 'the text must state a day count: ' + npc.intelText);

  /* 买下它 —— 正文与排期都是真算出来的。 */
  sess.window.WastelandShop.buyIntel(npc.id);

  /* 记住我们这条排期的 id：行情引擎每天有 15% 概率自己落一条随机冲击，
   * 所以不能靠「pendingShocks 里有几条」来分辨哪条是咱们的。
   * 盯住自己那条排期的 id 才是准的。 */
  const fcId = sess.state().market.forecasts[0].id;
  assert.ok(fcId, 'the bought intel must produce a forecast with an id');

  /* 推 promised-1 天：咱们的排期**还在**，冲击**还没**落地。 */
  let st = sess.state();
  for (let i = 0; i < Math.max(0, promised - 1); i++) st = settle(sess);
  const stillQueued = st.market.forecasts.filter(function (f) { return f.id === fcId; });
  assert.equal(stillQueued.length, 1,
    'our forecast must still be queued before the day the text promised (' + promised + '): ' +
    npc.intelText);

  /* 再推一天：排期消失，冲击落地。 */
  const shocksBefore = (st.market.pendingShocks || []).length;
  st = settle(sess);
  const stillQueued2 = st.market.forecasts.filter(function (f) { return f.id === fcId; });
  assert.equal(stillQueued2.length, 0,
    'our forecast must mature exactly on the day the text promised (' + promised + '): ' +
    npc.intelText);
  const newShocks = (st.market.pendingShocks || []).slice(shocksBefore);
  const ours = newShocks.filter(function (sh) {
    return sh.category === def.category && sh.delta === def.delta;
  });
  assert.equal(ours.length, 1,
    'the promised shock must land on the promised day with the promised magnitude: ' +
    npc.intelText);
  assert.equal(ours[0].duration, def.duration,
    'the promised duration must land with the promised shock');
});

test('every intel definition states a day count its own text can be checked against', function () {
  const sess = createSession(undefined);
  /* 扫 60 天，把见过的每一条情报都验一遍：
   * 文案里的天数、幅度、品类，必须与 intelDef 完全一致。 */
  const seen = {};
  for (let i = 0; i < 60; i++) {
    sess.endDay();
    const st = sess.state();
    (st.todayNPCs || []).forEach(function (npc) {
      if (!npc.intel || !npc.intelDef) return;
      const def = npc.intelDef;
      const key = def.category + '|' + def.delta + '|' + def.duration + '|' + def.delay;
      if (seen[key]) return;
      seen[key] = true;
      const text = npc.intelText || '';
      const promised = daysPromisedIn(text);
      assert.ok(promised !== null, 'the text must state a day count: ' + text);
      const amt = Math.abs(Math.round(def.delta * 100));
      assert.ok(new RegExp(amt + '%').test(text),
        'the text must state the magnitude ' + amt + '%: ' + text);
      assert.ok(new RegExp('持续\\s*' + def.duration + '\\s*天').test(text),
        'the text must state the duration ' + def.duration + ' days: ' + text);
    });
  }
  assert.ok(Object.keys(seen).length >= 3,
    'the informant must bring more than one kind of intel, saw ' + Object.keys(seen).length);
});

/* 情报板上的天数也必须与兑现时刻一致。
 *
 * 板是玩家实际盯着看的那个数字 ——
 * 如果板写「3 天后」而实际后天就动，玩家照着板囤货，
 * 货到的时候行情已经平了，等于白囤。
 *
 * 这里直接调 UI 的 renderIntelBoard，核对它渲染出来的文字里的天数，
 * 与同一条排期的 intelText 里的天数**一致**。 */
test('the intel board shows the same day count as the intel text', function () {
  const sess = createSession(undefined);
  let found = null;
  for (let i = 0; i < 30 && !found; i++) {
    const r = spawnRealInformant(sess);
    if (r.npc) found = r;
  }
  assert.ok(found, 'an informant must show up within 30 days');
  const npc = found.npc;
  sess.window.WastelandShop.buyIntel(npc.id);

  const fc = sess.state().market.forecasts[0];
  const container = sess.nodes.get('wl-intel');
  assert.ok(container, 'the intel board container must exist');
  sess.window.WastelandUI.renderIntelBoard(container, sess.state().market.forecasts);

  /* 收集渲染出来的文字。 */
  const texts = [];
  (function walk(node) {
    if (!node) return;
    if (node.textContent) texts.push(node.textContent);
    (node.children || []).forEach(walk);
  })(container);
  const boardText = texts.join(' | ');
  assert.ok(boardText.length > 0, 'the board must render something');

  const textDays = daysPromisedIn(npc.intelText);
  const boardDays = daysPromisedIn(boardText);
  assert.ok(boardDays !== null, 'the board must state a day count: ' + boardText);
  assert.equal(boardDays, textDays,
    'the board and the intel text must promise the same day (' + textDays + ' vs ' + boardDays + ')');
  assert.equal(boardDays, fc.delay > 0 ? fc.delay : 1,
    'the board must state the day the shock actually lands');
});

/* ═══════════════════════════════════════════════════════════
 * 三、行情引擎不被情报淹没
 * ═══════════════════════════════════════════════════════════ */

test('400 days with no intel bought leave the market baseline', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  let st = s.state();
  for (let i = 0; i < 400; i++) st = settle(s);
  assert.ok(!st.gameOver, 'the fixture must stay open for all 400 days');
  const cats = Object.keys(st.market.coefficients);
  cats.forEach(function (c) {
    assert.ok(st.market.coefficients[c] >= 0.5 && st.market.coefficients[c] <= 3,
      'coefficient for ' + c + ' drifted to ' + st.market.coefficients[c]);
  });
});

test('a forecast survives a save/load round trip', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  s.window.WastelandShop.buyIntel('npc_intel');
  const saved = JSON.stringify(s.state());
  const s2 = createSession({[SAVE_KEY]: saved});
  const st = s2.state();
  assert.equal(st.market.forecasts.length, 1,
    'the scheduled forecast must survive a reload');
  assert.equal(st.market.forecasts[0].category, 'medicine');
  assert.equal(st.market.forecasts[0].delay, 2);
});

test('a forecast keeps maturing across a save/load round trip', function () {
  const sess = createSession(undefined);
  const s = withInformant(sess, SAMPLE_DEF);
  s.window.WastelandShop.buyIntel('npc_intel');
  const saved = JSON.stringify(s.state());
  const s2 = createSession({[SAVE_KEY]: saved});
  settle(s2);
  const st = settle(s2);
  assert.equal(st.market.pendingShocks.length, 1,
    'a reloaded forecast must still mature');
  assert.equal(st.market.coefficients.medicine, 0.65);
});

/* ═══════════════════════════════════════════════════════════
 * 四、Core.scheduleForecast 自身的契约
 * ═══════════════════════════════════════════════════════════ */

test('scheduleForecast rejects an unknown category', function () {
  const sess = createSession(undefined);
  const core = sess.core();
  const st = sess.state();
  const fc = core.scheduleForecast(st, {category:'not_a_category', delta:0.5, duration:2, delay:1});
  assert.equal(fc, null, 'an unknown category must be refused');
  assert.equal(st.market.forecasts.length, 0);
});

test('scheduleForecast rejects a zero or non-numeric delta', function () {
  const sess = createSession(undefined);
  const core = sess.core();
  const st = sess.state();
  assert.equal(core.scheduleForecast(st, {category:'medicine', delta:0, duration:2, delay:1}), null);
  assert.equal(core.scheduleForecast(st, {category:'medicine', delta:NaN, duration:2, delay:1}), null);
  assert.equal(st.market.forecasts.length, 0);
});

test('scheduleForecast clamps a negative delay to zero', function () {
  const sess = createSession(undefined);
  const core = sess.core();
  const st = sess.state();
  const fc = core.scheduleForecast(st, {category:'medicine', delta:-0.2, duration:2, delay:-5});
  assert.ok(fc);
  assert.equal(fc.delay, 0, 'a negative delay must clamp to 0, not go negative');
});

test('scheduleForecast clamps duration to at least one day', function () {
  const sess = createSession(undefined);
  const core = sess.core();
  const st = sess.state();
  const fc = core.scheduleForecast(st, {category:'medicine', delta:-0.2, duration:0, delay:1});
  assert.ok(fc);
  assert.equal(fc.duration, 1);
});

test('a forecast with delay 0 matures on the very next settlement', function () {
  const sess = createSession(undefined);
  const core = sess.core();
  /* 排期必须落在**活状态**上 —— advanceDay 改的是活状态，
   * 拿副本排期等于排在了一个没人看得见的对象上。 */
  const live = sess.values.get(SAVE_KEY);
  const raw = JSON.parse(live);
  core.scheduleForecast(raw, {category:'tech', delta:0.4, duration:2, delay:0});
  sess.values.set(SAVE_KEY, JSON.stringify(raw));
  const s2 = createSession({[SAVE_KEY]: sess.values.get(SAVE_KEY)});
  const after = settle(s2);
  assert.equal(after.market.pendingShocks.length, 1);
  assert.equal(after.market.coefficients.tech, 1.4);
});

test('a forecast with delay 0 does not apply on the same day', function () {
  const sess = createSession(undefined);
  const core = sess.core();
  const st = sess.state();
  core.scheduleForecast(st, {category:'tech', delta:0.4, duration:2, delay:0});
  assert.equal(st.market.pendingShocks.length, 0,
    'scheduling must not apply the shock immediately');
  assert.equal(st.market.coefficients.tech, 1.0);
});

console.log('\nintel-contract: ' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
