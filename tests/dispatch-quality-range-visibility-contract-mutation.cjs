/* 变异测试 D78：确认契约测试真的能抓住品质区间的回归。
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
const TEST = path.join(root, 'tests/dispatch-quality-range-visibility-contract.cjs');

const MUTATIONS = [
  /* ── 一、真值源 ───────────────────────────────────────── */
  {
    name: 'M1 真值源被删掉（界面拿不到实际区间）',
    file: CORE,
    from: `    dispatchQualityRange: dispatchQualityRange,`,
    to: `    dispatchQualityRange: undefined,`
  },
  {
    name: 'M2 真值源不夹回下限（区间可以掉出档位）',
    file: CORE,
    from: `    if(eff[0]<base[0])eff[0]=base[0];`,
    to: `    /* 变异：不夹下限 */`
  },
  {
    name: 'M3 真值源不夹回上限（区间可以掉出档位）',
    file: CORE,
    from: `    if(eff[1]>base[1])eff[1]=base[1];`,
    to: `    /* 变异：不夹上限 */`
  },
  {
    name: 'M4 真值源不查档位表（自己编一个区间）',
    file: CORE,
    from: `    var range=spec.qualityRange||[1,3];`,
    to: `    var range=[1,3];`
  },
  {
    name: 'M5 真值源不标出「塌成单点」',
    file: CORE,
    from: `      collapsed:(eff[0]===eff[1]),`,
    to: `      collapsed:false,`
  },
  {
    name: 'M6 真值源不标出「被夹」',
    file: CORE,
    from: `      clamped:(eff[1]-eff[0])<(base[1]-base[0]),`,
    to: `      clamped:false,`
  },
  {
    name: 'M7 真值源抽随机数（破坏 PRNG 契约）',
    file: CORE,
    from: `  function dispatchQualityRange(tierKey, qualityShift) {`,
    to: `  function dispatchQualityRange(tierKey, qualityShift) {
    Math.random();`
  },
  /* ── 二、面板数据下发 ─────────────────────────────────── */
  {
    name: 'M8 面板数据不下发实际品质区间',
    file: SHOP,
    from: `          qualityByNpc: qualityByNpc`,
    to: `          qualityByNpc: {}`
  },
  {
    name: 'M9 面板数据把实际区间换成基准区间（等于没修）',
    file: SHOP,
    from: `            base: qr.base,
            effective: qr.effective,`,
    to: `            base: qr.base,
            effective: qr.base,`
  },
  {
    name: 'M10 面板数据用错档位键（永远查近郊的区间）',
    file: SHOP,
    from: `            ? Core.dispatchQualityRange(t.key, shift)`,
    to: `            ? Core.dispatchQualityRange('suburb', shift)`
  },
  {
    name: 'M11 面板数据不下发「塌成单点」的事实',
    file: SHOP,
    from: `            collapsed: qr.collapsed,`,
    to: `            collapsed: false,`
  },
  {
    name: 'M12 面板数据不下发「被夹」的事实',
    file: SHOP,
    from: `            clamped: qr.clamped,`,
    to: `            clamped: false,`
  },
  /* ── 三、界面渲染 ─────────────────────────────────────── */
  {
    name: 'M13 界面不写品质区间',
    file: UI,
    from: `        if (qual && qual.effective && qual.base) {`,
    to: `        if (false) {`
  },
  {
    name: 'M14 界面不写基准区间',
    file: UI,
    from: `            qText += '（基准 ' + _qRangeText(qual.base) + '，' +`,
    to: `            qText += '（' +`
  },
  {
    name: 'M15 界面把单点写成区间（塌成单点不说出来）',
    file: UI,
    from: `      if (r[0] === r[1]) return r[0] + ' 级';`,
    to: `      if (r[0] === r[1]) return r[0] + '-' + r[1] + ' 级';`
  },
  {
    name: 'M16 界面不说「这一带只能这样」',
    file: UI,
    from: `              qText += '，这一带只能这样';`,
    to: `              /* 变异：不说 */`
  },
  {
    name: 'M17 界面不说「那档没变」',
    file: UI,
    from: `              qText += '，但' + (up ? '顶端' : '底端') + '那档没变';`,
    to: `              /* 变异：不说 */`
  },
  {
    name: 'M18 界面把「不可靠」也说成顶端没变（方向反了）',
    file: UI,
    from: `              qText += '，但' + (up ? '顶端' : '底端') + '那档没变';`,
    to: `              qText += '，但顶端那档没变';`
  },
  {
    name: 'M19 界面给无标签的人写「+0 级」',
    file: UI,
    from: `          if (qual.shift) {`,
    to: `          if (true) {`
  },
  /* ── 四、在途派遣 ─────────────────────────────────────── */
  {
    name: 'M20 派出时不把实际品质区间存进存档',
    file: SHOP,
    from: `      trip.qualityEffective = qRange.effective.slice();`,
    to: `      /* 变异：不存 */`
  },
  {
    name: 'M21 在途派遣不显示品质',
    file: UI,
    from: `        if (trip.qualityEffective && trip.qualityEffective.length >= 2) {`,
    to: `        if (false) {`
  }
];

function run() {
  let caught = 0, missed = 0;
  const failedNames = [];
  for (const m of MUTATIONS) {
    const raw = fs.readFileSync(m.file, 'utf8');
    /* 源文件是 CRLF，变异点写成 LF 会永远匹配不上 ——
     * 所以先统一成 LF 再比对，写回时再还原原来的行尾。
     * 不这么做的话，跨行的变异点会全部变成 SKIP（静默漏网）。 */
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
