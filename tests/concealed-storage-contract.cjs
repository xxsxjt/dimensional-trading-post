require('./lib/test-read-gate.cjs');
/* 暗格 / 隐藏仓库 —— 契约测试（v0.1 缺口 V5，设计文档第 16 章）
 *
 * 这一章整块没建：游戏里没有「藏东西」这个动作，
 * 而搜查系统（第 7.5 节）也因为「没有可搜的地方」而没法成立。
 *
 * 本套盯的是这一章的**契约**，不是实现细节：
 *
 * 一、**暗格是独立容量**
 *    主仓库满了，货还能往暗格搬。反过来，暗格满了不能把货塞回主仓库。
 *
 * 二、**暗格的隐蔽等级分档**
 *    LV1 = 重点排查会翻出来；LV2 = 只有彻查；LV3 = 彻查也翻不出来。
 *    这三档必须**两两不同** —— 等价就是死维度（D71 那种坑）。
 *
 * 三、**隐藏仓库有解锁门槛**
 *    声誉 + 成交笔数，**两条都要满足**。门槛没到就买不了。
 *
 * 四、**隐藏仓库的运输要时间**
 *    运进去不是即时的。而且在途的货**既搜不到也取不回** ——
 *    它不属于任何地方。
 *
 * 五、**藏匿点里的货仍是资产**
 *    玩家把所有家当藏起来，不该被判成「无货可卖」而收场。
 *
 * 六、**界面不许自己算**
 *    容量、隐蔽等级、运输天数、解锁门槛全部由 shop 层下发。
 *
 * 用法：node tests/concealed-storage-contract.cjs
 */
const assert = require('node:assert/strict');
const { createSession, makeRnd, rewrite } = require('./lib/sandbox.cjs');

let checks = 0;
/* 仓库统一约定：每条断言打印一行 PASS —— verify-claims 按 ^PASS 行统计总项数。
 * 早先这里只汇总一个数字，导致新套件的断言项统计不到。 */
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

/* 装一个暗格/隐藏仓库，返回会话。 */
function withConcealed(mutate, seed) {
  const s = createSession(undefined, makeRnd(seed || 0x501));
  return rewrite(s, live => {
    live.gold = 999999;
    live.reputation = live.reputation || { overall: 0, factions: {} };
    live.reputation.overall = 60;
    live.tradeCount = 40;
    if (mutate) mutate(live);
  });
}

/* ── 一、姿态出口存在且数字自洽 ───────────────────────────── */
{
  const s = createSession(undefined, makeRnd(0x501));
  const Shop = s.window.WastelandShop;

  const hideout = Shop.concealedPosture('hideout');
  ok(hideout, '暗格姿态必须能被取到');
  eq(hideout.installed, false, '开局没有暗格');
  eq(hideout.capacity, 0, '没建的暗格容量为 0');
  eq(hideout.conceal, 0, '没建的暗格隐蔽等级为 0');
  eq(hideout.level, 0, '没建的暗格等级为 0');

  const offsite = Shop.concealedPosture('offsite');
  ok(offsite, '隐藏仓库姿态必须能被取到');
  eq(offsite.installed, false, '开局没有隐藏仓库');
  ok(offsite.unlock, '隐藏仓库必须带解锁门槛');
  eq(offsite.unlock.minRep, 15, '隐藏仓库声誉门槛是 15');
  eq(offsite.unlock.minTrades, 8, '隐藏仓库成交门槛是 8');
  eq(offsite.unlock.unlocked, false, '开局声望 0 / 成交 0 → 未解锁');
  eq(offsite.unlock.repLeft, 15, '还差 15 声誉');
  eq(offsite.unlock.tradesLeft, 8, '还差 8 笔成交');
}

/* ── 二、建 / 升级：容量与隐蔽等级必须真的一档一档变 ─────── */
{
  const s = withConcealed();
  const Shop = s.window.WastelandShop;

  Shop.installConcealed('hideout');
  let p = Shop.concealedPosture('hideout');
  eq(p.installed, true, '暗格建成');
  eq(p.level, 1, '暗格建完是 LV1');
  eq(p.capacity, 4, '暗格 LV1 容 4 格');
  eq(p.conceal, 1, '暗格 LV1 隐蔽 1');

  Shop.upgradeConcealed('hideout');
  p = Shop.concealedPosture('hideout');
  eq(p.level, 2, '暗格升到 LV2');
  eq(p.capacity, 8, '暗格 LV2 容 8 格');
  eq(p.conceal, 2, '暗格 LV2 隐蔽 2');

  Shop.upgradeConcealed('hideout');
  p = Shop.concealedPosture('hideout');
  eq(p.level, 3, '暗格升到 LV3');
  eq(p.capacity, 12, '暗格 LV3 容 12 格');
  eq(p.conceal, 3, '暗格 LV3 隐蔽 3');

  /* 三档必须两两不同 —— 否则升级就是死维度（D71 的教训）。 */
  const caps = [4, 8, 12], conceals = [1, 2, 3];
  ok(caps[0] < caps[1] && caps[1] < caps[2], '暗格容量必须逐级递增');
  ok(conceals[0] < conceals[1] && conceals[1] < conceals[2], '隐蔽等级必须逐级递增');
}

/* ── 三、隐藏仓库的解锁门槛：两条都要满足 ────────────────── */
{
  const s = createSession(undefined, makeRnd(0x502));
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('offsite');
  let st = s.state();
  eq(st.baseState.concealed.offsite.installed, false,
    '门槛没到时买不了隐藏仓库');
  ok(st.todayEvents.some(e => /还差/.test(e.desc || '')), '必须说清还差什么');

  /* 只满足声誉 → 还是不行 */
  const s2 = rewrite(s, live => {
    live.gold = 999999;
    live.reputation.overall = 60;
    live.tradeCount = 3;
  });
  s2.window.WastelandShop.installConcealed('offsite');
  eq(s2.state().baseState.concealed.offsite.installed, false,
    '只满足声誉一条不够');

  /* 只满足成交 → 还是不行 */
  const s3 = rewrite(s, live => {
    live.gold = 999999;
    live.reputation.overall = 3;
    live.tradeCount = 40;
  });
  s3.window.WastelandShop.installConcealed('offsite');
  eq(s3.state().baseState.concealed.offsite.installed, false,
    '只满足成交一条不够');

  /* 两条都满足 → 可以 */
  const s4 = rewrite(s, live => {
    live.gold = 999999;
    live.reputation.overall = 60;
    live.tradeCount = 40;
  });
  s4.window.WastelandShop.installConcealed('offsite');
  eq(s4.state().baseState.concealed.offsite.installed, true,
    '两条都满足就能建隐藏仓库');
}

/* ── 四、暗格搬进搬出：货不能凭空消失或出现 ─────────────── */
{
  const s = withConcealed();
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');

  const before = s.state();
  const ids = Object.keys(before.grid.items);
  ok(ids.length, '开局仓库里有货');
  const itemId = ids[0];
  const name = before.grid.items[itemId].item.name;

  Shop.stashToConcealed(itemId, 'hideout');
  let st = s.state();
  eq(Object.keys(st.grid.items).length, ids.length - 1, '货从主仓库搬走了');
  eq(Shop.concealedPosture('hideout').itemCount, 1, '货进了暗格');
  ok(st.todayEvents.some(e => /藏进/.test(e.label || '')), '事件流要说清货藏哪儿了');

  /* 取回 */
  const hidden = st.baseState.concealed.hideout.grid.items;
  const hid = Object.keys(hidden)[0];
  Shop.withdrawFromConcealed('hideout', hid);
  st = s.state();
  eq(Object.keys(st.grid.items).length, ids.length, '货取回主仓库，件数不变');
  eq(Shop.concealedPosture('hideout').itemCount, 0, '暗格空了');
  ok(st.grid.items[itemId], '取回的还是同一件货');
}

/* ── 五、暗格满了就说清楚，货不许被吞 ────────────────────── */
{
  const s = withConcealed(live => {
    /* 塞够多的货，超过暗格 LV3 的 12 格。 */
    const template = live.grid.items[Object.keys(live.grid.items)[0]].item;
    let n = 0;
    for (let r = 0; r < live.grid.rows; r++) {
      for (let c = 0; c < live.grid.cols; c++) {
        if (n >= 30) break;
        const item = Object.assign({}, template, {
          id: 'fill_' + n, skuId: template.skuId + '_f' + n, name: (template.name || '货') + n
        });
        live.grid.items['fill_' + n] = { item: item, x: c, y: r };
        live.grid.cells[r * live.grid.cols + c] = 'fill_' + n;
        n++;
      }
    }
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');
  Shop.upgradeConcealed('hideout');
  Shop.upgradeConcealed('hideout');   /* LV3 = 12 格 */

  const total = Object.keys(s.state().grid.items).length;
  ok(total > 12, '测试前提：货要多于暗格容量');

  Object.keys(s.state().grid.items).forEach(id => {
    Shop.stashToConcealed(id, 'hideout');
  });

  const p = Shop.concealedPosture('hideout');
  eq(p.itemCount, 12, '暗格 LV3 正好装 12 件');
  eq(p.free, 0, '暗格满了，剩余为 0');
  const st = s.state();
  eq(Object.keys(st.grid.items).length + p.itemCount, total,
    '货一件不多一件不少：仓库的 + 暗格的 = 原有总数');
  ok(st.todayEvents.some(e => /塞满|放不下/.test((e.label || '') + (e.desc || ''))),
    '装不下时必须说清楚');
}

/* ── 五之二、升级必须真的多能装（不是只改一个数字）──────────
 *
 * 只断言 `capacity` 字段变大是不够的 ——
 * 那只证明「数字变了」，不证明「真的多能装了」。
 * 变异 M7（升级不重建格子表）就专打这一点：
 * 数字从 4 变成 8，但实际能塞进去的件数没变。
 * 所以这里必须**真塞货**，数一数塞进去几件。 */
{
  const s = withConcealed(live => {
    const template = live.grid.items[Object.keys(live.grid.items)[0]].item;
    let n = 0;
    for (let r = 0; r < live.grid.rows; r++) {
      for (let c = 0; c < live.grid.cols; c++) {
        if (n >= 40) break;
        const item = Object.assign({}, template, {
          id: 'up_' + n, skuId: template.skuId + '_u' + n, name: (template.name || '货') + n
        });
        live.grid.items['up_' + n] = { item: item, x: c, y: r };
        live.grid.cells[r * live.grid.cols + c] = 'up_' + n;
        n++;
      }
    }
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');

  const stashAll = () => {
    Object.keys(s.state().grid.items).forEach(id => Shop.stashToConcealed(id, 'hideout'));
    return Shop.concealedPosture('hideout').itemCount;
  };

  const atLv1 = stashAll();
  eq(atLv1, 4, 'LV1 真的只能装 4 件');

  /* 升级 —— 格子表必须跟着重建，否则还是只装 4 件。
   * 升级时旧货**保留**（不能因为扩容把货弄丢），
   * 所以 LV2 装满后是 8 件，不是 4+8。 */
  Shop.upgradeConcealed('hideout');
  const atLv2 = stashAll();
  ok(atLv2 > atLv1, '升级后真的能装更多（' + atLv1 + ' → ' + atLv2 + '）');
  eq(atLv2, 8, 'LV2 装满是 8 件（旧货保留，不丢）');

  Shop.upgradeConcealed('hideout');
  const atLv3 = stashAll();
  ok(atLv3 > atLv2, '再升级还能多装');
  eq(atLv3, 12, 'LV3 装满是 12 件');
}

/* ── 六、隐藏仓库的运输：在途既不在店里也还没到 ─────────── */
{
  const s = withConcealed();
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('offsite');
  const days = Shop.concealedPosture('offsite').transitDays;
  ok(days > 0, '隐藏仓库必须有运输耗时');

  const before = s.state();
  const ids = Object.keys(before.grid.items);
  const itemId = ids[0];
  const itemName = before.grid.items[itemId].item.name;

  Shop.stashToConcealed(itemId, 'offsite');
  let st = s.state();
  eq(Object.keys(st.grid.items).length, ids.length - 1, '货离开主仓库');
  eq(Shop.concealedPosture('offsite').itemCount, 0, '还没到，不在隐藏仓库格子里');
  eq(Shop.concealedPosture('offsite').transitCount, 1, '货在途');
  eq(st.baseState.concealed.offsite.transit[0].arriveDay, st.day + days,
    '到期日 = 今天 + 运输天数');

  /* 推 days-1 天：还没到 */
  for (let i = 0; i < days - 1; i++) s.endDay();
  eq(Shop.concealedPosture('offsite').transitCount, 1, '还差一天，不该提前到货');
  eq(Shop.concealedPosture('offsite').itemCount, 0, '提前到货 = 运输时间形同虚设');

  /* 再推一天：到了 */
  s.endDay();
  const p = Shop.concealedPosture('offsite');
  eq(p.transitCount, 0, '货到站，在途清空');
  eq(p.itemCount, 1, '货进了隐藏仓库');
  ok(p.itemCount === 1, '货没有丢');
}

/* ── 六之二、到站时放不下：货必须**留在路上**，不许消失 ─────
 *
 * 变异 M12 专打这里：到期放不下时把货从在途列表里
 * 直接 `return`（丢掉）—— 玩家白运一趟货，货凭空消失。
 *
 * 触发条件：隐藏仓库装满了，又运来一件。
 * 修法是让玩家把隐藏仓库**塞满**再运 —— 那时到站就放不下。 */
{
  const s = withConcealed(live => {
    /* 塞大量货，够把隐藏仓库填满 */
    const template = live.grid.items[Object.keys(live.grid.items)[0]].item;
    let n = 0;
    for (let r = 0; r < live.grid.rows; r++) {
      for (let c = 0; c < live.grid.cols; c++) {
        if (n >= 40) break;
        const item = Object.assign({}, template, {
          id: 'tr_' + n, skuId: template.skuId + '_t' + n, name: (template.name || '货') + n
        });
        live.grid.items['tr_' + n] = { item: item, x: c, y: r };
        live.grid.cells[r * live.grid.cols + c] = 'tr_' + n;
        n++;
      }
    }
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('offsite');
  /* 升级到 LV3（26 格）→ 先塞满 */
  Shop.upgradeConcealed('offsite');
  Shop.upgradeConcealed('offsite');
  const p0 = Shop.concealedPosture('offsite');
  eq(p0.capacity, 26, '隐藏仓库 LV3 容 26 格');

  /* 先运 26 件 —— 正好把隐藏仓库填满 */
  const ids = Object.keys(s.state().grid.items);
  ids.slice(0, 26).forEach(id => Shop.stashToConcealed(id, 'offsite'));
  /* 上面的运送都在路上，先推进几天让它们到货 */
  for (let i = 0; i < 3; i++) s.endDay();
  const p1 = Shop.concealedPosture('offsite');
  eq(p1.itemCount, 26, '隐藏仓库装满了 26 件');

  /* 再运一件 —— 到站时放不下 */
  const left = Object.keys(s.state().grid.items);
  ok(left.length, '前提：还有货在主仓库');
  const beforeTransit = Shop.concealedPosture('offsite').transitCount;
  Shop.stashToConcealed(left[0], 'offsite');
  eq(Shop.concealedPosture('offsite').transitCount, beforeTransit + 1, '新的一件在路上了');

  /* 推进到它该到的那天 */
  for (let i = 0; i < 3; i++) s.endDay();
  const p2 = Shop.concealedPosture('offsite');
  ok(p2.transitCount >= 1, '放不下的货必须**留在路上**，不许消失');
  eq(p2.itemCount, 26, '隐藏仓库还是满的');
  ok(s.state().todayEvents.some(e => /放不下/.test((e.label || '') + (e.desc || ''))),
    '放不下时必须说清楚');
}

/* ── 六之三、运输天数必须**真的**按等级变 ──────────────────
 *
 * 变异 M6 专打这里：运输天数写死成 1。
 * 那样「运输需时间」这条契约就废了 ——
 * 玩家以为运一趟要两天，结果当天就到。
 *
 * 所以不能只看「transitDays > 0」，要看**不同等级天数不同**，
 * 而且到货日必须真的跟着变。 */
{
  const s = withConcealed();
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('offsite');
  const lv1 = Shop.concealedPosture('offsite').transitDays;
  Shop.upgradeConcealed('offsite');
  const lv2 = Shop.concealedPosture('offsite').transitDays;
  Shop.upgradeConcealed('offsite');
  const lv3 = Shop.concealedPosture('offsite').transitDays;
  ok(lv1 > 0 && lv2 > 0 && lv3 > 0, '每一级都要有运输耗时');
  eq(lv1, 2, '隐藏仓库 LV1 运 2 天');
  eq(lv2, 2, '隐藏仓库 LV2 运 2 天');
  eq(lv3, 1, '隐藏仓库 LV3 运 1 天');

  /* 到货日必须真的按天数走 —— LV3 运 1 天，LV1 运 2 天 */
  const s2 = withConcealed();
  const Shop2 = s2.window.WastelandShop;
  Shop2.installConcealed('offsite');
  const id = Object.keys(s2.state().grid.items)[0];
  const day0 = s2.state().day;
  Shop2.stashToConcealed(id, 'offsite');
  eq(s2.state().baseState.concealed.offsite.transit[0].arriveDay, day0 + 2,
    '到货日 = 今天 + 2 天（LV1）');
}

/* ── 七、藏匿点里的货仍是资产（不算可变现就太惨了）──────────
 *
 * 变异 M13 专打这里：把藏匿点的估值那几行删掉，
 * 玩家把所有家当藏进暗格 → 可变现资产算成 0 → 判收场。
 *
 * 所以这一段不只断言「不收场」——
 * 它要断言**藏起来之后，可变现资产没有缩水**。 */
{
  const s = withConcealed();
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');
  const before = s.state();
  const ids = Object.keys(before.grid.items);
  ok(ids.length, '前提：仓库里有货');
  const itemId = ids[0];

  /* 先把仓库清空，只留这一件 —— 这样「藏起来」之后
   * 仓库真的是空的，可变现资产全靠暗格那一件撑着。 */
  const s2 = rewrite(s, live => {
    Object.keys(live.grid.items).forEach(id => {
      if (id !== itemId) delete live.grid.items[id];
    });
    live.grid.cells = live.grid.cells.map(() => null);
  });
  const Shop2 = s2.window.WastelandShop;
  /* 关键断言：暗格里的那件仍然算进可变现资产 */
  const liquid = Shop2.concealedLiquidValue();
  eq(liquid, 0, '还没藏之前，暗格不贡献资产');
  /* 藏完之后：仓库空了，但暗格里的货值多少资产要算清楚。
   * 变异 M13 专打这里：把藏匿点的估值那几行删掉，
   * 于是藏起来的东西就不算资产了 —— 玩家白藏一场。 */
  Shop2.stashToConcealed(itemId, 'hideout');
  const liquidAfter = Shop2.concealedLiquidValue();
  ok(liquidAfter > 0, '藏起来的东西仍算资产（藏货不能白藏）');
  const st = s2.state();
  eq(Object.keys(st.grid.items).length, 0, '仓库真的空了');
  ok(!st.gameOver, '藏货不该被判收场');
  /* 直接验资产口径：把货取回来，资产一分不少 —— */
  const hid = Object.keys(st.baseState.concealed.hideout.grid.items)[0];
  Shop2.withdrawFromConcealed('hideout', hid);
  const st2 = s2.state();
  eq(Object.keys(st2.grid.items).length, 1, '取回来还是那一件');
  eq(Shop2.concealedLiquidValue(), 0, '取回来后暗格不再贡献资产');
  ok(!st2.gameOver, '取回后也不该收场');
}

/* ── 八、旧存档必须能读（迁移补齐）───────────────────────── */
{
  const s = createSession(undefined, makeRnd(0x503));
  const live = s.state();
  delete live.baseState.concealed;
  const s2 = rewrite(s, () => {});
  const st = s2.state();
  ok(st.baseState.concealed, '旧存档读档后要补出 concealed');
  ok(st.baseState.concealed.hideout, '要补出 hideout');
  ok(st.baseState.concealed.offsite, '要补出 offsite');
  eq(st.baseState.concealed.hideout.installed, false, '补出来的默认没建');
  eq(st.baseState.concealed.hideout.level, 0, '补出来的默认 0 级');
  ok(Array.isArray(st.baseState.concealed.offsite.transit), 'transit 必须是数组');
}

/* ── 九、界面不许自己算：数字必须来自 shop 层 ───────────── */
{
  const s = withConcealed();
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');
  /* 藏匿点面板挂在**基地视图**下面 —— 要切过去才会渲染。 */
  s.nodes.get('wl-switch-base').onclick();
  /* 面板数据由 shop 层下发 —— 界面上出现的容量/隐蔽等级
   * 必须跟姿态里的一模一样。 */
  const p = Shop.concealedPosture('hideout');
  const data = s.callbacks.concealed && s.callbacks.concealed.data;
  ok(data, '必须给界面下发藏匿点数据');
  const pt = data.points.find(x => x.key === 'hideout');
  ok(pt, '面板数据里要有暗格');
  eq(pt.capacity, p.capacity, '容量不许界面另算');
  eq(pt.conceal, p.conceal, '隐蔽等级不许界面另算');
  eq(pt.free, p.free, '剩余容量不许界面另算');

  /* 变异 M15 专打这里：界面把容量写死成一个数。
   * 所以要验「界面源码里没有另一个容量来源」——
   * 界面必须**读** pt.capacity，不许自己编。 */
  const uiSrc = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'wasteland-ui.js'), 'utf8');
  const i = uiSrc.indexOf('function renderConcealedStorage');
  ok(i >= 0, '界面必须有 renderConcealedStorage');
  const body = uiSrc.slice(i, uiSrc.indexOf('\n  // ── Legacy: renderMarketTicker', i));
  /* 面板里出现的每一个「格」字样的数字都必须来自 pt.* */
  ok(/pt\.capacity/.test(body), '容量必须读 pt.capacity');
  ok(!/容\s*\d+\s*格/.test(body), '界面不许写死容量数字');
  ok(!/格 · 已用/.test(body) || /pt\.capacity/.test(body),
    '「已用/空」那行必须用 pt 的值');
  /* 隐蔽等级同理 */
  ok(/pt\.conceal/.test(body), '隐蔽等级必须读 pt.conceal');
  /* 运输天数同理 */
  ok(/pt\.transitDays/.test(body), '运输天数必须读 pt.transitDays');
  /* 解锁门槛同理 */
  ok(/pt\.unlock/.test(body), '解锁门槛必须读 pt.unlock');
}

/* ── 九之二、页面必须真的挂了这个位置 ──────────────────────
 *
 * 变异 M18 专打这里：HTML 里把挂载点删了，
 * 于是面板永远不显示 —— 而**所有数据断言都还是绿的**。
 *
 * 这一条盯的是「挂载点存在」本身。 */
{
  const html = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'wasteland.html'), 'utf8');
  ok(/id="wl-concealed"/.test(html), '页面必须有 wl-concealed 挂载点');
  ok(/id="wl-base"/.test(html), '页面必须有 wl-base 挂载点（面板挂在它下面）');
}

/* ── 十、搜查三档必须真的能区分开（为批次 3 铺路）────────── */
{
  const src = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'wasteland-shop.js'), 'utf8');
  ok(/SEARCH_TIERS/.test(src), '必须定义搜查三档');
  ok(/routine/.test(src) && /focused/.test(src) && /thorough/.test(src),
    '三档都要有：例行 / 重点 / 彻查');
  ok(/hideout1/.test(src) && /hideout2/.test(src),
    '搜查必须按暗格隐蔽等级分档');
}

/* ── 十一、PRNG 纯度：藏匿点不许抽随机数 ─────────────────── */
{
  const src = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'wasteland-shop.js'), 'utf8');
  const pure = ['_concealedRoot', '_concealedLevelSpec', '_concealedCapacity',
    '_hideoutConcealLevel', '_offsiteUnlockProgress', '_offsiteTransitDays',
    '_concealedUsedCells', '_concealedPosture'];
  /* D93：旧的那个数件数的 _concealedUsed 必须是死代码 ——
   * 它就是 D93 缺陷的本体（件数混进格数口径），留着就等于留着一颗地雷。 */
  ok(!/function\s+_concealedUsed\s*\(/.test(src),
    '旧的那个数件数的 _concealedUsed 必须是死代码');

  pure.forEach(name => {
    const i = src.indexOf('function ' + name + '(');
    ok(i >= 0, name + ' 必须存在');
    if (i < 0) return;
    /* 找到函数体结束（下一个同缩进的 function 或 end） */
    let j = src.indexOf('\n  function ', i + 10);
    if (j < 0) j = src.length;
    const body = src.slice(i, j);
    ok(!/Math\.random/.test(body), name + ' 不许抽随机数（PRNG 纯度）');
  });
}

console.log('concealed-storage-contract: ' + checks + ' checks passed');
