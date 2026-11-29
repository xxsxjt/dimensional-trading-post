/* 探针：找「写了但没人读」的状态字段。
 *
 * 方法：在每个模块里找出本地状态变量的真实名字（`var state = ...` 之类），
 * 再统计「属性读取」（读）与「属性赋值」（写）。
 *
 * 只读文件、不改文件 —— 纯诊断。
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');

const FILES = [
  'src/wasteland-core.js',
  'src/wasteland-npc.js',
  'src/wasteland-ui.js',
  'src/wasteland-shop.js',
].filter(f => fs.existsSync(path.join(root, f)));

const SRC = {};
FILES.forEach(f => { SRC[f] = fs.readFileSync(path.join(root, f), 'utf8'); });

/* 每个模块里的状态变量名。 */
function stateVars(src) {
  const names = new Set();
  const re = /(?:var|let|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:\{\}|\[\]|null|state|createState|makeState|newState)/g;
  let m;
  while ((m = re.exec(src))) names.add(m[1]);
  return names;
}

/* 属性读取：<var>.<prop> 后面**不**跟着 = / += / ++ 等。 */
function countProps(varName) {
  const reads = {};
  const writes = {};
  FILES.forEach(f => {
    const src = SRC[f];
    const re = new RegExp('\\b' + varName + '\\.([A-Za-z_$][A-Za-z0-9_$]*)', 'g');
    let m;
    while ((m = re.exec(src))) {
      const prop = m[1];
      /* 往后看这个属性后面紧跟什么。 */
      const after = src.slice(m.index + m[0].length, m.index + m[0].length + 3);
      const isWrite = /^\s*(=[^=]|\+\+|--|\+=|-=|\*=|\/=)/.test(after);
      if (isWrite) writes[prop] = (writes[prop] || 0) + 1;
      else reads[prop] = (reads[prop] || 0) + 1;
    }
  });
  return {reads, writes};
}

const report = {};
FILES.forEach(f => {
  const vars = stateVars(SRC[f]);
  vars.forEach(v => {
    const {reads, writes} = countProps(v);
    const keys = new Set([...Object.keys(reads), ...Object.keys(writes)]);
    keys.forEach(k => {
      const key = f.replace('src/wasteland-', '').replace('.js', '') + '.' + k;
      if (!report[key]) report[key] = {reads: 0, writes: 0, files: new Set()};
      report[key].reads += reads[k] || 0;
      report[key].writes += writes[k] || 0;
      if (reads[k]) report[key].files.add(f);
    });
  });
});

const rows = Object.entries(report)
  .map(([k, v]) => ({k, reads: v.reads, writes: v.writes, files: [...v.files]}))
  .sort((a, b) => a.reads - b.reads || a.k.localeCompare(b.k));

console.log('=== 读 0 次的字段（写了没人消费）===\n');
rows.filter(r => r.reads === 0).forEach(r => {
  console.log(`  ${r.k}  写 ${r.writes}`);
});

console.log('\n=== 读 1 次的字段（几乎没人消费）===\n');
rows.filter(r => r.reads === 1).forEach(r => {
  console.log(`  ${r.k}  写 ${r.writes}`);
});

console.log('\n=== 读 2~3 次 ===\n');
rows.filter(r => r.reads >= 2 && r.reads <= 3).forEach(r => {
  console.log(`  ${r.k}  写 ${r.writes}`);
});
