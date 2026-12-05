/* 探针 D91：找**界面上自己重算一遍**的数 ——
 * 也就是「结算用的口径」与「界面显示的口径」分叉的地方。
 *
 * D88 / D89 / D90 都是这一类：
 *   · D88：复核体力代价 —— 界面写死 8，结算用 8/14/20；
 *   · D89：体力余额与恢复量 —— 界面从来没有这个数；
 *   · D90：拍卖最低加价 —— 界面自己算 (currentBid + minIncrement)。
 *
 * 这一类洞的形状是：**一个被下发的数，在界面里又被重新算了一遍**，
 * 或者**根本没有出现**。
 *
 * 跑法：node tools/probe/ui-recomputed-number-scan-probe.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
}
const uiCode = stripComments(uiSrc);

console.log('=== D91 探针：界面上自己重算的数 ===\n');

/* ── 一、UI 里所有「a + b」形式的算术 ───────────────────── */
console.log('[一] 界面里的算术（自己重算的候选）');
const arith = [];
const lines = uiCode.split('\n');
lines.forEach(function (line, i) {
  /* 找出「变量 + 变量」或「变量 + 数字」的表达式 */
  const m = line.match(/(?:var\s+)?(\w+)\s*=\s*([\w.()\[\]']+)\s*([+\-*])\s*([\w.()\[\]']+)/);
  if (!m) return;
  if (/Math\.(round|floor|ceil|abs|max|min)/.test(line)) return;
  arith.push({line: i + 1, text: line.trim().slice(0, 130)});
});
console.log('  候选 ' + arith.length + ' 条：');
arith.forEach(function (a) {
  console.log('    L' + a.line + ': ' + a.text);
});

/* ── 二、UI 里读到的、但 shop 从没下发的字段名 ───────────── */
console.log('\n[二] 界面读的字段名里，shop 从没下发的');
/* 把 UI 里 s.xxx / item.xxx / data.xxx 的字段名收集起来 */
const uiFields = new Set();
const fieldRe = /\b(?:s|item|data|d|o|state)\.([a-zA-Z_][a-zA-Z0-9_]*)/g;
let m;
while ((m = fieldRe.exec(uiCode)) !== null) uiFields.add(m[1]);
/* shop 下发时用到的字段名 */
const shopFields = new Set();
const shopRe = /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:/gm;
while ((m = shopRe.exec(shopSrc)) !== null) shopFields.add(m[1]);
/* core 里的字段名也算 */
const coreRe = /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:/gm;
while ((m = coreRe.exec(coreSrc)) !== null) coreFields.add(m[1]);
const suspects = [...uiFields].filter(function (f) {
  if (shopFields.has(f) || coreFields.has(f)) return false;
  /* 排除明显的 DOM / 通用名 */
  if (/^(tag|class|style|id|type|name|value|text|children|appendChild|length|slice|join|push|map|filter|forEach|indexOf|toFixed|toLocaleString|min|max|now|today|step|key|label|icon|category|qty|price|amount|desc|title|html|innerHTML|owner|data)$/.test(f)) return false;
  return true;
});
console.log('  ' + suspects.length + ' 个候选：');
suspects.forEach(function (f) {
  const inUi = uiCode.split('.' + f).length - 1;
  console.log('    ' + f + '  (界面用了 ' + inUi + ' 次)');
});

/* ── 三、shop 里下发的、界面里从没读的字段 ───────────────── */
console.log('\n[三] shop 下发了但界面从没读的（可能是死数据）');
const shopOnly = [...shopFields].filter(function (f) {
  if (uiFields.has(f)) return false;
  if (/^(type|value|key|id|label|name|title|desc|icon|text|href|src|class|style|data|items|slots|rows|cols|tags|categories|effects|damage|durability|price|qty|weight|bulk|count|amount|currency|owner|locale|note|reason|kind|role|status|phase|tier|rarity|quality|origin|genuine|brand|purity|weight|volume|expiry)$/.test(f)) return false;
  if (f.length < 4) return false;
  if (/^[a-z]/.test(f) === false) return false;
  return true;
});
console.log('  ' + shopOnly.length + ' 个候选（挑出像「口径」的）：');
shopOnly.filter(function (f) {
  return /cost|price|cap|max|min|limit|rate|chance|odds|ratio|coef|mult|bonus|penalt|tax|fee|day|round|stam|heal|recover|amount|total|escrow|bid|increment|increment/i.test(f);
}).forEach(function (f) {
  console.log('    ' + f);
});

/* ── 四、界面里写死的数字（可能是抄了一份口径） ───────────── */
console.log('\n[四] 界面里出现在「数值上下文」的字面量');
const lit = [];
lines.forEach(function (line, i) {
  if (/^\s*\*/.test(line)) return;
  const mm = line.match(/([一-鿿][^'"]{0,12}?)(\d+)/);
  if (!mm) return;
  if (/(lvl|level|id|tier|index|row|col|px|ms|rgba|#|0x)/i.test(line)) return;
  lit.push({line: i + 1, text: line.trim().slice(0, 120)});
});
console.log('  ' + lit.length + ' 条：');
lit.slice(0, 40).forEach(function (l) {
  console.log('    L' + l.line + ': ' + l.text);
});

console.log('\n=== 收口 ===');
console.log('当前: 找界面自己重算 / 根本没出现的数');
console.log('下一步: 逐条看哪一条是玩家真正会踩的');
