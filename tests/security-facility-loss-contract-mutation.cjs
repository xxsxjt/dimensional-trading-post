require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D71 的修复逐条撤掉，确认回归测试会**失败**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 9 次单点变异，每次只撤掉一处修复，
 * 然后跑 tests/security-facility-loss-contract.cjs，看它是不是真的报红。
 *
 * 用法：node tests/security-facility-loss-contract-mutation.cjs
 *
 * 撤掉的每一处都是 D71 契约的一半：
 *   · 损失幅度不再按等级递减 → 「与损失」那一半又空了
 *   · 概率不再按等级递减     → 「降低失窃概率」那一半空了
 *   · 界面不再显示口径       → 玩家看不见自己买了什么
 *   · 事件文本不再如实报损   → 界面在说假账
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
    /* 这一条就是 D71 的病根：损失幅度与安保等级脱钩。 */
    name: 'M1 损失幅度与安保等级脱钩（「与损失」那一半又空了）',
    file: SHOP,
    from: `      damage:     damage,`,
    to: `      damage:     3,`
  },
  {
    /* 损失幅度挂回旧的固定值：LV1/LV2 不再减轻后果。 */
    name: 'M2 损失幅度恒为 1 级（LV1 的减损失效）',
    file: SHOP,
    from: `      damage:     damage,`,
    to: `      damage:     1,`
  },
  {
    /* 概率那半：不再按等级递减。 */
    name: 'M3 失窃概率不再按等级递减（概率那半空了）',
    file: SHOP,
    from: `      chance:     Math.max(0.01, 0.10 - 0.03 * level),`,
    to: `      chance:     0.10,`
  },
  {
    /* 结算改回就地算 chance —— 口径分裂成两处。 */
    name: 'M4 结算不再读口径（自己重算 chance）',
    file: SHOP,
    from: `      var theftChance = posture.chance;`,
    to: `      var theftChance = Math.max(0.01, 0.10 - 0.03 * secLevel);`
  },
  {
    /* 结算不再读口径里的 damage —— 又变成无条件整件搬走。 */
    name: 'M5 结算不再读口径里的 damage（整件搬走无条件化）',
    file: SHOP,
    from: `          var damage = posture.damage;`,
    to: `          var damage = 3;`
  },
  {
    /* LV3 的货也要被打坏 —— 「完好无损」那一档没了。 */
    name: 'M6 LV3 也要打坏货（完好无损失效）',
    file: SHOP,
    from: `          var damage = posture.damage;`,
    to: `          var damage = Math.max(1, posture.damage);`
  },
  {
    /* 受损痕迹不写进备注 —— 玩家看不见货被打了。 */
    name: 'M7 受损不留痕迹（备注里看不到）',
    file: SHOP,
    from: `              if (victim.notes) {
                if (victim.notes.indexOf(damageLine) === -1) victim.notes = victim.notes + '\\n' + damageLine;
              } else {
                victim.notes = damageLine;
              }`,
    to: `              void damageLine;`
  },  {
    /* 事件文本不再报损失金额 —— 界面在说假账。 */
    name: 'M8 事件文本不再报出损失金额',
    file: SHOP,
    from: `          var lossAmount = Math.max(0, valueBefore - valueAfter);`,
    to: `          var lossAmount = 0;`
  },
  {
    /* 界面不再显示安保口径 —— 玩家看不见自己买了什么。 */
    name: 'M9 界面不再显示安保口径',
    file: UI,
    from: `      if (def.key === 'security') {`,
    to: `      if (false) {`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath, [path.join(root, 'tests', 'security-facility-loss-contract.cjs')],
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
