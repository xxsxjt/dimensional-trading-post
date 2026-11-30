/* 探针：TAG_EFFECTS 里每个标签的**效果字段**真的被执行了吗？
 *
 * D59 修的是「23 个死标签接上可观测后果」。
 * 这一份问的是更细的一层：
 *
 *   TAG_EFFECTS = {
 *     '批发买家': {counter:-0.10},            ← counter 读了没？
 *     '指定规格': {counter:-0.06, qualityFloor:3},  ← qualityFloor 读了没？
 *     '分期付款': {counter:0.04, installment:true}, ← installment 读了没？
 *     ...
 *   }
 *
 * 「标签接上了」只保证**至少有一个字段**生效了。
 * 如果一个标签声明了三个字段，代码只读其中一个，
 * 另外两个就是**半死的承诺** —— 注释里写着，行为上没有。
 *
 * 判定：字段名在全仓的静态点访问次数。
 *   0 次 = 死字段（声明了，执行层从不看）
 *   1 次 = 只在表定义里（表自己都没在用）→ 也是死的
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const SRC_FILES = [
  'src/wasteland-core.js',
  'src/wasteland-npc.js',
  'src/wasteland-shop.js',
  'src/wasteland-ui.js',
];
const all = SRC_FILES.map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');

function tableBody(src, name) {
  const m = new RegExp('(?:var|const|let)\\s+' + name + '\\s*=\\s*\\{').exec(src);
  if (!m) return null;
  const open = src.indexOf('{', m.index);
  let depth = 0, inStr = null, inLine = false, inBlock = false;
  for (let k = open; k < src.length; k++) {
    const c = src[k], nx = src[k + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && nx === '/') { inBlock = false; k++; } continue; }
    if (inStr) { if (c === '\\') { k++; continue; } if (c === inStr) inStr = null; continue; }
    if (c === '/' && nx === '/') { inLine = true; k++; continue; }
    if (c === '/' && nx === '*') { inBlock = true; k++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(open, k + 1); }
  }
  return null;
}

/* 抽 TAG_EFFECTS：标签名 → 效果字段列表 */
function parseTagEffects(body) {
  const lines = body.split('\n');
  const out = [];
  let cur = null;
  for (const raw of lines) {
    const line = raw.replace(/\/\*.*?\*\//g, '').trim();
    if (!line) continue;
    const tagm = /^'([^']+)'\s*:\s*\{(.*)\}\s*,?\s*$/.exec(line);
    if (tagm) {
      cur = { tag: tagm[1], fields: [] };
      out.push(cur);
      /* 字段就在标签行的花括号里 —— 同一行要一起解出来 */
      const inner = tagm[2] || '';
      const fm2 = /([A-Za-z_][\w]*)\s*:\s*[^,}]+/g;
      let m2;
      while ((m2 = fm2.exec(inner))) cur.fields.push(m2[1]);
      continue;
    }
    if (cur) {
      const fm = /([A-Za-z_][\w]*)\s*:\s*[^,}]+/.exec(line);
      if (fm) cur.fields.push(fm[1]);
    }
  }
  return out;
}

function dotReads(field) {
  const re = new RegExp('\\.' + field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g');
  return (all.match(re) || []).length;
}
function bracketReads(field) {
  const re = new RegExp("\\['" + field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "'\\]", 'g');
  return (all.match(re) || []).length;
}

const npc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
const body = tableBody(npc, 'TAG_EFFECTS');
const tags = parseTagEffects(body);

console.log('=== TAG_EFFECTS 每个标签的效果字段是否被执行 ===');
console.log('');
const fieldUse = new Map();
for (const t of tags) {
  for (const f of t.fields) {
    const n = dotReads(f) + bracketReads(f);
    if (!fieldUse.has(f)) fieldUse.set(f, { n, tags: [] });
    fieldUse.get(f).tags.push(t.tag);
  }
}
const dead = [];
for (const [f, info] of fieldUse) {
  if (info.n <= 1) dead.push(f + ' (' + info.n + ') → ' + info.tags.join(', '));
}
if (dead.length) {
  console.log('【半死效果】声明了但执行层从不读：');
  for (const d of dead) console.log('   · ' + d);
} else {
  console.log('（无死效果字段）');
}
console.log('');
console.log('标签总数：' + tags.length + '   效果字段种类：' + fieldUse.size);
console.log('');
console.log('逐字段读点数：');
for (const [f, info] of [...fieldUse.entries()].sort((a, b) => a[1].n - b[1].n)) {
  console.log('   ' + f.padEnd(18) + ' 读 ' + info.n + ' 次   被 ' + info.tags.length + ' 个标签用');
}
