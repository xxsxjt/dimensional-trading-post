/* 变异测试 D89：每一条变异都必须被契约测试抓住。
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」——
 * 所以这里对实现的**每一处关键写法**都做一次变异，
 * 看契约会不会红。红了 = 契约确实在守门。
 *
 * 变异覆盖：
 *   · 恢复量常量被改
 *   · _staminaPosture 不再问 _stamina()
 *   · _staminaPosture 自己读 state.playerSkill.health
 *   · _staminaPosture 不再返回恢复量
 *   · 界面自己知道 shop 的常量名（抄了一份口径）
 *   · 界面把恢复量写死成 30
 *   · 界面自己读 playerSkill.health
 *   · shop 不再下发体力姿态（详情面板 / 柜台）
 *   · 派遣数据不再下发恢复量
 *   · 详情面板不再禁按钮
 *   · 台面按钮不再禁按钮
 *   · 界面不再写「还差几点体力」
 *   · 界面不再算「睡几天」
 *   · 界面不再写当前体力余额
 */
'use strict'
require('./lib/mutation-guard.cjs');;
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'reappraise-stamina-gate-visibility-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');

const MUTATIONS = [
  {
    /* 恢复量被改了 —— 界面写的与结算恢复的不是一回事。 */
    name: 'M1 每天恢复量被改成 20',
    file: SHOP,
    from: `  var STAMINA_RECOVER = 30;`,
    to: `  var STAMINA_RECOVER = 20;`
  },
  {
    /* 体力上限被改了。 */
    name: 'M2 体力上限被改成 80',
    file: SHOP,
    from: `  var STAMINA_MAX = 100;`,
    to: `  var STAMINA_MAX = 80;`
  },
  {
    /* 口径函数不再问结算用的那个 _stamina() —— 自己读 state。 */
    name: 'M3 姿态函数自己读 state.playerSkill.health',
    file: SHOP,
    from: `      current: _stamina(),`,
    to: `      current: (state.playerSkill && state.playerSkill.health) || 0,`
  },
  {
    /* 姿态函数不再返回恢复量 —— 界面无从知道每天恢复多少。
     *
     * 锚点必须打在**真正决定有效恢复量的那一行**上。
     * 以前这里写的是 `recover: STAMINA_RECOVER`，
     * 但生存层（V1）落地后，`recover` 改由 _staminaRecoverAmount() 算出
     * （症状与营养失衡都会压恢复量），基准常量则挪到了 baseRecover。
     * 锚点还停在旧写法 → 脚本报 SKIP → **源码根本没被改**，
     * 而 SKIP 被算成「漏网」—— 那一轮变异测试是假红。
     * 现在改的是 _staminaRecoverAmount() 的返回 —— 改这里，
     * 恢复量对界面来说真的变成 0。 */
    name: 'M4 姿态函数不再返回恢复量',
    file: SHOP,
    from: `    return Math.max(0, Math.round(STAMINA_RECOVER * f));`,
    to: `    return 0;`
  },
  {
    /* 姿态函数不再返回上限。
     * 同 M4：锚点打在 _staminaMax() 的返回上。 */
    name: 'M5 姿态函数不再返回上限',
    file: SHOP,
    from: `    return Math.max(10, Math.round(STAMINA_MAX * f));`,
    to: `    return 0;`
  },
  {
    /* 界面开始自己知道 shop 的常量名 —— 抄了一份口径。 */
    name: 'M6 界面自己知道 shop 的常量名',
    file: UI,
    from: `    var stamRecover = (stam && typeof stam.recover === 'number') ? stam.recover : null;`,
    to: `    var stamRecover = 30;`
  },
  {
    /* 界面把恢复量写死 —— 抄了第二份口径。 */
    name: 'M7 界面把恢复量写死成 30',
    file: UI,
    from: `          var cStamRecover = (cStam && typeof cStam.recover === 'number') ? cStam.recover : null;`,
    to: `          var cStamRecover = 30;`
  },
  {
    /* 界面自己读体力余额 —— 绕过 shop 下发的姿态。 */
    name: 'M8 界面自己读 playerSkill.health',
    file: UI,
    from: `    var stamNow = (stam && typeof stam.current === 'number') ? stam.current : null;`,
    to: `    var stamNow = 50;`
  },
  {
    /* 详情面板（网格点选那一路）不再下发体力姿态 ——
     * 界面拿不到余额 → 不禁按钮 → 体力不够也亮着。 */
    name: 'M9 详情调用处不再下发体力姿态',
    file: SHOP,
    from: `                 stamina: _staminaPosture(),`,
    to: `                 stamina: null,`
  },
  {
    /* 详情面板（render() 那一路）不再下发体力姿态。 */
    name: 'M9b 详情面板第二处不再下发体力姿态',
    file: SHOP,
    from: `             stamina: _staminaPosture() });      } else {`,
    to: `             stamina: null });      } else {`
  },
  {
    /* 柜台不再下发体力姿态 —— 台面按钮无从知道余额。 */
    name: 'M10 柜台不再下发体力姿态',
    file: SHOP,
    from: `          stamina: _staminaPosture()\n`,
    to: `          stamina: null\n`
  },
  {
    /* 派遣数据不再下发恢复量 —— 面板只写「每天恢复」不写恢复多少。 */
    name: 'M11 派遣数据不再下发恢复量',
    file: SHOP,
    from: `        staminaRecover: STAMINA_RECOVER,`,
    to: `        staminaRecover: null,`
  },
  {
    /* 详情面板不再禁按钮 —— 体力不够也亮着（缺陷本体）。 */
    name: 'M12 详情面板不再因体力不足而禁按钮',
    file: UI,
    from: `        reBtn.disabled = !stamAffordable;`,
    to: `        reBtn.disabled = false;`
  },
  {
    /* 台面按钮不再禁按钮 —— 同一个洞的另一路。 */
    name: 'M13 台面按钮不再因体力不足而禁按钮',
    file: UI,
    from: `            b3.disabled = !cAffordable;`,
    to: `            b3.disabled = false;`
  },
  {
    /* 界面不再写「还差几点体力」。 */
    name: 'M14 界面不再写「还差几点体力」',
    file: UI,
    from: `          var shortLine = '还差 ' + stamShortfall + ' 点体力';`,
    to: `          var shortLine = '体力不够';`
  },
  {
    /* 界面不再算「睡几天能回来」。 */
    name: 'M15 界面不再算「睡几天能回来」',
    file: UI,
    from: `            shortLine += '，睡 ' + Math.ceil(stamShortfall / stamRecover) + ' 天能回来';`,
    to: `            shortLine += '，睡一会儿能回来';`
  },
  {
    /* 界面不再写当前体力余额。 */
    name: 'M16 界面不再写当前体力余额',
    file: UI,
    from: `            '当前体力 ' + Math.floor(stamNow) +`,
    to: `            '体力 ' + Math.floor(stamNow) +`
  },
  {
    /* 界面不再写每天恢复多少。 */
    name: 'M17 界面不再写每天恢复多少',
    file: UI,
    from: `            (stamRecover != null ? '，每天恢复 ' + stamRecover + ' 点' : '') + '。'));`,
    to: `            '。'));`
  },
  {
    /* 派遣面板不再写出恢复多少。 */
    name: 'M18 派遣面板不再写出恢复多少',
    file: UI,
    from: `        (d.staminaRecover != null ? ' ' + d.staminaRecover + ' 点' : '') +`,
    to: `        '' +`
  },
  {
    /* 判定「付不付得起」的门槛被写松了 —— 差 1 点也放行。 */
    name: 'M19 付得起的判定被写松',
    file: UI,
    from: `      : (stamNow >= retryCost);`,
    to: `      : (stamNow >= retryCost - 1);`
  },
  {
    /* 体力姿态的对外出口被删掉。 */
    name: 'M20 体力姿态的对外出口被删掉',
    file: SHOP,
    from: `    staminaPosture: function () { return _staminaPosture(); },`,
    to: `    staminaPosture: function () { return null; },`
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
