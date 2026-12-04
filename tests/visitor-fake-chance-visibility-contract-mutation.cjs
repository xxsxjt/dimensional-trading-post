/* 变异测试 D82：确认契约测试真的能抓住「仿品率不可见」的回归。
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
const SHOP = path.join(root, 'src/wasteland-shop.js');
const UI = path.join(root, 'src/wasteland-ui.js');
const TEST = path.join(root, 'tests/visitor-fake-chance-visibility-contract.cjs');

const MUTATIONS = [
  /* ── 一、shop 的下发 ────────────────────────────────────── */
  {
    name: 'M1 shop 不下发 visitorFakeChance',
    file: SHOP,
    from: `          visitorFakeChance: VISITOR_FAKE_CHANCE,`,
    to: `          visitorFakeChance: null,`
  },
  {
    name: 'M2 shop 不下发 fakeSellFactor',
    file: SHOP,
    from: `          fakeSellFactor: FAKE_PENALTY_FAKE,`,
    to: `          fakeSellFactor: null,`
  },
  {
    name: 'M3 shop 不下发 unsureSellFactor',
    file: SHOP,
    from: `          unsureSellFactor: FAKE_PENALTY_UNSURE,`,
    to: `          unsureSellFactor: null,`
  },
  /* ── 二、界面的渲染 ─────────────────────────────────────── */
  {
    name: 'M4 界面整段丢掉仿品率那一行（D82 原始缺陷）',
    file: UI,
    from: `      if (Number.isFinite(s.visitorFakeChance) && s.visitorFakeChance > 0) {`,
    to: `      if (false) {`
  },
  {
    name: 'M5 界面不写仿品率',
    file: UI,
    from: `        fakeLine.textContent = '他带来的货里有 ' + Math.round(fc * 100) + '% 的概率是仿品' +`,
    to: `        fakeLine.textContent = '他带来的货里有些是仿品' +`
  },
  {
    name: 'M6 界面不写假货的折价',
    file: UI,
    from: `          '。假货只能按 ' + Math.round(fp * 100) + '% 的价出手，等于每件假货亏 ' +`,
    to: `          '。假货卖不掉。' +`
  },
  {
    name: 'M7 界面把折价写成 100%（说假货不亏）',
    file: UI,
    from: `          '。假货只能按 ' + Math.round(fp * 100) + '% 的价出手，等于每件假货亏 ' +`,
    to: `          '。假货只能按 ' + Math.round(fp * 100) + '% 的价出手，等于每件假货不亏 ' +`
  },
  {
    name: 'M8 界面不写期望损失',
    file: UI,
    from: `          '，买齐这一柜期望损失约 ' + Math.round(expectedLoss * 100) + '% 的货值。' +`,
    to: `          '。' +`
  },
  {
    name: 'M9 界面把期望损失算成零（赌注规模被抹掉）',
    file: UI,
    from: `        var expectedLoss = expectedFake * (1 - fp);`,
    to: `        var expectedLoss = 0;`
  },
  {
    name: 'M10 界面把期望损失算错（漏了假货数）',
    file: UI,
    from: `        var expectedLoss = expectedFake * (1 - fp);`,
    to: `        var expectedLoss = (1 - fp);`
  },
  {
    name: 'M11 界面不写期望假货件数',
    file: UI,
    from: `          '（' + totalPieces + ' 件里期望 ' + expectedFake.toFixed(1) + ' 件是假的）' +`,
    to: `          '（' + totalPieces + ' 件）' +`
  },
  {
    name: 'M12 界面不告诉玩家可以自己查',
    file: UI,
    from: `          '买回来自己查，第一次免费。';`,
    to: `          '';`
  },
  {
    name: 'M13 界面硬编码折价 0.35（口径分叉）',
    file: UI,
    from: `        var fp = Number.isFinite(s.fakeSellFactor) ? s.fakeSellFactor : 1;`,
    to: `        var fp = 0.35;`
  },
  {
    name: 'M14 界面把仿品率当 0 处理（拿不到就不写，等于没写）',
    file: UI,
    from: `      if (Number.isFinite(s.visitorFakeChance) && s.visitorFakeChance > 0) {`,
    to: `      if (Number.isFinite(s.visitorFakeChance) && s.visitorFakeChance > 1) {`
  },
  {
    name: 'M15 界面在没货时也写那一行（谎报）',
    file: UI,
    from: `    if (carried.length) {`,
    to: `    if (carried.length || true) {`
  },
  {
    name: 'M16 界面把期望假货件数算错（不乘件数）',
    file: UI,
    from: `        var expectedFake = totalPieces * fc;`,
    to: `        var expectedFake = fc;`
  },
  {
    name: 'M17 界面给单件货标概率（逐件泄露 = 破掉 D41 的封堵）',
    file: UI,
    from: `        if (isContraband(offer)) {
          meta.appendChild(el('i', {class:'wl-supply-tag wl-supply-tag--contraband'}, '⚡ 违禁'));
        }`,
    to: `        if (isContraband(offer)) {
          meta.appendChild(el('i', {class:'wl-supply-tag wl-supply-tag--contraband'}, '⚡ 违禁'));
        }
        if (s.visitorFakeChance) {
          meta.appendChild(el('i', {class:'wl-supply-tag wl-supply-tag--fake'},
            '有 ' + Math.round(s.visitorFakeChance * 100) + '% 概率是仿品'));
        }`
  },
  {
    name: 'M18 shop 改判真伪时不再用 VISITOR_FAKE_CHANCE',
    file: SHOP,
    from: `      var genuine = Math.random() > VISITOR_FAKE_CHANCE;`,
    to: `      var genuine = Math.random() > 0.05;`
  },
  {
    name: 'M19 界面把仿品率乘成 10 倍',
    file: UI,
    from: `        fakeLine.textContent = '他带来的货里有 ' + Math.round(fc * 100) + '% 的概率是仿品' +`,
    to: `        fakeLine.textContent = '他带来的货里有 ' + Math.round(fc * 1000) + '% 的概率是仿品' +`
  },
  {
    name: 'M20 界面拿不到折价时谎报损失（退回 0.35 而不是 1.0）',
    file: UI,
    from: `        var fp = Number.isFinite(s.fakeSellFactor) ? s.fakeSellFactor : 1;`,
    to: `        var fp = Number.isFinite(s.fakeSellFactor) ? s.fakeSellFactor : 0.35;`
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
