/* 探针：`illegal` 品类是不是在**每条**该被拦的路��都被拦了。
 *
 * D63 修的是「违禁品看不见」。
 * 这一份问的是更狠的一层：「违禁品除了看不见，会不会还**没被管**」。
 *
 * 违禁品在规则上应该和三样东西有关：
 *   1. 执法人员 / 执法阵营 NPC 拒收（不进货、不成交）
 *   2. 黑市商人抬价（这是违禁品的溢价来源）
 *   3. 声望 / 后果（走明面被记一笔）
 *
 * 如果有哪一条**没接上**，那违禁品就是一个纯粹的「加分道具」：
 * 没人管它，但它还比普通货赚得多。
 *
 * 扫法：找所有「按 category / tag 过滤商品」的分支，
 * 看 illegal / contraband 这个键在不在里面。
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const SRC_FILES = [
  'src/wasteland-core.js', 'src/wasteland-npc.js',
  'src/wasteland-shop.js', 'src/wasteland-ui.js',
];
const all = SRC_FILES.map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
const npc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
const shop = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');

console.log('=== illegal / contraband 在源码里的全部落点 ===');
console.log('');
const lines = all.split('\n');
const hits = [];
for (let i = 0; i < lines.length; i++) {
  if (/illegal|contraband|违禁/.test(lines[i])) {
    const f = SRC_FILES.find(sf => all.indexOf(lines[i]) >= 0) || '';
    hits.push(lines[i].trim());
  }
}
const seen = new Set();
for (const h of hits) { if (!seen.has(h)) { seen.add(h); } }
console.log('唯一片段数：' + seen.size);
console.log('');

/* ── 关键点：有没有「排除违禁品」的分支？ ── */
const EXCLUDE_PATTERNS = [
  { name: '显式排除 illegal 品类', re: /indexOf\(['"]illegal['"]\)\s*===?\s*-1|!==?\s*['"]illegal['"]|['"]illegal['"]\s*!==?\s*cat|cat\s*!==\s*['"]illegal['"]/g },
  { name: '显式排除 contraband 标记', re: /!item\.contraband|!o\.contraband|contraband\s*===\s*false/g },
  { name: '执法人员/执法阵营标识', re: /执法|enforcer|lawman|guard|巡逻|检查站/g },
];
for (const p of EXCLUDE_PATTERNS) {
  const m = all.match(p.re);
  console.log('【' + p.name + '】命中 ' + (m ? m.length : 0) + ' 处');
  if (m) {
    const uniq = [...new Set(m)];
    for (const u of uniq.slice(0, 12)) {
      const idx = all.indexOf(u);
      const line = all.slice(0, idx).split('\n').length;
      const src = all.slice(Math.max(0, idx - 120), idx + 120).replace(/\s+/g, ' ');
      console.log('   · ' + u + '   ← 全仓第 ' + line + ' 行  …' + src + '…');
    }
    if (uniq.length > 12) console.log('   · …另外 ' + (uniq.length - 12) + ' 处');
  }
  console.log('');
}

/* ── 黑白市抬价接上了没 ── */
console.log('=== 黑市抬价接上了没 ===');
const black = all.match(/black[^\n]{0,80}/gi) || [];
console.log('黑市相关片段 ' + black.length + ' 处');
for (const b of [...new Set(black)].slice(0, 15)) console.log('   · ' + b.trim());
console.log('');

/* ── 违禁品的溢价到底从哪来 ── */
console.log('=== 违禁品溢价系数 ===');
const mult = all.match(/contraband[^\n]{0,120}/gi) || [];
for (const m of [...new Set(mult)]) console.log('   · ' + m.trim());
