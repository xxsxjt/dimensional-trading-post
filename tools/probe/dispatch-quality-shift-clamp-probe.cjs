/* 探针 D78：派遣的品质修正被档位区间夹住 —— 面板上一个字都没说。
 *
 * 怀疑的毛病（先说清楚，不是「感觉」）：
 *
 *   1. D58 接上了「可靠 / 不可靠 / 擅长XX搜索 → 品质 ±1 级」这条线。
 *      D77 又把它写到了界面上（「可靠 → 带回的货品质 +1 级」）。
 *   2. 但 core 里品质是这么夹的：
 *
 *        quality = randInt(range[0], range[1])
 *        quality += qualityShift
 *        if (quality < range[0]) quality = range[0]      ← 夹回档位下限
 *        if (quality > range[1]) quality = range[1]      ← 夹回档位上限
 *
 *      也就是说：**偏移被夹在档位自己的品质区间里**。
 *      这不是 bug（D58 有注释说明这是设计：档位的品质区间是那条档位的性质，
 *      不该被人的标签改掉），但**夹到什么程度，界面上一个字都没有**。
 *
 *   3. 更要紧的是：**档位的品质区间本身，派遣面板上从来没写过**。
 *      玩家不知道派去近郊会带回 1–3 级的货，还是 3–5 级的货。
 *      而档位之间品质区间差得很远：
 *        suburb        [1,3]
 *        midrange      [2,4]
 *        deepzone      [2,5]
 *        sect_ruins    [3,5]
 *        sect_outskirts[1,2]   ← 宽度只有 1
 *
 *   4. 宽度只有 1 的档位最夸张 —— 品质**是确定的**，不是「区间」：
 *        sect_outskirts 基准 [1,2]
 *          「可靠」  +1 → [2,2]  = 必然 2 级
 *          「不可靠」 -1 → [1,1]  = 必然 1 级
 *        也就是说在宗门山外，「可靠」不是「+1 级」那么含糊，
 *        而是「**必然带回 2 级**」—— 一个强得多的承诺。
 *        而「不可靠」= 必然 1 级 —— 也强得多（差得也更多）。
 *
 *   5. 在**宽度 > 1** 的档位上，偏移是**部分生效**：
 *        deepzone 基准 [2,5]
 *          randInt → 2,3,4,5
 *          +1 后 → 3,4,5,6 → 夹回 [2,5] → 3,4,5,5
 *          也就是 5 级货（区间顶端）**拿不到 +1**，还是 5 级。
 *          面板写「+1 级」，但那一档区间顶端的货一点没涨。
 *
 *   6. shop 已经把 qualityRange 下发给界面了（wasteland-shop.js:7199），
 *      **ui.js 一次都没读** —— 典型的「写了没人读」。
 *
 *   7. 于是玩家拿到的信息是：
 *        · 派遣面板上**没有**任何品质区间的信息
 *        · 只有一个笼统的「品质 +1 级」
 *        · 不知道哪些档位的品质是确定的、不知道 +1 在顶端被夹掉
 *      「可靠」在宗门山外（必然 2 级）和在深入禁区（3/4/5/5 级）
 *      是**两件完全不同的事**，面板上写的是同一句话。
 *
 * 用法：node tools/probe/dispatch-quality-shift-clamp-probe.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const npcSrc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');

/* ── 1. 抽 _DISPATCH_LOOT 的品质区间 ── */
const lootBlock = coreSrc.match(/var _DISPATCH_LOOT=\{[\s\S]*?\n  \};/);
if (!lootBlock) { console.log('没找到 _DISPATCH_LOOT'); process.exit(1); }
const lootSrc = lootBlock[0];
const tiers = {};
const tierRe = /^\s{4}([a-z_]+):\{/gm;
let m, pos = [];
while ((m = tierRe.exec(lootSrc))) pos.push({key: m[1], start: m.index});
for (let i = 0; i < pos.length; i++) {
  const end = i + 1 < pos.length ? pos[i + 1].start : lootSrc.length;
  const body = lootSrc.slice(pos[i].start, end);
  const qr = body.match(/qualityRange:\[(\d+),(\d+)\]/);
  tiers[pos[i].key] = qr ? [Number(qr[1]), Number(qr[2])] : null;
}

console.log('══ 探针 D78：派遣品质修正被档位区间夹住 ══\n');

console.log('[一] 各档位的品质区间与宽度');
Object.keys(tiers).forEach(k => {
  const r = tiers[k];
  console.log('  ' + k.padEnd(16) + ' [' + r[0] + ',' + r[1] + ']  宽度 ' + (r[1] - r[0]) +
    (r[1] - r[0] === 0 ? '  ★区间是单点（品质是确定的）' : ''));
});

/* ── 2. 复刻 core 的夹取逻辑 ── */
function applyShift(range, shift) {
  let lo = range[0] + shift, hi = range[1] + shift;
  if (lo < range[0]) lo = range[0];
  if (hi > range[1]) hi = range[1];
  return [lo, hi];
}
/* 复刻 core 的逐件分布：randInt(lo,hi) 等概率，再加偏移，再夹 */
function simulate(range, shift) {
  const dist = {};
  const width = range[1] - range[0] + 1;
  for (let q = range[0]; q <= range[1]; q++) {
    let v = q + shift;
    if (v < range[0]) v = range[0];
    if (v > range[1]) v = range[1];
    dist[v] = (dist[v] || 0) + 1 / width;
  }
  return dist;
}
function fmtDist(dist) {
  return Object.keys(dist).sort().map(k =>
    k + '级 ' + (dist[k] * 100).toFixed(1) + '%').join('  ');
}

console.log('\n[二] 实际品质分布（复刻 core：randInt → +偏移 → 夹回区间）');
Object.keys(tiers).forEach(k => {
  const r = tiers[k];
  console.log('  ' + k.padEnd(16) + ' 基准 ' + fmtDist(simulate(r, 0)));
  console.log('  ' + ''.padEnd(16) + ' +1    ' + fmtDist(simulate(r, 1)) +
    '   ← 「可靠」/「擅长搜索」');
  console.log('  ' + ''.padEnd(16) + ' -1    ' + fmtDist(simulate(r, -1)) +
    '   ← 「不可靠」');
});

console.log('\n[三] 判据：偏移是否真的「±1 级」');
console.log('     · 整体平移 = 真生效');
console.log('     · 区间顶端被夹 = 部分生效（那一端的货一点没涨）');
console.log('     · 塌成单点 = 品质是确定的，承诺比「+1 级」强得多');
Object.keys(tiers).forEach(k => {
  const r = tiers[k];
  [['+1', 1], ['-1', -1]].forEach(([label, s]) => {
    const a = applyShift(r, s);
    const shifted = (a[0] === r[0] + s && a[1] === r[1] + s);
    /* 逐档比较：偏移后与基准**同品质**的概率 */
    const base = simulate(r, 0), sh = simulate(r, s);
    let same = 0;
    Object.keys(base).forEach(q => { same += (base[q] || 0) * (sh[q] || 0); });
    console.log('  ' + k.padEnd(16) + ' ' + label + '  ' +
      (shifted ? '整体平移 ✓' :
        (a[0] === a[1] ? '★塌成单点（必然 ' + a[0] + ' 级）' : '★被夹（部分生效）')) +
      '  实际 [' + a[0] + ',' + a[1] + ']' +
      '  品质**没变**的概率 ' + (same * 100).toFixed(1) + '%');
  });
});

console.log('\n[四] 界面上是怎么说的？');
const uiQuality = npcSrc.match(/text:\s*'带回的货品质[^']*'/g);
console.log('  后果文案来源（npc.js，shop 只做本地化）：');
console.log('    ' + (uiQuality ? uiQuality.join('\n    ') : '（没找到）'));
console.log('  ↑ 报的是**偏移量**（+1 / -1），不是**实际区间**。');
console.log('  ↑ 玩家在宗门山外看到「品质 +1 级」，实际是「必然 2 级」；');
console.log('    在深入禁区看到同一句话，实际是 3/4/5/5 级 —— 两件不同的事。');

console.log('\n[五] 派遣面板上有没有品质区间的信息？');
/* 只看界面上**渲染出来的文字**，不看注释 —— 注释里出现「夹」不算数 */
const uiRendered = uiSrc
  .split('\n')
  .filter(l => !/^\s*(\/\*|\*|\/\/)/.test(l))
  .join('\n');
console.log('  ui.js 渲染文字里出现「品质」的行数：' +
  (uiRendered.match(/品质/g) || []).length);
console.log('    （上面这些是仓库格品质点、详情面板品质行、拍卖架品质 —— 都不是派遣面板）');
const dispatchSection = uiSrc.slice(uiSrc.indexOf('renderDispatchPanel'));
const dsQuality = dispatchSection.match(/品质/g) || [];
console.log('  派遣面板这一段里出现「品质」：' + dsQuality.length + ' 次');
const hasRange = /品质.*(\d+)\s*[-–~到]\s*(\d+)\s*级|(\d+)\s*级\s*[-–~到]\s*(\d+)\s*级/.test(dispatchSection);
console.log('  派遣面板写出「N-M 级」这样的区间：' + (hasRange ? '有' : '★一处都没有'));

console.log('\n[六] 界面有没有说「这个档位上这个修正会被夹」？');
const clampWords = ['塌成', '单点', '被夹', '夹住', '必然'];
clampWords.forEach(w => {
  const n = (dispatchSection.match(new RegExp(w, 'g')) || []).length;
  console.log('  派遣面板里出现「' + w + '」：' + n + (n === 0 ? '  ← 玩家读不到' : ''));
});

console.log('\n[七] shop 下发的 qualityRange 有没有人读？');
console.log('  shop.js 里 qualityRange 出现 ' + (shopSrc.match(/qualityRange/g) || []).length + ' 次');
console.log('  ui.js   里 qualityRange 出现 ' + (uiSrc.match(/qualityRange/g) || []).length +
  ((uiSrc.match(/qualityRange/g) || []).length === 0 ? '  ★写了没人读' : ''));

console.log('\n══ 结论 ══');
console.log('  1. 品质修正被夹在档位区间里 —— 这是**设计**（D58 有注释说明）。');
console.log('  2. 但**档位的品质区间**在派遣面板上从来没写过。');
console.log('  3. 界面报的是偏移量（±1 级），不是实际区间 —— 数字对不上。');
console.log('  4. 宽度 1 的档位（宗门山外）品质是**确定的**，');
console.log('     「可靠」= 必然 2 级、「不可靠」= 必然 1 级 —— 强得多，也差得多。');
console.log('  5. shop 已经把 qualityRange 下发了，ui.js 一次都没读。');
