/* 探针 D81（第二版）：按「概率判定点」精确扫描。
 *
 * 第一版按字段名做差集，47 条候选里九成是误报（`enter`/`getState`/`on`）。
 * 这一版换成更准的切法：
 *
 *   **core 里每一处「掷骰子决定成败」的判定，都对应一个玩家该知道的概率。**
 *   把这些判定点全部挖出来，然后逐个问：
 *     这个数，在 ui 的文本里出现过吗？
 *
 * 判据：
 *   1. 挖出 core 里所有 `Math.random() < X` / `> X` / `<= X` 形式的判定；
 *   2. 挖出 X 的定义来源（常量 / 表达式 / 函数调用）；
 *   3. 找出 core 与 shop 里所有「这个量」的定义处（百分数常量、字段名）；
 *   4. 到 ui 的全部可见文本（拼出来的字符串字面量 + class 名）里查它。
 *
 * 输出：哪些概率判定，玩家在界面上完全看不到。
 */
'use strict';
require('../../tests/lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

/* ══ 一、core 里所有「掷骰子」判定点 ═══════════════════════ */
console.log('═══ 一、core 里的概率判定点 ═══');
const decisions = [];
const DEC_RE = /Math\.random\(\)\s*(<|>|<=|>=)\s*([^;,\)\]]+)/g;
let m;
while ((m = DEC_RE.exec(coreSrc))) {
  const line = coreSrc.slice(0, m.index).split('\n').length;
  decisions.push({line, op: m[1], expr: m[2].trim()});
}
console.log('命中 ' + decisions.length + ' 处判定\n');

/* ══ 二、ui 的全部可见文本 ═══════════════════════════════ */
/* ui 里所有中文串字面量（玩家看得见的字） */
const uiStrings = new Set();
const STR_RE = /'([^'\\\n]{2,})'|"([^"\\\n]{2,})"/g;
while ((m = STR_RE.exec(uiSrc))) {
  const s = m[1] || m[2];
  if (/[\u4e00-\u9fa5]/.test(s)) uiStrings.add(s);
}
console.log('ui 里的中文串字面量：' + uiStrings.size + ' 条');

/* ui 源码全文（用于查标识符） */
const uiAll = uiSrc;

/* ══ 三、逐个判定点追查 ═════════════════════════════════ */
console.log('\n═══ 二、逐个判定点：这个概率玩家看得见吗 ═══\n');

/* 把判定表达式里的标识符挖出来 */
function ids(expr) {
  const out = [];
  const re = /([A-Za-z_$][\w$]*)/g;
  let mm;
  while ((mm = re.exec(expr))) {
    if (['Math', 'random'].indexOf(mm[1]) >= 0) continue;
    out.push(mm[1]);
  }
  return out;
}

/* 找出这个标识符在 core / shop 里对应的常量定义或字段 */
function findDefinition(name) {
  const hits = [];
  const re = new RegExp('(?:var\\s+)?' + name + '\\s*=\\s*([^;\\n]{1,60})', 'g');
  let mm;
  while ((mm = re.exec(coreSrc))) hits.push({file: 'core', text: mm[1].trim()});
  const re2 = new RegExp('(?:var\\s+)?' + name + '\\s*=\\s*([^;\\n]{1,60})', 'g');
  while ((mm = re2.exec(shopSrc))) hits.push({file: 'shop', text: mm[1].trim()});
  return hits;
}

/* 判定点里有没有「已经处理好了可见性」的标记 —— 注释里提到 % 或 概率 */
function nearbyContext(idx, span) {
  const start = Math.max(0, idx - 400);
  const end = Math.min(coreSrc.length, idx + span + 400);
  return coreSrc.slice(start, end);
}

const report = [];
decisions.forEach(function (d) {
  const names = ids(d.expr);
  const defs = [];
  names.forEach(function (n) {
    findDefinition(n).forEach(function (def) {
      defs.push({name: n, file: def.file, text: def.text});
    });
  });
  /* 界面上有没有提到这些名字或它们的数值 */
  const mentioned = names.filter(function (n) {
    return new RegExp('\\b' + n + '\\b').test(uiAll);
  });
  report.push({decision: d, names: names, defs: defs, mentioned: mentioned});
});

report.forEach(function (r) {
  const d = r.decision;
  console.log('core:' + d.line + '  Math.random() ' + d.op + ' ' + d.expr.slice(0, 70));
  if (r.defs.length) {
    r.defs.slice(0, 3).forEach(function (def) {
      console.log('      定义 [' + def.file + '] ' + def.name + ' = ' + def.text.slice(0, 50));
    });
  }
  if (r.mentioned.length) {
    console.log('      ui 提到：' + r.mentioned.join(', '));
  } else {
    console.log('      ui 未提任何标识符');
  }
  console.log('');
});

/* ══ 四、shop 里的概率判定点 ═════════════════════════════ */
console.log('═══ 三、shop 里的概率判定点 ═══\n');
const shopDecisions = [];
const SDEC_RE = /Math\.random\(\)\s*(<|>|<=|>=)\s*([^;,\)\]]+)/g;
while ((m = SDEC_RE.exec(shopSrc))) {
  const line = shopSrc.slice(0, m.index).split('\n').length;
  shopDecisions.push({line, op: m[1], expr: m[2].trim()});
}
console.log('命中 ' + shopDecisions.length + ' 处\n');
shopDecisions.forEach(function (d) {
  const names = ids(d.expr);
  const mentioned = names.filter(function (n) {
    return new RegExp('\\b' + n + '\\b').test(uiAll);
  });
  console.log('shop:' + d.line + '  Math.random() ' + d.op + ' ' + d.expr.slice(0, 70));
  console.log('      ui 提到：' + (mentioned.length ? mentioned.join(', ') : '(无)'));
  console.log('');
});

/* ══ 五、收口 ═════════════════════════════════════════════ */
console.log('═══ 四、收口 ═══');
console.log('core 判定点：' + decisions.length + '，shop 判定点：' + shopDecisions.length);
process.exit(0);
