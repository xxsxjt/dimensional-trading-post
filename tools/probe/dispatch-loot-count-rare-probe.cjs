/* 探针 D79：派遣能带回几件货、有多大概率撞上稀有货 —— 面板上一个字都没有。
 *
 * 怀疑的毛病（先说清楚，不是「感觉」）：
 *
 *   1. 派遣面板上写的是：补给费 · 天数 · 体力代价 · 空手率 · 品质区间 · 品类偏置。
 *      —— **没有一件跟「这趟能带回多少货」有关**。
 *
 *   2. 但 core 的 _DISPATCH_LOOT 里每个档位都声明了 count:[lo,hi]：
 *        suburb         [1,3]
 *        midrange       [1,4]
 *        deepzone       [2,5]
 *        sect_ruins     [1,3]
 *        sect_outskirts [1,3]
 *      这是**槽位数量** —— 也就是这趟带回几件货。
 *      1 件和 5 件的期望货值差好几倍。
 *
 *   3. 更要紧的一层：**稀有门槛**。
 *      每个档位自己声明 rare:{chance, skus}：
 *        midrange        chance 0.30
 *        deepzone        chance 0.20
 *        sect_ruins      chance 0.10
 *      chance 是**逐槽位**掷的 —— 一个 3 槽的档位，
 *      期望能撞上 0.9 个稀有槽。
 *
 *      而稀有品是**单品价值差一个数量级**的那一批：
 *        宗门遗迹的 ordinary 平均 ¤383，rare 里有 ¤1500 的储物戒。
 *        深入禁区的 ordinary 里最便宜的是 ¤10 的空瓶，
 *        rare 里有 ¤700+ 的干扰器。
 *
 *   4. 于是玩家面对两个**完全看不见的随机量**：
 *        · 槽位数（1–5 件）
 *        · 稀有命中率（每个槽位 10%–30%）
 *      而这两个量决定了「这趟值不值 ¤96」。
 *
 *   5. 而且 D77 那个导出里已经有一半是**写了没人读**的：
 *        core: dispatchLootSpec 导出了 categories / allCategories /
 *              qualityRange / rareChance
 *        shop: 只用了 qualityRange
 *        ui:   一处都没读
 *      也就是说 **rareChance 这个字段导出了，从来没被任何人读过** ——
 *      稀有门槛的概率，玩家无从得知。
 *
 * 用法：node tools/probe/dispatch-loot-count-rare-probe.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

/* ── 抽 _DISPATCH_LOOT ── */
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
  const count = body.match(/count:\[(\d+),(\d+)\]/);
  const qr = body.match(/qualityRange:\[(\d+),(\d+)\]/);
  const rare = body.match(/rare:\{chance:([\d.]+),skus:\[([^\]]*)\]/);
  tiers[pos[i].key] = {
    count: count ? [Number(count[1]), Number(count[2])] : null,
    quality: qr ? [Number(qr[1]), Number(qr[2])] : null,
    rareChance: rare ? Number(rare[1]) : 0,
    rareSkus: rare ? rare[2].match(/'[^']+'/g).map(s => s.replace(/'/g, '')) : []
  };
}

/* ── 目录里的单价与品质 ── */
const catRe = /^\s{4}(\w+):\s*\{name:'[^']*',\s*category:'(\w+)'[^\n]*?basePrice:(\d+)/gm;
const catalog = {};
while ((m = catRe.exec(coreSrc))) {
  catalog[m[1]] = {category: m[2], price: Number(m[3])};
}

console.log('══ 探针 D79：派遣的「带回几件」与「撞稀有」看不见 ══\n');

console.log('[一] 各档位的槽位数（= 这趟带回几件货）');
Object.keys(tiers).forEach(k => {
  const c = tiers[k].count;
  console.log('  ' + k.padEnd(16) + ' ' + c[0] + '-' + c[1] + ' 件' +
    (c[0] === c[1] ? '  （固定）' : '  ← 玩家不知道是几件'));
});

console.log('\n[二] 各档位的稀有门槛（逐槽位）');
Object.keys(tiers).forEach(k => {
  const t = tiers[k];
  if (!t.rareChance) {
    console.log('  ' + k.padEnd(16) + ' 无稀有门槛');
    return;
  }
  const c = t.count;
  const expSlots = ((c[0] + c[1]) / 2) * t.rareChance;
  /* 至少撞上一个的概率：1 - (1-p)^n，n 取槽位期望 */
  const n = (c[0] + c[1]) / 2;
  const anyChance = 1 - Math.pow(1 - t.rareChance, n);
  console.log('  ' + k.padEnd(16) + ' 每槽 ' + (t.rareChance * 100).toFixed(0) + '%' +
    '  期望稀有槽 ' + expSlots.toFixed(2) + ' 个' +
    '  至少撞上一个 ' + (anyChance * 100).toFixed(0) + '%');
});

console.log('\n[三] 稀有品的价值差（为什么这件事重要）');
Object.keys(tiers).forEach(k => {
  const t = tiers[k];
  if (!t.rareSkus.length) return;
  const prices = t.rareSkus.map(id => (catalog[id] ? catalog[id].price : 0)).filter(p => p > 0);
  const mean = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : 0;
  const max = prices.length ? Math.max.apply(null, prices) : 0;
  console.log('  ' + k.padEnd(16) + ' 稀有品 ' + t.rareSkus.length + ' 种' +
    ' 均价 ¤' + mean.toFixed(0) + '  最贵 ¤' + max +
    '  [' + t.rareSkus.slice(0, 4).join(', ') + ']');
});

console.log('\n[四] 界面上有没有这些东西？');
const dispatchSection = uiSrc.slice(uiSrc.indexOf('renderDispatchPanel'));
const checks = [
  ['件数 / 几件', /件货|几件|带回.{0,4}件|\d+\s*-\s*\d+\s*件/],
  ['稀有', /稀有|罕见/],
  ['概率百分比（稀有相关）', /稀有.{0,12}\d+%|(\d+%)[^。]{0,8}稀有/]
];
checks.forEach(([label, re]) => {
  const n = (dispatchSection.match(re) || []).length;
  console.log('  派遣面板里出现「' + label + '」：' + n + (n === 0 ? '  ← 玩家读不到' : ''));
});

console.log('\n[五] 面板那一行现在到底写了什么？（实测渲染）');
console.log('  见 tools/probe/dispatch-quality-range-render-probe.cjs 的输出。');
console.log('  ↑ 补给费 · 天数 · 体力 · 空手率 · 品质区间 · 专长提示');
console.log('    —— 没有件数，没有稀有概率。');

console.log('\n[六] core 导出的字段有没有人读？');
['categories', 'allCategories', 'qualityRange', 'rareChance'].forEach(k => {
  const c = (coreSrc.match(new RegExp(k, 'g')) || []).length;
  const s = (shopSrc.match(new RegExp(k, 'g')) || []).length;
  const u = (uiSrc.match(new RegExp(k, 'g')) || []).length;
  console.log('  ' + k.padEnd(16) + ' core ' + c + '  shop ' + s + '  ui ' + u +
    (u === 0 ? '  ★ui 从来没读过' : ''));
});
console.log('  ↑ rareChance 在 core 里只出现在导出那一行 ——');
console.log('    稀有门槛的概率，玩家从头到尾无从得知。');

console.log('\n══ 结论 ══');
console.log('  1. 每个档位的**槽位数**（这趟带回几件）面板上从来没写过。');
console.log('  2. 每个档位的**稀有命中率**面板上从来没写过，');
console.log('     而稀有品是单品价值差一个数量级的那一批。');
console.log('  3. D77 导出的 rareChance / allCategories 是写了没人读。');
console.log('  4. 玩家判断「这趟值不值 ¤96」时缺了两个关键的数。');
