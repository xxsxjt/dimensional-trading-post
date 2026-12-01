/* 探针 D75：同名配置键在两处定义，但值不一样 —— 口径分叉
 *
 * 上一把扫「读多写少」是死的，这一把换个角度：
 * **同一个键名在两个文件里各自定义了一份，取值却不同。**
 *
 * 这类东西在游戏里特别阴：
 *   一处是「真算的」，一处是「写着好听的」，两处永远对不上。
 *   玩家看到的数（文案/标签/预估）跟实际结算的数不是一个来源。
 *
 * 做法：
 *   1. 把每个文件里的「对象字面量键 -> 字面量值」抽出来
 *   2. 同一个键出现在 >= 2 个文件里，且值不同 → 候选
 *
 * 只抓值是纯字面量（数字/字符串/布尔）的情况 ——
 * 那种最硬，不会有「因为上下文不同所以不一样」的辩解。
 *
 * 用法：node tools/probe/dup-key-divergence.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const SRC = ['src/wasteland-core.js', 'src/wasteland-shop.js', 'src/wasteland-ui.js', 'src/wasteland-npc.js'];

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); })
    .replace(/(^|[^:'"])\/\/[^\n]*/g, function (m, p1) { return p1 + ' '.repeat(m.length - p1.length); });
}

/* 键 -> 值 -> [{file,line,text}] */
const TABLE = new Map();

function rec(key, val, file, line, text) {
  if (!TABLE.has(key)) TABLE.set(key, new Map());
  const m = TABLE.get(key);
  if (!m.has(val)) m.set(val, []);
  m.get(val).push({file: file, line: line, text: text});
}

/* 对象字面量里的键：前面是 `{` 或 `,`，值是字面量 */
const KEY_RE = /(?:^|[{,])\s*([A-Za-z_][A-Za-z0-9_]{2,})\s*:\s*(?:-?\d+(?:\.\d+)?|'[^']*'|"[^"]*"|true|false)\s*(?=[,;}])/g;

SRC.forEach(function (f) {
  const raw = fs.readFileSync(path.join(root, f), 'utf8');
  const code = stripComments(raw).split(/\r?\n/);
  code.forEach(function (l, i) {
    const t = l.trim();
    let m;
    KEY_RE.lastIndex = 0;
    while ((m = KEY_RE.exec(l))) {
      rec(m[1], m[2], f.replace(/\\/g, '/'), i + 1, t);
    }
  });
});

const CAND = [];
TABLE.forEach(function (vals, key) {
  if (vals.size < 2) return;
  const files = new Set();
  vals.forEach(function (locs) { locs.forEach(function (x) { files.add(x.file); }); });
  /* 只关心「跨文件」的分叉 —— 同文件里两个表用同名键是正常的多表结构 */
  if (files.size < 2) return;
  const all = [];
  vals.forEach(function (locs, v) { all.push({v: v, locs: locs}); });
  CAND.push({key: key, vals: all, files: Array.from(files)});
});

console.log('══ 探针 D75：同名键跨文件取值分叉 ══');
console.log('');

/* 先按「同文件内已有定义」过滤掉显式分层的键：
 * 比如 TIER1/TIER2 这类本就该不同的表。 */
CAND.sort(function (a, b) { return b.vals.length - a.vals.length; });

let shown = 0;
CAND.forEach(function (c) {
  /* 每个值都得至少出现在 2 个地方才算「真实冲突」 */
  const real = c.vals.filter(function (v) { return v.locs.length >= 2; });
  if (real.length < 2) return;
  shown++;
  console.log('  键 ' + c.key + '  →  ' + real.length + ' 个互相冲突的值');
  real.forEach(function (v) {
    console.log('      值 ' + v.v + '   (' + v.locs.length + ' 处)');
    v.locs.slice(0, 4).forEach(function (x) {
      console.log('          ' + x.file + ':' + x.line + '  ' + x.text.slice(0, 100));
    });
  });
  console.log('');
});
console.log('  共 ' + shown + ' 条分叉候选');
