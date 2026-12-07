/* 变异测试 D90：每一条变异都必须被契约测试抓住。
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」——
 * 所以这里对实现的**每一处关键写法**都做一次变异，
 * 看契约会不会红。红了 = 契约确实在守门。
 *
 * 变异覆盖：
 *   · 口径函数被删 / 不再用
 *   · playerBid 退回自己写一遍加法
 *   · 界面自己算最低出价
 *   · shop 不再下发 minBid
 *   · 界面不再写「至少要出」
 *   · 界面不再写「弃权」
 *   · 界面不再写加价幅度
 *   · 输入框不再用下发的 min
 *   · 出价失败的提示不再写「弃权」
 *   · NPC 抬价退回自己写一遍加法
 */
'use strict'
require('./lib/mutation-guard.cjs');;
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'auction-min-increment-visibility-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');

const MUTATIONS = [
  {
    /* 口径函数被删掉 —— 契约钉的是「只有一处」。 */
    name: 'M1 口径函数被删掉',
    file: SHOP,
    from: `  function _auctionMinBid(auc) {
    if (!auc) return 0;
    var current = Number(auc.currentBid) || 0;
    var step = Number(auc.minIncrement);
    if (!isFinite(step) || step <= 0) step = 1;
    return current + step;
  }`,
    to: `  function _auctionMinBid(auc) { return 0; }`
  },
  {
    /* 口径函数自己写死一个数 —— 抄了一份。 */
    name: 'M2 口径函数写死一个数',
    file: SHOP,
    from: `    return current + step;`,
    to: `    return 1050;`
  },
  {
    /* playerBid 退回自己写一遍加法。 */
    name: 'M3 playerBid 退回自己写一遍加法',
    file: SHOP,
    from: `    var minNeeded = _auctionMinBid(auc);`,
    to: `    var minNeeded = auc.currentBid + auc.minIncrement;`
  },
  {
    /* playerBid 不再问口径函数。 */
    name: 'M4 playerBid 不再问口径函数',
    file: SHOP,
    from: `    var minNeeded = _auctionMinBid(auc);`,
    to: `    var minNeeded = 0;`
  },
  {
    /* shop 不再下发 minBid。 */
    name: 'M5 shop 不再下发 minBid',
    file: SHOP,
    from: `          minBid: _auctionMinBid(auc),`,
    to: `          minBid: undefined,`
  },
  {
    /* 界面退回自己算最低出价。 */
    name: 'M6 界面退回自己算最低出价',
    file: UI,
    from: `      var minBid = Number(s.minBid);
      if (!isFinite(minBid) || minBid <= 0) minBid = 0;`,
    to: `      var minBid = (s.currentBid || 0) + (s.minIncrement || 1);`
  },
  {
    /* 界面不再写「至少要出」。 */
    name: 'M7 界面不再写「至少要出」',
    file: UI,
    from: `      }, '至少要出 ¤' + minBid.toLocaleString() +`,
    to: `      }, '出价 ¤' + minBid.toLocaleString() +`
  },
  {
    /* 界面不再写「弃权」。 */
    name: 'M8 界面不再写「弃权」',
    file: UI,
    from: `        '。低于这条线算弃权，这一拍就没了。'));`,
    to: `        '。'));`
  },
  {
    /* 界面不再写加价幅度。 */
    name: 'M9 界面不再写加价幅度',
    file: UI,
    from: `        (minStep > 0 ? '（当前价之上每次至少加 ¤' + minStep.toLocaleString() + '）' : '') +`,
    to: `        '' +`
  },
  {
    /* 输入框不再用下发的那个数。 */
    name: 'M10 输入框不再用下发的 min',
    file: UI,
    from: `        min: String(minBid),`,
    to: `        min: '0',`
  },
  {
    /* 出价失败的提示不再写「弃权」。 */
    name: 'M11 出价失败的提示不再写「弃权」',
    file: SHOP,
    from: `        '出价低于这条线视为弃权，这一拍就没了。'));`,
    to: `        '请重新出价。'));`
  },
  {
    /* NPC 抬价退回自己写一遍加法 —— 口径分叉。 */
    name: 'M12 NPC 抬价退回自己写一遍加法',
    file: SHOP,
    from: `        var next = _auctionMinBid(auc);`,
    to: `        var next = auc.currentBid + auc.minIncrement;`
  },
  {
    /* 口径函数抽了随机数 —— PRNG 契约。 */
    name: 'M13 口径函数抽了随机数',
    file: SHOP,
    from: `    return current + step;`,
    to: `    return current + step + Math.floor(Math.random() * 2);`
  },
  {
    /* 口径函数不再问 minIncrement —— 换了另一个数。 */
    name: 'M14 口径函数不再问 minIncrement',
    file: SHOP,
    from: `    var step = Number(auc.minIncrement);`,
    to: `    var step = 10;`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath, [TEST], {encoding: 'utf8', cwd: root});
    return {ok: true, out: out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

const backups = {};
for (const m of MUTATIONS) {
  if (!backups[m.file]) backups[m.file] = fs.readFileSync(m.file, 'utf8');
}

/* 先确认基线是绿的 */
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
  const src = backups[m.file];
  let patched = null;
  for (const conv of [crlf, lf]) {
    const from = conv(m.from), to = conv(m.to);
    if (src.includes(from)) { patched = src.replace(from, to); break; }
  }
  if (patched === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了？）');
    missed++;
    continue;
  }
  fs.writeFileSync(m.file, patched);
  const r = runTests();
  fs.writeFileSync(m.file, src);
  if (!r.ok) {
    caught++;
    console.log('CAUGHT ' + m.name);
  } else {
    missed++;
    console.log('MISSED ' + m.name + '  — 测试抓不住这条！');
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
