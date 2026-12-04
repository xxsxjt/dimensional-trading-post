/* 探针 D80：机器升级降失败率，界面上看不见。
 *
 * 缺陷假设：
 *   机器升级（LV1→LV3）每级减免 4% 失败率（core 的 recipeFailChance）。
 *   但机器区的配方卡写的是 `recipe.failChance`（**配方基准**），
 *   与这台机器的实际等级无关。
 *
 *   于是：
 *     · 一台升到 LV3 的机器，实际失败率比面板上写的低 8 个百分点；
 *     · 玩家按面板上的数字做决策 —— 升级这笔钱花得值不值，
 *       面板给不出任何依据；
 *     · 而且面板上**每个**机器都写着同一个数，
 *       一台 5 级的机器和一台没升过的机器看起来一模一样。
 *
 * 本探针要量出来的东西：
 *   1. 各配方在 LV1 / LV2 / LV3 下的**实际**失败率（core 口径）；
 *   2. 界面上**写出来**的失败率；
 *   3. 两者差多少 —— 差多少，玩家就少知道多少。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');

function sandbox() {
  const sb = vm.createContext({
    window: {},
    document: {getElementById: () => null, createElement: () => ({}), head: {appendChild() {}}},
    localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    console, Math, Date, JSON, Object, Array, String, Number, Boolean, parseInt, parseFloat, isNaN
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'src', 'wasteland-core.js'), 'utf8'), sb);
  return sb;
}

const sb = sandbox();
const Core = sb.window.WastelandCore;

/* ── 一、实际失败率 vs 面板写的 ───────────────────────────── */
console.log('══ 实际失败率（core 口径）vs 面板写的（recipe.failChance）══');
const recipes = Core.RECIPE_DEFS || {};
const keys = Object.keys(recipes);
let maxGap = 0;
let gapCount = 0;
keys.forEach(k => {
  const r = recipes[k];
  const lv1 = Core.recipeFailChance(r, 1);
  const lv2 = Core.recipeFailChance(r, 2);
  const lv3 = Core.recipeFailChance(r, 3);
  const shown = r.failChance || 0;
  const gap = shown - lv3;
  if (gap > 1e-9) { gapCount++; if (gap > maxGap) maxGap = gap; }
  if (r.failChance) {
    console.log('  ' + k.padEnd(20) +
      ' 面板写 ' + (shown * 100).toFixed(0) + '%' +
      '  实际 LV1 ' + (lv1 * 100).toFixed(0) + '%' +
      ' LV2 ' + (lv2 * 100).toFixed(0) + '%' +
      ' LV3 ' + (lv3 * 100).toFixed(0) + '%' +
      (gap > 1e-9 ? '   ★ 面板多算了 ' + (gap * 100).toFixed(0) + ' 个百分点' : ''));
  }
});
console.log('');
console.log('  有失败率的配方: ' + keys.filter(k => recipes[k].failChance).length + ' / ' + keys.length);
console.log('  面板数字与 LV3 实际不符的配方数: ' + gapCount);
console.log('  最大偏差: ' + (maxGap * 100).toFixed(0) + ' 个百分点');

/* ── 二、浮点数尾巴 ───────────────────────────────────────── */
console.log('');
console.log('══ 浮点数尾巴（LV2/LV3 的实际失败率）══');
let floatTails = 0;
keys.forEach(k => {
  const r = recipes[k];
  if (!r.failChance) return;
  [2, 3].forEach(lv => {
    const v = Core.recipeFailChance(r, lv);
    const s = String(v);
    if (s.length > 6 && s.indexOf('.') >= 0) {
      /* 0.12000000000000001 这种：不是干净的十进制 */
      const clean = Math.round(v * 100) / 100;
      if (Math.abs(v - clean) > 1e-12) {
        floatTails++;
        console.log('  ' + k + ' LV' + lv + ' = ' + s);
      }
    }
  });
});
console.log('  带浮点尾巴的: ' + floatTails);

/* ── 三、升级成本 vs 收益 ─────────────────────────────────── */
console.log('');
console.log('══ 升级花了多少，换回多少失败率 ══');
const defs = Core.MACHINE_DEFS || {};
Object.keys(defs).forEach(mk => {
  const def = defs[mk];
  const costs = def.upgradeCost || [];
  if (!costs.length) return;
  /* 这台机器上能跑的配方里，失败率最高的那一道 */
  const own = keys.filter(k => (recipes[k].machineKey || recipes[k].machine) === mk);
  if (!own.length) return;
  const worst = own.reduce((a, b) =>
    (recipes[b].failChance || 0) > (recipes[a].failChance || 0) ? b : a, own[0]);
  const base = recipes[worst].failChance || 0;
  const lv3 = Core.recipeFailChance(recipes[worst], 3);
  console.log('  ' + (def.label || mk).padEnd(12) +
    ' 升级成本 ' + costs.map(c => '¤' + c).join(' + ') +
    '  最不稳配方「' + (recipes[worst].label || worst) + '」失败率 ' +
    (base * 100).toFixed(0) + '% → ' + (lv3 * 100).toFixed(0) + '%' +
    '（省 ' + ((base - lv3) * 100).toFixed(0) + ' 个百分点）');
});

/* ── 四、界面源码确实写的是基准值 ─────────────────────────── */
console.log('');
console.log('══ 界面源码 ══');
const ui = fs.readFileSync(path.join(root, 'src', 'wasteland-ui.js'), 'utf8');
const lines = ui.split(/\r?\n/);
lines.forEach((l, i) => {
  if (l.indexOf('failChance') >= 0) {
    console.log('  wasteland-ui.js:' + (i + 1) + '  ' + l.trim());
  }
});
const usesRecipeFailChance = /recipeFailChance/.test(ui);
console.log('  界面是否调用 core 的 recipeFailChance: ' + (usesRecipeFailChance ? '是' : '否 ★'));
