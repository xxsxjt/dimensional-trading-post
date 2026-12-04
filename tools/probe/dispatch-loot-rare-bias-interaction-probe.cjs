/* 探针 D79-b：稀有门槛 + 品类偏置的**交互**，以及件数/稀有期望的实际账。
 *
 * 探针 A（dispatch-loot-count-rare-probe.cjs）说了两件事：
 *   1. 每档带回几件（count）面板上没写；
 *   2. 每槽撞稀有的概率（rare.chance）面板上没写。
 *
 * 这一支再往下挖三层，问三个更具体的问题：
 *
 *   Q1. 稀有门槛命中时，品类偏置还有效吗？
 *       看 core 的 _generateDispatchLoot：
 *         稀有命中 → skus = spec.rare.skus（只有稀有品）
 *         稀有不中 → skus = commons（普通品）
 *         然后才 _biasPool(skus, biasCats)
 *       所以：**命中稀有时，偏置作用在稀有池上**。
 *       如果这个人的专长是「搜索:医疗」，而稀有池里一件药都没有
 *       （比如 deepzone 的稀有池 = 弹药/黑货/血清/手术包 ——
 *        只有 antidote 是 medicine），
 *       那他派去禁区，撞到稀有槽时偏置**完全失效**。
 *
 *   Q2. 每档「至少撞上一个稀有」的概率，跨档位差距有多大？
 *       这直接决定「这趟值不值 ¤96」。
 *
 *   Q3. 件数和稀有率叠起来，**这趟的货值方差**有多大？
 *       玩家最该知道的其实是「最坏的一趟有多惨」。
 *
 * 用法：node tools/probe/dispatch-loot-rare-bias-interaction-probe.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const npcSrc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');

/* ── 抽 _DISPATCH_LOOT ── */
const lootBlock = coreSrc.match(/var _DISPATCH_LOOT=\{[\s\S]*?\n  \};/);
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
  const skus = body.match(/skus:\[([^\]]*)\]/);
  tiers[pos[i].key] = {
    count: count ? [Number(count[1]), Number(count[2])] : null,
    quality: qr ? [Number(qr[1]), Number(qr[2])] : null,
    rareChance: rare ? Number(rare[1]) : 0,
    rareSkus: rare ? rare[2].match(/'[^']+'/g).map(s => s.replace(/'/g, '')) : [],
    skus: skus ? skus[1].match(/'[^']+'/g).map(s => s.replace(/'/g, '')) : []
  };
}

/* ── 目录 ── */
const catRe = /^\s{4}(\w+):\s*\{name:'[^']*',\s*category:'(\w+)'[^\n]*?basePrice:(\d+)/gm;
const catalog = {};
while ((m = catRe.exec(coreSrc))) catalog[m[1]] = {category: m[2], price: Number(m[3])};

/* ── TAG_EFFECTS 里的派遣品类偏好 ── */
const tagPref = {};
const tagRe = /'([^']+)':\s*\{[^}]*?lootCategory:'(\w+)'/g;
while ((m = tagRe.exec(npcSrc))) tagPref[m[1]] = m[2];
const tagPref2 = {};
const tagRe2 = /'([^']+)':\s*\{[^}]*?lootCategory2:'(\w+)'/g;
while ((m = tagRe2.exec(npcSrc))) tagPref2[m[1]] = m[2];

console.log('══ 探针 D79-b：稀有门槛 × 品类偏置 × 件数 ══\n');

console.log('[一] 委托人的派遣品类偏好（从 TAG_EFFECTS 抽）');
console.log('  lootCategory :', JSON.stringify(tagPref));
console.log('  lootCategory2:', JSON.stringify(tagPref2));

console.log('\n[二] Q1：稀有命中时，偏置还作用在哪个池子上？');
console.log('  core 的顺序是：稀有门槛 → _biasPool');
console.log('  所以稀有命中时，池子 = 稀有池，偏置作用在**稀有池**上。\n');
Object.keys(tiers).forEach(k => {
  const t = tiers[k];
  if (!t.rareSkus.length) {
    console.log('  ' + k.padEnd(16) + ' 无稀有门槛 —— 偏置永远作用在普通池上');
    return;
  }
  const rareCats = {};
  t.rareSkus.forEach(id => {
    const c = catalog[id] ? catalog[id].category : '?';
    rareCats[c] = (rareCats[c] || 0) + 1;
  });
  console.log('  ' + k.padEnd(16) + ' 稀有池品类 ' + JSON.stringify(rareCats));
  /* 每个偏好品类在稀有池里有没有货 */
  const prefs = Object.keys(tagPref).concat(Object.keys(tagPref2));
  const deadHere = [];
  prefs.forEach(tag => {
    const cats = [];
    if (tagPref[tag]) cats.push(tagPref[tag]);
    if (tagPref2[tag]) cats.push(tagPref2[tag]);
    const usable = cats.filter(c => rareCats[c]);
    if (!usable.length) deadHere.push(tag + '(' + cats.join('/') + ')');
  });
  if (deadHere.length) {
    console.log('    ★ 撞到稀有时完全失效的专长: ' + deadHere.join(', '));
  } else {
    console.log('    所有偏好品类在稀有池里都有货');
  }
});

console.log('\n[三] Q2：至少撞上一个稀有的概率（按件数区间算上下界）');
Object.keys(tiers).forEach(k => {
  const t = tiers[k];
  const c = t.count;
  if (!t.rareChance) {
    console.log('  ' + k.padEnd(16) + ' 无稀有门槛');
    return;
  }
  const lo = 1 - Math.pow(1 - t.rareChance, c[0]);
  const hi = 1 - Math.pow(1 - t.rareChance, c[1]);
  const exp = ((c[0] + c[1]) / 2) * t.rareChance;
  console.log('  ' + k.padEnd(16) +
    ' 最少 ' + (c[0]) + ' 件 → ' + (lo * 100).toFixed(0) + '%' +
    '   最多 ' + (c[1]) + ' 件 → ' + (hi * 100).toFixed(0) + '%' +
    '   期望稀有槽 ' + exp.toFixed(2));
});

console.log('\n[四] Q3：普通池 vs 稀有池的单价差（这一档的风险结构）');
Object.keys(tiers).forEach(k => {
  const t = tiers[k];
  const commons = t.skus.filter(id => t.rareSkus.indexOf(id) === -1);
  const cp = commons.map(id => catalog[id] ? catalog[id].price : 0).filter(p => p > 0);
  const rp = t.rareSkus.map(id => catalog[id] ? catalog[id].price : 0).filter(p => p > 0);
  const cm = cp.length ? cp.reduce((a, b) => a + b, 0) / cp.length : 0;
  const rm = rp.length ? rp.reduce((a, b) => a + b, 0) / rp.length : 0;
  const cmax = cp.length ? Math.max.apply(null, cp) : 0;
  const rmax = rp.length ? Math.max.apply(null, rp) : 0;
  console.log('  ' + k.padEnd(16) +
    ' 普通 ' + commons.length + ' 种 均价 ¤' + cm.toFixed(0) + ' 最贵 ¤' + cmax +
    '   |  稀有 ' + t.rareSkus.length + ' 种 均价 ¤' + rm.toFixed(0) + ' 最贵 ¤' + rmax +
    (rm && cm ? '   倍率 ' + (rm / cm).toFixed(1) + '×' : ''));
});

console.log('\n[五] 最坏的一趟（件数最少 + 不撞稀有 + 空手）');
Object.keys(tiers).forEach(k => {
  const t = tiers[k];
  const commons = t.skus.filter(id => t.rareSkus.indexOf(id) === -1);
  const cp = commons.map(id => catalog[id] ? catalog[id].price : 0).filter(p => p > 0);
  const min = cp.length ? Math.min.apply(null, cp) : 0;
  console.log('  ' + k.padEnd(16) + ' 最少 ' + t.count[0] + ' 件 × 最便宜 ¤' + min +
    ' = ¤' + (t.count[0] * min) + ' 起（还没算空手）');
});

console.log('\n══ 结论 ══');
console.log('  1. **件数**（这趟带回几件）面板上没写 —— 跨档位 1–5 件，');
console.log('     直接决定货值量级。');
console.log('  2. **稀有命中率**面板上没写 —— 而且 core 导出的 rareChance');
console.log('     从来没被 shop / ui 读过（写了没人读）。');
console.log('  3. **稀有命中时品类偏置作用在稀有池上** —— 这条机制');
console.log('     任何地方都没写，玩家只能靠猜。');
console.log('  4. 玩家判断「这趟值不值 ¤96」时，缺三个数：');
console.log('     件数、稀有率、以及最坏情况。');
