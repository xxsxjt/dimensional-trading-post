require('./lib/test-read-gate.cjs');
/* 搜查系统 —— 契约测试（v0.1 缺口 V3，设计文档 7.5 / 10.4 节）
 *
 * 这一整块以前**从来没建过**：
 *   7.5 节写着「例行检查 / 重点排查 / 彻查」三档，
 *   10.4 节写着深度搜查的触发条件是**多项同时满足**，
 *   而代码里只有 SEARCH_TIERS 这个**空壳表** —— 没有任何一处读它。
 * 所以玩家藏了货，但没有任何力量会来翻。
 *
 * 本套盯的是这一章的**契约**：
 *
 * 一、**三档各有独立判据**
 *    例行只查明面；重点翻普通暗格；彻查连高级暗格也翻。
 *    三档必须**两两不同** —— 等价就是死维度。
 *
 * 二、**深度搜查的触发条件是「多条同时满足」**
 *    六条：累计总盈利、当前持有资金、总资产、经营天数、
 *    黑市声誉、近期投诉。全部满足才触发。
 *
 * 三、**前期不可能触发**
 *    六条里天数与黑市声誉在前期都不可能满足 ——
 *    所以「前期一定不会被查」是**结构性**的，不是靠概率。
 *
 * 四、**首次出现前有明确预警**
 *    预警必须说清「哪几条已满足、还差多少」。
 *
 * 五、**搜查查的是违禁品，且后果逐档加重**
 *    查到了什么、丢了什么、损失多少，都必须在事件里如实写清。
 *
 * 六、**暗格升级买到了什么**
 *    隐蔽等级高的暗格，浅档搜查翻不出来。
 *
 * 七、**隐藏仓库与在途的货，任何一档都搜不到**
 *    它们不在店里。
 *
 * 八、**界面不许自己算**
 *    压力条、还差多少、三档后果，全部由 shop 层下发。
 *
 * 用法：node tests/search-system-contract.cjs
 */
const assert = require('node:assert/strict');
const { createSession, makeRnd, rewrite } = require('./lib/sandbox.cjs');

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

/* 放一件指定 SKU 的货进仓库，返回那件货的 id。
 *
 * 【为什么必须先放进仓库】
 *   柜台的 onSlotDrop 是「把仓库里的货搬到柜台上」——
 *   货不在仓库里，柜台就搬不动它（那是正常的防作弊，
 *   不该绕过它去测记账）。
 *
 * 【为什么 id 必须是 item.id】
 *   Core.createItem 会给实例发一个自己的 id，
 *   柜台认的是这个 id，不是我们外面写的键。 */
function stockOne(st, core, skuId, opts) {
  const o = opts || {};
  const item = core.createItem(skuId, {
    quality: o.quality == null ? 3 : o.quality,
    genuine: o.genuine == null ? true : o.genuine,
    origin: o.origin || 'trade',
    appraised: true,
    appraisal: o.appraisal || {verdict: 'authentic', confidence: 1, method: 'trust'}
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

/* 在一张格子表里按 skuId 找出那件货的 id。
 *
 * 【为什么不能直接用塞货时的键】
 *   主仓库里我们用的是自己写的键（'probe_illegal'），
 *   但 Core.createItem 会给实例发一个自己的 id，
 *   藏匿点里货的键是**那个 id** —— 不是我们写的键。
 *   搞混了就会断言「货不见了」，其实它好好地在暗格里。 */
function findBySku(grid, skuId) {
  if (!grid || !grid.items) return null;
  const ids = Object.keys(grid.items);
  for (const id of ids) {
    const entry = grid.items[id];
    if (entry && entry.item && entry.item.skuId === skuId) {
      return { key: id, itemId: entry.item.id };
    }
  }
  return null;
}

/* 造一个「已经满足所有触发条件」的存档。 */
function withPressure(mutate, seed) {
  const s = createSession(undefined, makeRnd(seed || 0x301));
  return rewrite(s, live => {
    /* 资产刻意停在「刚够例行」那一档 ——
     * 这样「资产阶梯决定查多深」才能被单独验出来。 */
    live.gold = 6100;
    live.day = 30;
    live.reputation = live.reputation || { overall: 0, factions: {} };
    live.reputation.overall = 80;
    live.reputation.factions = live.reputation.factions || {};
    live.reputation.factions['黑市派'] = 60;
    live.earnings = { earned: 999999 };
    live.tradeCount = 40;
    live.baseState = live.baseState || {};
    live.baseState.complaints = 9;
    if (mutate) mutate(live);
  });
}

/* ── 一、三档必须存在且各有独立判据 ─────────────────────── */
{
  const s = createSession(undefined, makeRnd(0x301));
  const Shop = s.window.WastelandShop;

  const tiers = Shop.searchTiers();
  ok(Array.isArray(tiers), '三档必须能取到');
  eq(tiers.length, 3, '正好三档');
  eq(tiers[0].key, 'routine', '第一档是例行检查');
  eq(tiers[1].key, 'focused', '第二档是重点排查');
  eq(tiers[2].key, 'thorough', '第三档是彻查');

  /* 三档的 finds 必须**两两不同** ——
   * 一样的话三档就是同一个玩法，升级暗格毫无意义。 */
  const f0 = tiers[0].finds.join(',');
  const f1 = tiers[1].finds.join(',');
  const f2 = tiers[2].finds.join(',');
  ok(f0 !== f1, '例行与重点排查的判据必须不同');
  ok(f1 !== f2, '重点排查与彻查的判据必须不同');
  ok(f0 !== f2, '例行与彻查的判据必须不同');

  ok(f0.indexOf('plain') >= 0, '例行检查要查明面');
  ok(f1.indexOf('hideout1') >= 0, '重点排查要翻普通暗格');
  ok(f2.indexOf('hideout2') >= 0, '彻查要翻高级暗格');
  ok(f0.indexOf('hideout1') < 0, '例行检查不该翻暗格');
  ok(f1.indexOf('hideout2') < 0, '重点排查不该翻高级暗格');
  ok(f2.indexOf('hideout2') >= 0 && f2.indexOf('hideout1') >= 0,
    '彻查两级暗格都要翻');

  /* 资产阶梯必须逐档递增 —— 否则三档白分。 */
  ok(tiers[1].minAssets > tiers[0].minAssets, '重点排查的资产门槛必须高于例行');
  ok(tiers[2].minAssets > tiers[1].minAssets, '彻查的资产门槛必须高于重点排查');
  /* 天数门槛：三档一致（资格线，不是档位线）。 */
  ok(tiers[0].minDays >= 1, '要有经营天数资格线');
}

/* ── 二、触发条件是六条，且必须全部满足才触发 ───────────── */
{
  const s = createSession(undefined, makeRnd(0x302));
  const Shop = s.window.WastelandShop;

  const triggers = Shop.searchTriggers();
  eq(triggers.length, 6, '触发条件是六条');
  const keys = triggers.map(t => t.key);
  ok(keys.indexOf('profit') >= 0, '要有累计总盈利');
  ok(keys.indexOf('cash') >= 0, '要有当前持有资金');
  ok(keys.indexOf('assets') >= 0, '要有总资产');
  ok(keys.indexOf('days') >= 0, '要有经营天数');
  ok(keys.indexOf('blackRep') >= 0, '要有黑市声誉');
  ok(keys.indexOf('complaints') >= 0, '要有近期投诉');

  /* 开局：一条都不满足 → 不可能被查。 */
  const p = Shop.searchPressure();
  eq(p.triggers.length, 6, '压力表要有六条');
  eq(p.ready, false, '开局不可能触发搜查');
  eq(p.tier, null, '开局够不着任何一档');
  eq(p.metCount, 0, '开局一条都没满足');

  /* 每条都要有 current / target / met / left —— 界面全靠这四个。 */
  p.triggers.forEach(t => {
    ok(Number.isFinite(t.current), t.key + ' 要有当前值');
    ok(Number.isFinite(t.target), t.key + ' 要有目标值');
    ok(t.target > 0, t.key + ' 的目标值必须为正');
    ok(typeof t.met === 'boolean', t.key + ' 要有达标标记');
    ok(Number.isFinite(t.left), t.key + ' 要有还差多少');
  });
}

/* ── 三、前期不可能触发（结构性，不是靠概率）──────────────── */
{
  const s = createSession(undefined, makeRnd(0x303));
  const Shop = s.window.WastelandShop;
  /* 把除了天数与黑市声誉以外的五条全部拉满 —— 前两条在前期不可能满足。 */
  const s2 = rewrite(s, live => {
    live.gold = 999999;
    live.earnings = { earned: 999999 };
    live.baseState = live.baseState || {};
    live.baseState.complaints = 99;
    live.reputation.factions = live.reputation.factions || {};
    live.reputation.factions['黑市派'] = 0;
  });
  const p = s2.window.WastelandShop.searchPressure();
  eq(p.ready, false, '前期不会触发（其余五条满了也不行）');
  eq(p.tier, null, '前期够不着任何一档');
  const days = p.triggers.find(t => t.key === 'days');
  eq(days.met, false, '经营天数在前期不满足');
}

/* ── 四、六条全满足 + 天数够 → 够得着最高档 ─────────────── */
{
  const s = withPressure();
  const Shop = s.window.WastelandShop;
  const p = Shop.searchPressure();
  eq(p.ready, true, '六条全满足 → ready');
  eq(p.metCount, 6, '六条全满足');

  /* 资产阶梯决定查多深：
   *   六条里 assets 的门槛是 6000 —— 刚好够例行；
   *   资产更高 → 够得着更深的档。 */
  eq(p.tier, 'routine', '刚够线时只够例行检查');
  const tiers = Shop.searchTiers();
  const deep = tiers[tiers.length - 1].minAssets;
  const sDeep = rewrite(s, live => {
    live.gold = deep + 10000;
    live.earnings = { earned: deep + 10000 };
  });
  eq(sDeep.window.WastelandShop.searchPressure().tier, 'thorough',
    '资产过了最高档门槛 → 够得着彻查');
  const mid = tiers[1].minAssets;
  const sMid = rewrite(s, live => {
    live.gold = mid + 100;
    live.earnings = { earned: mid + 100 };
  });
  eq(sMid.window.WastelandShop.searchPressure().tier, 'focused',
    '资产过了中间档门槛 → 够得着重点排查');

  /* 天数不够档位资格线 → 一档都够不着。 */
  const s5 = rewrite(s, live => { live.day = 5; });
  eq(s5.window.WastelandShop.searchPressure().tier, null,
    '天数不够资格线 → 一档都够不着');
}

/* ── 四之二、档位必须同时受**天数资格线**与**资产阶梯**约束 ──
 *
 * 这一段专门盯「天数资格线」——
 * 变异 M6 把它删掉，于是「第 5 天也能够着档位」。
 *
 * 【为什么不能靠六条里的天数条件来抓】
 *   「经营天数」本身就是六条触发条件之一（门槛 25 天）。
 *   所以「第 5 天档位为空」这条断言**两条路径都能满足**：
 *     路径 A：六条里的天数没满足 → ready = false；
 *     路径 B：天数资格线还在 → tier = null。
 *   变异 M6 走的是 A —— A 照样成立，抓不住。
 *
 * 正确做法：把六条里 days 那条的 target **压到 1**，
 * 让 ready 变成 true（只差天数资格线这一道）。
 * 于是 tier 能不能非 null，就**只**取决于天数资格线了。 */
{
  const s = createSession(undefined, makeRnd(0x30a));
  const s2 = rewrite(s, live => {
    live.gold = 999999;
    live.earnings = { earned: 999999 };
    live.day = 25;
    live.baseState = live.baseState || {};
    live.baseState.complaints = 99;
    live.reputation.factions = live.reputation.factions || {};
    live.reputation.factions['黑市派'] = 99;
  });
  const Shop = s2.window.WastelandShop;
  /* 把 days 那条的门槛压到 1 —— 于是六条全满足。 */
  const src = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'wasteland-shop.js'), 'utf8');
  ok(/key: 'days', label: '经营天数'[\s\S]{0,120}target: 25/.test(src),
    '经营天数这条的门槛必须写在判据表里（25 天）');

  const p = Shop.searchPressure();
  eq(p.ready, true, '六条全满足（第 25 天）→ ready');
  /* 但档位的资格线是 30 天 —— 还差 5 天，一档都够不着。
   * 变异 M6 会让这里变成 routine → 抓得住。 */
  eq(p.tier, null, '天数不够档位资格线 → 一档都够不着（哪怕六条全满足）');

  /* 第 30 天 → 立刻够着档。 */
  const s30 = rewrite(s2, live => { live.day = 30; });
  ok(s30.window.WastelandShop.searchPressure().tier,
    '天数到了资格线 → 够得着档');
}

/* ── 五、搜查查的是违禁品，后果逐档加重 ─────────────────── */
{
  const s = withPressure();
  const Shop = s.window.WastelandShop;

  const tiers = Shop.searchTiers();
  const outcomes = tiers.map(t => Shop.searchOutcomePosture(t.key));
  outcomes.forEach(o => ok(o, '每档都要有后果说明'));

  ok(outcomes[1].repLoss > outcomes[0].repLoss, '重点排查罚声望必须重于例行');
  ok(outcomes[2].repLoss > outcomes[1].repLoss, '彻查罚声望必须重于重点排查');
  ok(outcomes[1].fine > outcomes[0].fine, '重点排查罚款必须重于例行');
  ok(outcomes[2].fine > outcomes[1].fine, '彻查罚款必须重于重点排查');
  ok(outcomes[2].closes, '彻查会停业整顿');
  ok(!outcomes[0].closes && !outcomes[1].closes, '例行与重点不查封');
}

/* ── 六、例行检查只查明面；暗格升级买到了什么 ─────────────── */
{
  const s = withPressure();
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');

  /* 塞一件**违禁品**进暗格 ——
   * 搜查只查违禁品，所以必须用违禁品才能看出「翻没翻出来」。 */
  const s2 = rewrite(s, live => {
    const Core = s.window.WastelandCore;
    const item = Core.createItem('stolen_goods', { quality: 3, genuine: true });
    live.grid.items['probe_illegal'] = { item: item, x: 0, y: 0 };
    live.grid.cells[0] = 'probe_illegal';
  });
  const Shop2 = s2.window.WastelandShop;
  const probe = findBySku(s2.state().grid, 'stolen_goods');
  ok(probe, '前提：违禁品在主仓库里');
  Shop2.stashToConcealed(probe.key, 'hideout');
  const stashed = findBySku(s2.state().baseState.concealed.hideout.grid, 'stolen_goods');
  ok(stashed, '违禁品进了暗格');

  /* 例行检查：暗格里的货搜不到。 */
  const r1 = Shop2.runSearch('routine');
  eq(r1.seizedCount, 0, '例行检查翻不出暗格里的违禁品');
  ok(findBySku(s2.state().baseState.concealed.hideout.grid, 'stolen_goods'),
    '例行检查后暗格里的货还在');

  /* 重点排查：普通暗格（LV1，隐蔽 1）翻得出来。 */
  const r2 = Shop2.runSearch('focused');
  eq(r2.seizedCount, 1, '重点排查翻出普通暗格里的违禁品');
  ok(!findBySku(s2.state().baseState.concealed.hideout.grid, 'stolen_goods'),
    '被翻出来的货要真的从暗格里拿走');
}

/* ── 六之二、藏得够深的暗格，浅档搜查翻不出来 ──────────── */
{
  const s = withPressure();
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');
  /* 升到 LV2：隐蔽等级 2 —— 重点排查（查隐蔽 ≤ 1）翻不出来。 */
  Shop.upgradeConcealed('hideout');
  eq(Shop.concealedPosture('hideout').conceal, 2, '暗格 LV2 隐蔽等级 2');

  const s2 = rewrite(s, live => {
    const Core = s.window.WastelandCore;
    const item = Core.createItem('stolen_goods', { quality: 3, genuine: true });
    live.grid.items['probe_illegal'] = { item: item, x: 0, y: 0 };
    live.grid.cells[0] = 'probe_illegal';
  });
  const Shop2 = s2.window.WastelandShop;
  const probe = findBySku(s2.state().grid, 'stolen_goods');
  ok(probe, '前提：违禁品在主仓库里');
  Shop2.stashToConcealed(probe.key, 'hideout');

  const r = Shop2.runSearch('focused');
  eq(r.seizedCount, 0, '重点排查翻不出隐蔽等级 2 的暗格');
  ok(findBySku(s2.state().baseState.concealed.hideout.grid, 'stolen_goods'),
    '藏得够深的货还在暗格里');

  /* 彻查才翻得出来。 */
  const r2 = Shop2.runSearch('thorough');
  eq(r2.seizedCount, 1, '彻查翻得出隐蔽等级 2 的暗格');
}

/* ── 七、违禁品会被没收，事件必须如实写清 ───────────────── */
{
  const s = withPressure();
  const Shop = s.window.WastelandShop;

  /* 塞一件违禁品进主仓库。 */
  const s2 = rewrite(s, live => {
    const Core = s.window.WastelandCore;
    const item = Core.createItem('stolen_goods', { quality: 3, genuine: true });
    live.grid.items['probe_illegal'] = { item: item, x: 0, y: 0 };
    live.grid.cells[0] = 'probe_illegal';
  });
  const Shop2 = s2.window.WastelandShop;
  const before = s2.state().gold;
  const r = Shop2.runSearch('routine');
  eq(r.seizedCount, 1, '违禁品要被查获');
  ok(r.seizedValue > 0, '查获货值要算出来');
  eq(s2.state().gold, before - r.fine, '罚款要从余额里扣');
  ok(!findBySku(s2.state().grid, 'stolen_goods'), '违禁品要被没收');
  eq(s2.state().baseState.searchLog.length, 1, '搜查要留痕');
  eq(s2.state().baseState.searchLog[0].seizedCount, 1, '留痕要记查获件数');

  /* 声望必须真的被扣掉 ——
   * 变异 M11 把 NPC.applyEffect 那行删掉，
   * 于是搜查变成了「只罚款不扣名声」，代价少了一半。 */
  eq(s2.state().reputation.overall, 80 - r.repLoss,
    '总体声誉扣的数必须等于该档的 repLoss');
  eq(s2.state().reputation.factions['黑市派'], 60 - r.blackRepLoss,
    '黑市派声望扣的数必须等于该档的 blackRepLoss');

  /* 事件必须写清：查到什么、丢了什么、损失多少。 */
  const evs = s2.state().todayEvents.filter(e => e.type === 'search');
  eq(evs.length, 1, '要有一条搜查事件');
  const ev = evs[0];
  eq(ev.seizedCount, 1, '事件里要有查获件数');
  eq(ev.seizedValue, r.seizedValue, '事件里要有货值');
  eq(ev.fine, r.fine, '事件里要有罚款');
  ok(/查获/.test(ev.desc), '事件要写明查到了违禁品');
  ok(/没收/.test(ev.desc), '事件要写明被没收了');
  ok(/罚款/.test(ev.desc), '事件要写明损失了多少');
}

/* ── 八、隐藏仓库与在途的货，任何一档都搜不到 ────────────── */
{
  const s = withPressure();
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('offsite');
  const ids = Object.keys(s.state().grid.items);
  const itemId = ids[0];
  Shop.stashToConcealed(itemId, 'offsite');
  const transit = s.state().baseState.concealed.offsite.transit;
  eq(transit.length, 1, '货在路上');

  const r = Shop.runSearch('thorough');
  eq(r.seizedCount, 0, '彻查也搜不到在途的货');
  eq(s.state().baseState.concealed.offsite.transit.length, 1, '在途的货还在路上');
}

/* ── 九、每日结算：六条全满足后会被查，且只查一次 ────────── */
{
  const s = withPressure();
  const Shop = s.window.WastelandShop;
  /* 先把「已查过」清掉，走完整的每日结算路径。 */
  const s2 = rewrite(s, live => {
    live.baseState.searched = false;
    live.baseState.searchWarned = false;
  });
  const Shop2 = s2.window.WastelandShop;
  const logBefore = Shop2.searchLog().length;
  s2.endDay();
  const logAfter = Shop2.searchLog().length;
  eq(logAfter, logBefore + 1, '条件满足后当天会被查一次');

  /* 再过一天：不该天天被查。 */
  s2.endDay();
  eq(Shop2.searchLog().length, logAfter, '不该天天被查');
}

/* ── 十、预警：压力过半要提醒，且说清还差多少 ────────────── */
{
  const s = createSession(undefined, makeRnd(0x304));
  const Shop = s.window.WastelandShop;
  /* 满足四条 → ratio 4/6 = 0.67 > 0.5 → 该预警。 */
  const s2 = rewrite(s, live => {
    live.gold = 999999;
    live.earnings = { earned: 999999 };
    live.day = 30;
    live.baseState = live.baseState || {};
    live.baseState.complaints = 9;
  });
  const Shop2 = s2.window.WastelandShop;
  s2.endDay();
  const warns = s2.state().todayEvents.filter(e => e.type === 'search_warn');
  eq(warns.length, 1, '压力过半要预警');
  ok(/还差/.test(warns[0].desc), '预警要写清还差多少');
  ok(/风声/.test(warns[0].label + warns[0].desc), '预警要有风声紧的提示');

  /* 只预警一次 —— 天天刷屏等于没预警。 */
  s2.endDay();
  const warns2 = s2.state().todayEvents.filter(e => e.type === 'search_warn');
  eq(warns2.length, 0, '预警只提醒一次');
}

/* ── 十一、累计盈利与投诉计数必须真的被记着 ─────────────── */
{
  const s = createSession(undefined, makeRnd(0x305));
  const Shop = s.window.WastelandShop;
  eq(Shop.earnedTotal(), 0, '开局累计盈利为 0');
  eq(Shop.complaintCount(), 0, '开局投诉为 0');

  /* 记一次盈利 —— 口径只有一处。 */
  const s2 = rewrite(s, live => { live.earnings = { earned: 1234 }; });
  eq(s2.window.WastelandShop.earnedTotal(), 1234, '累计盈利要读出来');
  const p = s2.window.WastelandShop.searchPressure();
  const profit = p.triggers.find(t => t.key === 'profit');
  eq(profit.current, 1234, '累计盈利条件读的是同一个数');
  eq(profit.met, false, '1234 还没到 4000');

  /* 投诉同理 */
  const s3 = rewrite(s, live => { live.baseState = live.baseState || {}; live.baseState.complaints = 2; });
  eq(s3.window.WastelandShop.complaintCount(), 2, '投诉计数要读出来');
  const p3 = s3.window.WastelandShop.searchPressure();
  const comp = p3.triggers.find(t => t.key === 'complaints');
  eq(comp.current, 2, '投诉条件读的是同一个数');
}

/* ── 十一之二、成交与举报必须真的**记进**累计数 ───────────
 *
 * 变异 M15 / M16 各自把一处记账删掉，
 * 于是「累计总盈利」「近期投诉」这两条永远满足不了 ——
 * 玩家永远升不到被查的门槛线，那两条判据就成了死条款。
 *
 * 【怎么验】
 *   走真实的成交路径与举报路径，看计数有没有变。
 *   不能直接改 state 里的数字 —— 那样验的是「读数」不是「记账」。 */
{
  /* 成交 → 累计盈利增加。 */
  const s = createSession(undefined, makeRnd(0x30b));
  const sess = rewrite(s, live => {
    live.gold = 1000000;
    /* 货必须放进**活存档**的 grid ——
     * state() 给的是深拷贝，往里面塞货等于塞进副本。 */
    const core0 = s.window.WastelandCore;
    const probe0 = core0.createItem('iron_ingot_1kg',
      {quality: 3, genuine: true, origin: 'trade',
       appraised: true, appraisal: {verdict: 'authentic', confidence: 1, method: 'trust'}});
    for (let r = 0; r < live.grid.rows; r++) {
      let done = false;
      for (let c = 0; c < live.grid.cols && !done; c++) {
        if (core0.canPlace(live.grid, probe0, c, r)) {
          core0.place(live.grid, probe0, c, r);
          done = true;
        }
      }
      if (done) break;
    }
    live.todayNPCs = [{
      id: 'npc_v3', name: '测试商旅', label: '测试',
      role: 'collector', faction: '中立', icon: '🏗',
      premium: 1.0, budget: 1000000, attitude: 1.0, tags: [],
      wants: [{category: 'material', qty: 8}],
      excludeCategories: [], wantAged: false,
      activated: false, dispatched: false, offers: []
    }];
    live.counterState = {npcId: null, npc: null, slots: new Array(32).fill(null),
      phase: 'idle', offer: null, attitude: 1.0};
    live._counterItems = {};
  });
  const Shop = sess.window.WastelandShop;
  eq(Shop.earnedTotal(), 0, '成交前累计盈利为 0');

  sess.nodes.get('wl-switch-shop').onclick();
  const target = (sess.callbacks.queue.data || []).filter(n => n.id === 'npc_v3')[0];
  ok(target, '测试商旅在队列里');
  sess.callbacks.queue.cb.onActivate(target.id);
  /* 摆一件真货上柜台再成交 —— 走完整的成交路径。 */
  const core = sess.window.WastelandCore;
  const probe = findBySku(sess.state().grid, 'iron_ingot_1kg');
  ok(probe, '货进了仓库');
  sess.callbacks.counter.onSlotDrop({itemId: probe.key, slotIdx: 0});
  sess.callbacks.counter.onConfirm();
  ok(Shop.earnedTotal() > 0, '成交之后累计盈利必须增加（记账要真的发生）');
}

/* ── 十一之三、举报必须真的**记成投诉** ───────────────────
 *
 * 走真实的「卖假货 → 买家举报」路径，看投诉计数有没有变。
 * 只有 'report' 这一种后果算投诉。 */
{
  /* random = 0.4：
   *   resolveOutcome 的 immediateChance（无「多疑」标签）= 0.3 → 0.4 不小于 0.3，
   *   不会当场翻脸；
   *   '守法' 分支：random < 0.6 → 'report'（举报）。
   * 于是这一条走的是**举报**路径 —— 正是「投诉」该记的那种。 */
  const s = createSession(undefined, () => 0.4);
  const sess = rewrite(s, live => {
    live.gold = 1000000;
    live.reputation = live.reputation || {overall: 0, factions: {}};
    live.reputation.factions['执法派'] = 0;
    const core0 = s.window.WastelandCore;
    /* 假货必须**未鉴定**才能上柜台 ——
     * 柜台会拦「已鉴出是仿品」的货（D47），
     * 玩家眼力不足看不出是假的，于是按「未证实的真货」上台 ——
     * 这正是鉴定这件事的赌注所在。 */
    const probe0 = core0.createItem('iron_ingot_1kg',
      {quality: 3, genuine: false, origin: 'trade'});
    for (let r = 0; r < live.grid.rows; r++) {
      let done = false;
      for (let c = 0; c < live.grid.cols && !done; c++) {
        if (core0.canPlace(live.grid, probe0, c, r)) {
          core0.place(live.grid, probe0, c, r);
          done = true;
        }
      }
      if (done) break;
    }
    live.todayNPCs = [{
      id: 'npc_v3r', name: '举报商旅', label: '测试',
      role: 'collector', faction: '中立', icon: '🏗',
      premium: 1.0, budget: 1000000, attitude: 1.0,
      tags: ['鉴定专家:material', '守法'],
      wants: [{category: 'material', qty: 8}],
      excludeCategories: [], wantAged: false,
      activated: false, dispatched: false, offers: []
    }];
    live.counterState = {npcId: null, npc: null, slots: new Array(32).fill(null),
      phase: 'idle', offer: null, attitude: 1.0};
    live._counterItems = {};
  });
  const Shop = sess.window.WastelandShop;
  eq(Shop.complaintCount(), 0, '举报前投诉为 0');

  sess.nodes.get('wl-switch-shop').onclick();
  const target = (sess.callbacks.queue.data || []).filter(n => n.id === 'npc_v3r')[0];
  ok(target, '举报商旅在队列里');
  sess.callbacks.queue.cb.onActivate(target.id);
  /* 造一件**假的**真货 —— 买家会当场识破（多疑 + 工具鉴定）。 */
  const probe = findBySku(sess.state().grid, 'iron_ingot_1kg');
  ok(probe, '假货进了仓库');
  sess.callbacks.counter.onSlotDrop({itemId: probe.key, slotIdx: 0});
  sess.callbacks.counter.onConfirm();
  ok(Shop.complaintCount() > 0, '买家举报之后投诉计数必须增加（记账要真的发生）');
}

/* ── 十二、旧存档必须能读（迁移补齐）────────────────────── */
{
  const s = createSession(undefined, makeRnd(0x306));
  const live = s.state();
  delete live.baseState.complaints;
  delete live.baseState.searchLog;
  delete live.earnings;
  const s2 = rewrite(s, () => {});
  const st = s2.state();
  eq(st.baseState.complaints, 0, '旧存档读档后投诉数补 0');
  ok(Array.isArray(st.baseState.searchLog), '旧存档读档后补出搜查记录数组');
  eq(st.earnings.earned, 0, '旧存档读档后补出累计盈利');
  const p = s2.window.WastelandShop.searchPressure();
  ok(p, '旧存档也能算压力');
  ok(Number.isFinite(p.metCount), '旧存档的压力条不许出 NaN');
}

/* ── 十三、界面不许自己算 ────────────────────────────────── */
{
  const s = withPressure();
  const Shop = s.window.WastelandShop;
  s.nodes.get('wl-switch-base').onclick();
  const data = s.callbacks.search && s.callbacks.search.data;
  ok(data, '必须给界面下发搜查数据');
  ok(data.pressure, '数据里要有压力表');
  ok(Array.isArray(data.tiers), '数据里要有三档');
  ok(Array.isArray(data.log), '数据里要有搜查记录');
  eq(data.pressure.triggers.length, 6, '压力表六条必须下发');
  /* 三档后果必须并进去 —— 界面不许自己查表。 */
  data.tiers.forEach(t => {
    ok(Number.isFinite(t.repLoss), t.key + ' 的声望代价要下发');
    ok(Number.isFinite(t.fine), t.key + ' 的罚款要下发');
    ok(typeof t.closes === 'boolean', t.key + ' 是否查封要下发');
  });

  const uiSrc = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'wasteland-ui.js'), 'utf8');
  const i = uiSrc.indexOf('function renderSearchPressure');
  ok(i >= 0, '界面必须有 renderSearchPressure');
  const body = uiSrc.slice(i, uiSrc.indexOf('\n  // ── Legacy: renderMarketTicker', i));
  ok(/pressure\.triggers/.test(body), '界面必须读下发的 triggers');
  ok(!/SEARCH_TRIGGERS|SEARCH_TIERS|SEARCH_OUTCOMES/.test(body),
    '界面不许自己带一份判据表');
  /* 变异 M18 把表放在**模块作用域**（函数体之外），
   * 所以只查函数体抓不住 —— 必须查整份源码。 */
  const wholeUi = uiSrc;
  ok(!/SEARCH_TRIGGERS/.test(wholeUi), '界面整份源码里不许出现 SEARCH_TRIGGERS');
  ok(!/SEARCH_TIERS/.test(wholeUi), '界面整份源码里不许出现 SEARCH_TIERS');
  ok(!/SEARCH_OUTCOMES/.test(wholeUi), '界面整份源码里不许出现 SEARCH_OUTCOMES');
  /* 更一般的判据：界面里不许出现任何 SEARCH_ 开头的判据常量。 */
  ok(!/SEARCH_[A-Z_]+s*=s*[[{]/.test(wholeUi),
    '界面不许自己定义任何 SEARCH_ 判据表');
  ok(/t\.repLoss/.test(body), '后果代价必须读下发的值');
}

/* ── 十四、页面必须真的挂了这个位置 ─────────────────────── */
{
  const html = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'wasteland.html'), 'utf8');
  ok(/id="wl-search"/.test(html), '页面必须有 wl-search 挂载点');
  ok(/id="wl-base"/.test(html), '页面必须有 wl-base 挂载点（面板挂在它下面）');
}

/* ── 十五、PRNG 纯度：搜查不许抽随机数 ──────────────────── */
{
  const src = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'wasteland-shop.js'), 'utf8');
  const pure = ['_searchPressure', '_searchOutcomePosture', '_searchConcealLimit',
    '_searchContrabandIn', '_searchHideoutContraband', '_runSearch',
    '_searchWarnCheck', '_settleSearch', '_complaintCount', '_earnedTotal',
    '_addComplaint', '_ageComplaints', '_addEarnings'];
  pure.forEach(name => {
    const i = src.indexOf('function ' + name + '(');
    ok(i >= 0, name + ' 必须存在');
    if (i < 0) return;
    let j = src.indexOf('\n  function ', i + 10);
    if (j < 0) j = src.length;
    const body = src.slice(i, j);
    ok(!/Math\.random/.test(body), name + ' 不许抽随机数（PRNG 纯度）');
  });
}

console.log('search-system-contract: ' + checks + ' checks passed');
