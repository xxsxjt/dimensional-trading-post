/* 探针 D77-b：委托人的「擅长品类」偏置，只在某些档位有效 ——
 * 玩家能不能看出来？
 *
 * 事实链：
 *   TAG_EFFECTS['搜索:医疗'].lootCategory = 'medicine'
 *   trip.bias.categories = ['medicine']
 *   core 的 _biasPool 把该品类的 SKU 在池子里多放一份（权重 ×2）
 *   但 _biasPool 里：如果池子里没有该品类 —— matched 为空 → 直接返回原池
 *
 * 于是「搜索:医疗」的人派去近郊（战利品表里一件药品都没有）= 偏置完全无效。
 * 而面板上：
 *   · 芯片只有名字
 *   · 没有标签
 *   · 没有品质修正
 *   · 没有偏置
 *   · 更没有「这个人在这个档位白搭」这件事
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const npcSrc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');

/* 抽出 _DISPATCH_LOOT 表 */
const lootBlock = coreSrc.match(/var _DISPATCH_LOOT=\{[\s\S]*?\n  \};/);
if (!lootBlock) { console.log('没找到 _DISPATCH_LOOT'); process.exit(1); }
const lootSrc = lootBlock[0];
const tiers = {};
const tierRe = /^\s{4}([a-z_]+):\{/gm;
let m, positions = [];
while ((m = tierRe.exec(lootSrc))) positions.push({key: m[1], start: m.index});
for (let i = 0; i < positions.length; i++) {
  const end = i + 1 < positions.length ? positions[i + 1].start : lootSrc.length;
  const body = lootSrc.slice(positions[i].start, end);
  const skusMatch = body.match(/skus:\[([\s\S]*?)\]/);
  const skus = skusMatch ? skusMatch[1].match(/'[^']+'/g).map(s => s.replace(/'/g, '')) : [];
  const qr = body.match(/qualityRange:\[(\d+),(\d+)\]/);
  tiers[positions[i].key] = {skus: skus, quality: qr ? [Number(qr[1]), Number(qr[2])] : null};
}

/* 目录里每个 sku 的品类 */
const catRe = /^\s{4}(\w+):\s*\{name:'[^']*',\s*category:'(\w+)'/gm;
const cats = {};
while ((m = catRe.exec(coreSrc))) cats[m[1]] = m[2];

/* 标签 → 偏置品类 */
const tagRe = /'([^']+)':\s*\{([^}]*)\}/g;
const tagBias = {};
while ((m = tagRe.exec(npcSrc))) {
  const body = m[2];
  const c = body.match(/lootCategory2?:\s*'(\w+)'/g);
  if (!c) continue;
  const list = c.map(s => s.match(/'(\w+)'/)[1]);
  const q = body.match(/dispatchQuality:\s*(-?\d+)/);
  tagBias[m[1]] = {cats: list, quality: q ? Number(q[1]) : 0};
}

console.log('═══ 一、各档位战利品表覆盖了哪些品类 ═══');
Object.keys(tiers).forEach(function (k) {
  const set = {};
  tiers[k].skus.forEach(s => { if (cats[s]) set[cats[s]] = (set[cats[s]] || 0) + 1; });
  console.log('  ' + k.padEnd(16) + ' 品质区间 ' + JSON.stringify(tiers[k].quality) +
    '  品类: ' + Object.keys(set).map(c => c + '×' + set[c]).join(' '));
});

console.log('\n═══ 二、每个派遣标签的偏置在哪些档位有效 ═══');
Object.keys(tagBias).forEach(function (t) {
  const b = tagBias[t];
  const eff = [], dead = [];
  Object.keys(tiers).forEach(function (k) {
    const has = b.cats.some(c => tiers[k].skus.some(s => cats[s] === c));
    (has ? eff : dead).push(k);
  });
  const qTxt = b.quality ? (b.quality > 0 ? '+' : '') + b.quality + ' 品质' : '无品质修正';
  console.log('  ' + t.padEnd(12) + ' 偏向 ' + b.cats.join('/') + '  ' + qTxt);
  console.log('      有效档位: ' + (eff.join(', ') || '（一个都没有）'));
  if (dead.length) console.log('      ★无效档位: ' + dead.join(', ') + '  ← 派这些人去这些档位 = 白搭');
});

console.log('\n═══ 三、品质修正的实际效果（夹在档位品质区间里）═══');
Object.keys(tagBias).forEach(function (t) {
  const q = tagBias[t].quality;
  if (!q) return;
  console.log('  ' + t);
  Object.keys(tiers).forEach(function (k) {
    const qr = tiers[k].quality;
    if (!qr) return;
    const lo = Math.max(qr[0], qr[0] + q), hi = Math.min(qr[1], qr[1] + q);
    console.log('      ' + k.padEnd(16) + ' ' + qr[0] + '-' + qr[1] + '  →  ' + lo + '-' + hi +
      (lo === qr[0] && hi === qr[1] ? '   ★完全没影响' : ''));
  });
});
