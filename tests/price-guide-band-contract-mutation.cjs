/* 变异测试 D91：每一条变异都必须被契约测试抓住。
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」——
 * 所以这里对实现的**每一处关键写法**都做一次变异，
 * 看契约会不会红。红了 = 契约确实在守门。
 *
 * 变异覆盖：
 *   · 口径函数被删 / 不再用
 *   · 进货区间写死一个数（不取 VISITOR_ECON_BAND）
 *   · 身份定价 / 态度的上下界写死（不取角色配置表）
 *   · 标签上下界退回自己遍历 TAG_EFFECTS
 *   · 声誉上下界写死
 *   · 加成系数写死
 *   · 口径函数抽了随机数（PRNG 契约）
 *   · shop 不再下发 priceGuide
 *   · 界面退回自己算（×1.3 / ×0.65）
 *   · 界面不再读 item.priceGuide
 *   · 界面不再显示区间（退回单值）
 *   · 界面不再写「零售区间」/「加成区间」/「收购区间」
 *   · 拿不到区间时界面编一个数出来
 *   · 参考估价表退回写死的 1.3 / 0.65
 *   · 基础区间与加成区间不再分开报
 */
'use strict'
require('./lib/mutation-guard.cjs');;
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'price-guide-band-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');
const NPC = path.join(root, 'src', 'wasteland-npc.js');

const MUTATIONS = [
  {
    /* 口径函数被删掉 —— 契约钉的是「只有一处」。 */
    name: 'M1 口径函数被删掉',
    file: SHOP,
    from: `  function _priceGuide() {`,
    to: `  function _priceGuide() { return {acquireLow: 0.86, acquireHigh: 1.12, counterLow: 1, counterHigh: 1, bonusLow: 1, bonusHigh: 1, totalLow: 1, totalHigh: 1, wantBonusMax: 1.3, bulkBonus: 1.25, agedBonus: 1.3, negotiateMax: 1.06, excludedFactor: 0.2}; }
  function _priceGuideDead() {`
  },
  {
    /* 进货区间写死一个数 —— 不取真表。 */
    name: 'M2 进货区间写死一个数',
    file: SHOP,
    from: `    var acquireLow  = VISITOR_ECON_BAND[0];
    var acquireHigh = VISITOR_ECON_BAND[1];`,
    to: `    var acquireLow  = 0.65;
    var acquireHigh = 1.30;`
  },
  {
    /* 身份定价的上下界写死 —— 不取角色配置表。 */
    name: 'M3 身份定价上下界写死',
    file: SHOP,
    from: `    var premiumLow = COUNTER_PREMIUM_DEFAULT, premiumHigh = COUNTER_PREMIUM_DEFAULT;
    for (var i = 0; i < NPC_ROLE_CONFIGS.length; i++) {
      var p = NPC_ROLE_CONFIGS[i].premium;
      if (!isFinite(p)) continue;
      if (p < premiumLow) premiumLow = p;
      if (p > premiumHigh) premiumHigh = p;
    }`,
    to: `    var premiumLow = 1.0, premiumHigh = 1.45;`
  },
  {
    /* 态度的上下界写死 —— 不取角色配置表。 */
    name: 'M4 态度上下界写死',
    file: SHOP,
    from: `    if (!isFinite(attLow)) { attLow = 1.0; attHigh = 1.0; }`,
    to: `    attLow = 0.95; attHigh = 1.05;`
  },
  {
    /* 标签上下界退回自己遍历 TAG_EFFECTS —— 算出一个不存在的商旅。 */
    name: 'M5 标签上下界退回自己遍历 TAG_EFFECTS',
    file: SHOP,
    from: `    if (NPC.counterTagBand) {
      var tagBand = NPC.counterTagBand();
      if (tagBand && isFinite(tagBand.min) && isFinite(tagBand.max)) {
        tagLow = tagBand.min;
        tagHigh = tagBand.max;
      }
    }`,
    to: `    if (NPC.TAG_EFFECTS) {
      Object.keys(NPC.TAG_EFFECTS).forEach(function (tag) {
        var eff = NPC.TAG_EFFECTS[tag];
        if (!eff || typeof eff.counter !== 'number') return;
        var mm = 1 + eff.counter;
        if (mm < tagLow) tagLow = mm;
        if (mm > tagHigh) tagHigh = mm;
      });
    }`
  },
  {
    /* 声誉系数写死。 */
    name: 'M6 声誉系数上下界写死',
    file: SHOP,
    from: `      var worst = NPC.reputationFactor(-100);`,
    to: `      var worst = 0.75;`
  },
  {
    /* 批发加成写死一个跟常量不一样的数。 */
    name: 'M7 批发加成写死',
    file: SHOP,
    from: `    var bulkLow = 1.0, bulkHigh = COUNTER_BULK_BONUS;`,
    to: `    var bulkLow = 1.0, bulkHigh = 1.50;`
  },
  {
    /* 达成率加成写死。 */
    name: 'M8 达成率加成写死',
    file: SHOP,
    from: `    var wantHigh = 1.0 + COUNTER_WANT_BONUS_MAX;`,
    to: `    var wantHigh = 1.50;`
  },
  {
    /* 口径函数抽了随机数 —— PRNG 契约。 */
    name: 'M9 口径函数抽了随机数',
    file: SHOP,
    from: `    var baseLow  = premiumLow * attLow;`,
    to: `    var baseLow  = premiumLow * attLow * (1 + Math.random() * 0.1);`
  },
  {
    /* shop 不再下发 priceGuide。 */
    name: 'M10 shop 不再下发 priceGuide',
    file: SHOP,
    from: `    out.priceGuide = _priceGuide();`,
    to: `    out.priceGuide = undefined;`
  },
  {
    /* 界面退回自己算「建议零售」。 */
    name: 'M11 界面退回自己算「建议零售」',
    file: UI,
    from: `      var gCounterLow  = guide && isFinite(guide.counterLow)  ? guide.counterLow  : null;
      var gCounterHigh = guide && isFinite(guide.counterHigh) ? guide.counterHigh : null;`,
    to: `      var gCounterLow  = marketPrice != null ? 1.3 : null;
      var gCounterHigh = marketPrice != null ? 1.3 : null;`
  },
  {
    /* 界面退回自己算「建议收购」。 */
    name: 'M12 界面退回自己算「建议收购」',
    file: UI,
    from: `      var gAcquireLow  = guide && isFinite(guide.acquireLow)  ? guide.acquireLow  : null;
      var gAcquireHigh = guide && isFinite(guide.acquireHigh) ? guide.acquireHigh : null;`,
    to: `      var gAcquireLow  = marketPrice != null ? 0.65 : null;
      var gAcquireHigh = marketPrice != null ? 0.65 : null;`
  },
  {
    /* 界面不再读 item.priceGuide —— 直接忽略。 */
    name: 'M13 界面不再读 item.priceGuide',
    file: UI,
    from: `      var guide = (item && item.priceGuide) || null;`,
    to: `      var guide = null;`
  },
  {
    /* 界面不再显示区间（退回单值）。 */
    name: 'M14 界面不再显示区间',
    file: UI,
    from: `              text: '¤ ' + Math.round(marketPrice * gCounterLow).toLocaleString() +
                    '~' + Math.round(marketPrice * gCounterHigh).toLocaleString() }`,
    to: `              text: '¤ ' + Math.round(marketPrice * gCounterLow).toLocaleString() }`
  },
  {
    /* 界面不再写「零售区间」。 */
    name: 'M15 界面不再写「零售区间」',
    file: UI,
    from: `        guideLines.push('零售区间（×' + gCounterLow.toFixed(2) + '~×' + gCounterHigh.toFixed(2) +`,
    to: `        guideLines.push('价格区间（×' + gCounterLow.toFixed(2) + '~×' + gCounterHigh.toFixed(2) +`
  },
  {
    /* 界面不再写「加成区间」。 */
    name: 'M16 界面不再写「加成区间」',
    file: UI,
    from: `          guideLines.push('加成区间 ×' + gBonusLow.toFixed(2) + '~×' + gBonusHigh.toFixed(2) +`,
    to: `          guideLines.push('额外项 ×' + gBonusLow.toFixed(2) + '~×' + gBonusHigh.toFixed(2) +`
  },
  {
    /* 界面不再写「收购区间」。 */
    name: 'M17 界面不再写「收购区间」',
    file: UI,
    from: `        guideLines.push('收购区间（×' + gAcquireLow.toFixed(2) + '~×' + gAcquireHigh.toFixed(2) +`,
    to: `        guideLines.push('买入带（×' + gAcquireLow.toFixed(2) + '~×' + gAcquireHigh.toFixed(2) +`
  },
  {
    /* 拿不到区间时界面编一个数出来 —— 不许。 */
    name: 'M18 拿不到区间时界面编一个数',
    file: UI,
    from: `        (gCounterLow != null && gCounterHigh != null)
          ? { label: '建议零售', value: null, color: AMBER,`,
    to: `        true
          ? { label: '建议零售', value: null, color: AMBER,`
  },
  {
    /* 拿不到收购区间时界面编一个数出来。 */
    name: 'M19 拿不到收购区间时界面编一个数',
    file: UI,
    from: `        (gAcquireLow != null && gAcquireHigh != null)
          ? { label: '建议收购', value: null, color: PHOSPHOR_DIM,`,
    to: `        true
          ? { label: '建议收购', value: null, color: PHOSPHOR_DIM,`
  },
  {
    /* 参考估价表退回写死的 1.3。 */
    name: 'M20 参考估价表退回写死的 1.3',
    file: SHOP,
    from: `        Math.round(price * guide.counterLow)  + '~' + Math.round(price * guide.counterHigh),`,
    to: `        Math.round(price * 1.3),`
  },
  {
    /* 参考估价表退回写死的 0.65。 */
    name: 'M21 参考估价表退回写死的 0.65',
    file: SHOP,
    from: `        Math.round(price * guide.acquireLow) + '~' + Math.round(price * guide.acquireHigh)`,
    to: `        Math.round(price * 0.65)`
  },
  {
    /* 基础区间与加成区间不再分开 —— 混成一个数。 */
    name: 'M22 基础与加成混成一个数',
    file: SHOP,
    from: `      counterLow:  baseLow,
      counterHigh: baseHigh,`,
    to: `      counterLow:  baseLow * bonusLow,
      counterHigh: baseHigh * bonusHigh,`
  },
  {
    /* 完整区间不再等于 基础 × 加成。 */
    name: 'M23 完整区间不再等于 基础 × 加成',
    file: SHOP,
    from: `      totalLow:  baseLow * bonusLow,
      totalHigh: baseHigh * bonusHigh,`,
    to: `      totalLow:  baseLow,
      totalHigh: baseHigh,`
  },
  {
    /* 加成里的「声誉系数」被拿掉 —— 玩家不知道名声能救回来多少。 */
    name: 'M24 加成里去掉声誉系数',
    file: SHOP,
    from: `    var bonusLow  = wantLow * bulkLow * agedLow * negotiateLow * tagLow * repLow;
    var bonusHigh = wantHigh * bulkHigh * agedHigh * negotiateHigh * tagHigh * repHigh;`,
    to: `    var bonusLow  = wantLow * bulkLow * agedLow * negotiateLow * tagLow;
    var bonusHigh = wantHigh * bulkHigh * agedHigh * negotiateHigh * tagHigh;`
  },
  {
    /* counterTagBand 出口被删 —— shop 拿不到标签上下界。 */
    name: 'M25 counterTagBand 出口被删',
    file: NPC,
    from: `    counterTagBand:counterTagBand,`,
    to: `    counterTagBand:undefined,`
  },
  {
    /* counterTagBand 少算一个标签 —— 上下界被低估。 */
    name: 'M26 counterTagBand 少算一个标签',
    file: NPC,
    from: `    var maxCount = (identityHasEffect ? 1 : 0) + Math.min(2, shoppingMax);`,
    to: `    var maxCount = (identityHasEffect ? 1 : 0) + Math.min(1, shoppingMax);`
  },
  {
    /* counterTagBand 抽了随机数 —— PRNG 契约。 */
    name: 'M27 counterTagBand 抽了随机数',
    file: NPC,
    from: `    var mults = withEffect.map(function (t) { return 1 + TAG_EFFECTS[t].counter; });`,
    to: `    var mults = withEffect.map(function (t) { return (1 + TAG_EFFECTS[t].counter) * (1 + Math.random() * 0.01); });`
  },
  {
    /* 进货区间的上界写死 —— 收购上限对不上。 */
    name: 'M28 进货区间上界写死',
    file: SHOP,
    from: `    var acquireHigh = VISITOR_ECON_BAND[1];`,
    to: `    var acquireHigh = 1.05;`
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
