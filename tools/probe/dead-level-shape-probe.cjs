/* 探针：找「等级是死维度」的通用形状。
 *
 * D71、D72 是同一个形状：
 *   设施有 installCost / upgradeCost（有等级），
 *   但结算某处**只看 installed，不看 level**。
 *
 * 这一轮不看文案，直接看**代码形状**：
 *   找出所有读 fixedSlots 里某个 slot.level 的地方，
 *   再找出所有读同一个 slot 但**不读 level** 的地方，
 *   然后判断：后者是不是某个应该随等级变的效果。
 *
 * 具体做法：
 *   对每个 slot key，列出
 *     · 读了 level 的位置（等级起作用）
 *     · 没读 level 的位置（等级可能不起作用）
 *
 * 用法：node tools/probe/dead-level-shape-probe.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const files = [
  'src/wasteland-core.js',
  'src/wasteland-shop.js',
  'src/wasteland-ui.js',
  'src/wasteland-npc.js'
];

function stripComments(text) {
  let out = '', i = 0;
  const n = text.length;
  let quote = null;
  while (i < n) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\') { out += text[i + 1] || ''; i += 2; continue; }
      if (ch === quote) quote = null;
      i++; continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i++; continue; }
    if (ch === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i++;
      }
      i += 2; continue;
    }
    out += ch; i++;
  }
  return out;
}

/* 找出「含有 level 这个标识符」的函数体。 */
function findFunctions(src) {
  const out = [];
  const re = /function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1];
    const start = m.index;
    /* 粗略找函数结束：数花括号 */
    let depth = 0, i = src.indexOf('{', start);
    const bodyStart = i;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') { depth--; if (depth === 0) break; }
    }
    out.push({name: name, start: start, body: src.slice(bodyStart, i + 1), line: src.slice(0, start).split('\n').length});
  }
  return out;
}

console.log('══ 探针：等级是死维度的通用形状 ══');
console.log('');

const allFuncs = [];
files.forEach(f => {
  const src = stripComments(fs.readFileSync(path.join(root, f), 'utf8'));
  findFunctions(src).forEach(fn => allFuncs.push(Object.assign({file: f}, fn)));
});

console.log('全仓函数数: ' + allFuncs.length);
console.log('');

/* 找出同时含 slot.level 与 slot.xxx 但不读 level 的函数。 */
const findings = [];
allFuncs.forEach(fn => {
  /* 找这个函数里被读到的所有 slot key */
  const slotRe = /_slot\(\s*'([a-z_]+)'\s*\)|fixedSlots\.([a-z_]+)/g;
  const keys = new Set();
  let m;
  while ((m = slotRe.exec(fn.body))) {
    const k = m[1] || m[2];
    if (k) keys.add(k);
  }
  if (!keys.size) return;

  keys.forEach(k => {
    const usesLevel = new RegExp('level').test(fn.body);
    const mentionsSlot = new RegExp(k).test(fn.body);
    if (usesLevel || !mentionsSlot) return;
    findings.push({
      file: fn.file, func: fn.name, line: fn.line, key: k,
      snippet: fn.body.replace(/\s+/g, ' ').slice(0, 160)
    });
  });
});

console.log('读了某个 slot 但没读 level 的函数：' + findings.length);
console.log('');
findings.forEach(f => {
  console.log('  ' + f.file + ':' + f.line + ' ' + f.func + '()  → slot=' + f.key);
  console.log('     ' + f.snippet);
  console.log('');
});
