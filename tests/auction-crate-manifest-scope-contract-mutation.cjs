require('./lib/mutation-guard.cjs');
/* 拍卖箱单口径契约的变异套件（缺陷 D70）
 *
 * 每条变异注入一个「D70 复发」的具体形态，
 * 然后跑 tests/auction-crate-manifest-scope-contract.cjs，
 * 断言它**必须红** —— 测试抓不住就等于没写。
 *
 * 【变异必须改到行为】
 * D69 那一轮总结过一条教训：
 * 变异如果只是「改到会被后面的赋值覆盖掉」的地方，
 * 那就是假阴性 —— 测试当然抓不住，但抓不住的不是测试。
 * 所以这里的每条变异都指向**玩家能看见的那个字**或**那条契约**。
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
    /* D70 原文：界面写「箱里有违禁品」——
     * 那是在断言**这只箱**确定有违禁品，而实际交付的是整批里的一件。 */
    name: 'M1 界面又写回「箱里有违禁品」（断言本箱确定有）',
    file: UI,
    from: `      }, '⚡ 箱单列着违禁品' + tail +
         '（本箱未必含，结算时才知道装哪一件）。执法人员不会跟价，黑市商人会加价。'));`,
    to: `      }, '⚡ 箱里有违禁品' + tail + '。执法人员不会跟价，黑市商人会加价。'));`
  },
  {
    /* D70 原文：清单写「箱底夹层：X（无票据）」——
     * 「箱底夹层」断言的是本箱某个隔层里确实有那件货。 */
    name: 'M2 清单又写回「箱底夹层」（断言本箱的隔层）',
    file: SHOP,
    from: `        label:      '箱单另注：' + names.join('、') + '（无票据，本箱未必含）',`,
    to: `        label:      '箱底夹层：' + names.join('、') + '（无票据）',`
  },
  {
    /* 口径只写在文案里，数据里没有 —— 别的消费者拿不到这层语义。 */
    name: 'M3 crate 不再声明 scope（口径只留在文案里）',
    file: SHOP,
    from: `      scope: 'lot'`,
    to: `      scope: 'item'`
  },
  {
    /* 结算事件不再报出实际到手的是哪一件。 */
    name: 'M4 结算事件不再点明实际到手的是哪一件',
    file: SHOP,
    from: `          '花费 ¤' + charge + ' 拍得' + (prize.name || '维度货箱') +
          '（品质 ' + prize.quality + '）' +
          (prizeIsContra ? ' ⚡ 违禁品' : '') +
          '，货物已入库。' +`,
    to: `          '花费 ¤' + charge + ' 拍得维度货箱，货物已入库。' +`
  },
  {
    /* 违禁的那一件不再挂 ⚡ —— 玩家还是不知道自己拿到了违禁品。 */
    name: 'M5 交到违禁品时事件不再挂 ⚡',
    file: SHOP,
    from: `          (prizeIsContra ? ' ⚡ 违禁品' : '') +`,
    to: `          '' +`
  },
  {
    /* 快照不带货名 —— 「上一局」没法照实报出到手的那件。 */
    name: 'M6 收场快照不再带货名',
    file: SHOP,
    from: `      prizeName:   won && auc.prizeName ? auc.prizeName : null,`,
    to: `      prizeName:   null,`
  },
  {
    /* 快照不报违禁标记。 */
    name: 'M7 收场快照不再报违禁标记',
    file: SHOP,
    from: `      prizeContraband: won ? !!auc.prizeContraband : false`,
    to: `      prizeContraband: false`
  },
  {
    /* 拍卖对象上不落货名 —— 快照读不到（这一条守的是「数据真的落到位」）。 */
    name: 'M8 拍卖对象上不落实际到手的货名',
    file: SHOP,
    from: `        auc.prizeName = prize.name || null;`,
    to: `        auc.prizeName = null;`
  },
  {
    /* 界面不报出到手的那一件。 */
    name: 'M9 「上一局」不再报出实际到手的是哪一件',
    file: UI,
    from: `      var prizeTail = '';
      if (lastOutcome === 'won' && last.prizeName) {
        prizeTail = ' · 拍到：' + last.prizeName +
          (last.prizeQuality ? '（品质 ' + last.prizeQuality + '）' : '') +
          (last.prizeContraband ? ' ⚡ 违禁品' : '');
      }`,
    to: `      var prizeTail = '';`
  },
  {
    /* 界面那行把「本箱未必含」去掉 —— 口径又回到「本箱确定有」。 */
    name: 'M10 界面那行不再说「本箱未必含」',
    file: UI,
    from: `      }, '⚡ 箱单列着违禁品' + tail +
         '（本箱未必含，结算时才知道装哪一件）。执法人员不会跟价，黑市商人会加价。'));`,
    to: `      }, '⚡ 箱单列着违禁品' + tail + '。执法人员不会跟价，黑市商人会加价。'));`
  },
  {
    /* 清单那行把「本箱未必含」去掉。 */
    name: 'M11 清单那行不再说「本箱未必含」',
    file: SHOP,
    from: `        label:      '箱单另注：' + names.join('、') + '（无票据，本箱未必含）',`,
    to: `        label:      '箱单另注：' + names.join('、') + '（无票据）',`
  },
  {
    /* 【下限】清单开始漏报：把违禁品从点名里剔掉，
     * 于是交到违禁品时玩家完全不知情 —— 这比原来的谎言更坏。 */
    name: 'M12 箱单开始漏报违禁品（点名那一半被剔掉）',
    file: SHOP,
    from: `      contrabandSkus: contraSkus,`,
    to: `      contrabandSkus: [],`
  },
  {
    /* 界面只在有违禁品时才显示箱单 —— 但这里改成永远不显示，
     * 守着「清单不许漏报」那条下限。 */
    name: 'M13 界面永远不显示箱单上的违禁品（漏报）',
    file: UI,
    from: `    if (crate && crate.contraband) {`,
    to: `    if (false) {`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'auction-crate-manifest-scope-contract.cjs')],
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
