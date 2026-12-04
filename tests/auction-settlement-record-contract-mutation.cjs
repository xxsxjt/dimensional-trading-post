require('./lib/mutation-guard.cjs');
/* 拍卖收场记录契约的变异套件（缺陷 D69）
 *
 * 每条变异注入一个「D69 复发」的具体形态，
 * 然后跑 tests/auction-settlement-record-contract.cjs，
 * 断言它**必须红** —— 测试抓不住就等于没写。
 */
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');

/* 源码是 CRLF 行尾（Windows 上编辑出来的）。
 * 锚点写成 LF 会永远匹配不到 → 变异被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以两种行尾都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D69 原文：胜负按「出价领先」判定。
     * 这条必须换成**当年那个真缺陷的写法**，
     * 否则中途那行会被后面的 outcome 赋值覆盖掉 ——
     * 变异没改到行为，测试当然抓不住（那是假阴性）。 */
    name: 'M1 胜负退回按「出价领先」判定',
    file: SHOP,
    from: `    auc.playerWon = (outcome === 'won');`,
    to: `    auc.playerWon = (auc.currentLeader === 'player');`
  },
  {
    /* outcome 不按「货真的入库了」写。 */
    name: 'M2 outcome 不按实际交付写（领先即 won）',
    file: SHOP,
    from: `      var outcome = placed ? 'won' : 'refused';`,
    to: `      var outcome = 'won';`
  },
  {
    /* 仓库放不下也算拍到。 */
    name: 'M3 仓库放不下也算拍到',
    file: SHOP,
    from: `    auc.playerWon = (outcome === 'won');`,
    to: `    auc.playerWon = (outcome === 'won' || outcome === 'refused');`
  },
  {
    /* 兜底收场又算拍到了。 */
    name: 'M4 兜底收场又算拍到了',
    file: SHOP,
    from: `      auc.playerWon = false;
      auc.settledBy = 'fallback';`,
    to: `      auc.playerWon = (auc.currentLeader === 'player');
      auc.settledBy = 'fallback';`
  },
  {
    /* 兜底收场不再写 outcome。 */
    name: 'M5 兜底收场的 outcome 不是 void',
    file: SHOP,
    from: `      _recordAuctionResult(auc, 'void');`,
    to: `      _recordAuctionResult(auc, 'lost');`
  },
  {
    /* 快照不带 outcome —— 界面就分不出「没拍到的两种」。 */
    name: 'M6 收场快照不带 outcome',
    file: SHOP,
    from: `      playerWon: won,
      outcome:   outcome,`,
    to: `      playerWon: won,`
  },
  {
    /* 界面结局横幅退回「按 s.won 二选一」。 */
    name: 'M7 结局横幅退回按 s.won 二选一',
    file: UI,
    from: `      var outcome = s.outcome || (s.won ? 'won' : 'lost');
      var endText, endColor;
      if (outcome === 'won') {`,
    to: `      var outcome = s.won ? 'won' : 'lost';
      var endText, endColor;
      if (outcome === 'won') {`
  },
  {
    /* 界面不再区分 refused。 */
    name: 'M8 界面不再区分 refused（仓库放不下也算拍到）',
    file: UI,
    from: `      } else if (outcome === 'refused') {
        endText = '未能拍到（仓库放不下，本次不成交，¤' +
          (s.currentBid || 0).toLocaleString() + ' 未扣除）';
        endColor = '#ff8ea0';
      }`,
    to: `      } else if (outcome === 'refused') {
        endText = '拍得！成交 ¤' + (s.currentBid || 0).toLocaleString();
        endColor = PHOSPHOR;
      }`
  },
  {
    /* 「上一局」那行退回只读 playerWon。 */
    name: 'M9 「上一局」退回只读 playerWon',
    file: UI,
    from: `      var lastOutcome = last.outcome || (last.playerWon ? 'won' : 'lost');`,
    to: `      var lastOutcome = last.playerWon ? 'won' : 'lost';`
  },
  {
    /* 兜底事件又写「由 player 拍得」。 */
    name: 'M10 兜底事件又写「由 player 拍得」',
    file: SHOP,
    from: `        (auc.currentLeader === 'player'
          ? '本周拍卖因换局提前结算，本次结算作废（未交货也未扣款），' +
            '你的出价 ¤' + auc.currentBid + ' 未被扣除。'
          : '本周拍卖因换局提前结算，最终成交 ¤' + auc.currentBid +
            '，由 ' + (auc.currentLeader || '其他竞拍者') + ' 拍得。')));`,
    to: `        '本周拍卖因换局提前结算，最终成交 ¤' + auc.currentBid +
        '，由 ' + (auc.currentLeader || '其他竞拍者') + ' 拍得。'));`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'auction-settlement-record-contract.cjs')],
      {encoding: 'utf8', cwd: root});
    return {ok: true, out: out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

let caught = 0, missed = 0, skipped = 0;

for (const m of MUTATIONS) {
  const original = fs.readFileSync(m.file, 'utf8');
  let mutated = null;
  for (const conv of [crlf, lf]) {
    const from = conv(m.from), to = conv(m.to);
    if (original.indexOf(from) !== -1) { mutated = original.split(from).join(to); break; }
  }
  if (mutated === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了？）');
    skipped++;
    fs.writeFileSync(m.file, original);
    continue;
  }
  fs.writeFileSync(m.file, mutated);
  const r = runTests();
  fs.writeFileSync(m.file, original);
  if (!r.ok) {
    console.log('CAUGHT ' + m.name);
    caught++;
  } else {
    console.log('MISSED ' + m.name + '  —— 测试抓不住这条！');
    missed++;
  }
}

console.log('\n变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加断言');
  process.exit(1);
}
if (skipped) {
  console.log('跳过 ' + skipped + ' 条 —— 锚点没命中，源码变了');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门');
