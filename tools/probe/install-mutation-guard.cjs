/* 给所有变异测试套件装上「退出必还原」的看门狗。
 *
 * 做法极简：在每个套件的顶部加一行 require。
 * 不动任何套件的逻辑 —— 只加一行保险。
 *
 * 用法：node tools/probe/install-mutation-guard.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const dir = path.join(root, 'tests');
const files = fs.readdirSync(dir)
  .filter(f => f.endsWith('.cjs') && f.includes('mutation'));

let changed = 0, skipped = 0;
files.forEach(f => {
  const p = path.join(dir, f);
  const t = fs.readFileSync(p, 'utf8');
  if (t.indexOf('mutation-guard.cjs') >= 0) { skipped++; return; }
  /* 插在 'use strict'; 之后（如果有的话），否则插在文件开头。
   * 放在 'use strict' 之后是为了不破坏严格模式的语义。 */
  const strictRe = /^(?:'use strict';|"use strict";)\r?\n/m;
  let out;
  if (strictRe.test(t)) {
    out = t.replace(strictRe, m => m + "require('./lib/mutation-guard.cjs');\n");
  } else {
    out = "require('./lib/mutation-guard.cjs');\n" + t;
  }
  fs.writeFileSync(p, out, 'utf8');
  changed++;
});

console.log('已给 ' + changed + ' 个变异套件装上看门狗（跳过 ' + skipped + ' 个已装的）');
console.log('变异套件总数: ' + files.length);
