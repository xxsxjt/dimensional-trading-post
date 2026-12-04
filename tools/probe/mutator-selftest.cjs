/* 读者闸门自测用的「变异者」进程。
 *
 * 拿独占锁 → 改 src/wasteland-shop.js → 停一会儿 → 还原。
 * 停的那一段就是读者可能撞上的窗口。
 */
'use strict';
require('../../tests/lib/mutation-guard.cjs');

const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const TARGET = path.join(root, 'src', 'wasteland-shop.js');
const MARK = '/* READ-GATE-SELFTEST-MARKER */';

const original = fs.readFileSync(TARGET, 'utf8');
fs.writeFileSync(TARGET, MARK + '\n' + original, 'utf8');
console.log('MUTATED');

setTimeout(() => {
  fs.writeFileSync(TARGET, original, 'utf8');
  console.log('RESTORED');
  process.exit(0);
}, 1500);
