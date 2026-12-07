/* 变异测试：暗格 / 隐藏仓库（v0.1 缺口 V5）
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」。
 * 所以这里对实现的**每一处关键写法**都做一次变异，看契约会不会红。
 * 红了 = 契约确实在守门。
 *
 * 变异覆盖：
 *   · 姿态出口被删 / 不再用
 *   · 容量写死（不取等级表）
 *   · 隐蔽等级写死
 *   · 解锁门槛写死 / 只查一条
 *   · 运输天数写死
 *   · 升级后不重建格子表（容量对不上）
 *   · 搬货时把货从仓库删掉但没放进暗格（凭空销毁）
 *   · 暗格满了还硬塞
 *   · 在途货提前到货 / 到期不落地
 *   · 在途货到期后被丢掉（货消失）
 *   · 藏匿点里的货不算资产
 *   · 迁移不补 concealed（旧档崩）
 *   · 界面自己算容量（SSOT 违规）
 *   · 界面不再下发藏匿点数据
 *   · 口径函数抽了随机数（PRNG 契约）
 */
'use strict'
require('./lib/mutation-guard.cjs');;
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'concealed-storage-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');
const HTML = path.join(root, 'wasteland.html');

const MUTATIONS = [
  {
    /* 姿态出口被删 —— 界面与测试都拿不到数字。 */
    name: 'M1 姿态出口被删',
    file: SHOP,
    from: `    concealedPosture: function (key) { return _concealedPosture(key); },`,
    to: `    concealedPosture: function (key) { return null; },`
  },
  {
    /* 容量写死 —— 不取等级表。 */
    name: 'M2 容量写死',
    file: SHOP,
    from: `    var spec = _concealedLevelSpec(key, slot.level);
    return spec ? spec.cells : 0;`,
    to: `    return 4;`
  },
  {
    /* 隐蔽等级写死 —— 三档变成同一档（死维度）。 */
    name: 'M3 隐蔽等级写死',
    file: SHOP,
    from: `    var spec = _concealedLevelSpec('hideout', slot.level);
    return spec ? spec.conceal : 0;`,
    to: `    return 1;`
  },
  {
    /* 解锁门槛写死 —— 不再查真实声誉/成交。 */
    name: 'M4 解锁门槛写死',
    file: SHOP,
    from: `      unlocked: rep >= need.minRep && trades >= need.minTrades`,
    to: `      unlocked: true`
  },
  {
    /* 只查声誉一条 —— 成交笔数那条形同虚设。 */
    name: 'M5 解锁只查声誉',
    file: SHOP,
    from: `      unlocked: rep >= need.minRep && trades >= need.minTrades`,
    to: `      unlocked: rep >= need.minRep`
  },
  {
    /* 运输天数写死。 */
    name: 'M6 运输天数写死',
    file: SHOP,
    from: `    var spec = _concealedLevelSpec('offsite', slot.level);
    return spec ? spec.transitDays : 0;`,
    to: `    return 1;`
  },
  {
    /* 升级/读档后**不重建**格子表 —— 尺寸对不上，容量与实际格位脱节。
     *
     * （原来这条变异打在 upgradeConcealed 里那行显式重建调用上，
     *   但那是个**等价变异**：_concealedGrid 本身就会在尺寸对不上时重建，
     *   所以去掉显式调用什么都不会坏 ——
     *   等价变异不是「测试抓不住」，是「这条变异没有意义」。
     *   所以改打在真正决定重建的那一行上。） */
    name: 'M7 格子表尺寸对不上时不重建',
    file: SHOP,
    from: `    if (!grid || !grid.items || grid.cols !== spec.cols || grid.rows !== spec.rows) {
      grid = _rebuildConcealedGrid(slot, spec);
    }`,
    to: `    if (false) {
      grid = _rebuildConcealedGrid(slot, spec);
    }`
  },
  {
    /* 搬货时把货从仓库删掉但没放进暗格 —— 凭空销毁。 */
    name: 'M8 搬货凭空销毁',
    file: SHOP,
    from: `    Core.remove(state.grid, itemId);
    state.todayEvents.push(_makeEvent('concealed', '货已藏进' + def.label,`,
    to: `    state.todayEvents.push(_makeEvent('concealed', '货已藏进' + def.label,`
  },
  {
    /* 暗格满了还硬塞 —— 容量契约失效。 */
    name: 'M9 暗格满了还硬塞',
    file: SHOP,
    from: `      state.todayEvents.push(_makeEvent('concealed_fail', def.label + '已经塞满了',`,
    to: `      Core.remove(state.grid, itemId);
      state.todayEvents.push(_makeEvent('concealed_fail', def.label + '已经塞满了',`
  },
  {
    /* 在途货提前到货 —— 运输时间形同虚设。 */
    name: 'M10 在途货提前到货',
    file: SHOP,
    from: `      if (entry.arriveDay > state.day) { remaining.push(entry); return; }`,
    to: `      if (entry.arriveDay > state.day + 99) { remaining.push(entry); return; }`
  },
  {
    /* 到期不落地 —— 货永远在路上。 */
    name: 'M11 到期不落地',
    file: SHOP,
    from: `    _settleConcealedTransit();`,
    to: `    /* 变异：不结算运输 */`
  },
  {
    /* 到期后货被丢掉 —— 货消失。 */
    name: 'M12 到期后货被丢掉',
    file: SHOP,
    from: `      if (!placed) {
        /* 放不下 → 留在路上，并说明为什么。
         * 静默丢掉 = 玩家白运一趟货，那是最不能接受的一种 bug。 */
        remaining.push(entry);`,
    to: `      if (!placed) {
        return;`
  },
  {
    /* 藏匿点里的货不算资产 —— 玩家藏起来就被判收场。 */
    name: 'M13 藏匿点里的货不算资产',
    file: SHOP,
    from: `  function _concealedLiquidValue() {
    var total = 0;
    CONCEALED_ORDER.forEach(function (key) {
      var grid = _concealedGrid(key);
      if (!grid || !grid.items) return;
      Object.keys(grid.items).forEach(function (id) {
        var entry = grid.items[id];
        if (entry && entry.item) total += _realizableValue(entry.item);
      });
    });
    return total;
  }`,
    to: `  function _concealedLiquidValue() {
    return 0;
  }`
  },
  {
    /* 迁移不补 concealed —— 旧存档读出来就是残的。 */
    name: 'M14 迁移不补 concealed',
    file: SHOP,
    from: `    _concealedRoot();
    CONCEALED_ORDER.forEach(function (key) {`,
    to: `    CONCEALED_ORDER.forEach(function (key) {`
  },
  {
    /* 界面自己算容量 —— SSOT 违规。 */
    name: 'M15 界面自己算容量',
    file: UI,
    from: `          ? ('容 ' + pt.capacity + ' 格 · 已用 ' + pt.used + ' 格 · 空 ' + pt.free + ' 格'`,
    to: `          ? ('容 12 格 · 已用 ' + pt.used + ' 格 · 空 ' + pt.free + ' 格'`,
  },
  {
    /* shop 不再下发藏匿点数据。 */
    name: 'M16 shop 不下发藏匿点数据',
    file: SHOP,
    from: `      UI.renderConcealedStorage(concealedEl, _concealedPanelData(), {`,
    to: `      UI.renderConcealedStorage(concealedEl, {gold: 0, points: []}, {`
  },
  {
    /* 姿态函数抽了随机数 —— PRNG 契约。 */
    name: 'M17 姿态函数抽了随机数',
    file: SHOP,
    from: `      conceal: key === 'hideout' ? _hideoutConcealLevel() : 0,`,
    to: `      conceal: key === 'hideout' ? _hideoutConcealLevel() * (1 + Math.random() * 0.01) : 0,`
  },
  {
    /* HTML 里没有挂载点 —— 面板永远不显示。 */
    name: 'M18 HTML 少挂载点',
    file: HTML,
    from: `    <div id="wl-concealed"></div>`,
    to: ``
  },
  {
    /* 藏匿点里的货没从主仓库移除 —— 一件货两处都有（印钞机）。 */
    name: 'M19 搬货不从仓库移除',
    file: SHOP,
    from: `    Core.remove(state.grid, itemId);
    state.todayEvents.push(_makeEvent('concealed', '货已藏进' + def.label,`,
    to: `    state.todayEvents.push(_makeEvent('concealed', '货已藏进' + def.label,`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath, [TEST], {encoding: 'utf8', cwd: root});
    return {ok: true, out: out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

const backups = {};
for (const m of MUTATIONS) {
  if (!backups[m.file]) backups[m.file] = fs.readFileSync(m.file, 'utf8');
}

const baseline = runTests();
if (!baseline.ok) {
  console.log('基线就红了 —— 先修好再谈变异测试。');
  console.log(baseline.out);
  process.exit(1);
}
console.log('基线：测试全绿');
console.log('');

const crlf = s => s.replace(/\r?\n/g, '\r\n');
const lf = s => s.replace(/\r\n/g, '\n');

let caught = 0, missed = 0;
for (const m of MUTATIONS) {
  const src = backups[m.file];
  let patched = null;
  for (const conv of [crlf, lf]) {
    const from = conv(m.from), to = conv(m.to);
    if (src.includes(from)) { patched = src.replace(from, to); break; }
  }
  if (patched === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了？）');
    missed++;
    continue;
  }
  fs.writeFileSync(m.file, patched);
  const r = runTests();
  fs.writeFileSync(m.file, src);
  if (!r.ok) {
    caught++;
    console.log('CAUGHT ' + m.name);
  } else {
    missed++;
    console.log('MISSED ' + m.name + '  — 测试抓不住这条！');
    console.log(r.out);
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加严。');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
