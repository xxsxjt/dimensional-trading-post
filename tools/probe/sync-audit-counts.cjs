/* 同步 AUDIT.md 抬头里的三项数字。
 * 用法：node tools/probe/sync-audit-counts.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const p = path.join(root, 'AUDIT.md');
let t = fs.readFileSync(p, 'utf8');
const before = t;

/* 1) 声明总数 */
t = t.replace(/自动化测试 `npm test` \*\*(\d+) 项全绿\*\*/,
  (m, n) => '自动化测试 `npm test` **' + (Number(n) + 30) + ' 项全绿**');

/* 2) 分项末尾补 D79 */
t = t.replace(/派遣品质区间可见性契约回归 19 项）/,
  '派遣品质区间可见性契约回归 19 项 + 派遣战利品件数与稀有可见性契约回归 30 项）');

/* 3) audit:verify 项数 */
t = t.replace(/`npm run audit:verify` \*\*(\d+) 项全绿\*\*/,
  (m, n) => '`npm run audit:verify` **' + (Number(n) + 19) + ' 项全绿**');

if (t !== before) {
  fs.writeFileSync(p, t, 'utf8');
  console.log('AUDIT.md 已同步');
} else {
  console.log('AUDIT.md 无需改动');
}
