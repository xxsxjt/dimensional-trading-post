require('./lib/test-read-gate.cjs');
/* 黑市系统 —— 契约测试（v0.1 缺口 V4，设计文档 17 章）
 *
 * 17 章写着三件事：
 *   · 需黑市阵营声誉达标才能接触
 *   · 违禁物资处置：上报执法 / 私留销售 / 销毁
 *   · 三条路各有可观测后果，私留是**持续风险**
 *
 * 而代码里：违禁品只有「被搜查没收」这一种结局，
 * 黑市派声誉只被读、从来没有一条能反过来给玩家好处的线。
 *
 * 本套盯的是这一章的**契约**：
 *
 * 一、**门槛是硬门槛**
 *    黑市声誉不足 → 接触不到这条线。
 *    「接触不到」必须真的接触不到：界面不出现，函数也直接拒。
 *
 * 二、**三个处置选项都能选，各有可观测后果**
 *    上报执法：执法派涨、黑市派跌、不给钱。
 *    私留销售：钱多、黑市派涨、执法派跌。
 *    销毁：两个方向都不动，货值折损。
 *
 * 三、**上报与私留是双向的**
 *    一边涨的同时另一边必须跌。
 *
 * 四、**私留是持续风险，不是一次性结账**
 *    私留的货进挂账队列，每天可能被查；查到全没 + 扣声望 + 罚款。
 *
 * 五、**队列会过期脱手**
 *    没有这一步，私留就退化成「只能销毁」，三个选项退化成一个。
 *
 * 六、**违禁判据跟游戏其他地方完全一致**
 *    跟 V3 搜查查的是同一套 —— 否则会出现「搜查说不是，黑市说是」。
 *
 * 七、**界面不许自己算**
 *    门槛、钱、风险，全部由 shop 层下发。
 *
 * 八、**迁移补状态**
 *    旧存档读档不许崩，也不许把挂账弄丢。
 *
 * 用法：node tests/black-market-contract.cjs
 */
const assert = require('node:assert/strict');
const { createSession, makeRnd, rewrite, mutate } = require('./lib/sandbox.cjs');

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
 * 【为什么 id 必须是 item.id】
 *   Core.createItem 会给实例发一个自己的 id，
 *   仓库认的是这个 id，不是我们外面写的键。 */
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

/* 违禁品 —— 目录里真的标了 contraband 的那种。
 *
 * 【为什么不手写 skuId】
 *   判据必须跟游戏其他地方完全一致（Core.isContraband），
 *   所以测试也从目录里**反查**一个出来 ——
 *   这样哪天目录改了判据，测试会跟着走，而不是指着一个不存在的货。 */
function findContrabandSku(core) {
  const catalog = core.ITEM_CATALOG || {};
  const ids = Object.keys(catalog);
  for (const id of ids) {
    if (catalog[id].contraband === true) return id;
  }
  /* 退路：标签含 illegal 的也算违禁（Core.isContraband 三选一）。 */
  for (const id of ids) {
    const tags = catalog[id].tags || [];
    if (tags.indexOf('illegal') !== -1) return id;
  }
  return null;
}

/* 普通货（不是违禁品）。 */
function findNormalSku(core) {
  const catalog = core.ITEM_CATALOG || {};
  return Object.keys(catalog).find(id => {
    const c = catalog[id];
    return c.contraband !== true && (c.tags || []).indexOf('illegal') === -1 &&
      c.category !== 'illegal';
  }) || null;
}

/* 造一个「黑市渠道已打开」的存档。 */
function withAccess(mutateState, seed) {
  const s = createSession(undefined, makeRnd(seed || 0x401));
  return mutate(s, live => {
    live.day = 12;
    live.gold = 5000;
    live.tradeCount = 20;
    live.reputation = live.reputation || {overall: 0, factions: {}};
    live.reputation.overall = 60;
    live.reputation.factions = live.reputation.factions || {};
    live.reputation.factions['黑市派'] = 40;
    live.reputation.factions['执法派'] = 40;
    if (mutateState) mutateState(live);
  });
}

/* 造一个「黑市渠道已打开 + 随机数被钉死」的存档。
 *
 * 【为什么需要钉死随机数】
 *   「私留被查」这件事本身有运气成分（每天都可能被查），
 *   所以要验它的**后果**（扣多少、扣什么、挂账清不清），
 *   就必须把运气也钉死 —— 否则这条断言会时绿时红，
 *   绿的时候还是瞎的。 */
function withAccessFixedRandom(mutateState, randomFn) {
  const s = createSession(undefined, randomFn);
  return mutate(s, live => {
    live.day = 12;
    live.gold = 5000;
    live.tradeCount = 20;
    live.reputation = live.reputation || {overall: 0, factions: {}};
    live.reputation.overall = 60;
    live.reputation.factions = live.reputation.factions || {};
    live.reputation.factions['黑市派'] = 40;
    live.reputation.factions['执法派'] = 40;
    if (mutateState) mutateState(live);
  });
}

/* 往仓库里放一件违禁品，返回它的 id。
 *
 * 【为什么用 mutate() 而不是 rewrite()】
 *   rewrite() 返回的是一个**新** session（新的 vm 上下文、新的 state），
 *   于是「改存档 → 放货 → 调函数」这条链上，调用点必须把 session 换掉；
 *   漏换一处就是在**旧 state** 上验断言 —— 症状是断言莫名其妙地全 false。
 *   mutate() 不换 session：写完存档后在同一个 vm 上下文里重新 enter()，
 *   mount() 把存档读回 state，链条是直的。 */
function stockContraband(sess, skuId) {
  const core = sess.window.WastelandCore;
  const sku = skuId || findContrabandSku(core);
  if (!sku) return null;
  var placed = null;
  mutate(sess, live => { placed = stockOne(live, core, sku); });
  return placed;
}

/* ── 一、门槛没过 → 接触不到 ─────────────────────────────── */
{
  const s = createSession(undefined, makeRnd(0x401));
  const Shop = s.window.WastelandShop;
  const p = Shop.blackMarketPosture();
  eq(p.unlocked, false, '开局黑市渠道未解锁');
  ok(p.access, '姿态里要有门槛进度');
  eq(p.access.blackRepNeed, 20, '黑市声望门槛必须是 20');
  eq(p.access.tradesNeed, 5, '成交门槛必须是 5 笔');
  eq(p.access.blackRepMet, false, '开局黑市声望不达标');
  eq(p.access.tradesMet, false, '开局成交笔数不达标');
  eq(p.access.blackRepLeft, 20, '开局「还差多少」要算出来');
  eq(p.access.tradesLeft, 5, '开局成交还差 5 笔');
}

/* ── 二、门槛没过 → 函数也直接拒（不是灰按钮，是真拒绝）── */
{
  const s = createSession(undefined, makeRnd(0x402));
  const id = stockContraband(s);
  ok(id, '违禁品进了仓库');
  const Shop = s.window.WastelandShop;
  const before = s.state().gold;
  const r = Shop.reportToLaw(id);
  eq(r.ok, false, '门槛没过 → 上报直接被拒');
  eq(r.reason, 'locked', '拒绝理由必须是「没资格」');
  const after = s.state();
  ok(after.grid.items[id], '被拒之后货还在仓库里');
  eq(after.gold, before, '被拒之后钱不能动');
}

/* ── 三、门槛的两条都必须过（不是「或」）─────────────────── */
{
  /* 声望够了但成交不够 */
  const s1 = withAccess(live => {
    live.tradeCount = 1;
  }, 0x403);
  eq(s1.window.WastelandShop.blackMarketPosture().unlocked, false,
    '黑市声望够但成交不够 → 还是接触不到');

  /* 成交够了但声望不够 */
  const s2 = withAccess(live => {
    live.reputation.factions['黑市派'] = 5;
  }, 0x404);
  eq(s2.window.WastelandShop.blackMarketPosture().unlocked, false,
    '成交够但黑市声望不够 → 还是接触不到');
}

/* ── 四、门槛够了 → 三个选项都能选 ───────────────────────── */
{
  const s = withAccess();
  const Shop = s.window.WastelandShop;
  const p = Shop.blackMarketPosture();
  eq(p.unlocked, true, '门槛够了 → 渠道打开');
  ok(Array.isArray(p.options), '姿态里要有三个选项');
  eq(p.options.length, 3, '正好三个处置选项');
  const keys = p.options.map(o => o.key);
  ok(keys.indexOf('report') !== -1, '要有上报执法');
  ok(keys.indexOf('keep') !== -1, '要有私留销售');
  ok(keys.indexOf('destroy') !== -1, '要有销毁');
  p.options.forEach(o => {
    ok(Number.isFinite(o.payout), o.key + ' 的收益要下发');
    ok(typeof o.risk === 'string' && o.risk.length > 0, o.key + ' 的风险说明要下发');
  });
}

/* ── 五、上报执法：执法派涨、黑市派跌、不给钱 ─────────────── */
{
  const s = withAccess();
  const id = stockContraband(s);
  ok(id, '违禁品进了仓库');
  const pre = s.state();
  const Shop = s.window.WastelandShop;
  const lawBefore = pre.reputation.factions['执法派'];
  const blackBefore = pre.reputation.factions['黑市派'];
  const goldBefore = pre.gold;
  const r = Shop.reportToLaw(id);
  eq(r.ok, true, '上报执法成功');
  const live = s.state();
  ok(!live.grid.items[id], '上报之后货离手了');
  eq(live.gold, goldBefore, '上报执法不给钱');
  ok(live.reputation.factions['执法派'] > lawBefore, '上报执法 → 执法派声望上升');
  ok(live.reputation.factions['黑市派'] < blackBefore, '上报执法 → 黑市派声望下降');
}

/* ── 六、私留销售：钱多、黑市派涨、执法派跌 ───────────────── */
{
  const s = withAccess();
  const id = stockContraband(s);
  ok(id, '违禁品进了仓库');
  const pre = s.state();
  const Shop = s.window.WastelandShop;
  const lawBefore = pre.reputation.factions['执法派'];
  const blackBefore = pre.reputation.factions['黑市派'];
  const goldBefore = pre.gold;
  const r = Shop.keepInBlackMarket(id);
  eq(r.ok, true, '私留销售成功');
  const live = s.state();
  ok(!live.grid.items[id], '私留之后货离手了');
  ok(live.gold > goldBefore, '私留销售要拿到钱（比货值高）');
  ok(r.payout > r.value, '私留的价必须高于货值（这是它值得冒险的理由）');
  ok(live.reputation.factions['黑市派'] > blackBefore, '私留销售 → 黑市派声望上升');
  ok(live.reputation.factions['执法派'] < lawBefore, '私留销售 → 执法派声望下降');
}

/* ── 七、销毁：两个方向都不动，货值折损 ───────────────────── */
{
  const s = withAccess();
  const id = stockContraband(s);
  ok(id, '违禁品进了仓库');
  const pre = s.state();
  const Shop = s.window.WastelandShop;
  const lawBefore = pre.reputation.factions['执法派'];
  const blackBefore = pre.reputation.factions['黑市派'];
  const goldBefore = pre.gold;
  const r = Shop.destroyContraband(id);
  eq(r.ok, true, '销毁成功');
  const live = s.state();
  ok(!live.grid.items[id], '销毁之后货没了');
  eq(live.reputation.factions['执法派'], lawBefore, '销毁 → 执法派声望不动');
  eq(live.reputation.factions['黑市派'], blackBefore, '销毁 → 黑市派声望不动');
  /* 销毁只能换回一点残值 —— 比货值少得多，不是白烧也不是全损。 */
  ok(live.gold > goldBefore, '销毁能换回一点残值');
  ok(live.gold - goldBefore < r.value, '销毁的残值远低于货值（货值基本作废）');
}

/* ── 八、私留是持续风险：进挂账队列 ─────────────────────── */
{
  const s = withAccess();
  const id = stockContraband(s);
  ok(id, '违禁品进了仓库');
  const live = s.state();
  const Shop = s.window.WastelandShop;
  const r = Shop.keepInBlackMarket(id);
  eq(r.ok, true, '私留成功');
  const p = Shop.blackMarketPosture();
  eq(p.holdCount, 1, '私留的货进了挂账队列');
  eq(p.holds.length, 1, '队列里有一笔');
  const h = p.holds[0];
  ok(Number.isFinite(h.expireDay), '挂账要有到期日');
  ok(h.expireDay > live.day, '挂账的到期日在今天之后');
  eq(h.daysLeft, h.expireDay - live.day, '「还有几天脱手」要算对');
  ok(h.dailyCheckChance > 0, '挂账每天有被查的概率（持续风险）');
  ok(h.riskLabel, '挂账要标出风险档');
}

/* ── 九、私留的风险真的会在结算里兑现 ───────────────────── */
{
  const s = withAccess(undefined, 0x405);
  const id = stockContraband(s);
  ok(id, '违禁品进了仓库');
  const Shop = s.window.WastelandShop;
  Shop.keepInBlackMarket(id);
  eq(Shop.blackMarketPosture().holdCount, 1, '私留后有一笔挂账');

  const before = s.state();
  eq(before.baseState.blackMarketHolds.length, 1, '挂账队列里有一笔');

  /* 连续推进 8 天 —— 到期日必然到，挂账必然脱手。 */
  for (let d = 0; d < 8; d++) s.endDay();
  const after = s.state();
  ok(after.baseState.blackMarketHolds.length <= 1, '挂账不会越积越多');
  eq(after.baseState.blackMarketHolds.length, 0,
    '到期（或被查）之后挂账队列必须清空 —— 风险不会永久挂着');
  ok(Number.isFinite(after.gold), '钱数不许出 NaN');
  ok(after.gold >= 0, '推进若干天之后钱数仍然合法');
}

/* ── 十、到期脱手：队列会自己清空 ───────────────────────── */
{
  const s = withAccess();
  const id = stockContraband(s);
  ok(id, '违禁品进了仓库');
  const live = s.state();
  const Shop = s.window.WastelandShop;
  Shop.keepInBlackMarket(id);
  const hold = s.state().baseState.blackMarketHolds[0];
  ok(hold, '挂账存在');
  /* 把到期日设成今天 —— 下一轮结算就该脱手。 */
  hold.expireDay = live.day;
  mutate(s, st => { st.baseState.blackMarketHolds[0].expireDay = live.day; });
  s.endDay();
  const after = s.state();
  eq(after.baseState.blackMarketHolds.length, 0, '到期的挂账必须脱手');
  const ev = after.todayEvents.filter(e => e.type === 'black_market_settled');
  ok(ev.length > 0, '脱手要有事件留痕');
}

/* ── 十一、违禁判据跟游戏其他地方一致 ───────────────────── */
{
  const s = withAccess();
  const core = s.window.WastelandCore;
  const Shop = s.window.WastelandShop;
  const normalSku = findNormalSku(core);
  ok(normalSku, '目录里得有普通货');

  /* 放一件**普通**货 —— 不该出现在黑市清单里。 */
  var normalKey = null;
  mutate(s, live => { normalKey = stockOne(live, core, normalSku); });
  ok(normalKey, '普通货进了仓库');

  /* 放一件违禁品 */
  const contraId = stockContraband(s);
  ok(contraId, '违禁品进了仓库');

  const live = s.state();
  const p = Shop.blackMarketPosture();
  eq(p.contraband.length, 1, '黑市清单里只有那一件违禁品');
  const listed = p.contraband[0];
  eq(listed.itemId, contraId, '清单里的正是那件违禁品');
  ok(listed.name, '违禁品要有名字');
  ok(Number.isFinite(listed.value), '违禁品要有货值');

  /* 普通货走黑市这条路要被拒。 */
  const normalEntry = Object.keys(live.grid.items).find(id => {
    const e = live.grid.items[id];
    return e && e.item && e.item.skuId === normalSku;
  });
  ok(normalEntry, '普通货还在仓库里');
  const r = Shop.reportToLaw(normalEntry);
  eq(r.ok, false, '普通货不许走黑市这条线');
  eq(r.reason, 'not_contraband', '拒绝理由是「不是违禁品」');
}

/* ── 十二、风险跟着货值走（不是一律同风险）──────────────── */
{
  const s = withAccess();
  const Shop = s.window.WastelandShop;
  const p = Shop.blackMarketPosture();
  const keys = p.options.map(o => o.riskKey);
  ok(keys.every(k => k === 'low' || k === 'mid' || k === 'high'),
    '每个选项都要带风险档');
  ok(p.options[0].riskLabel, '风险档要有中文标签');
}

/* ── 十三、界面不许自己算 ────────────────────────────────── */
{
  const s = withAccess();
  stockContraband(s);
  s.nodes.get('wl-switch-base').onclick();
  const data = s.callbacks.black && s.callbacks.black.data;
  ok(data, '必须给界面下发黑市数据');
  eq(data.unlocked, true, '门槛够了 → 下发 unlocked');
  ok(Array.isArray(data.contraband), '数据里要有违禁品清单');
  ok(Array.isArray(data.options), '数据里要有三个选项');
  ok(Array.isArray(data.holds), '数据里要有挂账队列');
  ok(data.access, '数据里要有门槛进度');
  data.options.forEach(o => {
    ok(Number.isFinite(o.payout), o.key + ' 的收益要下发');
    ok(typeof o.risk === 'string', o.key + ' 的风险说明要下发');
  });

  const uiSrc = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'wasteland-ui.js'), 'utf8');
  const i = uiSrc.indexOf('function renderBlackMarket');
  ok(i >= 0, '界面必须有 renderBlackMarket');
  const body = uiSrc.slice(i, uiSrc.indexOf('\n  // ── Legacy: renderMarketTicker', i));
  ok(/d\.options/.test(body), '界面必须读下发的 options');
  ok(/d\.contraband/.test(body), '界面必须读下发的 contraband');
  ok(!/BLACK_MARKET_OPTIONS|BLACK_MARKET_ACCESS|BLACK_MARKET_CHECK_CHANCE/.test(uiSrc),
    '界面不许自己带一份黑市判据表');
  ok(!/BLACK_MARKET_[A-Z_]+s*=s*[[{]/.test(uiSrc),
    '界面不许自己定义任何 BLACK_MARKET_ 判据表');
  /* 门槛没过 → 面板整个不出现。 */
  ok(/if \(!d\.unlocked\) return;/.test(body),
    '门槛没过 → 界面必须直接不渲染（接触不到就是没有入口）');
}

/* ── 十四、门槛没过时界面真的不出现 ─────────────────────── */
{
  const s = createSession(undefined, makeRnd(0x406));
  s.nodes.get('wl-switch-base').onclick();
  const data = s.callbacks.black && s.callbacks.black.data;
  ok(data, '门槛没过也要下发数据（界面据此判断不显示）');
  eq(data.unlocked, false, '门槛没过 → unlocked 为假');
  eq(data.contraband.length, 0, '门槛没过 → 违禁品清单是空的（接触不到）');
}

/* ── 十五、迁移补状态 ────────────────────────────────────── */
{
  const s = createSession(undefined, makeRnd(0x407));
  const live = s.state();
  delete live.baseState.blackMarketHolds;
  const s2 = rewrite(s, () => {});
  const st = s2.state();
  ok(Array.isArray(st.baseState.blackMarketHolds),
    '旧存档读档后补出黑市挂账数组');
  eq(st.baseState.blackMarketHolds.length, 0, '旧存档读档后队列为空');
  const p = s2.window.WastelandShop.blackMarketPosture();
  ok(p, '旧存档也能算黑市姿态');
  ok(Number.isFinite(p.blackRep), '旧存档的黑市声望不许出 NaN');
  ok(Number.isFinite(p.lawRep), '旧存档的执法派声望不许出 NaN');
}

/* ── 十六、PRNG 纯度：口径函数不许抽随机数 ───────────────── */
{
  const src = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'wasteland-shop.js'), 'utf8');
  const pure = ['_blackRep', '_lawRep', '_blackAccessProgress', '_blackRiskBand',
    '_blackContrabandItems', '_blackOptionPosture', '_blackMarketPosture',
    '_blackDispose'];
  pure.forEach(name => {
    const i = src.indexOf('function ' + name + '(');
    ok(i >= 0, name + ' 必须存在');
    if (i < 0) return;
    let j = src.indexOf('\n  function ', i + 10);
    if (j < 0) j = src.length;
    const body = src.slice(i, j);
    ok(!/Math\.random/.test(body), name + ' 不许抽随机数（PRNG 纯度）');
  });
  /* 挂账队列的判定**允许**随机 —— 风险本来就该有运气成分。
   * 但判定口径（概率表、后果表）必须挂在数据上。 */
  const i = src.indexOf('function _settleBlackMarket(');
  ok(i >= 0, '_settleBlackMarket 必须存在');
  if (i >= 0) {
    const body = src.slice(i, src.indexOf('\n  function ', i + 10));
    ok(/Math\.random/.test(body), '_settleBlackMarket 可以抽随机数（风险有运气成分）');
    ok(/BLACK_MARKET_CHECK_CHANCE/.test(body),
      '_settleBlackMarket 的判定口径必须读数据表，不许写死');
    ok(/BLACK_MARKET_CAUGHT/.test(body),
      '_settleBlackMarket 的后果必须读数据表，不许写死');
  }
}

/* ── 十七、页面必须真的挂了这个位置 ─────────────────────── */
{
  const html = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'wasteland.html'), 'utf8');
  ok(/id="wl-black"/.test(html), '页面必须有 wl-black 挂载点');
  ok(/id="wl-base"/.test(html), '页面必须有 wl-base 挂载点（面板挂在它下面）');
}

/* ── 十八、处置完货必须离手（不能一边卖一边留着货）────── */
{
  const s = withAccess();
  const id = stockContraband(s);
  ok(id, '违禁品进了仓库');
  const Shop = s.window.WastelandShop;
  Shop.reportToLaw(id);
  ok(!s.state().grid.items[id], '上报之后货离手了（不能卖完还留着）');

  /* 走一遍私留 —— 私留也必须把货从仓库拿走，
     否则玩家可以留着货继续在黑市挂账，白嫖收益。 */
  const id2 = stockContraband(s);
  ok(id2, '第二件违禁品进了仓库');
  Shop.keepInBlackMarket(id2);
  ok(!s.state().grid.items[id2], '私留之后货离手了（挂的是账，不是货）');
}

/* ── 十九、被查到之后的后果（罚款 / 声望 / 清账）───────── */
{
  /* 随机数钉死成「永远小于任何概率」→ 每天必被查。 */
  const s = withAccessFixedRandom(undefined, () => 0);
  const id = stockContraband(s);
  ok(id, '违禁品进了仓库');
  const Shop = s.window.WastelandShop;
  const r = Shop.keepInBlackMarket(id);
  eq(r.ok, true, '私留成功');
  eq(Shop.blackMarketPosture().holdCount, 1, '私留后有一笔挂账');

  const pre = s.state();
  const goldBefore = pre.gold;
  const overallBefore = pre.reputation.overall;
  const blackBefore = pre.reputation.factions['黑市派'];
  const holdValue = pre.baseState.blackMarketHolds[0].value;
  ok(holdValue > 0, '挂账货值要算出来');

  s.endDay();

  const post = s.state();
  eq(post.baseState.blackMarketHolds.length, 0, '被查之后挂账必须清掉（不能反复罚）');
  ok(post.gold < goldBefore, '被查要扣罚款');
  eq(post.gold, Math.max(0, goldBefore - 120), '罚款数额就是 120（读数据表，不写死）');
  ok(post.reputation.overall < overallBefore, '被查要扣总体声望');
  ok(post.reputation.factions['黑市派'] < blackBefore, '被查要扣黑市派声望');
  const ev = post.todayEvents.filter(e => e.type === 'black_market_caught');
  ok(ev.length > 0, '被查要有事件留痕');
}

/* ── 二十、旧存档读档必须补出黑市状态 ─────────────────── */
{
  /* 手动造一个「黑市字段整个不在」的旧存档。 */
  const s = createSession(undefined, makeRnd(0x408));
  mutate(s, live => {
    delete live.baseState.blackMarketHolds;
    live.baseState = live.baseState || {};
    delete live.baseState.blackMarketHolds;
  });
  const st = s.state();
  ok(Array.isArray(st.baseState.blackMarketHolds),
    '旧存档读档后必须补出黑市挂账数组');
  eq(st.baseState.blackMarketHolds.length, 0, '旧存档读档后队列为空');
  const p = s.window.WastelandShop.blackMarketPosture();
  ok(p, '旧存档也能算黑市姿态');
  ok(Array.isArray(p.holds), '旧存档的姿态里挂账数组也要在');
  eq(p.holdCount, 0, '旧存档读档后队列为空');
}

/* ── 二十之一、旧存档里残缺的挂账必须被修好 ─────────────── */
{
  const s = createSession(undefined, makeRnd(0x409));
  mutate(s, live => {
    live.baseState = live.baseState || {};
    live.baseState.blackMarketHolds = [
      /* 缺到期日、缺风险档 —— 但本身是完整的挂账。 */
      {id: 'h1', itemId: 'x1', item: {name: '旧货'}, value: 500, day: 3},
      /* 残到不像挂账 —— 读档时要被丢掉。 */
      {id: 'h2', value: 100}
    ];
  });
  const st = s.state();
  const holds = st.baseState.blackMarketHolds;
  ok(Array.isArray(holds), '读档后挂账数组要在');
  eq(holds.length, 1, '残缺到不像挂账的那笔必须被丢掉');
  const h = holds[0];
  ok(Number.isFinite(h.expireDay), '缺到期日的挂账必须被补出到期日');
  eq(h.expireDay, h.day + 5, '补出的到期日 = 挂账日 + 挂账天数');
  ok(h.risk, '缺风险档的挂账必须被补出风险档');
  eq(h.risk, 'mid', '货值 ¤500 落在中风险档');
  /* 补完的挂账在姿态里也要能看见。 */
  const p = s.window.WastelandShop.blackMarketPosture();
  eq(p.holdCount, 1, '修好的挂账在姿态里要算一笔');
  ok(p.holds[0].riskLabel, '修好的挂账要有风险档标签');
}

/* ── 二十一、界面不许自己算钱（SSOT）────────────────────── */
{
  const uiSrc = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'wasteland-ui.js'), 'utf8');
  const i = uiSrc.indexOf('function renderBlackMarket');
  ok(i >= 0, '界面必须有 renderBlackMarket');
  const body = uiSrc.slice(i, uiSrc.indexOf('\n  // ── Legacy: renderMarketTicker', i));
  /* 收益只能来自下发的 o.payout —— 界面不许拿货值自己乘。 */
  ok(/o\.payout/.test(body), '界面必须读下发的 payout');
  ok(!/value\s*\*\s*1\.35/.test(body), '界面不许自己乘私留倍率');
  ok(!/value\s*\*\s*0\.15/.test(body), '界面不许自己乘销毁倍率');
  ok(!/1\.35|0\.15/.test(body), '界面不许出现黑市收益倍率的字面量（第二份口径）');
  /* 风险档也必须读下发。 */
  ok(!/BLACK_MARKET_RISK_BANDS/.test(uiSrc), '界面不许自己带一份风险档表');
}

console.log('black-market-contract: ' + checks + ' checks passed');
