/* 变异测试：缺陷 D93 —— 藏匿点容量口径（「格」与「件」混用）
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」。
 * 所以这里对 D93 相关的**每一处关键写法**都做一次变异，
 * 看契约会不会红。红了 = 契约确实在守门。
 *
 * 变异覆盖：
 *   · used 退回件数（就是 D93 缺陷本体）
 *   · used 写死成 0 / 写死成件数
 *   · usedCells 数错（数成空位 / 数成件数）
 *   · free 写死 / 不做减法
 *   · 容量不变式被打破（used + free ≠ capacity）
 *   · 塞满提示报件数而不是格数
 *   · 提示里的格数写死
 *   · 界面自己算占用（SSOT 违规）
 *   · 面板下发的 used 与姿态不一致
 *   · 口径函数抽了随机数（PRNG 契约）
 *
 * 用法：node tests/concealed-capacity-unit-contract-mutation.cjs
 */
'use strict'
require('./lib/mutation-guard.cjs');;
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'concealed-capacity-unit-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');

const MUTATIONS = [
  {
    /* ★ D93 缺陷本体：used 退回件数。 */
    name: 'M1 used 退回件数（D93 本体）',
    file: SHOP,
    from: `      used: usedCells,`,
    to: `      used: (grid && grid.items) ? Object.keys(grid.items).length : 0,`
  },
  {
    /* used 写死成 0 —— 占用永远是 0，面板永远说「全空」。 */
    name: 'M2 used 写死成 0',
    file: SHOP,
    from: `      used: usedCells,`,
    to: `      used: 0,`
  },
  {
    /* used 写死成件数 —— 同 M1，但更隐蔽（写法不一样）。 */
    name: 'M3 used 写死成件数',
    file: SHOP,
    from: `      used: usedCells,`,
    to: `      used: (grid && grid.items) ? Object.keys(grid.items).length : 0,`
  },
  {
    /* usedCells 数成件数 —— 根函数被改坏。 */
    name: 'M4 usedCells 数成件数',
    file: SHOP,
    from: `    var n = 0;
    for (var i = 0; i < grid.cells.length; i++) {
      if (grid.cells[i] !== null && grid.cells[i] !== undefined) n++;
    }
    return n;`,
    to: `    return (grid.items) ? Object.keys(grid.items).length : 0;`
  },
  {
    /* usedCells 数成空位 —— 占用与剩余反了。 */
    name: 'M5 usedCells 数成空位',
    file: SHOP,
    from: `      if (grid.cells[i] !== null && grid.cells[i] !== undefined) n++;`,
    to: `      if (grid.cells[i] === null || grid.cells[i] === undefined) n++;`
  },
  {
    /* free 写死成 capacity —— 永远说「全空」。 */
    name: 'M6 free 写死成 capacity',
    file: SHOP,
    from: `      free: Math.max(0, capacity - usedCells),`,
    to: `      free: capacity,`
  },
  {
    /* free 写死成 0 —— 永远说「满了」。 */
    name: 'M7 free 写死成 0',
    file: SHOP,
    from: `      free: Math.max(0, capacity - usedCells),`,
    to: `      free: 0,`
  },
  {
    /* 塞满提示报件数而不是格数 —— D93 缺陷的第二处表现。 */
    name: 'M8 塞满提示报件数',
    file: SHOP,
    from: `        '已经用掉 ' + _concealedUsedCells(key) + ' 格，装不下这件（' +`,
    to: `        '已经用掉 ' + _concealedUsed(key) + ' 格，装不下这件（' +`
  },
  {
    /* 塞满提示的格数写死 —— 报的是常数，不是真实占用。 */
    name: 'M9 塞满提示格数写死',
    file: SHOP,
    from: `        '已经用掉 ' + _concealedUsedCells(key) + ' 格，装不下这件（' +`,
    to: `        '已经用掉 1 格，装不下这件（' +`
  },
  {
    /* 提示里不写「格」这个单位 —— 玩家无从判断那是个什么数。 */
    name: 'M10 塞满提示不写单位',
    file: SHOP,
    from: `        '已经用掉 ' + _concealedUsedCells(key) + ' 格，装不下这件（' +`,
    to: `        '已经用掉 ' + _concealedUsedCells(key) + '，装不下这件（' +`
  },
  {
    /* 界面自己算占用 —— SSOT 违规。 */
    name: 'M11 界面自己算占用',
    file: UI,
    from: `          ? ('容 ' + pt.capacity + ' 格 · 已用 ' + pt.used + ' 格 · 空 ' + pt.free + ' 格'`,
    to: `          ? ('容 ' + pt.capacity + ' 格 · 已用 ' + (pt.itemCount || 0) + ' 格 · 空 ' + pt.free + ' 格'`
  },
  {
    /* 界面自己算剩余 —— SSOT 违规。 */
    name: 'M12 界面自己算剩余',
    file: UI,
    from: `· 空 ' + pt.free + ' 格'`,
    to: `· 空 ' + (pt.capacity - (pt.itemCount || 0)) + ' 格'`
  },
  {
    /* 面板下发的 used 跟姿态不一致 —— 两份口径。 */
    name: 'M13 面板 used 另算',
    file: SHOP,
    from: `        used: posture.used,`,
    to: `        used: posture.itemCount,`
  },
  {
    /* 面板下发的 free 跟姿态不一致 —— 两份口径。 */
    name: 'M14 面板 free 另算',
    file: SHOP,
    from: `        free: posture.free,`,
    to: `        free: posture.capacity - posture.itemCount,`
  },
  {
    /* usedCells 字段跟 used 不同值 —— 两个名字一个口径被破坏。 */
    name: 'M15 usedCells 与 used 不同值',
    file: SHOP,
    from: `      usedCells: usedCells,`,
    to: `      usedCells: 0,`
  },
  {
    /* 口径函数抽了随机数 —— PRNG 契约破坏。 */
    name: 'M16 口径函数抽随机数',
    file: SHOP,
    from: `  function _concealedUsedCells(key) {`,
    to: `  function _concealedUsedCells(key) {
    if (Math.random() < 0.5) return 0;`
  },
  {
    /* 面板下发的 capacity 另算 —— 容量也有第二口径。 */
    name: 'M17 面板 capacity 另算',
    file: SHOP,
    from: `        capacity: posture.capacity,`,
    to: `        capacity: posture.capacity * 2,`
  },
  {
    /* 物品占格算错（旋转不生效）—— 旋转过的货占格数说少。 */
    name: 'M18 旋转不换算占格',
    file: SHOP,
    from: `    if (item.rotated) return {w: h, h: w};
    return {w: w, h: h};`,
    to: `    return {w: w, h: h};`
  }
];

const backups = {};
for (const m of MUTATIONS) {
  if (!backups[m.file]) backups[m.file] = fs.readFileSync(m.file, 'utf8');
}

function runTests() {
  try {
    const out = execFileSync(process.execPath, [TEST], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
    return {ok: true, out: out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

const base = runTests();
if (!base.ok) {
  console.log('基线就红 —— 先修契约测试：');
  console.log(base.out);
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
