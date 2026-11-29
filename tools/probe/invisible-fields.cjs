/* 探针：找「状态里存着，但界面从不显示」的字段。
 *
 * D60 挖出来的洞是 state.receivables —— 字段在、值在变、结果在算，
 * 但界面上一片空白。
 *
 * 这条探针专门找同一形状的洞：
 *   · 字段被写了（不是初始值）
 *   · 字段被读到了（有人在算）
 *   · 但界面模块（wasteland-ui.js）从没提过它
 *
 * 只读文件、不改文件 —— 纯诊断。
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');

const SRC = {};
['src/wasteland-core.js', 'src/wasteland-npc.js', 'src/wasteland-ui.js', 'src/wasteland-shop.js']
  .forEach(f => { SRC[f] = fs.readFileSync(path.join(root, f), 'utf8'); });

const UI = SRC['src/wasteland-ui.js'];
const GAME = Object.entries(SRC)
  .map(([f, s]) => `/* ${f} */\n${s}`).join('\n');

/* 界面模块「见过」哪些标识符。 */
const uiTokens = new Set((UI.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || []));
/* 界面里常见的短名（数据字段多用短名）。 */
const UI_SHORT = /[A-Za-z_$][A-Za-z0-9_$]*/g;

/* 找出 shop.js / core.js 里被赋值的属性名。 */
const assigns = new Map();   /* prop -> {writes, files} */
const re = /\b([A-Za-z_$][A-Za-z0-9_$]*)\.([A-Za-z_$][A-Za-z0-9_$]*)\s*(\+\+|--|(?:[+\-*/]?=)(?!=))/g;
Object.entries(SRC).forEach(([f, s]) => {
  let m;
  const r = new RegExp(re.source, 'g');
  while ((m = r.exec(s))) {
    const prop = m[2];
    if (!assigns.has(prop)) assigns.set(prop, {writes: 0, files: new Set()});
    const e = assigns.get(prop);
    e.writes++;
    e.files.add(f);
  }
});

console.log('=== 被写过的属性里，界面模块**完全没提过**的 ===\n');
const rows = [];
for (const [prop, e] of assigns) {
  if (e.writes < 2) continue;                 /* 只写一次的可能是局部变量 */
  if (uiTokens.has(prop)) continue;           /* 界面提过 */
  /* 界面里可能以 s.<prop> 或 data.<prop> 形式出现 —— token 集合已经覆盖。 */
  rows.push({prop, writes: e.writes, files: [...e.files].map(f => f.replace('src/wasteland-', '').replace('.js', ''))});
}
rows.sort((a, b) => b.writes - a.writes).forEach(r => {
  console.log(`  ${String(r.writes).padStart(3)} 写  ${r.prop}   [${r.files.join(', ')}]`);
});

console.log(`\n共 ${rows.length} 个候选（写 ≥2 次，界面 token 里查无此名）。`);
console.log('注意：token 匹配会有假阳性（界面可能用 data.x 或短名别名读它）。');
