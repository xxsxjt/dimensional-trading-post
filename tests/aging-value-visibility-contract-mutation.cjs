/* 变异测试 D85：确认契约测试真的能抓住「酒越放越值钱却看不见」的回归。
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
const CSS = path.join(root, 'src/wasteland-shop.css');
const TEST = path.join(root, 'tests/aging-value-visibility-contract.cjs');

const MUTATIONS = [
  /* ── 一、core 的口径 ─────────────────────────────────────── */
  {
    name: 'M1 core 不再导出 agingMultiplier（口径无处可问）',
    file: CORE,
    from: `    agingMultiplier: agingMultiplier,`,
    to: `    /* mutated: agingMultiplier is no longer exported */`
  },
  {
    name: 'M2 core 少导出封顶天数常量（界面答不出「还差几天」）',
    file: CORE,
    from: `    AGING_CAP_DAYS: AGING_CAP_DAYS,`,
    to: `    /* mutated: AGING_CAP_DAYS is no longer exported */`
  },
  {
    name: 'M3 computePrice 不再用 agingMultiplier（自己另算一份）',
    file: CORE,
    from: `      var ageMult=agingMultiplier(item).mult;`,
    to: `      var ageMult=Math.min(3, 1+item.agedDays*0.01);`
  },
  {
    name: 'M4 老化倍率写成每天 +2%（口径被偷偷改掉）',
    file: CORE,
    from: `    var mult=Math.min(AGING_CAP,1+days*AGING_RATE);`,
    to: `    var mult=Math.min(AGING_CAP,1+days*AGING_RATE*2);`
  },
  {
    name: 'M5 老化倍率不封顶（酒可以无限涨）',
    file: CORE,
    from: `    var mult=Math.min(AGING_CAP,1+days*AGING_RATE);`,
    to: `    var mult=1+days*AGING_RATE;`
  },
  {
    name: 'M6 老化倍率封顶写成 ×5（封顶变了但常量没改）',
    file: CORE,
    from: `    var mult=Math.min(AGING_CAP,1+days*AGING_RATE);`,
    to: `    var mult=Math.min(5,1+days*AGING_RATE);`
  },
  {
    name: 'M7 老化倍率不再报 capped（到顶了界面也不知道）',
    file: CORE,
    from: `    var capped=days*AGING_RATE>=AGING_CAP-1;`,
    to: `    var capped=false;`
  },
  {
    name: 'M8 老化倍率不再报还差几天到顶',
    file: CORE,
    from: `      daysToCap: capped?0:Math.ceil((AGING_CAP-1- days*AGING_RATE)/AGING_RATE)`,
    to: `      daysToCap: 0`
  },
  {
    name: 'M9 agingMultiplier 抽了随机数（PRNG 契约破了）',
    file: CORE,
    from: `    var mult=Math.min(AGING_CAP,1+days*AGING_RATE);`,
    to: `    var mult=Math.min(AGING_CAP,1+days*AGING_RATE) * (0.5 + Math.random() * 0.5);`
  },
  {
    name: 'M10 负天数算出负倍率（货倒贴钱）',
    file: CORE,
    from: `    var days=(typeof item.agedDays==='number'&&isFinite(item.agedDays))?Math.max(0,Math.round(item.agedDays)):0;`,
    to: `    var days=(typeof item.agedDays==='number'&&isFinite(item.agedDays))?Math.round(item.agedDays):0;`
  },

  /* ── 二、shop 的转发 ─────────────────────────────────────── */
  {
    name: 'M11 shop 不再把 aging 带给界面（界面没东西可显示）',
    file: SHOP,
    from: `      aging: Core.agingMultiplier ? Core.agingMultiplier(item) : null`,
    to: `      aging: null`
  },
  {
    name: 'M12 shop 自己另算一遍老化（口径分叉）',
    file: SHOP,
    from: `      aging: Core.agingMultiplier ? Core.agingMultiplier(item) : null`,
    to: `      aging: { mult: Math.min(3, 1 + (item.agedDays || 0) * 0.01), days: item.agedDays || 0, rate: 0.01, cap: 3, capped: false, daysToCap: 200 }`
  },

  /* ── 三、界面的显示 ──────────────────────────────────────── */
  {
    name: 'M13 界面不再显示「陈年涨价」',
    file: UI,
    from: `      (item.aging && Number.isFinite(item.aging.mult) && item.aging.mult > 1)
        ? ['陈年涨价', '+' + Math.round((item.aging.mult - 1) * 100) + '%（×' + item.aging.mult.toFixed(2) + '）']
        : null,`,
    to: `      null,`
  },
  {
    name: 'M14 界面不再写「每天涨多少」',
    file: UI,
    from: `      var agText = '每放一天涨 ' + Math.round(agRate * 100) + '%，封顶 ×' + agCap.toFixed(2) + '。';`,
    to: `      var agText = '这批酒已经陈了。';`
  },
  {
    name: 'M15 界面不再写封顶在哪儿',
    file: UI,
    from: `        agText += '再放 ' + aging.daysToCap + ' 天到顶（最多 ×' + agCap.toFixed(2) + '）。';`,
    to: `        agText += '再放 ' + aging.daysToCap + ' 天。';`
  },
  {
    name: 'M16 界面不再说「已经到顶」',
    file: UI,
    from: `        agText += '已经到顶了，再放也不涨。';`,
    to: `        agText += '还能继续放。';`
  },
  {
    name: 'M17 老化说明块整个不渲染',
    file: UI,
    from: `    var aging = item.aging;
    if (aging && Number.isFinite(aging.mult) && aging.days > 0) {`,
    to: `    var aging = null;
    if (aging && Number.isFinite(aging.mult) && aging.days > 0) {`
  },
  {
    name: 'M18 界面把老化倍率写死成每天 1%（不读 core 的 rate）',
    file: UI,
    from: `      var agRate = aging.rate;`,
    to: `      var agRate = 0.01;`
  },
  {
    name: 'M19 界面把封顶写死成 ×3（不读 core 的 cap）',
    file: UI,
    from: `      var agCap = aging.cap;`,
    to: `      var agCap = 3;`
  },
  {
    name: 'M20 待领区不再显示老化倍率',
    file: UI,
    from: `        if (ageMult > 1) {
          sub += '（估值 ×' + ageMult.toFixed(2) + '）';
        }`,
    to: ``
  },
  {
    name: 'M21 老化说明块没有样式（死样式）',
    file: CSS,
    from: `.wl-detail__aging {`,
    to: `/* mutated: no style for the aging block */`
  },
  {
    name: 'M22 老化说明块的类名对不上 CSS',
    file: UI,
    from: `      var agBox = el('div', {class:'wl-detail__aging'});`,
    to: `      var agBox = el('div', {class:'wl-detail__aging-typo'});`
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
  console.log('基线就红 —— 先修好再谈变异测试。');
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
  /* 源码行尾可能不一 —— 两种变体都试，命中哪个用哪个 */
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
