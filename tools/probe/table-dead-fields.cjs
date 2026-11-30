/* 探针：数据表里「定义了但从来没被读过」的字段。
 *
 * D59–D62 都是同一个形状：某个值**有定义有写有读**，
 * 但读的那一处永远走不到，或者写进去的值根本不影响结果。
 *
 * 这一份探针扫的是**数据表字段**（表字面量里嵌套的 `field:` 那一层，
 * 不含表自身的键 —— 表键是用来查表的，不是字段）。
 *
 * 扫法（保守，宁可漏报不误报）：
 *   · 找出所有 `var XXX = {` / `var XXX = [` 形式的数据表
 *   · 抓出表字面量里**嵌套一层**的 `key:` 字段名
 *   · 全仓找 `.字段名` 的读取点（只剥注释，不剥字符串 ——
 *     剥字符串会把代码吃掉，注释里提到字段名也算读，方向是保守的）
 *   · 读点 0 → 报出来
 *
 * 用法：node tools/probe/table-dead-fields.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const SRC = ['wasteland-core.js', 'wasteland-npc.js', 'wasteland-ui.js', 'wasteland-shop.js'];

/* 只剥注释。
 *
 * 【为什么不能剥字符串】
 * 第一版把单引号字符串也剥掉了，结果源码里有奇数个撇号
 * （中文注释里的 ' 和代码里的 ' 混着数），
 * 正则配对配错，把**后面一大片代码**当成字符串吞了 ——
 * 于是 resolveProduction 那段函数整个消失，
 * 报出来一堆「从来没人读」的死字段，全是假的。
 *
 * 教训：剥字符串必须用真正的词法扫描器，不能用正则。
 * 这里干脆不剥 —— 字符串里出现字段名会**高估**读点，
 * 高估的方向是漏报，正好是探针该有的偏差。 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

const clean = {};
for (const f of SRC) {
  clean[f] = stripComments(fs.readFileSync(path.join(root, 'src', f), 'utf8'));
}
const allText = Object.values(clean).join('\n');

function readCount(key) {
  const re = new RegExp('\\.\\s*' + key + '\\b', 'g');
  return (allText.match(re) || []).length;
}

/* 找数据表 */
const tables = [];
for (const [file, src] of Object.entries(clean)) {
  const re = /\bvar\s+([A-Za-z_$][\w$]*)\s*=\s*([\{\[])/g;
  let m;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length - 1;
    let depth = 0, end = start;
    for (let k = start; k < src.length; k++) {
      if (src[k] === '{' || src[k] === '[') depth++;
      else if (src[k] === '}' || src[k] === ']') { depth--; if (depth === 0) { end = k; break; } }
    }
    const body = src.slice(start, end + 1);
    if (body.length > 8000) continue;
    tables.push({file, name: m[1], body, at: src.slice(0, m.index).split('\n').length});
  }
}

/* 抓出**嵌套一层**的字段名。
 *
 * 顶层键是表键（用来查表：`RECIPE_DEFS[id]`），不是字段。
 * 只看顶层的话会把 20 个配方 id 全报成死字段 —— 那是假阳性。 */
function fieldNames(body) {
  const keys = new Set();
  let depth = 0, keyStart = -1;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '{' || ch === '[') { depth++; continue; }
    if (ch === '}' || ch === ']') { depth--; continue; }
    /* 只在 depth === 2 时找 `ident:` */
    if (depth !== 2) continue;
    const m = /^\s*([A-Za-z_$][\w$]*)\s*:/.exec(body.slice(i, i + 60));
    if (m) {
      /* 确认这一段不是上一段残留 */
      const before = body.slice(Math.max(0, i - 30), i);
      if (!/[A-Za-z0-9_$]\s*$/.test(before)) keys.add(m[1]);
      i += m[0].length - 1;
    }
  }
  return [...keys];
}

const STRUCTURAL = new Set([
  'length','push','pop','slice','splice','map','filter','forEach','reduce','indexOf','join','concat',
  'prototype','constructor','__proto__','value','toString','hasOwnProperty','apply','call','bind',
  'label','icon','name','id','qty','days','cost','price'
]);

console.log('=== 数据表里「定义了但可能从没人读」的字段 ===\n');
const seen = new Set();
const suspicious = [];

for (const t of tables) {
  const dead = fieldNames(t.body).filter(function (k) {
    if (STRUCTURAL.has(k)) return false;
    if (k.length < 4) return false;
    if (seen.has(t.name + '.' + k)) return false;
    return readCount(k) === 0;
  });
  if (!dead.length) continue;
  dead.forEach(k => seen.add(t.name + '.' + k));
  suspicious.push({t, dead});
}

if (!suspicious.length) {
  console.log('（没有）');
} else {
  for (const s of suspicious) {
    console.log(`${s.t.file}:${s.t.at}  ${s.t.name}`);
    s.dead.forEach(k => console.log(`    .${k}`));
  }
}

console.log('\n注：同名键在别处也算读点，所以这是**线索**，不是结论。');
console.log('    每一条都要人工去源码里确认「读的地方是不是真的读到了这一张表」。');
