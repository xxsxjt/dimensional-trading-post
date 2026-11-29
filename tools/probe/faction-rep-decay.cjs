/* 探针：分阵营声望到底会不会跌。
 *
 * D60 的烂账判据是「风险 ≠ 0 且玩家在对方阵营的声望为负」。
 * 如果分阵营声望**只涨不跌**，那这个判据永远不成立 ——
 * 烂账那条路是死的，D60 造出来的是一条走不到的分岔。
 *
 * 只读文件、不改文件 —— 纯诊断。
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');

const SRC = {};
['src/wasteland-core.js', 'src/wasteland-npc.js', 'src/wasteland-ui.js', 'src/wasteland-shop.js']
  .forEach(f => { SRC[f] = fs.readFileSync(path.join(root, f), 'utf8'); });

const SHOP = SRC['src/wasteland-shop.js'];

/* 找出所有写 reputation.factions 的地方（含通过 applyEffect 的）。 */
console.log('=== 所有可能写 reputation.factions 的位置 ===\n');

/* 1. 直接对 factions 赋值。 */
SHOP.split('\n').forEach((l, i) => {
  if (/factions\[[^\]]+\]\s*[-+]?=/.test(l) && !/==/.test(l.split('factions[')[1])) {
    console.log(`  [直接赋值] shop.js:${i + 1}  ${l.trim()}`);
  }
});

/* 2. 通过 repEffect.factions 传进去。 */
SHOP.split('\n').forEach((l, i) => {
  if (/repEffect\.factions\s*\[/.test(l) || /repEffect\.factions\s*=\s*\{\}/.test(l)) {
    console.log(`  [applyEffect] shop.js:${i + 1}  ${l.trim()}`);
  }
});

/* 3. 任何 repEffect / applyEffect 的整体效果。 */
SHOP.split('\n').forEach((l, i) => {
  if (/repEffect\s*=\s*\{|applyEffect\(state\.reputation/.test(l)) {
    console.log(`  [声望改动] shop.js:${i + 1}  ${l.trim()}`);
  }
});

console.log('\n=== 结论检查 ===\n');
/* 负向的分阵营写入有两种形态：
 *   1. `repEffect.factions[faction] = -N`  —— 直接写负数；
 *   2. `repEffect.factions = {...}` 然后**另一处**塞进负数
 *      （缺陷 D61 的延迟追责路径：fbEffect.factions 由后果表算出来）。
 *
 * 第一版只查第 1 种，于是 D61 修完之后探针仍然报「没有负向写入」——
 * 探针自己变成了假红灯。**探针也得跟着修法一起更新。 */
const writes = SHOP.match(/repEffect\.factions\[[^\]]+\]\s*=\s*[^;]+;/g) || [];
console.log('通过 repEffect.factions 写入的表达式：');
writes.forEach(w => console.log('  ' + w.trim()));

/* 第 2 种：查有没有任何地方往 factions 里塞负数。
 * 静态扫不严谨（负数可能来自 NPC 层的表），所以这里只做**提示**，
 * 真正的判定由运行时探针 faction-decay-runtime.cjs 给出。 */
const npcSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'wasteland-npc.js'), 'utf8');
const consTable = npcSrc.match(/var FACTION_CONSEQUENCE\s*=\s*\{[\s\S]{0,400}?\};/);
const consNeg = consTable
  ? (consTable[0].match(/self:\s*-\d+/g) || []).length
  : 0;
const fbAssign = /feedback\.repEffect\.factions\s*=/.test(SHOP);
const faceApply = /NPC\.factionConsequence\('face'/.test(SHOP);

const hasNegative = writes.some(w => /=\s*-\d/.test(w)) ||
  (consNeg > 0 && (fbAssign || faceApply));

console.log('\n有没有「负向」的分阵营写入？ ' + (hasNegative ? '**有**' : '**没有**'));
console.log('  · 直接负数写入：' + writes.filter(w => /=\s*-\d/.test(w)).length + ' 处');
console.log('  · 后果表里的负数（NPC 层）：' + consNeg + ' 处');
console.log('  · 延迟追责路径接上了：' + (fbAssign ? '是' : '否'));
console.log('  · 当场翻脸路径接上了：' + (faceApply ? '是' : '否'));
console.log('\n（运行时结论以 tools/probe/faction-decay-runtime.cjs 为准 ——');
console.log('  静态扫只能看见「写在哪」，看不见「写了多少」。）');
