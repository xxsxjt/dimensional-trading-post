/* 变异测试 D84：确认契约测试真的能抓住「柜台出价八项分解不可见」的回归。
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
const CSS = path.join(root, 'src/wasteland-shop.css');
const TEST = path.join(root, 'tests/counter-bid-multiplier-visibility-contract.cjs');

const MUTATIONS = [
  /* ── 一、分解本身 ───────────────────────────────────────── */
  {
    name: 'M1 柜台状态不再写分解（D84 原始缺陷）',
    file: SHOP,
    from: `    cs.priceBreakdown = priceBreakdown;`,
    to: `    cs.priceBreakdown = [];`
  },
  {
    name: 'M2 分解少一项（只剩七项）',
    file: SHOP,
    from: `      { key: 'agedBonus', label: '陈年酒加成',     value: p.agedBonus },
`,
    to: ``
  },
  {
    name: 'M3 分解少一项（议价本事没了）',
    file: SHOP,
    from: `      { key: 'negotiate', label: '你的议价本事',   value: p.negotiate },
`,
    to: ``
  },
  {
    name: 'M4 分解的顺序被打乱（陈年加成跑到最前）',
    file: SHOP,
    from: `      { key: 'premium',   label: (npc && npc.label ? npc.label : '他') + '的身份定价',
        value: p.premium },
      { key: 'attitude',  label: '他今天的态度',   value: p.attitude },`,
    to: `      { key: 'attitude',  label: '他今天的态度',   value: p.attitude },
      { key: 'premium',   label: (npc && npc.label ? npc.label : '他') + '的身份定价',
        value: p.premium },`
  },
  {
    name: 'M5 分解里的身份定价被写死成 1.0',
    file: SHOP,
    from: `    var priceBreakdown = _priceBreakdown(npc, {
      premium:   npc.premium,`,
    to: `    var priceBreakdown = _priceBreakdown(npc, {
      premium:   1.0,`
  },
  {
    name: 'M6 分解里的达成率加成被写死成 1.3',
    file: SHOP,
    from: `      wantBonus: wantBonus,`,
    to: `      wantBonus: 1.3,`
  },
  {
    name: 'M7 分解里的批发加成被写死成 1.25',
    file: SHOP,
    from: `      bulkBonus: bulkBonus,`,
    to: `      bulkBonus: 1.25,`
  },
  {
    name: 'M8 分解里的陈年加成被写死成 1.3',
    file: SHOP,
    from: `      agedBonus: agedBonus,`,
    to: `      agedBonus: 1.3,`
  },
  {
    name: 'M9 分解里的议价加成被写死成 1.06',
    file: SHOP,
    from: `      negotiate: negotiateBonus,`,
    to: `      negotiate: 1.06,`
  },
  {
    name: 'M10 分解里的标签系数被写死成 1.0',
    file: SHOP,
    from: `      tag:       tagBonus.multiplier,`,
    to: `      tag:       1.0,`
  },
  {
    name: 'M11 分解里的声誉系数被写死成 1.0',
    file: SHOP,
    from: `      rep:       repFactor`,
    to: `      rep:       1.0`
  },
  /* ── 二、摆货前的基准 ───────────────────────────────────── */
  {
    name: 'M12 商旅上台时不摆分解（摆货前看不到）',
    file: SHOP,
    from: `    state.counterState.priceBreakdown = _baselineBreakdown(npc);`,
    to: `    state.counterState.priceBreakdown = [];`
  },
  {
    name: 'M13 基准分解不走 _priceBreakdown（自己另抄一份）',
    file: SHOP,
    from: `    return _priceBreakdown(npc, {
      premium:   npc.premium,`,
    to: `    return [
      { key: 'premium', label: '身份定价', value: 1.0 },
      { key: 'attitude', label: '态度', value: 1.0 },
      { key: 'wantBonus', label: '达成率', value: 1.0 },
      { key: 'bulkBonus', label: '批发', value: 1.0 },
      { key: 'agedBonus', label: '陈年', value: 1.0 },
      { key: 'negotiate', label: '议价', value: 1.0 },
      { key: 'tag', label: '标签', value: 1.0 },
      { key: 'rep', label: '名声', value: 1.0 }
    ];
    /* 下面这行永远走不到，但源码里还得留着 */
    return _priceBreakdown(npc, {
      premium:   npc.premium,`
  },
  {
    name: 'M14 基准分解里的达成率加成写死成 1.0（不是无缺口的 1.30）',
    file: SHOP,
    from: `      wantBonus: 1.0 + COUNTER_WANT_BONUS_MAX * 1.0,`,
    to: `      wantBonus: 1.0,`
  },
  {
    name: 'M15 基准分解里的议价加成写死成 1.0',
    file: SHOP,
    from: `      negotiate: 1 + COUNTER_NEGOTIATE_MAX * (negotiateSkill / 100),`,
    to: `      negotiate: 1.0,`
  },
  /* ── 三、界面 ───────────────────────────────────────────── */
  {
    name: 'M16 界面整段丢掉分解区（D84 原始缺陷）',
    file: UI,
    from: `    var priceParts = Array.isArray(s.priceBreakdown) ? s.priceBreakdown : [];
    if (priceParts.length) {`,
    to: `    var priceParts = [];
    if (priceParts.length) {`
  },
  {
    name: 'M17 界面不显示总乘数',
    file: UI,
    from: `        priceBox.appendChild(el('p', {class:'wl-counter-price__total'},
          '这些乘起来，你的货一共值原来的 ×' + total.toFixed(2) + '。'));`,
    to: ``
  },
  {
    name: 'M18 界面把总乘数写死成 1.00',
    file: UI,
    from: `          '这些乘起来，你的货一共值原来的 ×' + total.toFixed(2) + '。'));`,
    to: `          '这些乘起来，你的货一共值原来的 ×1.00。'));`
  },
  {
    name: 'M19 界面自己算乘数（抄一份 = 会跟公式走散）',
    file: UI,
    from: `    var priceParts = Array.isArray(s.priceBreakdown) ? s.priceBreakdown : [];`,
    to: `    var priceParts = Array.isArray(s.priceBreakdown) ? s.priceBreakdown : [];
    priceParts = [{key:'bulkBonus',label:'整单批发加成',value:1.25}];`
  },
  {
    name: 'M20 界面把陈年加成的门槛话删掉',
    file: UI,
    from: `        '他对陈年酒出得起价：酒放满 ' +`,
    to: `        '他对陈年酒出得起价：' +`
  },
  {
    name: 'M21 界面不写陈年的天数',
    file: UI,
    from: `        (Number.isFinite(s.agedBonusDays) ? s.agedBonusDays : '') +
        ' 天再拿来卖，能多拿三成（×' + s.agedBonusPotential.toFixed(2) + '）。'));`,
    to: `        ' 天再拿来卖，能多拿三成（×' + s.agedBonusPotential.toFixed(2) + '）。'));`
  },
  {
    name: 'M22 界面把陈年加成生效的提示删掉',
    file: UI,
    from: `    if (s.agedBonusActive) {`,
    to: `    if (false) {`
  },
  {
    name: 'M23 界面把分解区的 CSS 类名改掉（没样式 = 没画出来）',
    file: UI,
    from: `      var priceBox = el('div', {class:'wl-counter-price'});`,
    to: `      var priceBox = el('div', {class:'wl-counter-price-typo'});`
  },
  {
    name: 'M24 CSS 里的分解区样式被删掉',
    file: CSS,
    from: `.wl-counter-price { padding: 10px 12px; border: 1px solid var(--wl-rule); border-left: 2px solid var(--wl-accent); border-radius: 5px; background: #0f1e2a; }`,
    to: ``
  },
  {
    name: 'M25 CSS 里的乘数样式被删掉',
    file: CSS,
    from: `.wl-counter-price__value { font-variant-numeric: tabular-nums; font-weight: 650; color: var(--wl-amber); }`,
    to: ``
  },
  /* ── 四、兜底渲染 ───────────────────────────────────────── */
  {
    name: 'M26 兜底渲染不显示分解',
    file: SHOP,
    from: `        var priceParts = Array.isArray(cs.priceBreakdown) ? cs.priceBreakdown : [];
        if (priceParts.length) {`,
    to: `        var priceParts = [];
        if (priceParts.length) {`
  },
  {
    name: 'M27 兜底渲染不显示总乘数',
    file: SHOP,
    from: `            totalNote.textContent = '这些乘起来，你的货一共值原来的 ×' + priceTotal.toFixed(2) + '。';`,
    to: `            totalNote.textContent = '这些乘起来，你的货一共值原来的 ×1.00。';`
  },
  /* ── 五、状态生命周期 ───────────────────────────────────── */
  {
    name: 'M28 成交后分解没被清空（留给下一位商旅）',
    file: SHOP,
    from: `    cs.priceBreakdown  = [];
    cs.agedBonusActive = false;
    cs.agedBonusPotential = 1.0;
    cs.agedBonusDays = COUNTER_AGED_DAYS;
    cs.agedBonusReady  = false;
    /* 缺陷 D86：逐件调整跟着柜台一起清空。 */
    cs.itemAdjustments = [];
    cs.qualityFloorPenalty = null;
    cs.preferBonus = null;
    cs.tagPrefer = [];
    /* 缺陷 D87：真伪折价的两个系数跟着柜台一起清空。 */
    cs.fakeVerdictFactor = null;
    cs.unsureVerdictFactor = null;
    state._counterItems = {};`,
    to: `    state._counterItems = {};`
  },
  {
    name: 'M29 旧存档不补 priceBreakdown（读档后崩）',
    file: SHOP,
    from: `    if (!Array.isArray(state.counterState.priceBreakdown)) state.counterState.priceBreakdown = [];`,
    to: ``
  },
  {
    name: 'M30 旧存档不补 agedBonusActive',
    file: SHOP,
    from: `    if (typeof state.counterState.agedBonusActive !== 'boolean') state.counterState.agedBonusActive = false;`,
    to: ``
  },
  {
    name: 'M31b 换商旅时分解不重算（残留上一位的身份定价）',
    file: SHOP,
    from: `    state.counterState.priceBreakdown = _baselineBreakdown(npc);`,
    to: `    /* 换商旅时不重算 —— 留着上一位的 */`
  },
  /* ── 六、公式与常量 ─────────────────────────────────────── */
  {
    name: 'M31 出价公式少一项（偷偷去掉一个乘数）',
    file: SHOP,
    from: `    var multiplier = npc.premium * cs.attitude * wantBonus * bulkBonus *
                     agedBonus * negotiateBonus * tagBonus.multiplier * repFactor;`,
    to: `    var multiplier = npc.premium * cs.attitude * wantBonus * bulkBonus *
                     agedBonus * negotiateBonus * tagBonus.multiplier;`
  },
  {
    name: 'M32 陈年加成被改成 1.0（藏家不再为陈年酒多付钱）',
    file: SHOP,
    from: `      if (hasAged) agedBonus = AGED_BONUS;`,
    to: `      if (hasAged) agedBonus = 1.0;`
  },
  {
    name: 'M33 整单批发加成被改成 1.0',
    file: SHOP,
    from: `    var bulkBonus = (demandTotal > 0 && filledTotal >= demandTotal) ? COUNTER_BULK_BONUS : 1.0;`,
    to: `    var bulkBonus = 1.0;`
  },
  {
    name: 'M34 达成率加成被改成 0（凑得再齐也不加价）',
    file: SHOP,
    from: `    var wantBonus = 1.0 + COUNTER_WANT_BONUS_MAX * wantRatio;`,
    to: `    var wantBonus = 1.0;`
  },
  {
    name: 'M35 议价加成被改成 1.0（技能白练）',
    file: SHOP,
    from: `    var negotiateBonus = 1 + COUNTER_NEGOTIATE_MAX * (negotiateSkill / 100);`,
    to: `    var negotiateBonus = 1.0;`
  },
  {
    name: 'M36 陈年的天数门槛从 10 改成 30',
    file: SHOP,
    from: `  var COUNTER_AGED_DAYS       = 10;   /* 陈年多少天才算陈 */`,
    to: `  var COUNTER_AGED_DAYS       = 30;   /* 陈年多少天才算陈 */`
  },
  {
    name: 'M37 陈年加成常量从 1.30 改成 1.10',
    file: SHOP,
    from: `  var COUNTER_AGED_BONUS      = 1.30; /* 陈年酒加成 */`,
    to: `  var COUNTER_AGED_BONUS      = 1.10; /* 陈年酒加成 */`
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
