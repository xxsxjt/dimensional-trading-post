/* 读者闸门自测用的「读者」进程。
 *
 * 反复读 src/wasteland-shop.js，记录读到的内容里有没有变异标记。
 * 有标记 = 读到了正在被变异的源码 = 闸门没起作用。
 */
'use strict';
require('../../tests/lib/test-read-gate.cjs');

const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const TARGET = path.join(root, 'src', 'wasteland-shop.js');
const MARK = 'READ-GATE-SELFTEST-MARKER';

let reads = 0, contaminated = 0;
const deadline = Date.now() + 2500;
while (Date.now() < deadline) {
  const t = fs.readFileSync(TARGET, 'utf8');
  reads++;
  if (String(t).indexOf(MARK) >= 0) contaminated++;
}
console.log('READS=' + reads + ' CONTAMINATED=' + contaminated);
process.exit(contaminated > 0 ? 1 : 0);
