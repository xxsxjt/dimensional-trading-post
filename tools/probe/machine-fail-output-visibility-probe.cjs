/* 探针 D81：机器失败的产物，界面上一个字都没写。
 *
 * 缺陷假设：
 *   core 的 RECIPE_DEFS 里，每道有失败率的配方都声明了 `failOutput`：
 *     melt_iron    → 炉渣×1
 *     melt_steel   → 炉渣×2
 *     build_drill  → 烧毁电路×1
 *     alchemy_heal → 废丹×2
 *     grow_lingcao → 培养土2kg×1
 *   失败时产出的是 `failOutput`（不是 `output`）——
 *   这是**实实在在影响玩家损益**的一件事：
 *     熔炼铁锭：成功得 铁锭1kg×2（basePrice 20 → ¤40）
 *               失败得 炉渣×1（basePrice 6 → ¤6）
 *   也就是说「失败」不是「什么都没有」，是**拿到一堆废料**。
 *
 *   而机器区的配方卡只写：
 *     原料 → 产物×N · N 天 · 失败率 8%
 *   ——「失败时出什么」一个字都没有。
 *
 *   玩家能算出失败率，但算不出失败后手里是什么货、
 *   那堆货值多少、失败到底亏多少。
 *   更要紧的是：**有些配方失败时出的东西并不比成功差多少**
 *   （比如失败得废丹×2 vs 成功得洗髓丹×1），
 *   有些则亏得离谱 —— 这个差别玩家完全看不到。
 *
 * 本探针要量出来的东西：
 *   1. 每道配方的成功产物与失败产物（名字、数量、单价、总额）；
 *   2. 失败与成功的价值差（玩家少赚/亏了多少）；
 *   3. 界面上**有没有一个字**提到失败产物；
 *   4. 失败产物占仓库格子吗（1×1 还是更大）。
 */
'use strict';
require('../../tests/lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

const ctx = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
  Number, Boolean, parseInt, parseFloat, isNaN});
ctx.window = ctx;
vm.runInContext(coreSrc, ctx, {filename: 'wasteland-core.js'});
const Core = ctx.window.WastelandCore;
const cat = Core.ITEM_CATALOG || {};

function specValue(spec) {
  if (!spec) return null;
  const item = cat[spec.skuId] || {};
  const base = item.basePrice || 0;
  return {
    skuId: spec.skuId,
    name: item.name || spec.skuId,
    qty: spec.qty || 1,
    base: base,
    total: base * (spec.qty || 1),
    w: item.w || 1,
    h: item.h || 1,
    tag: (item.tags || []).join(',')
  };
}

console.log('══ 一、每道配方的成功 / 失败产物 ══');
console.log('');
const RECIPES = Core.RECIPE_DEFS || {};
const rows = [];
Object.keys(RECIPES).forEach(function (rid) {
  const r = RECIPES[rid];
  const ok = specValue(r.output);
  const bad = specValue(r.failOutput);
  if (!r.failChance) return;
  rows.push({rid: rid, label: r.label, failChance: r.failChance, ok: ok, bad: bad});
});

console.log('配方'.padEnd(16) + '失败率  成功产物'.padEnd(24) + '失败产物'.padEnd(22) + '成功值  失败值  差');
rows.forEach(function (r) {
  const okTxt = r.ok ? (r.ok.name + '×' + r.ok.qty + '（¤' + r.ok.total + '）') : '（无）';
  const badTxt = r.bad ? (r.bad.name + '×' + r.bad.qty + '（¤' + r.bad.total + '）') : '（无 → 白干）';
  const okV = r.ok ? r.ok.total : 0;
  const badV = r.bad ? r.bad.total : 0;
  console.log(
    r.rid.padEnd(16) +
    (Math.round(r.failChance * 100) + '%').padEnd(8) +
    okTxt.padEnd(24) +
    badTxt.padEnd(22) +
    String(okV).padEnd(8) +
    String(badV).padEnd(8) +
    (okV - badV)
  );
});

console.log('');
console.log('══ 二、失败产物是否占仓库格子（比成品还大的就废了） ══');
rows.forEach(function (r) {
  if (!r.bad) return;
  const okCells = r.ok ? r.ok.w * r.ok.h * r.ok.qty : 0;
  const badCells = r.bad.w * r.bad.h * r.bad.qty;
  if (badCells > okCells) {
    console.log('  ⚠ ' + r.rid + '：失败产物占 ' + badCells + ' 格，成品只占 ' + okCells + ' 格');
  }
});
console.log('  （没输出 = 失败产物不比成品占地方）');

console.log('');
console.log('══ 三、失败产物的价值占比（玩家亏多少） ══');
rows.forEach(function (r) {
  if (!r.ok || !r.bad) return;
  const ratio = r.ok.total > 0 ? r.bad.total / r.ok.total : 0;
  const tag = ratio >= 0.5 ? '（失败几乎不亏）' : ratio >= 0.25 ? '（失败亏一半以上）' : '（失败几乎全亏）';
  console.log('  ' + r.rid.padEnd(16) + '失败值是成功的 ' + Math.round(ratio * 100) + '%' + tag);
});

console.log('');
console.log('══ 四、界面上有没有提到失败产物 ══');
const failNames = {};
rows.forEach(function (r) { if (r.bad) failNames[r.bad.name] = (failNames[r.bad.name] || 0) + 1; });
Object.keys(failNames).forEach(function (nm) {
  const inUi = uiSrc.indexOf(nm) >= 0;
  const inShop = shopSrc.indexOf(nm) >= 0;
  console.log('  ' + nm.padEnd(14) + '被 ' + failNames[nm] + ' 道配方用作失败产物' +
    '   ui=' + (inUi ? 'Y' : 'N ★') + '  shop=' + (inShop ? 'Y' : 'N'));
});

console.log('');
console.log('══ 五、界面源码里有没有读 failOutput ══');
console.log('  ui 提到 failOutput：' + (uiSrc.indexOf('failOutput') >= 0 ? 'Y' : 'N ★'));
console.log('  ui 提到副产物：' + (uiSrc.indexOf('副产物') >= 0 ? 'Y' : 'N ★'));
console.log('  shop 提到副产物：' + (shopSrc.indexOf('副产物') >= 0 ? 'Y' : 'N ★'));

console.log('');
console.log('══ 六、开工事件与结算事件各自说了什么 ══');
const startIdx = shopSrc.indexOf("开工：");
console.log('  开工事件：' + (startIdx > 0
  ? shopSrc.slice(startIdx, startIdx + 180).split('\n').slice(0, 4).join(' | ')
  : '(没找到)'));
const badIdx = shopSrc.indexOf("这一炉废了");
console.log('  结算事件：' + (badIdx > 0
  ? shopSrc.slice(badIdx, badIdx + 180).split('\n').slice(0, 4).join(' | ')
  : '(没找到)'));

console.log('');
console.log('══ 七、收口 ══');
console.log('有失败率的配方：' + rows.length);
console.log('失败产物有名字的：' + rows.filter(r => r.bad).length);
console.log('界面提到失败产物的：' +
  rows.filter(r => r.bad && uiSrc.indexOf(r.bad.name) >= 0).length);
