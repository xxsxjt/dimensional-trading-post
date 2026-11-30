/* 探针：全仓扫「写了但没人读」的 state 字段。
 *
 * D59–D62 都是同一个形状：某个状态字段**有写有读**，
 * 但读的那一处永远走不到（或者写的值根本不影响结果）。
 *
 * 这份脚本扫的是更朴素的一层：
 *   **某个 state 字段被赋值过，但全仓从来没有任何一处读它。**
 *
 * 判据（保守，宁可漏报不误报）：
 *   · 只看 `state.xxx` 和 `state.xxx.yyy` 形式的字段
 *   · 赋值：左边出现 `state.xxx =` 或 `state.xxx.yyy =`
 *   · 读取：右边出现 `state.xxx`，且**不是**赋值、也不是 ++/--、也不是属性名
 *
 * 用法：node tools/probe/dead-state-fields.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const SRC_FILES = ['wasteland-core.js', 'wasteland-npc.js', 'wasteland-ui.js', 'wasteland-shop.js'];

/* 把源码里的注释和字符串剥掉 ——
 * 注释里提到 `state.xxx` 不算读，字符串里的也不算。 */
function stripNoise(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
}

const sources = {};
for (const f of SRC_FILES) {
  sources[f] = stripNoise(fs.readFileSync(path.join(root, 'src', f), 'utf8'));
}

/* 收集所有 `state.<path>` 出现处 */
const occurrences = [];
for (const [file, src] of Object.entries(sources)) {
  const re = /\bstate\s*\.\s*([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)/g;
  let m;
  while ((m = re.exec(src))) {
    const path_ = m[1].replace(/\s+/g, '');
    const before = src.slice(Math.max(0, m.index - 12), m.index);
    const after = src.slice(m.index + m[0].length, m.index + m[0].length + 4);
    /* 是不是赋值/自增的左边？ */
    const isAssign = /(?:^|[^.\w$])(=|\+=|-=|\*=|\/=)\s*$/.test(before);
    const isIncDec = /\+\+\s*$/.test(before) || /--\s*$/.test(before);
    /* 是不是对象的属性名（`x.state.foo` 里的 `.foo`）？ */
    const isPropName = /\.\s*$/.test(before);
    occurrences.push({
      file, path: path_, isAssign, isIncDec, isPropName,
      at: src.slice(0, m.index).split('\n').length,
      line: src.split('\n')[src.slice(0, m.index).split('\n').length - 1] || ''
    });
  }
}

/* 归一：state.a.b 与 state.a 视为同一个顶层字段 a 的不同深度 */
const topLevel = new Map();
for (const o of occurrences) {
  const top = o.path.split('.')[0];
  if (!topLevel.has(top)) topLevel.set(top, []);
  topLevel.get(top).push(o);
}

const results = [];
for (const [top, list] of [...topLevel.entries()].sort()) {
  const writes = list.filter(o => o.isAssign && !o.isPropName);
  const incdecs = list.filter(o => o.isIncDec && !o.isPropName);
  const reads = list.filter(o => !o.isAssign && !o.isIncDec && !o.isPropName);
  /* 只报「有写、有写也有读、但读的都只是深层读取」的情况太细，
   * 这里报更粗但更实的一条：**完全没有独立读取**的字段。 */
  if (writes.length === 0 && incdecs.length === 0) continue;
  if (reads.length === 0) {
    results.push({top, writes: writes.length, incdecs: incdecs.length, sites: writes.concat(incdecs).slice(0, 4)});
  }
}

console.log('=== 全仓「写了但没有任何一处读」的 state 字段 ===\n');
if (!results.length) {
  console.log('（没有）');
} else {
  for (const r of results) {
    console.log(`${r.top}  (写 ${r.writes} 处，自增 ${r.incdecs} 处)`);
    r.sites.forEach(s => {
      console.log(`    ${s.file}:${s.at}  ${s.line.trim().slice(0, 96)}`);
    });
  }
}

/* 另一类：读法存在，但读的字段名跟写的不一致（拼写错 / 改名忘了改读法） */
console.log('\n=== 疑似「写 A 读 B」的孤儿字段 ===\n');
const counterStateFields = new Set();
for (const o of occurrences) {
  if (o.path.startsWith('counterState.')) counterStateFields.add(o.path.slice('counterState.'.length));
}
const csList = [...counterStateFields].sort();
console.log('counterState.* 出现过的字段：');
console.log('  ' + csList.join(', '));

console.log('\n结论：以上字段若无「写」标记，说明它们是只读的死字段。');
