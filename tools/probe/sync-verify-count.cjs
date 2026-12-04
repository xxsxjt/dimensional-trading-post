/* 把 AUDIT.md 里 audit:verify 的声明项数改成脚本**真跑出来**的项数。
 *
 * 做法：跑一次 verify-claims，把它打印的「实际=N」抓出来写回报告。
 * （静态数 `ok(` 是不准的 —— 循环里的 ok() 执行次数不止一次。）
 *
 * 用法：node tools/probe/sync-verify-count.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = path.join(__dirname, '..', '..');

const r = spawnSync(process.execPath,
  [path.join(root, 'tools/audit/verify-claims.mjs')],
  {cwd: root, encoding: 'utf8'});
const out = (r.stdout || '') + (r.stderr || '');

const m = out.match(/报告声明的 audit:verify 项数与本脚本检查项数一致\s*\[报告=(\d+|\S+)\s*实际=(\d+)\]/);
if (!m) {
  console.log('没抓到项数明细。输出尾部：');
  console.log(out.split('\n').slice(-6).join('\n'));
  process.exit(1);
}
const actual = Number(m[2]);
console.log('真跑出来的项数: ' + actual + '（报告现在写的是 ' + m[1] + '）');

const p = path.join(root, 'AUDIT.md');
let t = fs.readFileSync(p, 'utf8');
const before = t;
t = t.replace(/(`npm run audit:verify` \*\*)(\d+)( 项全绿\*\*)/,
  (mm, a, n, b) => a + actual + b);
if (t !== before) {
  fs.writeFileSync(p, t, 'utf8');
  console.log('AUDIT.md 的 audit:verify 项数已改成 ' + actual);
} else {
  console.log('AUDIT.md 已是 ' + actual + '（或没匹配到）');
}
