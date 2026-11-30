/* 探针：**品类**是不是三边对齐的。
 *
 * D63 修完违禁品之后，这一条线索顺理成章：
 * 违禁品之所以隐形，是因为「品类」这个概念在三个地方各写了一份：
 *
 *   1. CATEGORY_NAMES（core）—— 界面上显示的中文名
 *   2. CATEGORY_COLOR（shop）—— 每个品类的颜色
 *   3. ITEM_TYPES（ui）—— 每个品类/类型的图标 + 颜色 + 标签
 *   4. ITEM_CATALOG 里每条 sku 实际用的 category 值
 *
 * 如果 4 出现了 1/2/3 里没有的品类，
 * 那这一类货在界面上就是「没有名字、没有颜色、图标走兜底」——
 * 和 D63 的违禁品一个下场（隐形品类）。
 *
 * 反过来，1/2/3 里有的、4 从没用过的，也是「定义了没人用」。
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const core = read('src/wasteland-core.js');
const shop = read('src/wasteland-shop.js');
const ui = read('src/wasteland-ui.js');

function body(src, name) {
  const m = new RegExp('(?:var|const|let)\\s+' + name + '\\s*=\\s*\\{').exec(src);
  if (!m) return null;
  const open = src.indexOf('{', m.index);
  let d = 0;
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') { d--; if (d === 0) return src.slice(open, k + 1); }
  }
  return null;
}
function topKeys(b) {
  return [...new Set([...b.matchAll(/[{,]\s*'?([A-Za-z_][\w]*)'?\s*:/g)].map(x => x[1]))];
}

const catNames = topKeys(body(core, 'CATEGORY_NAMES') || '{}');
const catColor = topKeys(body(shop, 'CATEGORY_COLOR') || '{}');
const itemTypes = topKeys(body(ui, 'ITEM_TYPES') || '{}');

/* ITEM_CATALOG 里实际用到的 category 值 */
const catalog = body(core, 'ITEM_CATALOG') || '';
const used = new Map();
for (const m of catalog.matchAll(/category\s*:\s*'([^']+)'/g)) {
  used.set(m[1], (used.get(m[1]) || 0) + 1);
}

console.log('=== 品类三边对齐 ===');
console.log('');
console.log('CATEGORY_NAMES (' + catNames.length + '): ' + catNames.join(', '));
console.log('CATEGORY_COLOR (' + catColor.length + '): ' + catColor.join(', '));
console.log('ITEM_TYPES     (' + itemTypes.length + '): ' + itemTypes.join(', '));
console.log('目录实际用到  (' + used.size + '): ' + [...used.keys()].join(', '));
console.log('');

const catSet = new Set(catNames);
console.log('【目录用了但 CATEGORY_NAMES 没有】—— 这些品类在界面上没有名字：');
let bad = 0;
for (const c of used.keys()) {
  if (!catSet.has(c)) { console.log('   · ' + c + '  (' + used.get(c) + ' 条 sku)'); bad++; }
}
if (!bad) console.log('   （无）');
console.log('');

console.log('【CATEGORY_NAMES 里有但目录从没用过】—— 定义了没人用：');
let unused = 0;
for (const c of catNames) {
  if (!used.has(c)) { console.log('   · ' + c); unused++; }
}
if (!unused) console.log('   （无）');
console.log('');

console.log('【CATEGORY_COLOR 有但 CATEGORY_NAMES 没有】—— 颜色表多出来的：');
for (const c of catColor) if (!catSet.has(c)) console.log('   · ' + c);
console.log('');

console.log('【CATEGORY_NAMES 有但 CATEGORY_COLOR 没有】—— 颜色表缺了（会走兜底色）：');
for (const c of catNames) if (!catColor.includes(c)) console.log('   · ' + c);
console.log('');

/* ITEM_TYPES 与目录品类的关系：ITEM_TYPES 里既可能有品类也可能有类型 */
console.log('【ITEM_TYPES 里的键在目录里没出现】—— 定义了没人用：');
const usedSet = new Set(used.keys());
for (const t of itemTypes) {
  if (!usedSet.has(t)) {
    /* 目录里没这个 category，但它可能是 subtype（type） */
    const asType = new RegExp("subtype\\s*:\\s*'" + t + "'").test(catalog);
    console.log('   · ' + t + (asType ? '  (是 subtype，被当 type 用)' : '  (目录里完全没有)'));
  }
}
console.log('');
console.log('【目录 subtype 在 ITEM_TYPES 里没有】—— 这些类型在界面上走兜底：');
const typeSet = new Set(itemTypes);
const subtypes = new Set([...catalog.matchAll(/subtype\s*:\s*'([^']+)'/g)].map(x => x[1]));
for (const s of subtypes) {
  if (!typeSet.has(s)) console.log('   · ' + s);
}
