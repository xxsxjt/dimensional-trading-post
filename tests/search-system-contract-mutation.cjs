'use strict';
/* 变异测试：搜查系统（v0.1 缺口 V3）
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」。
 * 所以这里对实现**每一处关键写法**都做一次变异，看契约会不会红。
 * 红了 = 契约确实在守门。
 *
 * 锚点来自 tests/_mutations.json —— 那份清单由 _gen_mut.cjs
 * 直接从 src/wasteland-shop.js 的真实字节抠出来。
 * 【为什么要这样】
 *   锚点手写会烂。源码一改（比如常量被提到模块根），
 *   手写锚点就对不上，变异**根本没施加**，结果被算成「漏网」。
 *   那不是「测试抓不住」，是「测试根本没跑变异」—— 假红。
 *   现在锚点跟着源码走，对不上就 SKIP，守门人自己喊。
 */
require('./lib/mutation-guard.cjs');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'search-system-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');
const HTML = path.join(root, 'wasteland.html');
const FILE_MAP = {SHOP, UI, HTML};

const MUTATIONS = JSON.parse(fs.readFileSync(path.join(root, 'tests', '_mutations.json'), 'utf8'));

function runTests() {
  try {
    const out = execFileSync(process.execPath, [TEST], {encoding: 'utf8'});
    return {ok: true, out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

const backups = {};
for (const m of MUTATIONS) {
  const f = FILE_MAP[m.file];
  if (!backups[f]) backups[f] = fs.readFileSync(f, 'utf8');
}

const baseline = runTests();
if (!baseline.ok) {
  console.log('基线就红了 —— 先修好再谈变异测试。');
  console.log(baseline.out);
  process.exit(1);
}
console.log('基线：测试全绿');
console.log('');

const crlf = s => s.replace(/\r?\n/g, '\r\n');
const lf = s => s.replace(/\r\n/g, '\n');

let caught = 0, missed = 0;
for (const m of MUTATIONS) {
  const file = FILE_MAP[m.file];
  const src = backups[file];
  let patched = null;
  for (const conv of [lf, crlf]) {
    const from = conv(m.from), to = conv(m.to);
    if (src.includes(from)) { patched = src.replace(from, to); break; }
  }
  if (patched === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了？）');
    missed++;
    continue;
  }
  fs.writeFileSync(file, patched);
  const r = runTests();
  fs.writeFileSync(file, src);
  if (!r.ok) {
    caught++;
    console.log('CAUGHT ' + m.name);
  } else {
    missed++;
    console.log('MISSED ' + m.name + '  ← 测试抓不住这条！');
    console.log(r.out);
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加严。');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
