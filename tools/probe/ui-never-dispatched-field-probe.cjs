/* 探针 D92：界面读的字段，商店**从来不填** —— 死字段的镜像。
 *
 * D91 抓的是「界面自己算了一个数」（抄了一份口径）。
 * 这一把抓的是反面：**界面在等一个商店从来不给的数**，
 * 于是那一行永远是「拿不到就不显示」——
 * 玩家永远看不到那条本该看到的信息。
 *
 * 做法：
 *   1. 扫 ui.js 里所有 `s.<字段>` / `d.<字段>` / `data.<字段>` 的读取；
 *   2. 扫 shop.js 里所有 **写** 这些字段的地方（`xxx:` 字面量 / `xxx =`）；
 *   3. 差集 —— 界面读了、但商店从没写过的字段。
 *
 * 跑法：node tools/probe/ui-never-dispatched-field-probe.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const npcSrc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
}
const uiCode = stripComments(uiSrc);
const shopCode = stripComments(shopSrc);
const npcCode = stripComments(npcSrc);
const coreCode = stripComments(coreSrc);

/* ── 一、界面读了哪些字段 ─────────────────────────────────── */
console.log('=== [一] 界面读的字段 ===\n');

/* 界面里的数据来源变量名。 */
const SOURCES = ['s', 'd', 'data', 'mkt', 'guide', 'o', 'p', 'trip', 'cs'];
const reads = new Map();   /* field -> [上下文] */
for (const src of SOURCES) {
  const re = new RegExp('\\b' + src + '\\.([A-Za-z_][A-Za-z0-9_]*)', 'g');
  let m;
  while ((m = re.exec(uiCode))) {
    const f = m[1];
    if (!reads.has(f)) reads.set(f, []);
    if (reads.get(f).length < 3) {
      reads.get(f).push(src + '.' + f);
    }
  }
}
/* 排除明显的 DOM / 语言内建。 */
const IGNORE = new Set(['length', 'className', 'style', 'dataset', 'attributes',
  'textContent', 'innerHTML', 'children', 'value', 'checked', 'disabled', 'tag',
  'parentNode', 'nodeType', 'name', 'id', 'type', 'classList', 'appendChild',
  'removeChild', 'setAttribute', 'getAttribute', 'addEventListener', 'querySelector',
  'querySelectorAll', 'remove', 'focus', 'click', 'scrollTop', 'scrollHeight',
  'parentElement', 'firstChild', 'lastChild', 'nextSibling', 'previousSibling',
  'getBoundingClientRect', 'offsetWidth', 'offsetHeight', 'title', 'href',
  'closest', 'matches', 'contains', 'insertBefore', 'replaceChild', 'cloneNode',
  'normalize', 'splitText', 'hasChildNodes', 'childNodes', 'ownerDocument',
  'defaultValue', 'placeholder', 'max', 'min', 'step', 'pattern', 'readOnly',
  'tabIndex', 'role', 'lang', 'dir', 'hidden', 'spellcheck', 'autocomplete',
  'start', 'end', 'source', 'files', 'form', 'labels', 'options', 'selectedIndex',
  'toLocaleString', 'toFixed', 'toString', 'trim', 'split', 'map', 'filter',
  'forEach', 'reduce', 'slice', 'join', 'indexOf', 'push', 'concat', 'sort',
  'length', 'hasOwnProperty', 'toUpperCase', 'toLowerCase', 'replace', 'match',
  'test', 'exec', 'keys', 'values', 'entries', 'assign', 'freeze', 'fromEntries']);

const candidates = [...reads.keys()].filter(f => !IGNORE.has(f));
console.log('界面读了 ' + candidates.length + ' 个字段');

/* ── 二、商店 / npc / core 写没写过 ─────────────────────────── */
console.log('\n=== [二] 界面读了但全仓从来没写过的字段 ===\n');

function writtenAnywhere(field) {
  /* 字面量写法：`field:` 或 `field =` 或 `'field'` */
  const re = new RegExp('\\b' + field + '\\s*[:=]', 'g');
  if (re.test(shopCode) || re.test(npcCode) || re.test(coreCode)) return true;
  /* 引号形式：`'field'`（比如 Object.assign({}, x, {'field': 1})） */
  const re2 = new RegExp("['\"]" + field + "['\"]\\s*:", 'g');
  return re2.test(shopCode) || re2.test(npcCode) || re2.test(coreCode);
}

const orphans = [];
for (const f of candidates) {
  if (!writtenAnywhere(f)) orphans.push(f);
}
if (!orphans.length) {
  console.log('（没有孤儿字段）');
} else {
  orphans.forEach(f => {
    console.log('  · ' + f + '   ← 界面在读：' + reads.get(f).join(', '));
  });
}

/* ── 三、界面上「拿不到就不显示」的地方 ─────────────────────── */
console.log('\n=== [三] 界面里「拿不到就不显示」的分叉（可能是永不显示的行）===\n');

const guardPattern = /(\w+)\s*!=\s*null\s*&&\s*(\w+)\s*!=\s*null/g;
let gm;
const guards = new Map();
while ((gm = guardPattern.exec(uiCode))) {
  const key = gm[0];
  if (!guards.has(key)) guards.set(key, []);
  guards.get(key).push(gm.index);
}
guards.forEach((idxs, key) => {
  console.log('  ' + key + '  （' + idxs.length + ' 处）');
});

/* ── 四、界面里所有 `|| 1` / `|| 0` / `|| 10` 之类的兜底 ─────── */
console.log('\n=== [四] 界面里的兜底常量（拿不到就填一个数）===\n');

const fallbackPattern = /\|\|\s*([0-9]+(?:\.[0-9]+)?)\b/g;
let fm;
const fallbacks = new Map();
while ((fm = fallbackPattern.exec(uiCode))) {
  const v = fm[1];
  if (!fallbacks.has(v)) fallbacks.set(v, []);
  fallbacks.get(v).push(fm.index);
}
[...fallbacks.entries()].sort((a, b) => b[1].length - a[1].length).forEach(([v, idxs]) => {
  if (idxs.length < 2) return;
  console.log('  || ' + v + '   （' + idxs.length + ' 处）');
  idxs.slice(0, 4).forEach(i => {
    const line = uiCode.slice(i - 70, i + 40).replace(/\s+/g, ' ');
    console.log('      …' + line + '…');
  });
});

console.log('\n=== 收口 ===');
console.log('当前: 界面读的字段 vs 全仓写过的字段');
console.log('结果: 上面三类候选 —— ① 界面读但没人写 ② 永不下发的守卫 ③ 兜底常量');
console.log('下一步: 挑最强的那个，做成 SSOT 下发');
