/* 探针：找「影响结果但玩家看不见」的字段。
 *
 * D60 的洞是「玩家看不见自己欠条」。
 * 这一条探针找同一形状的洞：
 *   字段参与了计算（影响结果）→ 但界面模块从没提过它。
 *
 * 与 invisible-fields 的区别：
 *   那个探针查「写了没人读」；
 *   这个探针查「读了、算了，但界面不显示」。
 *
 * 只读文件、不改文件 —— 纯诊断。
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');

const FILES = ['src/wasteland-core.js', 'src/wasteland-npc.js', 'src/wasteland-ui.js', 'src/wasteland-shop.js'];
const SRC = {};
FILES.forEach(f => { SRC[f] = fs.readFileSync(path.join(root, f), 'utf8'); });

/* 界面模块见过的标识符。 */
const UI = SRC['src/wasteland-ui.js'];
const uiTokens = new Set(UI.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || []);

/* 找「被读进计算」的标识符：
 * 出现在算术表达式、比较、函数实参里的局部变量或属性。 */
const compute = [];
FILES.forEach(f => {
  if (f === 'src/wasteland-ui.js') return;
  const src = SRC[f];
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*')) return;
    /* 抓 .prop 出现在算式/比较里的。 */
    const re = /\.([A-Za-z_$][A-Za-z0-9_$]*)/g;
    let m;
    while ((m = re.exec(t))) {
      const prop = m[1];
      if (uiTokens.has(prop)) continue;
      /* 只关心「参与了表达式」的行（不是纯赋值）。 */
      if (/^\w[\w.]*\s*=[^=]/.test(t) && !/[+\-*/<>]=|Math\.|parseInt|parseFloat/.test(t)) continue;
      compute.push({file: f, line: i + 1, prop, text: t});
    }
  });
});

/* 聚合：每个 prop 参与计算的次数。 */
const agg = new Map();
compute.forEach(c => {
  if (!agg.has(c.prop)) agg.set(c.prop, {count: 0, sample: c});
  agg.get(c.prop).count++;
});

const rows = [...agg.entries()]
  .filter(([p, v]) => v.count >= 3)
  .sort((a, b) => b[1].count - a[1].count);

console.log('=== 参与计算（≥3 次）但界面模块从没提过的属性 ===\n');
rows.slice(0, 40).forEach(([p, v]) => {
  console.log(`  ${String(v.count).padStart(3)} 次  ${p}`);
  console.log(`        ${v.sample.file}:${v.sample.line}  ${v.sample.text.slice(0, 90)}`);
});
