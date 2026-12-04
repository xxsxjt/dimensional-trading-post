/* 给所有**普通**测试套件装上「读者闸门」。
 *
 * 为什么要装（看门狗 v5）：
 *
 *   变异套件在原地改 src/。普通测试套件要是同一时刻读 src/，
 *   读到的就是**变异版** —— 整片套件假失败。
 *
 *   实测症状：`npm run audit:verify` 报 fail=21，
 *   21 个互不相关的套件全红；单独一个一个跑又全是绿的。
 *
 *   装上闸门之后：读者读 src/ 之前先登记，再确认没有变异者占着锁，
 *   有就等它做完。互不相关的套件就不会再互相踩。
 *
 * **变异**套件不装 —— 它们由 mutation-guard.cjs 负责，
 * 而且它们必须能读到变异版源码（那正是判定现场）。
 *
 * 用法：node tools/probe/install-read-gate.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const dir = path.join(root, 'tests');
const files = fs.readdirSync(dir)
  .filter(f => f.endsWith('.cjs'))
  /* 变异套件不装 */
  .filter(f => !f.includes('mutation'))
  /* lib/ 里的工具本身不装 */
  .filter(f => f !== 'mutation-guard.cjs' && f !== 'test-read-gate.cjs');

let changed = 0, skipped = 0;
files.forEach(f => {
  const p = path.join(dir, f);
  const t = fs.readFileSync(p, 'utf8');
  if (t.indexOf('test-read-gate.cjs') >= 0) { skipped++; return; }
  /* 插在 'use strict'; 之后（如果有的话），否则插在文件开头。
   * 放在 'use strict' 之后是为了不破坏严格模式的语义。 */
  const strictRe = /^(?:'use strict';|"use strict";)\r?\n/m;
  let out;
  if (strictRe.test(t)) {
    out = t.replace(strictRe, m => m + "require('./lib/test-read-gate.cjs');\n");
  } else {
    out = "require('./lib/test-read-gate.cjs');\n" + t;
  }
  fs.writeFileSync(p, out, 'utf8');
  changed++;
});

console.log('已给 ' + changed + ' 个普通套件装上读者闸门（跳过 ' + skipped + ' 个已装的）');
console.log('普通套件总数: ' + files.length);
