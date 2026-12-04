require('./lib/mutation-guard.cjs');
/* 访客报价区间契约的变异套件（缺陷 D68）
 *
 * 每条变异注入一个「D68 复发」的具体形态，
 * 然后跑 tests/visitor-offer-price-band-contract.cjs，
 * 断言它**必须红** —— 测试抓不住就等于没写。
 */
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');

/* 源码是 CRLF 行尾（Windows 上编辑出来的）。
 * 锚点写成 LF 会永远匹配不到 → 变异被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以两种行尾都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D68 原文：裸用 Math.round，不夹紧。 */
    name: 'M1 主路径退回裸用 Math.round（不夹紧）',
    file: SHOP,
    from: `      var band = _clampAskBand(listPrice, factor);
      if (!band) continue;
      var rawFactor = factor[0] + Math.random() * span;
      var ask = Math.round(listPrice * rawFactor);
      if (ask < band.lo) ask = band.lo;
      if (ask > band.hi) ask = band.hi;
      if (ask < 1) ask = 1;`,
    to: `      var rawFactor = factor[0] + Math.random() * span;
      var ask = Math.max(1, Math.round(listPrice * rawFactor));`
  },
  {
    /* 只夹下界不夹上界 → 报价可以冲破 1.12（哄抬物价）。 */
    name: 'M2 只夹下界不夹上界',
    file: SHOP,
    from: `      if (ask < band.lo) ask = band.lo;
      if (ask > band.hi) ask = band.hi;`,
    to: `      if (ask < band.lo) ask = band.lo;`
  },
  {
    /* 只夹上界不夹下界 → 报价可以跌破 0.86（白捡）。 */
    name: 'M3 只夹上界不夹下界',
    file: SHOP,
    from: `      if (ask < band.lo) ask = band.lo;
      if (ask > band.hi) ask = band.hi;`,
    to: `      if (ask > band.hi) ask = band.hi;`
  },
  {
    /* 下界用 round 而不是 ceil → 下限会被压破。 */
    name: 'M4 夹紧实现的下界用 round（不是 ceil）',
    file: SHOP,
    from: `    var low = Math.ceil(listPrice * lo);
    var high = Math.floor(listPrice * hi);`,
    to: `    var low = Math.round(listPrice * lo);
    var high = Math.floor(listPrice * hi);`
  },
  {
    /* 上界用 round 而不是 floor → 上限会被冲破。 */
    name: 'M5 夹紧实现的上界用 round（不是 floor）',
    file: SHOP,
    from: `    var low = Math.ceil(listPrice * lo);
    var high = Math.floor(listPrice * hi);`,
    to: `    var low = Math.ceil(listPrice * lo);
    var high = Math.round(listPrice * hi);`
  },
  {
    /* 标签路径退回自己抄一份全局带 → 角色带被冲破。 */
    name: 'M6 标签折扣路径自己抄上下界（角色带被冲破）',
    file: SHOP,
    from: `      var band = _clampAskBand(o.listPrice, roleBand);
      if (!band) return;
      var ask = Math.round(o.unitCost * factor);
      if (ask < band.lo) ask = band.lo;
      if (ask > band.hi) ask = band.hi;`,
    to: `      var lo = 0.86, hi = 1.12;
      var ask = Math.max(1, Math.round(o.unitCost * factor));
      var min = Math.ceil(o.listPrice * lo);
      var max = Math.floor(o.listPrice * hi);
      if (ask < min) ask = min;
      if (ask > max) ask = max;`
  },
  {
    /* 角色带表达不出来时不退回全局带 → 返回空区间，报价乱飞。 */
    name: 'M7 角色带表达不出来时不退回全局带',
    file: SHOP,
    from: `    if (high < low) {
      low = Math.ceil(listPrice * VISITOR_ECON_BAND[0]);
      high = Math.floor(listPrice * VISITOR_ECON_BAND[1]);
    }`,
    to: `    /* mutated: no fallback to the global band */`
  },
  {
    /* 角色带被全局带吞掉 → 角色定价表彻底失效。 */
    name: 'M8 角色带被全局带吞掉（角色定价表失效）',
    file: SHOP,
    from: `    var lo = band && band[0] > 0 ? band[0] : VISITOR_ECON_BAND[0];
    var hi = band && band[1] > lo ? band[1] : VISITOR_ECON_BAND[1];`,
    to: `    var lo = VISITOR_ECON_BAND[0];
    var hi = VISITOR_ECON_BAND[1];`
  },
  {
    /* 兜底换货路径不再夹紧 → 那一件报价可以白捡。
     * （缺陷 D68 修完，兜底路径也走共享夹紧实现了。） */
    name: 'M9 兜底换货路径不再夹紧',
    file: SHOP,
    from: `          var pickBand = _clampAskBand(pick.listPrice, factor);
          var newAsk = pickBand ? pickBand.lo : Math.max(1, Math.ceil(pick.listPrice * factor[0]));`,
    to: `          var newAsk = Math.max(1, Math.round(pick.listPrice * factor[0]));`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'visitor-offer-price-band-contract.cjs')],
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
