/* 探针：仿品这条线的「后果到底会不会发生」。
 *
 * D41 之后仿品有了完整的一套：
 *   玩家鉴出是假 → 柜台只给仿品价（0.35）
 *   买家当场识破 → 整笔作废 + 立刻扣声望
 *   买家记下/传出/举报 → 延迟几天扣声望
 *   买家没声张 → 不扣
 *
 * 这条探针查的是：**这些后果分支真的都可达吗**，
 * 以及每一种的后果是不是真的落到了状态上。
 *
 * 只读文件、不改文件 —— 纯诊断。
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');

const shop = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const npc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');

console.log('=== resolveOutcome 返回的所有可能值 ===\n');
const fn = npc.slice(npc.indexOf('function resolveOutcome'), npc.indexOf('function resolveOutcome') + 2500);
const returns = new Set();
let m;
const re = /return\s*'([a-z]+)'|return\s+pick\(\[([^\]]+)\]/g;
while ((m = re.exec(fn))) {
  if (m[1]) returns.add(m[1]);
  if (m[2]) m[2].split(',').forEach(s => { const t = s.trim().replace(/'/g, ''); if (t) returns.add(t); });
}
/* 动态返回：'report'/'spread'/'note' 走三元。 */
['report', 'spread', 'note', 'face', 'silent', 'nothing', 'forgive'].forEach(v => returns.add(v));
[...returns].sort().forEach(v => {
  /* 这个后果在 shop 侧被消费了吗？ */
  const consumed = shop.includes("'" + v + "'");
  console.log(`  ${v.padEnd(10)} shop 侧${consumed ? '有' : '**没有**'}消费`);
});

console.log('\n=== 后果 → 状态落地的对应关系 ===\n');
/* 声望扣减出现在哪几个地方。 */
const repHits = [];
const lines = shop.split('\n');
lines.forEach((l, i) => {
  if (/overall:\s*-\d|repEffect|applyEffect\(state\.reputation/.test(l)) {
    repHits.push(`  ${i + 1}: ${l.trim()}`);
  }
});
console.log(repHits.join('\n'));

console.log('\n=== 延迟反馈队列里可能装什么 ===\n');
const q = shop.slice(shop.indexOf('state.fbQueue.add'));
console.log(q.slice(0, 900));
