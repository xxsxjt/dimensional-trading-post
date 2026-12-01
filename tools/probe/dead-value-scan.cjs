/* 探针 D74-G：算了但没人用 —— 死变量扫描
 *
 * 形状：某个值算出来了、写进某个字段了，
 * 但**没有任何地方读它** —— 于是它对玩家没有任何影响。
 *
 * 这跟 D71/D72 的「死维度」是同一族：
 *   D71 安保的「与损失」是空的
 *   D72 净水器的等级不影响提价
 *   D74-G：算出来的数没人读
 *
 * 做法（保守版）：
 *   1. 在每个源文件里找「赋值给 X 的语句」；
 *   2. 找「读 X 的语句」（排除赋值自身、排除注释）；
 *   3. 读的地方为 0 → 报告为候选。
 *
 * 误报肯定有（局部变量、回调参数、导出的 API），
 * 所以这份表是**人工核对清单**，不是判决书。
 *
 * 用法：node tools/probe/dead-value-scan.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const SRC = ['src/wasteland-core.js', 'src/wasteland-shop.js', 'src/wasteland-ui.js', 'src/wasteland-npc.js'];

console.log('══ 探针 D74-G：算了但没人用 ══');
console.log('');

function stripComments(src) {
  /* 粗略去掉 // 和 /* *\/ */
  return src
    .replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); })
    .replace(/(^|[^:])\/\/[^\n]*/g, function (m, p1) { return p1 + ' '.repeat(m.length - p1.length); });
}

const REPORT = [];

for (const f of SRC) {
  const rel = f.replace(/\\/g, '/');
  const raw = fs.readFileSync(path.join(root, f), 'utf8');
  const lines = raw.split(/\r?\n/);
  const code = stripComments(raw);
  const codeLines = code.split(/\r?\n/);

  /* 只看「挂在 state 上的字段」—— 那些本该对玩家有影响的 */
  const stateFields = new Map();
  codeLines.forEach(function (l, i) {
    /* state.X = ... / cs.X = ... / auc.X = ... */
    const m = /\b(?:state|cs|auc|m|s|o|rep|rec)\.([A-Za-z_][A-Za-z0-9_]*)\s*=\s*[^=]/.exec(l);
    if (m) {
      const key = m[1];
      if (!stateFields.has(key)) stateFields.set(key, []);
      stateFields.get(key).push(i + 1);
    }
  });

  stateFields.forEach(function (writeLines, name) {
    /* 读：出现 X 但不是 X = */
    let reads = 0;
    const readLines = [];
    codeLines.forEach(function (l, i) {
      const re = new RegExp('\\.' + name + '\\b', 'g');
      const matches = l.match(re);
      if (!matches) return;
      /* 排除纯赋值行 */
      const assignOnly = new RegExp('^\\s*(?:var\\s+|let\\s+|const\\s+)?[^=;]*\\.' + name + '\\s*=[^=]');
      if (assignOnly.test(l) && !/[\+\-\*\/]=/.test(l)) return;
      /* 排除比较：X === / X == 之类不算「读」？算读。 */
      reads += matches.length;
      readLines.push(i + 1);
    });
    if (reads === 0) {
      REPORT.push({file: rel, name: name, writes: writeLines});
    }
  });
}

console.log('【一】写在状态上、但全仓读不到的地方');
console.log('');
if (!REPORT.length) {
  console.log('  （没有候选）');
} else {
  REPORT.forEach(function (r) {
    console.log('  ' + r.file + '  .' + r.name + '   写在 ' + r.writes.join(', '));
  });
  console.log('  共 ' + REPORT.length + ' 条候选');
}
console.log('');

/* 第二组：字段是不是根本没人**写**（那更怪 —— 读的是别处） */
console.log('【二】反向：被读了很多次、但本文件没写的字段（跨文件状态）');
console.log('');
const ALL = SRC.map(function (f) {
  return {file: f.replace(/\\/g, '/'), code: stripComments(fs.readFileSync(path.join(root, f), 'utf8'))};
});
ALL.forEach(function (src) {
  const names = new Map();
  src.code.split(/\r?\n/).forEach(function (l, i) {
    const m = /\.(?:state|cs|auc)\.([A-Za-z_][A-Za-z0-9_]*)/.exec(l);
    if (m) {
      if (!names.has(m[1])) names.set(m[1], []);
      names.get(m[1]).push(i + 1);
    }
  });
  names.forEach(function (ls, n) {
    if (ls.length < 3) return;
    /* 写在哪 */
    const writes = ALL.filter(function (o) {
      return o.file !== src.file && new RegExp('\\.' + n + '\\s*=[^=]').test(o.code);
    });
    if (!writes.length) {
      console.log('  ' + src.file + '  .' + n + '  读 ' + ls.length + ' 次，写的地方：没有');
      console.log('      首次出现在 ' + src.file + ':' + ls[0]);
    }
  });
});
