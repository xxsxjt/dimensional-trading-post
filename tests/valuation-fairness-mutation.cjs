require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D52 / D53 / D54 的修复逐条撤掉，
 * 确认 tests/valuation-fairness-contract.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/valuation-fairness-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const SHOP = path.join(root, 'src', 'wasteland-shop.js');

/* 每个变异：{ 名字, 文件, 从 [A] 换成 [B] }
 * 锚点要短、要唯一 —— 用整段代码当锚点太脆，源码一改就对不上。
 *
 * 注意：源码是 **CRLF** 行尾（Windows 上编辑出来的）。
 * 锚点如果写成 LF，换行符对不上就永远匹配不到 —— 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n，
 * 并且再准备一个 LF 版本，两种都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D52：折价又变成整笔交易一个系数 —— 一件仿品连坐全部真货。 */
    name: 'M1 折价又变回整笔一个系数（真货被连坐打折）',
    file: SHOP,
    /* 锚点跟着 D58 的重构走 ——
     * 现在是先算这一件的 itemValue，再加进 totalValue。
     * 变回连坐的写法是：折价不乘在 itemValue 上，
     * 而是取所有件里最狠的那个系数，最后乘在整笔上。 */
    from: `      var itemValue = truthPrice * _counterItemPenalty(item);`,
    to: `      var itemValue = truthPrice;
      if (_counterItemPenalty(item) < 1) {
        globalFakePenalty = Math.min(globalFakePenalty, _counterItemPenalty(item));
      }`
  },
  {
    /* D52：折价既按件算、又被塞进乘数链 —— 双重折价。 */
    name: 'M2 折价既按件又塞回乘数链（双重折价）',
    file: SHOP,
    from: `    var multiplier = npc.premium * cs.attitude * wantBonus * bulkBonus *
                     agedBonus * negotiateBonus * tagBonus.multiplier * repFactor;`,
    to: `    var multiplier = npc.premium * cs.attitude * wantBonus * bulkBonus *
                     agedBonus * negotiateBonus * tagBonus.multiplier * repFactor *
                     (items.reduce(function (acc, it) {
                       return Math.min(acc, _counterItemPenalty(it));
                     }, 1.0));`
  },
  {
    /* D52：折价被抹平 —— 仿品不再被压价，「查出来是假的」这个结论完全没用。 */
    name: 'M3 折价系数恒为 1（仿品不打折，鉴定白做）',
    file: SHOP,
    from: `    var verdict = _playerVerdict(item);
    if (verdict === 'fake') return FAKE_PENALTY_FAKE;
    if (verdict === 'uncertain') return FAKE_PENALTY_UNSURE;
    return 1.0;`,
    to: `    return 1.0;`
  },
  {
    /* D52：「看不准」不打折 —— 半信半疑的结论被当成满信。 */
    name: 'M4「看不准」不再打折',
    file: SHOP,
    from: `    if (verdict === 'uncertain') return FAKE_PENALTY_UNSURE;`,
    to: `    if (verdict === 'uncertain') return 1.0;`
  },
  {
    /* D52：「是仿品」的折价被改成跟「看不准」一样轻。 */
    name: 'M5「是仿品」的折价被减轻',
    file: SHOP,
    from: `    if (verdict === 'fake') return FAKE_PENALTY_FAKE;`,
    to: `    if (verdict === 'fake') return FAKE_PENALTY_UNSURE;`
  },
  {
    /* D52：不算数的结论也开始压价 —— 眼力差的人天生少赚（D47 的老坑）。 */
    name: 'M6 不算数的结论也压价',
    file: SHOP,
    from: `    if (!item || !item.appraised || !item.appraisal) return null;
    if (!_appraisalBinding(item)) return null;
    return item.appraisal.verdict || null;`,
    to: `    if (!item || !item.appraised || !item.appraisal) return null;
    return item.appraisal.verdict || null;`
  },
  {
    /* D52：出价根本不重算 —— 改完结论价格不动（D49 的老坑）。 */
    name: 'M7 柜台出价不随鉴定结论重算',
    file: SHOP,
    from: `    if (cs.phase !== 'active' && cs.phase !== 'negotiating') return false;
    evaluateCounterOffer();
    return true;`,
    to: `    if (cs.phase !== 'active' && cs.phase !== 'negotiating') return false;
    return true;`
  },
  {
    /* D53：「他不收的货」又用仿品口径计价 —— 泄底回来了。 */
    name: 'M8 他不收的货又用仿品口径（泄底）',
    file: SHOP,
    from: `        totalValue += _excludedItemPrice(item);`,
    to: `        totalValue += Core.computePrice(state.market, item) * 0.2;`
  },
  {
    /* D53：真货口径被绕开。 */
    name: 'M9 真货口径被绕开（仿品按自己的价入账）',
    file: SHOP,
    from: `      var truthPrice = _genuineScalePrice(item);`,
    to: `      var truthPrice = Core.computePrice(state.market, item);`
  },
  {
    /* D53：真货口径的重算把品质/纯度/品牌弄丢了 —— 不是同一个价。 */
    name: 'M10 真货口径重算时丢了品牌溢价',
    file: SHOP,
    from: `      agedDays: item.agedDays,
      brand: item.brand,
      genuine: true
    };
    return Core.computePrice(state.market, twin);`,
    to: `      agedDays: item.agedDays,
      genuine: true
    };
    return Core.computePrice(state.market, twin);`
  },
  {
    /* D54：可变现资产又按仿品口径算 —— 未鉴定的仿品被低估。 */
    name: 'M11 可变现资产又按仿品口径算',
    file: SHOP,
    from: `    var verdict = _playerVerdict(item);
    if (verdict === 'fake') return 0;
    return _genuineScalePrice(item);`,
    to: `    return Core.computePrice(state.market, item);`
  },
  {
    /* D54：已鉴出的仿品不再归零 —— 卖不掉的货还在算钱。 */
    name: 'M12 卖不掉的仿品仍然计入资产',
    file: SHOP,
    from: `    if (verdict === 'fake') return 0;`,
    to: `    if (verdict === 'fake') return _genuineScalePrice(item);`
  },
  {
    /* D54：不算数的结论也把货归零 —— 眼力差的人的货全变废品。 */
    name: 'M13 不算数的结论把货归零',
    file: SHOP,
    from: `    if (!item || !item.appraised || !item.appraisal) return null;
    if (!_appraisalBinding(item)) return null;
    return item.appraisal.verdict || null;`,
    to: `    if (!item || !item.appraised || !item.appraisal) return null;
    return item.appraisal.verdict || null;`
  },
  {
    /* D54：柜台上的货不再计入可变现资产。 */
    name: 'M14 柜台上的货不计入可变现资产',
    file: SHOP,
    from: `    var held = state._counterItems || {};
    Object.keys(held).forEach(function (id) {
      if (held[id]) total += _realizableValue(held[id]);
    });`,
    to: `    var held = state._counterItems || {};
    Object.keys(held).forEach(function (id) {
      if (held[id]) total += 0;
    });`
  },
  {
    /* D54：仓库里的货不计入可变现资产。 */
    name: 'M15 仓库里的货不计入可变现资产',
    file: SHOP,
    from: `      if (!entry || !entry.item) return;
      total += _realizableValue(entry.item);`,
    to: `      if (!entry || !entry.item) return;
      total += 0;`
  },
  {
    /* D54：欠债判定不看资产 —— 「周转不灵」又和「破产」混成一件事。 */
    name: 'M16 欠债判定不看可变现资产',
    file: SHOP,
    from: `    var coverable = owed > 0 && liquid >= owed;`,
    to: `    var coverable = false;`
  }
];

/* 变异 M1/M2 需要一个 globalFakePenalty 变量存在。
 * 做法：把变异点连同它的声明一起打进去。 */
function prepare(source, m) {
  if (m.name.indexOf('M1 ') === 0 || m.name.indexOf('M2 ') === 0) {
    /* 在 evaluateCounterOffer 里插入全局变量的声明。 */
    const anchor = '    var totalValue  = 0;';
    if (source.indexOf(anchor) === -1) return null;
    source = source.replace(anchor, anchor + '\n    var globalFakePenalty = 1.0;');
  }
  return source;
}

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'valuation-fairness-contract.cjs')],
      {encoding: 'utf8', cwd: root});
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

let caught = 0, missed = 0;
for (const m of MUTATIONS) {
  const src = backups[m.file];
  /* 源码行尾可能不一致 —— 两种变体都试，命中哪个用哪个。 */
  let patched = null;
  for (const conv of [crlf, lf]) {
    const from = conv(m.from), to = conv(m.to);
    if (src.includes(from)) { patched = src.replace(from, to); break; }
  }
  if (patched === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了）');
    missed++;
    continue;
  }
  patched = prepare(patched, m);
  if (patched === null) {
    console.log('SKIP   ' + m.name + '  （找不到声明锚点）');
    missed++;
    continue;
  }
  fs.writeFileSync(m.file, patched);
  const r = runTests();
  fs.writeFileSync(m.file, backups[m.file]);   /* 还原 */
  if (!r.ok) {
    caught++;
    const line = (r.out.split('\n').find(l => /AssertionError|Error:/.test(l)) || '').trim();
    console.log('CAUGHT ' + m.name);
    console.log('       ' + line.slice(0, 170));
  } else {
    missed++;
    console.log('MISSED ' + m.name + '   <<< 这条测试抓不住这个缺陷！');
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加强');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
