/* 探针 D75：界面上写死的数字常量，在核心逻辑里也有一份
 *
 * 这类问题在 D71/D72/D73/D74 里反复出现：
 * 机制在一处算，界面在另一处写死一句话/一个数，
 * 机制改了，界面没跟上 → 玩家看到假话。
 *
 * 做法：
 *   1. 抓 src/*.js 里所有 `Math.min(x, N)` / `Math.max(x, N)` /
 *      `> N` / `< N` / `>= N` / `<= N` 形式的裸数字阈值
 *   2. 按数字分组，看同一个数字在几个文件里都当阈值用
 *   3. 同一个数字在两个以上文件里出现 → 人工核对是不是同一个含义
 *
 * 只报「同一个裸数字在 >= 2 个文件里当阈值」，
 * 且排除 0/1/2/10/100 这种几乎必然巧合的常见值。
 *
 * 用法：node tools/probe/threshold-divergence.cjs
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

const COMMON = new Set([0, 1, 2, 3, 4, 5, 10, 12, 24, 30, 50, 100, 1000]);

/* 数字 -> {file: [loc]} */
const T = new Map();

/* 阈值形态：比较符后跟裸数字，或 Math.min/max 的第二个参数 */
const RE = /(?:Math\.(?:min|max)\s*\([^,()]+,\s*(-?\d+(?:\.\d+)?)\s*\)|(?:>=|<=|>|<|==)\s*(-?\d+(?:\.\d+)?))/g;

SRC.forEach(function (f) {
  const code = sc(fs.readFileSync(path.join(root, f), 'utf8')).split(/\r?\n/);
  code.forEach(function (l, i) {
    const t = l.trim();
    if (/^\s*(var|let|const)\s+[A-Za-z_]/.test(t)) return; /* 局部常量定义不算阈值 */
    let m;
    RE.lastIndex = 0;
    while ((m = RE.exec(l))) {
      const raw = m[1] != null ? m[1] : m[2];
      const num = Number(raw);
      if (!isFinite(num)) continue;
      if (COMMON.has(num)) continue;
      if (!T.has(num)) T.set(num, new Map());
      const mm = T.get(num);
      if (!mm.has(f)) mm.set(f, []);
      mm.get(f).push(i + 1 + '  ' + t.slice(0, 100));
    }
  });
});

console.log('══ 探针 D75：跨文件重复出现的裸阈值 ══');
console.log('');

let n = 0;
T.forEach(function (files, num) {
  if (files.size < 2) return;
  n++;
  console.log('  阈值 ' + num + '   出现在 ' + files.size + ' 个文件');
  files.forEach(function (locs, f) {
    console.log('      ' + f.replace(/\\/g, '/') + '  (' + locs.length + '处)');
    locs.slice(0, 5).forEach(function (x) { console.log('          ' + x); });
  });
  console.log('');
});
console.log('  共 ' + n + ' 条候选');
