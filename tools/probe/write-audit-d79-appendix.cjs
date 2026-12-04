/* 往 AUDIT.md 的附录里补一条 D79 的条目。
 * 用法：node tools/probe/write-audit-d79-appendix.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const p = path.join(root, 'AUDIT.md');
let t = fs.readFileSync(p, 'utf8');

if (t.indexOf('- **派遣战利品件数与稀有可见（缺陷 D79）**') >= 0) {
  console.log('附录里已有 D79 条目，跳过');
  process.exit(0);
}

const ANCHOR = '- **派遣品质区间可见（缺陷 D78）**';
const at = t.indexOf(ANCHOR);
if (at < 0) {
  console.log('找不到锚点：' + ANCHOR);
  process.exit(1);
}

const ENTRY = [
  '- **派遣战利品件数与稀有可见（缺陷 D79）**：派遣面板上不再没有一样跟「这趟能带回多少货」有关 —— `count`（槽位数，1–5 件）与 `rare.chance`（**逐槽位**的稀有门槛）以前都在 core 的 `_DISPATCH_LOOT` 里，界面一个字都写不出：D77 导出的 `rareChance` 在 core 里**只出现了一次**（在导出那一行），shop 与 ui 一次都没读过 —— **导出了 ≠ 用上了**。现在 core 导出 `dispatchLootOdds`（**与 `_generateDispatchLoot` 同源**、纯算术不抽随机数）给出件数范围 / 稀有命中率 / 「至少撞上一个」的概率（按件数给出下限-上限）/ 期望稀有槽数，并导出 `dispatchRarePoolCategories` 给出**稀有池的品类** → shop 下发 `lootOdds` 与 per-npc 的 `rareBiasByNpc` 并把 `lootCount`/`rareChance` 存进 `trip` → 界面写出**件数**（「2-5 件」）与**稀有命中率**（「稀有货 36-67%」，没有稀有门槛的档位不写），并说清第三条机制 —— core 的生成顺序是「稀有门槛 → `_biasPool`」，所以**稀有命中时池子里只有稀有品**，一个只存在于普通池的品类（深入禁区的「搜索:电子」/「搜索:食物」/「搜索:机械」）撞到稀有槽时**完全失效**，界面写「撞上稀有货时他的「电子科技」专长失效（稀有池里没有这些）」，在途那一行也写出「预计带回 1-4 件 · 稀有货 30-76%」',
  ''
].join('\r\n');

t = t.slice(0, at) + ENTRY + t.slice(at);
fs.writeFileSync(p, t, 'utf8');
console.log('附录已补 D79 条目');
