/* 数一下 AUDIT.md 抬头里声明的测试总数与分项之和是否对得上。
 * 用法：node tools/probe/audit-test-count.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const t = fs.readFileSync(path.join(root, 'AUDIT.md'), 'utf8');
const m = t.match(/自动化测试 `npm test` \*\*(\d+) 项全绿\*\*（([^）]*)）/);
if (!m) { console.log('没抓到抬头那行'); process.exit(1); }
const declared = Number(m[1]);
const parts = m[2].split('+').map(s => s.trim());
let sum = 0;
const detail = [];
parts.forEach(p => {
  const mm = p.match(/(\d+) 项/);
  if (mm) { sum += Number(mm[1]); detail.push(p); }
  else { console.log('  ?? 分项没读到数字: ' + p); }
});
console.log('声明总数: ' + declared);
console.log('分项合计: ' + sum);
console.log('差  : ' + (declared - sum));
console.log('段数: ' + parts.length);
console.log('');
detail.forEach(d => console.log('  ' + d));
