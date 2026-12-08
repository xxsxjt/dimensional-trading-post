require('./lib/test-read-gate.cjs');
/* 玩家生存层 —— 契约测试（v0.1 缺口 V1，设计文档 14 章）
 *
 * 14 章写着：
 *   · 每天从库存取用食物/水；断供时掉得更快
 *   · 长期单一饮食 → 营养失衡
 *   · 患病是**概率触发**（超过健康阈值越多，概率越高）
 *   · 发烧 → 谈判/鉴定成功率降低；手抖 → 鉴定精度下降；
 *     体力不足 → 体力上限/恢复下降；中毒 → 必须用解毒针清除
 *   · 中毒不自动消退
 *   · 界面上看得见：两条需求、症状及其具体影响
 *
 * 而代码里**一条都没有** —— 玩家不吃不喝也不会怎样，
 * 目录里明明有 antidote / antiserum / detox_pill，却只是普通药品。
 *
 * 本套盯的是这一章的**契约**：
 *
 * 一、两条需求存在，各 0–100
 * 二、每日结算从库存取用，最差的先吃；断供掉得更快
 * 三、连续同一种饮食 ≥ 3 天 → 营养失衡，且有可观测后果
 * 四、患病是概率触发（不是硬触发），概率可从阈值推出来
 * 五、四种症状各有可观测后果
 * 六、中毒不自动消退，只能用解毒针清除
 * 七、界面看得见（面板 + 顶栏）
 *
 * 用法：node tests/survival-layer-contract.cjs
 */
const assert = require('node:assert/strict');
const { createSession, makeRnd, rewrite, mutate, loadRealUI, deepText, makeNode } = require('./lib/sandbox.cjs');

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
  console.log('PASS ' + msg);
}
function eq(a, b, msg) {
  assert.equal(a, b, msg);
  checks++;
  console.log('PASS ' + msg);
}
function near(a, b, eps, msg) {
  assert.ok(Math.abs(a - b) <= (eps == null ? 1e-9 : eps),
    msg + ' —— 实测 ' + a + '，期望 ' + b);
  checks++;
  console.log('PASS ' + msg);
}

/* 放一件货进仓库，返回 item.id。 */
function stockOne(st, core, skuId, opts) {
  const o = opts || {};
  const item = core.createItem(skuId, {
    quality: o.quality == null ? 3 : o.quality,
    genuine: o.genuine == null ? true : o.genuine,
    origin: o.origin || 'trade',
    appraised: o.appraised == null ? true : o.appraised,
    appraisal: o.appraised === false ? null
      : (o.appraisal || {verdict: 'authentic', confidence: 1, method: 'trust'})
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

/* 清空仓库。 */
function clearGrid(live, core) {
  Object.keys(live.grid.items).forEach(id => core.remove(live.grid, id));
}

/* 找一件食物 / 一件水 / 一支解毒物。 */
function findSku(core, pred) {
  const catalog = core.ITEM_CATALOG || {};
  return Object.keys(catalog).find(id => pred(catalog[id], id)) || null;
}
function findFood(core) {
  return findSku(core, d => d.category === 'food');
}
function findWater(core) {
  return findSku(core, d => d.category === 'water');
}
function findAntidote(core) {
  return findSku(core, d =>
    (d.tags || []).indexOf('antidote') !== -1 || d.subtype === 'antidote');
}

/* 结束一天（走真实按钮，不直接调内部函数）。 */
function endDay(s) {
  s.endDay();
  return s.state();
}

/* ══ 一、两条需求存在，各 0–100 ═════════════════════════════ */
{
  const s = createSession(undefined, makeRnd(0x501));
  const st = s.state();
  ok(st.needs && typeof st.needs === 'object', 'state.needs 必须存在');
  ok(st.needs.food !== undefined, 'state.needs.food 必须存在');
  ok(st.needs.water !== undefined, 'state.needs.water 必须存在');
  ok(st.needs.food >= 0 && st.needs.food <= 100, '食物需求在 0–100 之间');
  ok(st.needs.water >= 0 && st.needs.water <= 100, '饮水需求在 0–100 之间');

  const p = s.window.WastelandShop.survivalPosture();
  ok(Array.isArray(p.needs) && p.needs.length === 2, '面板要下发两条需求');
  const keys = p.needs.map(n => n.key);
  ok(keys.indexOf('food') !== -1, '面板要有 food');
  ok(keys.indexOf('water') !== -1, '面板要有 water');
  p.needs.forEach(n => {
    ok(Number.isFinite(n.max) && n.max > 0, n.key + ' 要有上限');
    ok(Number.isFinite(n.drain) && n.drain > 0, n.key + ' 要有每天消耗');
    ok(Number.isFinite(n.restore) && n.restore > 0, n.key + ' 要有补回量');
    ok(Number.isFinite(n.shortageDrain) && n.shortageDrain > 0, n.key + ' 要有断供额外掉量');
  });
}

/* ══ 二、每日结算取用食物与饮水 ═════════════════════════════ */
{
  const s = createSession(undefined, makeRnd(0x502));
  const core = s.window.WastelandCore;
  const food = findFood(core), water = findWater(core);
  ok(food && water, '目录里必须有食物与饮水');
  mutate(s, live => {
    clearGrid(live, core);
    stockOne(live, core, food);
    stockOne(live, core, water);
    live.needs = {food: 40, water: 40};
  });
  const before = s.state();
  const foodId = Object.values(before.grid.items).map(e => e.item)
    .find(i => i.category === 'food').id;
  const waterId = Object.values(before.grid.items).map(e => e.item)
    .find(i => i.category === 'water').id;
  const st = endDay(s);
  ok(!st.grid.items[foodId], '结算后食物被取用了');
  ok(!st.grid.items[waterId], '结算后饮水被取用了');
  ok(st.needs.food > before.needs.food, '吃了东西 → 食物需求回升');
  ok(st.needs.water > before.needs.water, '喝了水 → 饮水需求回升');
}

/* ══ 二之二、断供时掉得更快 ═════════════════════════════════ */
{
  const s = createSession(undefined, makeRnd(0x503));
  const core = s.window.WastelandCore;
  mutate(s, live => {
    clearGrid(live, core);
    live.needs = {food: 80, water: 80};
  });
  const before = s.state();
  const st = endDay(s);
  const foodDrop = before.needs.food - st.needs.food;
  const waterDrop = before.needs.water - st.needs.water;
  ok(foodDrop > 0, '断供 → 食物需求下降');
  ok(waterDrop > 0, '断供 → 饮水需求下降');
  /* 断供掉量 = 每天消耗 + 断供额外掉量，必须大于单纯的消耗。 */
  const p = s.window.WastelandShop.survivalPosture();
  const f = p.needs.find(n => n.key === 'food');
  const w = p.needs.find(n => n.key === 'water');
  ok(foodDrop >= f.drain, '断供掉量至少要等于每天消耗');
  ok(waterDrop >= w.drain, '断供掉量至少要等于每天消耗');
  ok(f.drain + f.shortageDrain > f.drain, '断供额外掉量必须为正');
  /* 断供事件必须让玩家看见。 */
  const evs = (st.todayEvents || []).filter(e => e.type === 'survival_shortage');
  ok(evs.length >= 1, '断供必须有可读事件');
}

/* ══ 二之三、优先吃品质最低的 ═══════════════════════════════ */
{
  const s = createSession(undefined, makeRnd(0x504));
  const core = s.window.WastelandCore;
  const food = findFood(core);
  let goodId = null, badId = null;
  mutate(s, live => {
    clearGrid(live, core);
    /* 好的先放，差的后放 —— 结算必须挑**差**的那个吃。 */
    goodId = stockOne(live, core, food, {quality: 5});
    badId  = stockOne(live, core, food, {quality: 1});
    live.needs = {food: 50, water: 50};
  });
  const st = endDay(s);
  ok(!st.grid.items[badId], '品质最低的那件先被吃掉');
  ok(st.grid.items[goodId], '品质高的留着');
}

/* ══ 三、连续同一种饮食 ≥ 3 天 → 营养失衡 ══════════════════ */
{
  const s = createSession(undefined, makeRnd(0x505));
  const core = s.window.WastelandCore;
  const food = findFood(core), water = findWater(core);
  /* 每天补满库存，好让结算天天有得吃。 */
  function refill() {
    mutate(s, live => {
      clearGrid(live, core);
      stockOne(live, core, food);
      stockOne(live, core, water);
    });
  }
  refill();
  endDay(s);
  refill();
  endDay(s);
  const p2 = s.window.WastelandShop.survivalPosture();
  eq(p2.imbalanced, false, '连吃两天同一类还不算失衡');
  ok(p2.imbalanceDays >= 2, '失衡天数要记下来');

  refill();
  endDay(s);
  const p3 = s.window.WastelandShop.survivalPosture();
  eq(p3.imbalanced, true, '连吃三天同一类 → 营养失衡');
  ok(p3.imbalanceDays >= 3, '失衡天数必须够 3');
  ok(Number.isFinite(p3.imbalanceNeed) && p3.imbalanceNeed >= 3, '要下发失衡门槛');
  /* 失衡必须有可观测后果：体力恢复被压低。 */
  const st = s.window.WastelandShop.staminaPosture();
  ok(st.imbalanced === true, '体力姿态要能看出失衡');
  ok(st.recover < 30, '营养失衡 → 每天恢复变少 —— 实测 ' + st.recover);
}

/* ══ 四、患病是概率触发（不是硬触发）═════════════════════ */
{
  const s = createSession(undefined, makeRnd(0x506));
  const p = s.window.WastelandShop.survivalPosture();
  ok(Number.isFinite(p.illnessRisk), '面板要下发今天的患病概率');
  ok(p.illnessRisk >= 0 && p.illnessRisk <= 1, '患病概率在 0–1 之间');
  /* 满状态 → 概率很低，但不是 0 —— 概率触发仍然可能是 0（那是硬触发）。 */
  ok(p.illnessRisk > 0, '满状态也有概率（不是硬触发到 0）');
  ok(p.illnessRisk < 0.2, '满状态患病概率必须低 —— 实测 ' + p.illnessRisk);
}
{
  /* 需求越低 → 概率越高（阈值可推出来）。 */
  const s = createSession(undefined, makeRnd(0x507));
  const core = s.window.WastelandCore;
  mutate(s, live => {
    clearGrid(live, core);
    live.needs = {food: 5, water: 5};
  });
  const p = s.window.WastelandShop.survivalPosture();
  ok(p.illnessRisk > 0.2, '又饿又渴 → 患病概率显著升高 —— 实测 ' + p.illnessRisk);
  const need = p.needs.find(n => n.key === 'food');
  eq(need.low, true, '低于阈值要标出来');
}
{
  /* 概率触发：低需求连走很多天，症状出现的天数 < 天数。
   * （硬触发的话第一天就会病。） */
  const s = createSession(undefined, makeRnd(0x508));
  const core = s.window.WastelandCore;
  const food = findFood(core), water = findWater(core);
  let sickDay = -1;
  for (let d = 0; d < 12; d++) {
    mutate(s, live => {
      clearGrid(live, core);
      /* 只给水，不给食物 —— 饿着但不渴。 */
      stockOne(live, core, water);
      live.needs = {food: 30, water: 60};
    });
    const st = endDay(s);
    const sym = (st.health && st.health.symptoms) || {};
    if (Object.keys(sym).length && sickDay < 0) sickDay = d;
  }
  ok(sickDay >= 0, '饿着总会病');
  ok(sickDay > 0, '不是第一天就病 —— 概率触发，不是硬触发 —— 实测第 ' + (sickDay + 1) + ' 天');
}

{
  /* 缺水也单独算 —— 只有饿不渴，跟只有渴不饿，概率都必须涨。
   * （否则「两条需求其实是同一条」这种偷懒实现就混过去了。） */
  const s = createSession(undefined, makeRnd(0x51A));
  mutate(s, live => { live.needs = {food: 100, water: 5}; });
  const p = s.window.WastelandShop.survivalPosture();
  ok(p.illnessRisk > 0.15, '只有渴 → 患病概率上涨 —— 实测 ' + p.illnessRisk);
}
{
  const s = createSession(undefined, makeRnd(0x51B));
  mutate(s, live => { live.needs = {food: 5, water: 100}; });
  const p = s.window.WastelandShop.survivalPosture();
  ok(p.illnessRisk > 0.15, '只有饿 → 患病概率上涨 —— 实测 ' + p.illnessRisk);
}
{
  /* 营养失衡也抬患病概率 —— 两条需求满着的时候，失衡照样有代价。 */
  const s = createSession(undefined, makeRnd(0x51C));
  mutate(s, live => {
    live.needs = {food: 100, water: 100};
    live.health = live.health || {};
    live.health.diet = {subtype: 'canned', days: 5};
  });
  const p = s.window.WastelandShop.survivalPosture();
  eq(p.imbalanced, true, '连续五天同一类 → 失衡');
  ok(p.illnessRisk > 0.05, '失衡 → 患病概率上涨 —— 实测 ' + p.illnessRisk);
}

/* ══ 五、四种症状各有可观测后果 ═══════════════════════════ */
{
  /* 发烧 → 议价加成降低。 */
  const base = createSession(undefined, makeRnd(0x509));
  const baseP = base.window.WastelandShop.survivalPosture();
  ok(!baseP.symptoms.length, '开局没症状');

  const s = createSession(undefined, makeRnd(0x50A));
  mutate(s, live => {
    live.health = live.health || {};
    live.health.symptoms = {fever: {key: 'fever', sinceDay: 1, untilDay: 4, source: 'test'}};
  });
  const p = s.window.WastelandShop.survivalPosture();
  const fever = p.symptoms.find(x => x.key === 'fever');
  ok(fever, '面板要列出发烧');
  ok(fever.effects && fever.effects.length > 0, '发烧要写出具体影响');
  const fx = fever.effects.map(e => e.key);
  ok(fx.indexOf('negotiate') !== -1, '发烧要影响议价');
  ok(fx.indexOf('appraisal') !== -1, '发烧要影响鉴定');
}
{
  /* 发烧 → 议价加成真的降了（×0.7）。 */
  const s = createSession(undefined, makeRnd(0x50B));
  mutate(s, live => {
    live.playerSkill = live.playerSkill || {};
    live.playerSkill.negotiate = 100;
    live.health = live.health || {};
    live.health.symptoms = {fever: {key: 'fever', sinceDay: 1, untilDay: 4, source: 'test'}};
  });
  const cs = s.state().counterState;
  /* 走真实的柜台分解：摆货前的基准分解里 negotiate 那项。 */
  const Shop = s.window.WastelandShop;
  /* 手动摆一个商旅上台，触发基准分解。 */
  mutate(s, live => {
    live.todayNPCs = [{id: 'npc_x', name: '测试商旅', label: '测试商旅', role: 'trader',
      budget: 1000000, premium: 1.0, attitude: 1.0, wants: [], offers: [],
      activated: false, dispatched: false, tags: [], faction: '中立'}];
    live.counterState = {npcId: null, npc: null, slots: new Array(32).fill(null),
      phase: 'idle', offer: null, attitude: 1.0, tagMultiplier: 1.0};
    live._counterItems = {};
    live.health = live.health || {};
    live.health.symptoms = {fever: {key: 'fever', sinceDay: 1, untilDay: 4, source: 'test'}};
  });
  s.callbacks.queue.cb.onActivate('npc_x');
  const bd = s.state().counterState.priceBreakdown || [];
  const neg = bd.filter(p => p.key === 'negotiate')[0];
  ok(neg, '上台后必须有 negotiate 这一项');
  /* 无症状时满技能是 ×1.06；发烧 ×0.7 → 约 1.042。 */
  near(neg.value, 1 + 0.06 * 0.7, 1e-6,
    '发烧 → 议价加成 ×0.7 —— 实测 ' + neg.value);
}
{
  /* 手抖 → 鉴定噪声放大：同一件货多次鉴定的结论更飘。 */
  const mk = (seed) => {
    const s = createSession(undefined, makeRnd(seed));
    const core = s.window.WastelandCore;
    let id = null;
    mutate(s, live => {
      clearGrid(live, core);
      live.playerSkill = live.playerSkill || {};
      live.playerSkill.identify = live.playerSkill.identify || {};
      live.playerSkill.identify.material = 50;
      id = stockOne(live, core, 'iron_ingot_1kg', {quality: 3});
    });
    return {s: s, id: id};
  };
  const spread = (sym) => {
    const vals = [];
    for (let seed = 0x600; seed < 0x610; seed++) {
      const s = createSession(undefined, makeRnd(seed));
      const core = s.window.WastelandCore;
      let id = null;
      mutate(s, live => {
        clearGrid(live, core);
        live.playerSkill = live.playerSkill || {};
        live.playerSkill.identify = live.playerSkill.identify || {};
        live.playerSkill.identify.material = 50;
        id = stockOne(live, core, 'iron_ingot_1kg', {quality: 3, appraised: false});
        if (sym) {
          live.health = live.health || {};
          live.health.symptoms = {tremor: {key: 'tremor', sinceDay: 1, untilDay: 5, source: 'test'}};
        }
      });
      const r = s.window.WastelandShop.appraiseItem(id);
      vals.push(r.confidence);
    }
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / vals.length);
    return sd;
  };
  const calm = spread(false);
  const shaky = spread(true);
  ok(shaky > calm,
    '手抖 → 鉴定结论更飘 —— 无症状离散 ' + calm.toFixed(4) + '，手抖 ' + shaky.toFixed(4));
}
{
  /* 发烧 → 鉴定把握真的降了（×0.7）。 */
  const meanConf = (sym) => {
    const vals = [];
    for (let seed = 0x640; seed < 0x650; seed++) {
      const s = createSession(undefined, makeRnd(seed));
      const core = s.window.WastelandCore;
      let id = null;
      mutate(s, live => {
        clearGrid(live, core);
        live.playerSkill = live.playerSkill || {};
        live.playerSkill.identify = live.playerSkill.identify || {};
        live.playerSkill.identify.material = 50;
        id = stockOne(live, core, 'iron_ingot_1kg', {quality: 3, appraised: false});
        if (sym) {
          live.health = live.health || {};
          live.health.symptoms = {fever: {key: 'fever', sinceDay: 1, untilDay: 4, source: 'test'}};
        }
      });
      const r = s.window.WastelandShop.appraiseItem(id);
      vals.push(r.confidence);
    }
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  };
  const calm = meanConf(false);
  const fever = meanConf(true);
  ok(fever < calm,
    '发烧 → 鉴定把握下降 —— 无症状 ' + calm.toFixed(4) + '，发烧 ' + fever.toFixed(4));
}
{
  /* 体力不足 → 体力上限与恢复下降。 */
  const s = createSession(undefined, makeRnd(0x50C));
  mutate(s, live => {
    live.health = live.health || {};
    live.health.symptoms = {weakness: {key: 'weakness', sinceDay: 1, untilDay: 4, source: 'test'}};
  });
  const st = s.window.WastelandShop.staminaPosture();
  eq(st.weakness, true, '体力姿态要能看出体力不足');
  ok(st.max < 100, '体力不足 → 体力上限下降 —— 实测 ' + st.max);
  ok(st.recover < 30, '体力不足 → 每天恢复下降 —— 实测 ' + st.recover);
  /* 结算真的按有效上限恢复。 */
  const before = s.state().playerSkill.health;
  mutate(s, live => {
    live.playerSkill.health = 10;
    live.health = live.health || {};
    live.health.symptoms = {weakness: {key: 'weakness', sinceDay: 1, untilDay: 4, source: 'test'}};
  });
  endDay(s);
  const after = s.state().playerSkill.health;
  ok(after <= st.max, '恢复后不许超过有效体力上限 —— 实测 ' + after);
}
{
  /* 中毒：持续、不会自动消退。 */
  const s = createSession(undefined, makeRnd(0x50D));
  const core = s.window.WastelandCore;
  mutate(s, live => {
    clearGrid(live, core);
    live.health = live.health || {};
    live.health.symptoms = {poison: {key: 'poison', sinceDay: 1, untilDay: 1, source: 'test'}};
  });
  for (let d = 0; d < 6; d++) {
    mutate(s, live => {
      clearGrid(live, core);
      live.health = live.health || {};
      live.health.symptoms = {poison: {key: 'poison', sinceDay: 1, untilDay: 1, source: 'test'}};
    });
    endDay(s);
  }
  const st = s.state();
  ok(st.health.symptoms.poison, '过了六天中毒还在 —— 不会自动消退');
  const p = s.window.WastelandShop.survivalPosture();
  eq(p.poisoned, true, '面板要标出中毒');
  const poison = p.symptoms.find(x => x.key === 'poison');
  ok(poison, '面板要列出中毒');
  eq(poison.persistent, true, '中毒必须是持久症状');
  eq(poison.daysLeft, null, '持久症状没有到期日');
}

/* ══ 六、解毒针能清中毒 ═══════════════════════════════════ */
{
  const s = createSession(undefined, makeRnd(0x50E));
  const core = s.window.WastelandCore;
  const anti = findAntidote(core);
  ok(anti, '目录里必须有解毒物');
  let id = null;
  mutate(s, live => {
    clearGrid(live, core);
    live.health = live.health || {};
    live.health.symptoms = {poison: {key: 'poison', sinceDay: 1, untilDay: null, source: 'test'}};
    id = stockOne(live, core, anti);
  });
  const p = s.window.WastelandShop.survivalPosture();
  ok(p.antidotes.length >= 1, '面板要列出仓库里的解毒物');
  ok(p.antidotes[0].id === id, '解毒物要带 id（界面按钮靠它下单）');
  const r = s.window.WastelandShop.useAntidote(id);
  eq(r.ok, true, '用掉解毒针成功');
  const st = s.state();
  ok(!st.health.symptoms.poison, '中毒解除');
  ok(!st.grid.items[id], '解毒针被消耗掉了');
}
{
  /* 没有解毒物 → 用不了。 */
  const s = createSession(undefined, makeRnd(0x50F));
  const core = s.window.WastelandCore;
  mutate(s, live => {
    clearGrid(live, core);
    live.health = live.health || {};
    live.health.symptoms = {poison: {key: 'poison', sinceDay: 1, untilDay: null, source: 'test'}};
  });
  const p = s.window.WastelandShop.survivalPosture();
  eq(p.antidotes.length, 0, '仓库里没有解毒物');
  ok(p.poisoned, '但中毒还在 —— 只能等进货');
}
{
  /* 不是解毒物的东西不能拿来解毒。 */
  const s = createSession(undefined, makeRnd(0x510));
  const core = s.window.WastelandCore;
  let id = null;
  mutate(s, live => {
    clearGrid(live, core);
    live.health = live.health || {};
    live.health.symptoms = {poison: {key: 'poison', sinceDay: 1, untilDay: null, source: 'test'}};
    id = stockOne(live, core, 'iron_ingot_1kg');
  });
  const r = s.window.WastelandShop.useAntidote(id);
  eq(r.ok, false, '铁锭不能解毒');
  eq(r.reason, 'not_antidote', '拒绝理由必须是「不是解毒物」');
  ok(s.state().health.symptoms.poison, '拒绝之后中毒还在');
}

/* ══ 七、界面看得见 ═══════════════════════════════════════ */
{
  /* 【真渲染】面板必须真的把字画出来。
   * 桩界面只能验「调用了没有」，验不了「玩家看不看得见」。 */
  const UI = loadRealUI();
  ok(typeof UI.renderSurvival === 'function', '界面必须导出 renderSurvival');
  const s = createSession(undefined, makeRnd(0x540));
  const core = s.window.WastelandCore;
  const anti = findAntidote(core);
  mutate(s, live => {
    clearGrid(live, core);
    live.needs = {food: 20, water: 65};
    live.health = live.health || {};
    live.health.symptoms = {
      fever: {key: 'fever', sinceDay: 1, untilDay: 4, source: 'test'},
      poison: {key: 'poison', sinceDay: 1, untilDay: null, source: 'test'}
    };
    if (anti) stockOne(live, core, anti);
  });
  const p = s.window.WastelandShop.survivalPosture();
  const container = makeNode('div');
  UI.renderSurvival(container, p, {onUseAntidote: function () {}});
  const text = deepText(container);

  /* 两条需求：名字 + 当前值 + 上限。 */
  ok(text.indexOf('食物') !== -1, '面板要写出「食物」');
  ok(text.indexOf('饮水') !== -1, '面板要写出「饮水」');
  ok(/20\s*\/\s*100/.test(text), '面板要写出食物当前值 —— 实际：' + text.slice(0, 300));
  ok(/65\s*\/\s*100/.test(text), '面板要写出饮水当前值');
  /* 每天消耗与断供掉量 —— 玩家据此判断要囤多少。 */
  ok(text.indexOf('每天消耗') !== -1, '面板要写出每天消耗');
  ok(text.indexOf('断供') !== -1, '面板要写出断供掉量');
  /* 断供掉量必须是**下发的那个数** ——
   * 界面自己写死一个数，玩家就按那个数做判断，而结算用的是另一个。 */
  const foodNeed = p.needs.find(n => n.key === 'food');
  const waterNeed = p.needs.find(n => n.key === 'water');
  ok(text.indexOf('断供每天多掉 ' + foodNeed.shortageDrain) !== -1,
    '食物的断供掉量必须写出生效的那个数 —— 实际：' + text.slice(0, 400));
  ok(text.indexOf('断供每天多掉 ' + waterNeed.shortageDrain) !== -1,
    '饮水的断供掉量必须写出生效的那个数');
  /* 每天消耗也必须写出生效的那个数。 */
  ok(text.indexOf('每天消耗 ' + foodNeed.drain) !== -1,
    '每天消耗必须写出生效的那个数');

  /* 症状与**具体影响** —— 只写「你发烧了」没用。 */
  ok(text.indexOf('发烧') !== -1, '面板要写出发烧');
  ok(text.indexOf('议价加成') !== -1, '面板要写出发烧压低了议价加成');
  ok(text.indexOf('鉴定把握') !== -1, '面板要写出发烧压低了鉴定把握');
  ok(text.indexOf('中毒') !== -1, '面板要写出中毒');
  ok(text.indexOf('不会自己好') !== -1, '面板要写明中毒不会自己好');

  /* 患病概率与解毒区。 */
  ok(text.indexOf('患病概率') !== -1, '面板要写出患病概率');
  ok(text.indexOf('风险') !== -1, '低需求那一条要写出「风险上升」—— 玩家得知道为什么');
  ok(text.indexOf('解毒') !== -1, '面板要写出解毒区');
  ok(text.indexOf('用掉') !== -1, '面板要给出「用掉某支解毒物」的按钮');
}
{
  /* 【真渲染】解毒按钮必须真的能下单。 */
  const UI = loadRealUI();
  const s = createSession(undefined, makeRnd(0x541));
  const core = s.window.WastelandCore;
  const anti = findAntidote(core);
  let id = null;
  mutate(s, live => {
    clearGrid(live, core);
    live.health = live.health || {};
    live.health.symptoms = {poison: {key: 'poison', sinceDay: 1, untilDay: null, source: 'test'}};
    id = stockOne(live, core, anti);
  });
  const p = s.window.WastelandShop.survivalPosture();
  const container = makeNode('div');
  let asked = null;
  UI.renderSurvival(container, p, {onUseAntidote: function (itemId) { asked = itemId; }});
  /* 找到「用掉」那个按钮，点它。 */
  let btn = null;
  const walk = (node) => {
    if (!node || btn) return;
    if (node.tag === 'button' && /用掉/.test(deepText(node))) { btn = node; return; }
    (node.children || []).forEach(walk);
  };
  walk(container);
  ok(btn, '必须有一个「用掉解毒物」的按钮');
  btn.fire('click');
  eq(asked, id, '按钮必须把解毒物的 id 传出去');
}
{
  /* 【真渲染】没有解毒物时，界面必须说清楚「只能等进货」。 */
  const UI = loadRealUI();
  const s = createSession(undefined, makeRnd(0x542));
  const core = s.window.WastelandCore;
  mutate(s, live => {
    clearGrid(live, core);
    live.health = live.health || {};
    live.health.symptoms = {poison: {key: 'poison', sinceDay: 1, untilDay: null, source: 'test'}};
  });
  const p = s.window.WastelandShop.survivalPosture();
  const container = makeNode('div');
  UI.renderSurvival(container, p, {onUseAntidote: function () {}});
  const text = deepText(container);
  ok(text.indexOf('没有解毒') !== -1, '没有解毒物时必须说出来 —— 实际：' + text.slice(0, 300));
}
{
  /* 【真挂载】面板与顶栏必须真的被 render 写进去。
   *
   * 桩界面只记参数、不建 DOM，所以这一条走的是**节点本身**：
   *   · shop 必须在 render 里 getElementById('wl-survival') ——
   *     否则那个节点根本不会被造出来；
   *   · 顶栏节点必须被写上「生存 …」。 */
  const s = createSession(undefined, makeRnd(0x543));
  const core = s.window.WastelandCore;
  const food = findFood(core);
  mutate(s, live => {
    clearGrid(live, core);
    live.needs = {food: 20, water: 65};
    live.health = live.health || {};
    live.health.symptoms = {fever: {key: 'fever', sinceDay: 1, untilDay: 4, source: 'test'}};
    stockOne(live, core, food);
  });
  /* 走真实的 render 路径 —— 桩界面只记参数，验不了「挂到哪个节点上」。 */
  endDay(s);   /* render 会在结算末尾跑一遍 */
  const survivalNode = s.nodes.get('wl-survival');
  ok(survivalNode, 'render 必须请求 #wl-survival 节点（不然面板无处可挂）');
  const statNode = s.nodes.get('wl-stat-needs');
  ok(statNode, 'render 必须请求 #wl-stat-needs 节点（不然顶栏无处可写）');
  ok(/生存/.test(statNode.textContent || ''),
    '顶栏必须写出生存状态 —— 实际：' + (statNode.textContent || ''));
  ok(/食物/.test(statNode.textContent || ''),
    '顶栏必须写出两条需求 —— 实际：' + (statNode.textContent || ''));
  /* 面板节点必须被真 UI 填上内容。 */
  const p2 = s.window.WastelandShop.survivalPosture();
  loadRealUI().renderSurvival(survivalNode, p2, {onUseAntidote: function () {}});
  const t2 = deepText(survivalNode);
  ok(t2.indexOf('食物') !== -1, '生存面板节点里要有需求 —— 实际：' + t2.slice(0, 200));
  ok(t2.indexOf('发烧') !== -1, '生存面板节点里要写出症状');
}
{
  /* 界面不许自己抄口径（数字一律从 shop 下发）。 */
  const fs = require('node:fs');
  const path = require('node:path');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'wasteland-ui.js'), 'utf8');
  ok(!/shortageDrain\s*[:=]\s*\d/.test(ui), '界面不许自己写断供掉量');
  ok(!/negotiateFactor/.test(ui), '界面不许自己知道症状系数');
  ok(!/SURVIVAL_/.test(ui), '界面不许自己读生存层的数据表');
  ok(!/state\.needs/.test(ui), '界面不许自己读 state.needs');
}

/* ══ 八、旧存档读档必须能补齐 ═════════════════════════════ */
{
  const s = createSession(undefined, makeRnd(0x511));
  const raw = JSON.parse(s.raw());
  delete raw.needs;
  delete raw.health;
  s.values.set('xxsxWastelandShopV1', JSON.stringify(raw));
  const s2 = createSession({'xxsxWastelandShopV1': s.values.get('xxsxWastelandShopV1')},
    makeRnd(0x511));
  const st = s2.state();
  ok(st.needs && typeof st.needs === 'object', '旧存档读档要补出 needs');
  ok(Number.isFinite(st.needs.food), '补出来的 food 要是数字');
  ok(Number.isFinite(st.needs.water), '补出来的 water 要是数字');
  ok(st.health && st.health.symptoms, '旧存档读档要补出 symptoms');
  /* 补齐之后结算不许崩。 */
  const st2 = endDay(s2);
  ok(Number.isFinite(st2.needs.food), '补齐之后结算不崩');
}

/* ══ 九、PRNG 纯度：生存层的口径函数不碰全局随机数 ══════ */
{
  const fs = require('node:fs');
  const path = require('node:path');
  const shop = fs.readFileSync(path.join(__dirname, '..', 'src', 'wasteland-shop.js'), 'utf8');
  const pure = ['_illnessRisk', '_survivalPanelData', '_staminaMax', '_staminaRecoverAmount'];
  pure.forEach(name => {
    const m = shop.match(new RegExp('function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n  \\}'));
    ok(m, name + ' 必须存在');
    ok(!/Math\.random/.test(m[1]), name + ' 不许抽随机数（PRNG 纯度）');
  });
  /* 患病判定不许抽全局随机数 —— 否则后面所有固定种子的测试都会挪位。 */
  const m = shop.match(/function\s+_settleSurvival\s*\([^)]*\)\s*\{([\s\S]*?)\n  \}/);
  ok(m, '_settleSurvival 必须存在');
  ok(!/Math\.random/.test(m[1]), '_settleSurvival 不许抽全局随机数（PRNG 契约）');
  ok(/_survivalRandom/.test(m[1]), '患病判定必须走确定性伪随机');
}

/* ══ 十、口径只有一处 ═══════════════════════════════════ */
{
  const fs = require('node:fs');
  const path = require('node:path');
  const shop = fs.readFileSync(path.join(__dirname, '..', 'src', 'wasteland-shop.js'), 'utf8');
  ok(/var\s+SURVIVAL_NEEDS\s*=/.test(shop), '需求口径必须挂在数据表上');
  ok(/var\s+SURVIVAL_SYMPTOMS\s*=/.test(shop), '症状口径必须挂在数据表上');
  ok(/var\s+SURVIVAL_ILLNESS\s*=/.test(shop), '患病概率口径必须挂在数据表上');
  ok(/function\s+_survivalPanelData/.test(shop), '面板数据必须由一个函数产出');
  /* 界面不许自己算需求 —— 界面里不能出现需求的数字。 */
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'wasteland-ui.js'), 'utf8');
  ok(!/shortageDrain\s*[:=]\s*\d/.test(ui), '界面不许自己写断供掉量');
  ok(!/negotiateFactor/.test(ui), '界面不许自己知道症状系数');
}

console.log('');
console.log('生存层契约测试：' + checks + ' 项全部通过。');
