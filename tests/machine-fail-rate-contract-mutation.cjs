/* 变异测试 D80：确认契约测试真的能抓住「机器失败率不可见」的回归。
 *
 * 每个变异往源码里注入一处缺陷，然后重跑契约测试。
 * 契约测试必须**抓住每一个**（即测试变红）。
 * 如果某个变异漏网，说明那条契约是空的。
 *
 * 行尾注意：源文件是 CRLF，变异点写成 LF 会永远匹配不上 ——
 * 所以先统一成 LF 再比对，写回时再还原原来的行尾。
 */
'use strict';
require('./lib/mutation-guard.cjs');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const CORE = path.join(root, 'src/wasteland-core.js');
const SHOP = path.join(root, 'src/wasteland-shop.js');
const UI = path.join(root, 'src/wasteland-ui.js');
const TEST = path.join(root, 'tests/machine-fail-rate-contract.cjs');

const MUTATIONS = [
  /* ── 一、core 的口径 ───────────────────────────────────── */
  {
    name: 'M1 core 不导出 machineFailRates（界面拿不到表）',
    file: CORE,
    from: `    machineFailRates: machineFailRates,`,
    to: `    machineFailRates: undefined,`
  },
  {
    name: 'M2 core 不导出 recipeFailRate',
    file: CORE,
    from: `    recipeFailRate: recipeFailRate,`,
    to: `    recipeFailRate: undefined,`
  },
  {
    name: 'M3 machineFailRates 不查等级（永远给 LV1 的值）',
    file: CORE,
    from: `      out[rids[i]]=Math.round(recipeFailChance(r,level)*10000)/10000;`,
    to: `      out[rids[i]]=Math.round(recipeFailChance(r,1)*10000)/10000;`
  },
  {
    name: 'M4 machineFailRates 自己抄公式（不走 recipeFailChance）',
    file: CORE,
    from: `      out[rids[i]]=Math.round(recipeFailChance(r,level)*10000)/10000;`,
    to: `      out[rids[i]]=Math.round(Math.max(0.02,(r.failChance||0)-Math.max(0,(level||1)-1)*0.04)*10000)/10000;`
  },
  {
    name: 'M5 recipeFailRate 不看等级',
    file: CORE,
    from: `    return Math.round(recipeFailChance(recipe,level)*10000)/10000;`,
    to: `    return Math.round(recipeFailChance(recipe,1)*10000)/10000;`
  },
  {
    name: 'M6 浮点尾巴不收（0.12000000000000001 漏到界面上）',
    file: CORE,
    from: `    return Math.round(recipeFailChance(recipe,level)*10000)/10000;`,
    to: `    return recipeFailChance(recipe,level);`
  },
  {
    name: 'M7 machineFailRates 抽随机数（破坏 PRNG 契约）',
    file: CORE,
    from: `  function machineFailRates(machineKey, level){`,
    to: `  function machineFailRates(machineKey, level){
    Math.random();`
  },
  /* ── 二、判定口径 ─────────────────────────────────────── */
  {
    name: 'M8 判失败时不再按机器等级减免（升级白升）',
    file: CORE,
    from: `    var failed=Math.random()<recipeFailChance(recipe,job.machineLevel);`,
    to: `    var failed=Math.random()<recipeFailChance(recipe,1);`
  },
  {
    name: 'M9 生产任务不记机器等级（快照丢了等级）',
    file: CORE,
    from: `      machineLevel:machineLevel||1,`,
    to: `      machineLevel:1,`
  },
  /* ── 三、shop 下发 ────────────────────────────────────── */
  {
    name: 'M10 shop 不下发 failRates',
    file: SHOP,
    from: `        failRates: (Core.machineFailRates
          ? Core.machineFailRates(machine.machineKey, machine.level || 1)
          : null),`,
    to: `        failRates: null,`
  },
  {
    name: 'M11 shop 下发时忽略机器等级（永远 LV1）',
    file: SHOP,
    from: `          ? Core.machineFailRates(machine.machineKey, machine.level || 1)`,
    to: `          ? Core.machineFailRates(machine.machineKey, 1)`
  },
  {
    name: 'M12 shop 不下发 failRatesNext',
    file: SHOP,
    from: `        failRatesNext: (function () {`,
    to: `        failRatesNext: (function () { return null; /* 变异 */ `
  },
  {
    name: 'M13 shop 的 failRatesNext 用错等级（跳两级）',
    file: SHOP,
    from: `            ? Core.machineFailRates(machine.machineKey, lv + 1)`,
    to: `            ? Core.machineFailRates(machine.machineKey, lv + 2)`
  },
  {
    name: 'M14 shop 自己抄一份减免系数（口径分叉）',
    file: SHOP,
    from: `          ? Core.machineFailRates(machine.machineKey, machine.level || 1)`,
    to: `          ? Core.machineFailRates(machine.machineKey, 1)`
  },
  /* ── 四、界面渲染 ─────────────────────────────────────── */
  {
    name: 'M15 界面退回显示配方基准值（D80 原始缺陷）',
    file: UI,
    from: `        var actualFail = (m.failRates && m.failRates[rid] != null)
          ? m.failRates[rid]
          : (recipe.failChance || 0);`,
    to: `        var actualFail = (recipe.failChance || 0);`
  },
  {
    name: 'M16 界面不写「低 N 个百分点」',
    file: UI,
    from: `        if (baseFail - actualFail > 0.0001) {`,
    to: `        if (false) {`
  },
  {
    name: 'M17 界面不写「升级后失败率」',
    file: UI,
    from: `          if (pairs.length) {`,
    to: `          if (false) {`
  },
  {
    name: 'M18 界面不写升级按钮的 title',
    file: UI,
    from: `            upBtn.title = '升级后失败率：' + rateTxt;`,
    to: `            upBtn.title = '升级';`
  },
  {
    name: 'M19 界面把升级后的失败率写成当前值（收益是零）',
    file: UI,
    from: `              return (r && r.label ? r.label : p[0]) + ' ' +
                Math.round(p[1] * 100) + '%→' + Math.round(p[2] * 100) + '%';`,
    to: `              return (r && r.label ? r.label : p[0]) + ' ' +
                Math.round(p[1] * 100) + '%→' + Math.round(p[1] * 100) + '%';`
  },
  {
    name: 'M20 界面没有 failRates 兜底（老存档会崩）',
    file: UI,
    from: `        var actualFail = (m.failRates && m.failRates[rid] != null)
          ? m.failRates[rid]
          : (recipe.failChance || 0);`,
    to: `        var actualFail = m.failRates[rid];`
  },
  {
    name: 'M21 界面把失败率乘成 10 倍',
    file: UI,
    from: `        var failLabel = '失败率 ' + Math.round(actualFail * 100) + '%';`,
    to: `        var failLabel = '失败率 ' + Math.round(actualFail * 1000) + '%';`
  },
  {
    name: 'M22 界面不写失败率（整段丢掉）',
    file: UI,
    from: `          ' · ' + recipe.days + ' 天 · ' + failLabel));`,
    to: `          ' · ' + recipe.days + ' 天'));`
  }
];

function run() {
  let caught = 0, missed = 0;
  const failedNames = [];
  for (const m of MUTATIONS) {
    const raw = fs.readFileSync(m.file, 'utf8');
    /* 源文件是 CRLF，变异点写成 LF 会永远匹配不上 ——
     * 所以先统一成 LF 再比对，写回时再还原原来的行尾。 */
    const crlf = raw.indexOf('\r\n') !== -1;
    const src = raw.replace(/\r\n/g, '\n');
    const from = m.from.replace(/\r\n/g, '\n');
    const to = m.to.replace(/\r\n/g, '\n');
    if (src.indexOf(from) === -1) {
      console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了）');
      continue;
    }
    if (src.split(from).length - 1 > 1) {
      console.log('SKIP   ' + m.name + '  （变异点不唯一）');
      continue;
    }
    const mutated = src.replace(from, to);
    fs.writeFileSync(m.file, crlf ? mutated.replace(/\n/g, '\r\n') : mutated, 'utf8');
    let failed = false;
    try {
      execFileSync(process.execPath, [TEST], {cwd: root, stdio: 'pipe'});
    } catch (e) {
      failed = true;
    }
    fs.writeFileSync(m.file, raw, 'utf8');
    if (failed) { caught++; console.log('CAUGHT ' + m.name); }
    else { missed++; failedNames.push(m.name); console.log('MISSED ' + m.name + '  ← 契约没抓住，变异漏网'); }
  }
  console.log('\n' + caught + ' caught, ' + missed + ' missed');
  console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
  if (missed) {
    console.log('漏网的变异：');
    MUTATIONS.forEach(m => {
      if (failedNames.indexOf(m.name) >= 0) console.log('  · ' + m.name);
    });
  }
  console.log(missed === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
  process.exit(missed === 0 ? 0 : 1);
}
run();
