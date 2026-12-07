require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D72 的修复逐条撤掉，确认回归测试会**失败**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 10 次单点变异，每次只撤掉一处修复，
 * 然后跑 tests/water-purifier-level-contract.cjs，看它是不是真的报红。
 *
 * 用法：node tests/water-purifier-level-contract-mutation.cjs
 *
 * 撤掉的每一处都是 D72 契约的一半：
 *   · 提价幅度不再按等级分档 → 等级重新变成死维度
 *   · 覆盖面不再随 LV3 扩展 → 第三档买不到东西
 *   · 天花板被撤掉           → 提价越界，纯度 7 之类的荒谬值
 *   · 界面不再显示口径       → 玩家看不见自己买了什么
 *   · 停摆条件被撤掉         → 断电/缺滤芯照样提价
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');

/* 每个变异：{ 名字, 文件, 从 [A] 换成 [B] }
 * 锚点要短、要唯一 —— 用整段代码当锚点太脆，源码一改就对不上。
 *
 * 注意：源码是 **CRLF** 行尾（Windows 上编辑出来的）。
 * 锚点如果写成 LF，换行符对不上就永远匹配不到 —— 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
/* 行尾无关的变异补丁器 ——
 *
 * 【为什么必须这样】
 *   以前锚点只按 CRLF 试（crlf(m.from)）——
 *   源码只要有一处行尾是 LF，锚点就打不中，
 *   变异**根本没施加**，但结果被算成「漏网」。
 *   也就是说那不是「测试抓不住」，是「测试根本没跑变异」——
 *   假红，而且假得很有说服力。
 *   现在两种行尾都试：原始、CRLF、LF；
 *   只要那段文字对得上，变异就一定生效。 */
function applyEither(src, from, to) {
  const variants = [
    [from, to],
    [from.replace(/\r?\n/g, '\r\n'), to.replace(/\r?\n/g, '\r\n')],
    [from.replace(/\r?\n/g, '\n'), to.replace(/\r?\n/g, '\n')]
  ];
  for (const [f, t] of variants) {
    if (src.includes(f)) return src.replace(f, t);
  }
  return null;
}


const MUTATIONS = [
  {
    /* 这一条就是 D72 的病根：提价幅度与等级脱钩（改回固定 +1）。 */
    name: 'M1 提价幅度与等级脱钩（改回固定 +1 级）',
    file: SHOP,
    from: `      grades:     tier ? tier.grades : 0,`,
    to: `      grades:     1,`
  },
  {
    /* LV2 的加价幅度掉回 LV1 —— 两档等价。 */
    name: 'M2 LV2 幅度掉回 1 级（LV1/LV2 等价）',
    file: SHOP,
    from: `    2: { grades: 2, categories: ['water', 'chemical'] },`,
    to: `    2: { grades: 1, categories: ['water', 'chemical'] },`
  },
  {
    /* LV3 的覆盖面收回去 —— 第三档不再多处理食物与药品。 */
    name: 'M3 LV3 覆盖面收回（第三档买不到东西）',
    file: SHOP,
    from: `    3: { grades: 2, categories: ['water', 'chemical', 'food', 'medicine'] }`,
    to: `    3: { grades: 2, categories: ['water', 'chemical'] }`
  },
  {
    /* 天花板被撤掉 —— 提价可以越过 5 级。 */
    name: 'M4 天花板被撤掉（纯度可以越过 5 级）',
    file: SHOP,
    from: `      item.purity = Math.min(5, p + grades);`,
    to: `      item.purity = p + grades;`
  },
  {
    /* 品质那条的天花板也被撤掉。 */
    name: 'M5 品质天花板被撤掉',
    file: SHOP,
    from: `    item.quality = Math.min(5, item.quality + grades);`,
    to: `    item.quality = item.quality + grades;`
  },
  {
    /* 结算改回就地算 —— 口径分裂成两处。 */
    name: 'M6 结算不再读口径（自己算幅度）',
    file: SHOP,
    from: `    var grades = posture.grades;`,
    to: `    var grades = 1;`
  },
  {
    /* 结算不再读口径里的品类 —— 覆盖面约束失效。 */
    name: 'M7 结算不再读口径里的品类',
    file: SHOP,
    from: `    if (posture.categories.indexOf(item.category) < 0) return false;`,
    to: `    if (item.category !== 'water' && item.category !== 'chemical') return false;`
  },
  {
    /* 停摆判据被撤掉 —— 断电/缺滤芯照样提价。 */
    name: 'M8 停摆判据被撤掉（缺滤芯照样提价）',
    file: SHOP,
    from: `    return (state.baseState.timers.filter || 0) > 0;`,
    to: `    return true;`
  },
  {
    /* 界面不再显示净水器口径 —— 玩家看不见自己买了什么。 */
    name: 'M9 界面不再显示净水器口径',
    file: UI,
    from: `      if (def.key === 'water_purifier') {`,
    to: `      if (false) {`
  },
  {
    /* 设施说明改回含糊说法 —— 文案与实现对不上。 */
    name: 'M10 设施说明改回含糊说法',
    file: SHOP,
    from: `      desc: '回收战利品时提价：LV1 把水与化学品类的打捞物提 1 级品质/纯度，' +`,
    to: `      desc: '回收战利品时，仅对水与化学品类的打捞物给小幅度提价。' +`
  },
  {
    /* 净化事件写死旧口径 —— 机制变了，文案没跟上。 */
    name: 'M11 净化事件写死「一档」旧口径',
    file: SHOP,
    from: `        'LV' + purPosture.level + ' 净水器：' + purCatNames + '类打捞物品质/纯度提升 ' +
        purGradeWord + '（最高 5 级），卖价跟着上来。'));`,
    to: `        '水与化学品纯度提升一档，卖价跟着上来。'));`
  },
  {
    /* 恢复事件写死两类 —— LV3 还处理食物与药品。 */
    name: 'M12 恢复事件写死「水与化学品」',
    file: SHOP,
    from: `          '滤芯补上了，净水器重新开始给' + resumeCats + '类打捞物提价。'));`,
    to: `          '滤芯补上了，净水器重新开始给水与化学品提价。'));`
  },
  {
    /* 事件不再报封顶。 */
    name: 'M13 净化事件不再报 5 级封顶',
    file: SHOP,
    from: `        purGradeWord + '（最高 5 级），卖价跟着上来。'));`,
    to: `        purGradeWord + '，卖价跟着上来。'));`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath, [path.join(root, 'tests', 'water-purifier-level-contract.cjs')],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
    return {ok: true, out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

/* 备份 */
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
  const patched = applyEither(src, m.from, m.to);
  if (patched === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了）');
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
    if (line) console.log('       ' + line);
  } else {
    missed++;
    console.log('MISSED ' + m.name + '  ← 测试没抓住，契约没被守住');
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加断言');
  console.log('RESULT: FAIL');
  process.exit(1);
}
console.log('RESULT: PASS');
