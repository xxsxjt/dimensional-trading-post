/* 探针 D83：行情冲击自己会走，但界面上没有一个字说「还有几天」。
 *
 * 缺陷假设：
 *   core 的 advanceDay 里每天有 15% 的概率给某个品类挂一条行情冲击：
 *     缺货   → delta +0.5，持续 3~5 天，系数变 ×1.5
 *     涌入   → delta -0.4，持续 2~3 天，系数变 ×0.6
 *     彻底断供 → 系数钉在 ×3.0，持续 5~7 天
 *
 *   这些冲击会**精确回到基线**（基线机制 D16 修过），
 *   所以玩家看到的是「今天这个品类 ×1.5，明天可能就 ×1.0 了」。
 *
 *   而行情板上写的是：
 *     品类名 · 基准比 · ×1.50 · +50%
 *   —— 只写**当前**系数，**不写还剩几天**。
 *
 *   于是玩家完全无法判断：
 *     ① 现在进场囤货，是赶在冲击尾巴上（明天就回落），还是刚开头；
 *     ② 要不要等 —— 如果是 +0.5 且还剩 5 天，等它跌回来再买更便宜；
 *     ③ 「断供」那两个字 —— 持续 5~7 天，断了之后**恢复供应**，
 *        玩家不知道这个断供还有几天会结束。
 *
 *   冲击的时长是**可知的**（pendingShocks 里有 duration，
 *   stockout 里有剩余天数），但界面一个字都没写。
 *
 * 本探针要量出来的东西：
 *   1. 每天有多少概率出行情事件，出什么、持续多久；
 *   2. pendingShocks / stockout 里到底存了什么，能不能算出「还剩几天」；
 *   3. 界面上有没有一个字提到「还剩几天 / 持续」。
 */
'use strict';
require('../../tests/lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');

const ctx = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
  Number, Boolean, parseInt, parseFloat, isNaN});
ctx.window = ctx;
vm.runInContext(coreSrc, ctx, {filename: 'wasteland-core.js'});
const Core = ctx.window.WastelandCore;

console.log('══ 一、行情事件的概率与形态（源码口径） ══');
const m15 = coreSrc.match(/Math\.random\(\)\s*<\s*0\.15/);
console.log('  每天 15% 出行情事件：' + (m15 ? 'Y' : 'N ★'));
const m10 = coreSrc.match(/Math\.random\(\)\s*<\s*0\.10/);
console.log('  每天 10% 出随机事件（与行情无关）：' + (m10 ? 'Y' : 'N'));
console.log('  缺货   delta +0.5 持续 3~5 天：' + (/0\.5,\s*_randInt\(3,5\)/.test(coreSrc) || /_newShock\(cat,\s*0\.5/.test(coreSrc) ? 'Y' : '?'));
console.log('  涌入   delta -0.4 持续 2~3 天：' + (/_newShock\(cat,\s*-0\.4/.test(coreSrc) ? 'Y' : '?'));
console.log('  断供   系数 ×3.0 持续 5~7 天：' + (/dur2=_randInt\(5,7\)/.test(coreSrc) ? 'Y' : '?'));

console.log('');
console.log('══ 二、跑 30 天，看 pendingShocks 里到底有什么 ══');
const m = Core.createMarketState();
const st = {day: 1, market: m, dispatches: [], returnedLoot: [], grid: Core.createGrid(4, 3)};
let marketEvents = 0;
for (let i = 0; i < 30; i++) {
  const r = Core.advanceDay(st);
  (r.events || []).forEach(function (e) {
    if (e && e.type === 'market') { marketEvents++; }
  });
  if (i < 8 || (m.pendingShocks.length && i % 7 === 0)) {
    console.log('  day ' + String(st.day).padEnd(3) +
      ' pendingShocks=' + JSON.stringify(m.pendingShocks) +
      ' stockout=' + JSON.stringify(Object.keys(m.stockout).filter(k => m.stockout[k] > 0).map(k => k + ':' + m.stockout[k])));
  }
}
console.log('  30 天里出行情事件 ' + marketEvents + ' 次（期望 ~4.5 次）');

console.log('');
console.log('══ 三、冲击的「剩余天数」能不能算出来 ══');
const m2 = Core.createMarketState();
const st2 = {day: 1, market: m2, dispatches: [], returnedLoot: [], grid: Core.createGrid(4, 3)};
// 造一条已知的冲击
m2.pendingShocks.push({category: 'food', delta: -0.4, duration: 3, base: 1});
m2.coefficients.food = 0.6;
m2.stockout.water = 5;
console.log('  pendingShocks 条目：' + JSON.stringify(m2.pendingShocks[0]));
console.log('  → duration=3 就是「这条冲击还剩 3 天」吗？');
console.log('    源码里 duration 是**递减**的（shock.duration--），');
console.log('    所以条目里的 duration 就是**剩余天数**，可以直接念。');
console.log('  stockout.water=5 → 断供还剩 5 天，可直接念。');
console.log('  但市场板拿到的 state.market 里这两个字段都在 ——');
console.log('  界面只要读它们就能说出来。');

console.log('');
console.log('══ 四、界面上有没有写「还剩几天 / 持续」 ══');
console.log('  ui 提到「持续」：' + (uiSrc.indexOf('持续') >= 0 ? 'Y' : 'N ★'));
console.log('  ui 提到「还剩」：' + (uiSrc.indexOf('还剩') >= 0 ? 'Y' : 'N ★'));
console.log('  ui 提到 pendingShocks：' + (uiSrc.indexOf('pendingShocks') >= 0 ? 'Y' : 'N ★'));
console.log('  ui 提到 stockout：' + (uiSrc.indexOf('stockout') >= 0 ? 'Y（只判断供/非断供）' : 'N ★'));
console.log('  ui 提到 duration：' + (uiSrc.indexOf('duration') >= 0 ? 'Y（那是情报板）' : 'N ★'));
console.log('  shop 下发 pendingShocks：' + (shopSrc.indexOf('pendingShocks') >= 0 ? 'Y' : 'N ★'));

console.log('');
console.log('══ 五、行情板当前写的是什么（逐字） ══');
const cardIdx = uiSrc.indexOf('wl-market-card');
console.log(uiSrc.slice(cardIdx - 1200, cardIdx + 400).split('\n').slice(-26).join('\n'));

console.log('');
console.log('══ 六、收口 ══');
console.log('  行情事件概率：15%/天');
console.log('  冲击时长：缺货 3~5 天 / 涌入 2~3 天 / 断供 5~7 天');
console.log('  界面写当前系数：是');
console.log('  界面写剩余天数：否 ★  ← 缺陷');
console.log('  玩家能否判断「现在该不该囤 / 该不该等」：不能');
