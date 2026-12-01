/* 探针 D75：同一个量在两处被取整，取整方式却不同
 *
 * 经济游戏里最阴的一类 bug：**展示值和结算值差 1**。
 *
 *   界面说「需要 ¤300」  →  Math.ceil
 *   实际结算扣了 ¤301  →  Math.round
 *
 * 玩家怎么算都对不上，最后只会觉得「这游戏算错了」。
 *
 * 做法：
 *   1. 抓出所有 `Math.floor/ceil/round(<expr>)`
 *   2. 把 <expr> 归一（去空白），同一 expr 在不同地方用了不同的取整函数 → 候选
 *   3. 只保留「跨文件」和「同文件不同位置」都报出来，人工核对
 *
 * 用法：node tools/probe/rounding-divergence.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const SRC = ['src/wasteland-core.js', 'src/wasteland-shop.js', 'src/wasteland-ui.js', 'src/wasteland-npc.js'];

function sc(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); })
    .replace(/(^|[^:'"])\/\/[^\n]*/g, function (m, p) { return p + ' '.repeat(m.length - p.length); });
}

/* expr -> {floor:[], ceil:[], round:[]} */
const T = new Map();
const FN = ['floor', 'ceil', 'round'];
const RE = new RegExp('Math\\.(' + FN.join('|') + ')\\s*\\(([^()]{1,80})\\)', 'g');

SRC.forEach(function (f) {
  const code = sc(fs.readFileSync(path.join(root, f), 'utf8')).split(/\r?\n/);
  code.forEach(function (l, i) {
    let m;
    RE.lastIndex = 0;
    while ((m = RE.exec(l))) {
      const fn = m[1];
      const expr = m[2].replace(/\s+/g, '');
      if (!expr) continue;
      if (!T.has(expr)) T.set(expr, {floor: [], ceil: [], round: []});
      T.get(expr)[fn].push(f.replace(/\\/g, '/') + ':' + (i + 1) + '  ' + l.trim().slice(0, 100));
    }
  });
});

console.log('══ 探针 D75：同一表达式、取整方式不同 ══');
console.log('');

let n = 0;
T.forEach(function (v, expr) {
  const used = FN.filter(function (f) { return v[f].length > 0; });
  if (used.length < 2) return;
  n++;
  console.log('  表达式: ' + expr);
  used.forEach(function (f) {
    console.log('      Math.' + f + '  (' + v[f].length + '处)');
    v[f].slice(0, 4).forEach(function (x) { console.log('          ' + x); });
  });
  console.log('');
});
console.log('  共 ' + n + ' 条候选');
