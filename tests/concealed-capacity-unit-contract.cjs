require('./lib/test-read-gate.cjs');
/* 缺陷 D93：藏匿点的容量口径 —— 「格」与「件」混着用
 *
 * 【缺陷本体】
 *
 * 藏匿点（暗格 / 隐藏仓库）的容量是**格子表**（cols × rows），
 * 因为货有形状：2×2 的桶装水放不进 1 格。
 * 这一层的设计是对的。
 *
 * 但占用口径写岔了：
 *
 *   capacity = spec.cells          ← 格数（LV1 暗格 = 2×2 = 4 格）
 *   used     = Object.keys(grid.items).length  ← **件数**
 *
 * 两��数混在一起，差了一整个数量级。藏一件 2×2 的桶装水（占 4 格）
 * 进 LV1 暗格（正好 4 格）之后：
 *
 *   面板说：容 4 格 · 已用 1 格 · 空 3 格
 *   实际是：0 格空位（那一件就把整个暗格占满了）
 *
 * 玩家按面板点下一件货，撞上「暗格已经塞满了」。
 * **面板说有 3 格空位，实际 0 格空位。**
 *
 * 这跟 D52「界面自己抄一份口径」是同一族，但更坏：
 * 抄口径至少是两份公式各说各话，这里是**同一个函数里**
 * 两个数用了两个单位，界面老老实实转述了错的那个。
 *
 * 【本套盯的】
 *
 * 一、**used 与 capacity 必须同单位**
 *    used 数的是**占了几格**，不是**几件**。
 *
 * 二、**面板的「空 N 格」必须是真能放下的格数**
 *    断言：把 N 件 1×1 的货塞进去，第 N+1 件必须失败。
 *    只看字段没用 —— 字段可以骗人，实际行为骗不了人。
 *
 * 三、**塞满时的提示必须报「格」，且报的数是真的**
 *    曾经写「已经用掉 1 格」（件数），玩家据此估容量，估错。
 *
 * 四、**多格货的占格必须算对**
 *    一件 2×2 货占 4 格，不占 1 格。
 *
 * 五、**界面不许自己算容量**
 *    面板上的每个「格」字样的数都必须来自 shop 下发的字段。
 *
 * 六、**件数与格数必须分清**
 *    itemCount 是件数，used 是格数。玩家问「我藏了几件」看前者，
 *    问「还剩多少空间」看后者。
 *
 * 用法：node tests/concealed-capacity-unit-contract.cjs
 */
const assert = require('node:assert/strict');
const { createSession, makeRnd, rewrite } = require('./lib/sandbox.cjs');

let checks = 0;
/* 仓库统一约定：每条断言打印一行 PASS —— verify-claims 按 ^PASS 行统计总项数。 */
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

/* 造一件指定尺寸的货。 */
function mkItem(id, w, h, name) {
  return {
    id: id,
    skuId: 'probe_' + id,
    name: name || ('货' + id),
    w: w, h: h,
    basePrice: 10,
    icon: '📦',
    quality: 3,
    genuine: true,
    category: 'material',
    subtype: 'material',
    origin: 'unknown',
    appraised: false
  };
}

/* 开一个有钱、有声誉、有成交笔数的存档。 */
function rich(mutate) {
  const s = createSession(undefined, makeRnd(0x601));
  return rewrite(s, live => {
    live.gold = 999999;
    live.reputation = live.reputation || { overall: 0, factions: {} };
    live.reputation.overall = 60;
    live.tradeCount = 40;
    if (mutate) mutate(live);
  });
}

/* ══════════════════════════════════════════════════════════════
 * 一、used 与 capacity 必须同单位（格）
 * ══════════════════════════════════════════════════════════════ */
{
  const s = rich(live => {
    live.grid.items['big0'] = { item: mkItem('big0', 2, 2, '桶装水5L铁桶'), x: 0, y: 0 };
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');

  const p0 = Shop.concealedPosture('hideout');
  eq(p0.capacity, 4, 'LV1 暗格是 2×2 = 4 格');
  eq(p0.used, 0, '空的时候占用 0 格');
  eq(p0.free, 4, '空的时候剩 4 格');

  Shop.stashToConcealed('big0', 'hideout');

  const p1 = Shop.concealedPosture('hideout');
  eq(p1.itemCount, 1, '藏了 1 件');
  /* 核心断言：占格数按**格**算，不是按件数。 */
  eq(p1.used, 4, '一件 2×2 的货占 4 格（不是 1 格）');
  eq(p1.free, 0, '2×2 的货塞进 2×2 的暗格 → 0 格空位');
  eq(p1.capacity - p1.used, p1.free, 'free 必须等于 capacity 减 used');

  /* 不变式：used + free === capacity，任何时候都成立。 */
  ok(p1.used + p1.free === p1.capacity, '容量不变式：used + free === capacity');
}

/* ══════════════════════════════════════════════════════════════
 * 二、面板的「空 N 格」必须是真能放下的格数
 *
 * 字段可以骗人，实际行为骗不了人 ——
 * 所以这里真塞货：往面板说还剩 N 格的藏匿点里塞 N 件 1×1，
 * 第 N+1 件必须失败。
 * ══════════════════════════════════════════════════════════════ */
{
  const s = rich(live => {
    for (let i = 0; i < 10; i++) {
      live.grid.items['sm' + i] = { item: mkItem('sm' + i, 1, 1), x: 0, y: 0 };
    }
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');

  /* 塞到面板说满了为止。 */
  let guard = 0;
  while (guard++ < 20) {
    const p = Shop.concealedPosture('hideout');
    if (p.free <= 0) break;
    const ids = Object.keys(s.state().grid.items);
    if (!ids.length) break;
    Shop.stashToConcealed(ids[0], 'hideout');
  }

  const p = Shop.concealedPosture('hideout');
  eq(p.free, 0, '塞满之后 free 必须是 0');
  eq(p.itemCount, 4, 'LV1 暗格装了 4 件 1×1');
  eq(p.used, 4, '占 4 格');
  ok(p.used + p.free === p.capacity, '容量不变式');

  /* 再塞一件必须失败，而且货必须还在仓库里。 */
  const before = Object.keys(s.state().grid.items).length;
  const leftover = s.state().grid.items[Object.keys(s.state().grid.items)[0]];
  if (leftover) {
    Shop.stashToConcealed(leftover.item.id, 'hideout');
    eq(Object.keys(s.state().grid.items).length, before, '装不下的货必须留在仓库（不许被吞）');
    ok(s.state().todayEvents.some(e => /塞满|放不下/.test((e.label || '') + (e.desc || ''))),
      '装不下必须说清楚');
  }
}

/* ══════════════════════════════════════════════════════════════
 * 三、塞满提示必须报「格」，且报的数是真的
 * ══════════════════════════════════════════════════════════════ */
{
  const s = rich(live => {
    live.grid.items['big0'] = { item: mkItem('big0', 2, 2), x: 0, y: 0 };
    live.grid.items['sm0'] = { item: mkItem('sm0', 1, 1), x: 0, y: 0 };
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');
  Shop.stashToConcealed('big0', 'hideout');
  Shop.stashToConcealed('sm0', 'hideout');

  const ev = s.state().todayEvents.slice(-1)[0];
  ok(ev, '必须有事件');
  const m = /已经用掉\s*(\d+)\s*格/.exec(ev.desc || ev.detail || '');
  ok(m, '提示必须报「已经用掉 N 格」—— 曾经报的是件数');
  if (m) eq(Number(m[1]), 4, '报的格数必须是真的（2×2 的货占 4 格）');
}

/* ══════════════════════════════════════════════════════════════
 * 四、多格货的占格必须算对（各种尺寸）
 * ══════════════════════════════════════════════════════════════ */
{
  const cases = [
    {w: 1, h: 1, cells: 1, label: '1×1'},
    {w: 2, h: 1, cells: 2, label: '2×1'},
    {w: 1, h: 2, cells: 2, label: '1×2'},
    {w: 2, h: 2, cells: 4, label: '2×2'}
  ];
  cases.forEach(function (c, idx) {
    const s = rich(live => {
      live.grid.items['probe' + idx] = { item: mkItem('probe' + idx, c.w, c.h), x: 0, y: 0 };
    });
    const Shop = s.window.WastelandShop;
    /* 用 LV3 暗格（3×4 = 12 格），这样每种尺寸都装得下。 */
    Shop.installConcealed('hideout');
    Shop.upgradeConcealed('hideout');
    Shop.upgradeConcealed('hideout');
    const cap = Shop.concealedPosture('hideout').capacity;
    eq(cap, 12, 'LV3 暗格容 12 格');

    Shop.stashToConcealed('probe' + idx, 'hideout');
    const p = Shop.concealedPosture('hideout');
    eq(p.used, c.cells, c.label + ' 的货占 ' + c.cells + ' 格');
    eq(p.free, cap - c.cells, c.label + ' 的货装进去后剩 ' + (cap - c.cells) + ' 格');
    eq(p.itemCount, 1, c.label + ' 的货是 1 件');
  });
}

/* ══════════════════════════════════════════════════════════════
 * 四之二、旋转过的货按旋转后的占格算
 *
 * core 的 _itemDims 口径是：rotated 的货，宽高互换。
 * 藏匿点的占格必须跟它一致 —— 否则同一件货，
 * 转一下就少占一半格，面板说还能放 1 格，实际放不下。
 * ══════════════════════════════════════════════════════════════ */
{
  const s = rich(live => {
    /* 一件 2×1 的货，标记为已旋转（实际占 1×2 = 2 格）。 */
    const it = mkItem('rot0', 2, 1, '旋转货');
    it.rotated = true;
    live.grid.items['rot0'] = { item: it, x: 0, y: 0 };
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');
  Shop.upgradeConcealed('hideout');
  Shop.upgradeConcealed('hideout');   /* LV3 = 3×4 = 12 格 */

  Shop.stashToConcealed('rot0', 'hideout');
  const p = Shop.concealedPosture('hideout');
  eq(p.itemCount, 1, '旋转的货进了暗格');
  /* 2×1 旋转后是 1×2 = 2 格，不是 1 格。 */
  eq(p.used, 2, '旋转过的货按旋转后的占格算（2×1 旋转 = 1×2 = 2 格）');
  eq(p.free, 12 - 2, '剩余格数跟着占格走');
  ok(p.used + p.free === p.capacity, '容量不变式');
}

/* ══════════════════════════════════════════════════════════════
 * 四之三、塞满提示必须报出这件货占多大
 *
 * 玩家撞上「装不下」时，最想知道的是「它多大、我要腾多少」。
 * 提示里的占格必须按**旋转后**的算 —— 与 core 的 _itemDims 同口径。
 * ══════════════════════════════════════════════════════════════ */
{
  const s = rich(live => {
    const it = mkItem('rot1', 2, 1, '旋转货');
    it.rotated = true;
    live.grid.items['rot1'] = { item: it, x: 0, y: 0 };
    live.grid.items['filler'] = { item: mkItem('filler', 1, 1), x: 0, y: 0 };
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');   /* LV1 = 2×2 = 4 格 */

  /* 先塞 3 件 1×1 占掉 3 格，剩 1 格 —— 旋转货要 2 格，放不下。 */
  const s2 = rewrite(s, live => {
    for (let i = 0; i < 3; i++) {
      live.grid.items['f' + i] = { item: mkItem('f' + i, 1, 1), x: 0, y: 0 };
    }
  });
  const Shop2 = s2.window.WastelandShop;
  for (let i = 0; i < 3; i++) Shop2.stashToConcealed('f' + i, 'hideout');
  const pre = Shop2.concealedPosture('hideout');
  eq(pre.used, 3, '3 件 1×1 占 3 格');
  eq(pre.free, 1, '还剩 1 格');

  Shop2.stashToConcealed('rot1', 'hideout');
  const ev = s2.state().todayEvents.slice(-1)[0];
  ok(ev, '必须有事件');
  const desc = ev.desc || ev.detail || '';
  ok(/占\s*1×2\s*格/.test(desc), '提示必须报出这件货占 1×2 格（旋转后的口径）');
}

/* ══════════════════════════════════════════════════════════════
 * 五、界面不许自己算容量
 * ══════════════════════════════════════════════════════════════ */
{
  const fs = require('node:fs');
  const path = require('node:path');
  const uiSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'wasteland-ui.js'), 'utf8');

  /* 面板函数体 */
  const start = uiSrc.indexOf('function renderConcealedStorage');
  ok(start >= 0, '界面必须有藏匿点面板');
  const body = uiSrc.slice(start, uiSrc.indexOf('\n  }', start) + 4);

  /* 面板里出现的每个容量数都必须来自 pt.* */
  ok(/pt\.capacity/.test(body), '容量必须读 pt.capacity');
  ok(/pt\.used/.test(body), '占用必须读 pt.used');
  ok(/pt\.free/.test(body), '剩余必须读 pt.free');

  /* 不许界面自己数格子（那是一份第二口径）。 */
  ok(!/\.cells\b/.test(body), '界面不许自己去数格子表');
  ok(!/\.items\s*\)/.test(body), '界面不许自己去数件数');
}

/* ══════════════════════════════════════════════════════════════
 * 六、件数与格数必须分清
 * ══════════════════════════════════════════════════════════════ */
{
  const s = rich(live => {
    live.grid.items['big0'] = { item: mkItem('big0', 2, 2), x: 0, y: 0 };
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');
  Shop.stashToConcealed('big0', 'hideout');
  const p = Shop.concealedPosture('hideout');

  eq(p.itemCount, 1, '件数是 1');
  eq(p.used, 4, '格数是 4');
  ok(p.itemCount !== p.used, '件数与格数必须是两个不同的数（否则就是混用了）');
  ok(p.usedCells === p.used, 'usedCells 必须与 used 同值（同一个口径的两个名字）');
}

/* ══════════════════════════════════════════════════════════════
 * 七、面板下发口径：面板上的数必须跟姿态口径一致
 * ══════════════════════════════════════════════════════════════ */
{
  const s = rich(live => {
    live.grid.items['big0'] = { item: mkItem('big0', 2, 2), x: 0, y: 0 };
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');
  Shop.stashToConcealed('big0', 'hideout');

  const p = Shop.concealedPosture('hideout');
  /* 面板数据由 shop 层下发到界面（走 render 回调）。 */
  s.nodes.get('wl-switch-base').onclick();
  const panel = s.callbacks.concealed && s.callbacks.concealed.data;
  ok(panel, 'shop 必须下发面板数据');
  if (panel) {
    const pt = panel.points.filter(function (x) { return x.key === 'hideout'; })[0];
    ok(pt, '面板数据里要有暗格');
    eq(pt.capacity, p.capacity, '面板容量不许另算');
    eq(pt.used, p.used, '面板占用不许另算');
    eq(pt.free, p.free, '面板剩余不许另算');
    eq(pt.itemCount, p.itemCount, '面板件数不许另算');
    ok(pt.used + pt.free === pt.capacity, '面板数据也必须满足容量不变式');
  }
}

/* ══════════════════════════════════════════════════════════════
 * 八、升级后占格口径不能漂移
 *
 * 升级要重排格子表。重排之后占格数必须还是「实际占了几格」。
 * ══════════════════════════════════════════════════════════════ */
{
  const s = rich(live => {
    live.grid.items['big0'] = { item: mkItem('big0', 2, 2), x: 0, y: 0 };
    live.grid.items['sm0'] = { item: mkItem('sm0', 1, 1), x: 0, y: 0 };
  });
  const Shop = s.window.WastelandShop;
  Shop.installConcealed('hideout');
  Shop.stashToConcealed('big0', 'hideout');
  Shop.stashToConcealed('sm0', 'hideout');

  let p = Shop.concealedPosture('hideout');
  eq(p.used, 4, 'LV1 下 2×2 的货占 4 格');

  Shop.upgradeConcealed('hideout');
  p = Shop.concealedPosture('hideout');
  eq(p.capacity, 8, '升到 LV2 = 8 格');
  eq(p.used, 4, '升级后占格数不变（重排不改变占用）');
  eq(p.free, 4, '升级后空位 = 8 - 4 = 4');
  eq(p.itemCount, 1, '升级后件数不变');
  ok(p.used + p.free === p.capacity, '容量不变式');
}

console.log('concealed-capacity-unit-contract: ' + checks + ' checks passed');
