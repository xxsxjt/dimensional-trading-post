/* 变异测试 D88：每一条变异都必须被契约测试抓住。
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」——
 * 所以这里对实现的**每一处关键写法**都做一次变异，
 * 看契约会不会红。红了 = 契约确实在守门。
 *
 * 变异覆盖：
 *   · 三个常量被改（起步价 / 涨价步长 / 上限）
 *   · _appraisalRetryState 不再问结算用的公式
 *   · _appraisalRetryState 自己重写一遍加法
 *   · adaptItem 不再下发代价 / 上限 / 剩余 / exhausted
 *   · 界面不再读逐件代价，改读全局兜底
 *   · 界面兜底写死起步价
 *   · 界面不写「还能看几眼」
 *   · 界面不认 exhausted（看满了还给按钮）
 *   · 台面上的按钮退回只读全局值
 *   · 详情面板退回只读 opts.retryCost
 */
'use strict'
require('./lib/mutation-guard.cjs');;
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'reappraise-cost-escalation-visibility-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');

const MUTATIONS = [
  {
    /* 起步价被改了 —— 契约钉的是 8 / 14。 */
    name: 'M1 起步体力代价被改成 10',
    file: SHOP,
    from: `  var APPRAISE_RETRY_COST = 8;`,
    to: `  var APPRAISE_RETRY_COST = 10;`
  },
  {
    /* 涨价步长被改了 —— 第二次不再是 14。 */
    name: 'M2 涨价步长被改成 5',
    file: SHOP,
    from: `  var APPRAISE_RETRY_STEP = 6;`,
    to: `  var APPRAISE_RETRY_STEP = 5;`
  },
  {
    /* 上限被改了 —— 4 眼变成 6 眼。 */
    name: 'M3 看眼上限被改成 6',
    file: SHOP,
    from: `  var APPRAISE_MAX_ATTEMPTS = 4;`,
    to: `  var APPRAISE_MAX_ATTEMPTS = 6;`
  },
  {
    /* 结算公式被改坏 —— 涨价没了（永远 8）。 */
    name: 'M4 结算公式不再涨价',
    file: SHOP,
    from: `    return APPRAISE_RETRY_COST + APPRAISE_RETRY_STEP * Math.max(0, attempts - 1);`,
    to: `    return APPRAISE_RETRY_COST;`
  },
  {
    /* 口径函数不再问结算用的公式 —— 自己写一份。 */
    name: 'M5 口径函数自己重写加法',
    file: SHOP,
    from: `      cost: _appraisalRetryCost(item),`,
    to: `      cost: 8 + 6 * Math.max(0, attempts - 1),`
  },
  {
    /* 剩余次数不再用同一个上限算 —— 自己写死。 */
    name: 'M6 剩余次数写死成 3',
    file: SHOP,
    from: `    var remaining = Math.max(0, APPRAISE_MAX_ATTEMPTS - attempts);`,
    to: `    var remaining = Math.max(0, 3 - attempts);`
  },
  {
    /* 口径函数抽了随机数 —— 种子流偏移。 */
    name: 'M7 口径函数抽随机数',
    file: SHOP,
    from: `      cost: _appraisalRetryCost(item),`,
    to: `      cost: _appraisalRetryCost(item) + (Math.random() < 0.5 ? 0 : 0),`
  },
  {
    /* adaptItem 不再下发逐件代价。 */
    name: 'M8 adaptItem 不再下发逐件代价',
    file: SHOP,
    from: `    out.appraisalRetryCost = retry.cost;`,
    to: `    out.appraisalRetryCost = 8;`
  },
  {
    /* adaptItem 不再下发剩余次数。 */
    name: 'M9 adaptItem 不再下发剩余次数',
    file: SHOP,
    from: `    out.appraisalAttemptsLeft = retry.remaining;`,
    to: `    out.appraisalAttemptsLeft = null;`
  },
  {
    /* adaptItem 不再标 exhausted。 */
    name: 'M10 adaptItem 不再标 exhausted',
    file: SHOP,
    from: `    out.appraisalExhausted = retry.exhausted;`,
    to: `    out.appraisalExhausted = false;`
  },
  {
    /* 详情面板不再优先读这一件自己的代价。 */
    name: 'M11 详情面板退回只读 opts.retryCost',
    file: UI,
    from: `    var retryCost = (item && item.appraisalRetryCost != null)
      ? item.appraisalRetryCost
      : aOpts.retryCost;`,
    to: `    var retryCost = aOpts.retryCost;`
  },
  {
    /* 界面兜底写死起步价 8 —— 这正是缺陷本体。 */
    name: 'M12 界面兜底写死 8',
    file: UI,
    from: `    var retryCost = (item && item.appraisalRetryCost != null)
      ? item.appraisalRetryCost
      : aOpts.retryCost;`,
    to: `    var retryCost = (item && item.appraisalRetryCost != null)
      ? item.appraisalRetryCost
      : (aOpts.retryCost == null ? 8 : aOpts.retryCost);`
  },
  {
    /* 界面不写「还能看几眼」—— 玩家不知道翻案机会还剩几次。 */
    name: 'M13 界面不写「还能看几眼」（详情）',
    file: UI,
    from: `        if (retryLeft != null) reLabel += ' · 还能看 ' + retryLeft + ' 眼';`,
    to: `        /* mutated: no remaining-attempts hint */`
  },
  {
    /* 台面上的按钮不写「还能看几眼」。 */
    name: 'M14 界面不写「还能看几眼」（台面）',
    file: UI,
    from: `            if (rowLeft != null) btnText += ' · 还能看 ' + rowLeft + ' 眼';`,
    to: `            /* mutated: no remaining-attempts hint */`
  },
  {
    /* 界面不认 exhausted —— 看满了还一直给按钮。 */
    name: 'M15 界面不认 exhausted（详情）',
    file: UI,
    from: `    var retryExhausted = (item && item.appraisalExhausted === true) ||
      (retryLeft != null && retryLeft <= 0);`,
    to: `    var retryExhausted = false;`
  },
  {
    /* 台面上的按钮不认 exhausted。 */
    name: 'M16 台面按钮不认 exhausted',
    file: UI,
    from: `          var rowExhausted = (item.appraisalExhausted === true) ||
            (rowLeft != null && rowLeft <= 0);`,
    to: `          var rowExhausted = false;`
  },
  {
    /* 看满了还是给「再看一眼」按钮 —— 缺陷本体的另一半。 */
    name: 'M17 看满了仍给「再看一眼」按钮',
    file: UI,
    from: `          if (rowExhausted) {
            /* 看满了 —— 按钮换成一个说明，玩家不用点了才知道。 */
            row.appendChild(el('span', {class:'wl-counter-auth__state wl-counter-auth__state--guess'},
              '看满了，再看也不给新结论'));
          } else if (Number.isFinite(rowCost)) {`,
    to: `          if (false) {
            /* mutated */
          } else if (Number.isFinite(rowCost)) {`
  },
  {
    /* 台面退回只读全局值 —— 逐件代价看不见。 */
    name: 'M18 台面按钮退回只读全局值',
    file: UI,
    from: `          var rowCost = (item.appraisalRetryCost != null)
            ? item.appraisalRetryCost
            : s.reappraiseCost;`,
    to: `          var rowCost = s.reappraiseCost;`
  },
  {
    /* 详情面板的调用处退回常量 —— 逐件代价到不了界面。 */
    name: 'M19 详情调用处退回常量',
    file: SHOP,
    from: `            }, { retryCost: (adapted.appraisalRetryCost != null)
                       ? adapted.appraisalRetryCost : APPRAISE_RETRY_COST,`,
    to: `            }, { retryCost: APPRAISE_RETRY_COST,`
  },
  {
    /* 柜台不再下发上限 —— 界面不知道什么时候看满。 */
    name: 'M20 柜台不再下发上限',
    file: SHOP,
    from: `          reappraiseMaxAttempts: APPRAISE_MAX_ATTEMPTS,`,
    to: `          reappraiseMaxAttempts: null,`
  },
  {
    /* 界面把「还能看 N 眼」的 N 写死。 */
    name: 'M21 界面把剩余眼数写死',
    file: UI,
    from: `        if (retryLeft != null) reLabel += ' · 还能看 ' + retryLeft + ' 眼';`,
    to: `        if (retryLeft != null) reLabel += ' · 还能看 4 眼';`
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
