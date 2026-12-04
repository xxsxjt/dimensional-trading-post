/* 变异测试 D83：确认契约测试真的能抓住「行情冲击剩余天数不可见」的回归。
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
const UI = path.join(root, 'src/wasteland-ui.js');
const CSS = path.join(root, 'src/wasteland-shop.css');
const TEST = path.join(root, 'tests/market-shock-duration-visibility-contract.cjs');

const MUTATIONS = [
  /* ── 一、core 的常量口径 ────────────────────────────────── */
  {
    name: 'M1 行情事件的判定不再走 MARKET_EVENT_CHANCE',
    file: CORE,
    from: `      if(Math.random()<MARKET_EVENT_CHANCE){`,
    to: `      if(Math.random()<0.15){`
  },
  {
    name: 'M2 core 不再导出 marketShockState',
    file: CORE,
    from: `    marketShockState: marketShockState,`,
    to: `    marketShockState: null,`
  },
  {
    name: 'M3 界面拿不到口径时的兜底被拿掉',
    file: CORE,
    from: `  function marketShockState(market){
    var out={byCategory:{},any:false};`,
    to: `  function marketShockState(market){
    if(!market)return null;
    var out={byCategory:{},any:false};`
  },
  /* ── 二、剩余天数的算法 ─────────────────────────────────── */
  {
    name: 'M4 剩余天数被写成永远 1',
    file: CORE,
    from: `      var days=rec.stockout?rec.stockout.days:0;`,
    to: `      var days=1;`
  },
  {
    name: 'M5 剩余天数不再取最晚结束的那一条',
    file: CORE,
    from: `      rec.shocks.forEach(function(sh){ if(sh.days>days)days=sh.days; });`,
    to: `      rec.shocks.forEach(function(sh){ if(sh.days<days)days=sh.days; });`
  },
  {
    name: 'M6 断供剩余天数被忽略',
    file: CORE,
    from: `      var days=rec.stockout?rec.stockout.days:0;`,
    to: `      var days=0;`
  },
  {
    name: 'M7 方向不再按净效果算（改成看最后一条）',
    file: CORE,
    from: `      rec.direction=rec.stockout?'up':(rec.netDelta>0?'up':rec.netDelta<0?'down':null);`,
    to: `      rec.direction=rec.stockout?'up':(rec.shocks.length?rec.shocks[rec.shocks.length-1].direction:null);`
  },
  {
    name: 'M8 断供期间方向被冲击改写',
    file: CORE,
    from: `      rec.direction=rec.stockout?'up':(rec.netDelta>0?'up':rec.netDelta<0?'down':null);`,
    to: `      rec.direction=(rec.netDelta>0?'up':rec.netDelta<0?'down':null);`
  },
  {
    name: 'M9 基线被写死成 1.0（真实基线不是 1 时会骗人）',
    file: CORE,
    from: `      var base=(market.baselines&&typeof market.baselines[cat]==='number'&&isFinite(market.baselines[cat]))
        ? market.baselines[cat] : 1.0;
      rec.baseCoef=base;`,
    to: `      rec.baseCoef=1.0;`
  },
  {
    name: 'M10 没有冲击时也报出品类（谎报）',
    file: CORE,
    from: `      out.byCategory[cat]=rec;
      out.any=true;`,
    to: `      out.byCategory[cat]=rec;`
  },
  {
    name: 'M11 marketShockState 开始抽随机数（PRNG 槽位被挪动）',
    file: CORE,
    from: `  function marketShockState(market){
    var out={byCategory:{},any:false};`,
    to: `  function marketShockState(market){
    Math.random();
    var out={byCategory:{},any:false};`
  },
  /* ── 三、界面 ───────────────────────────────────────────── */
  {
    name: 'M12 界面整段丢掉「还剩几天」那一行（D83 原始缺陷）',
    file: UI,
    from: `      var rec = shockByCat[cat.key] || null;
      if (rec) {`,
    to: `      var rec = null;
      if (rec) {`
  },
  {
    name: 'M13 界面不再查 core 的口径（自己抄一份）',
    file: UI,
    from: `    var shockInfo = (window.WastelandCore && window.WastelandCore.marketShockState)
      ? window.WastelandCore.marketShockState(s) : {byCategory:{},any:false};`,
    to: `    var shockInfo = {byCategory:{},any:false};`
  },
  {
    name: 'M14 界面把「还剩几天」写成固定 3 天',
    file: UI,
    from: `        var days = rec.days;`,
    to: `        var days = 3;`
  },
  {
    name: 'M15 界面不写天数',
    file: UI,
    from: `          note = '断供还剩 ' + days + ' 天，之后恢复供应';`,
    to: `          note = '断供中';`
  },
  {
    name: 'M16 界面把涨写成跌',
    file: UI,
    from: `          note = '涨价还剩 ' + days + ' 天，之后回到 ×' + (rec.baseCoef || 1).toFixed(2);`,
    to: `          note = '跌价还剩 ' + days + ' 天，之后回到 ×' + (rec.baseCoef || 1).toFixed(2);`
  },
  {
    name: 'M17 界面把跌写成涨',
    file: UI,
    from: `          note = '跌价还剩 ' + days + ' 天，之后回到 ×' + (rec.baseCoef || 1).toFixed(2);`,
    to: `          note = '涨价还剩 ' + days + ' 天，之后回到 ×' + (rec.baseCoef || 1).toFixed(2);`
  },
  {
    name: 'M18 界面不写「之后回到基准」',
    file: UI,
    from: `          note = '涨价还剩 ' + days + ' 天，之后回到 ×' + (rec.baseCoef || 1).toFixed(2);`,
    to: `          note = '涨价还剩 ' + days + ' 天';`
  },
  {
    name: 'M19 界面把回到的基准写死成 1.00',
    file: UI,
    from: `          note = '涨价还剩 ' + days + ' 天，之后回到 ×' + (rec.baseCoef || 1).toFixed(2);`,
    to: `          note = '涨价还剩 ' + days + ' 天，之后回到 ×1.00';`
  },
  {
    name: 'M20 界面不写断供会恢复供应',
    file: UI,
    from: `          note = '断供还剩 ' + days + ' 天，之后恢复供应';`,
    to: `          note = '断供还剩 ' + days + ' 天';`
  },
  {
    name: 'M21 界面在平稳的品类上也要写一行',
    file: UI,
    from: `      var rec = shockByCat[cat.key] || null;
      if (rec) {`,
    to: `      var rec = shockByCat[cat.key] || {days: 0, direction: null, baseCoef: 1};
      if (rec) {`
  },
  {
    name: 'M22 界面把 CSS 类名改掉（那一行根本没样式 = 没画出来）',
    file: UI,
    from: `        card.appendChild(el('small', {class:'wl-market-card__shock'}, note));`,
    to: `        card.appendChild(el('small', {class:'wl-market-card__shock-typo'}, note));`
  },
  {
    name: 'M23 CSS 里的样式被删掉',
    file: CSS,
    from: `.wl-market-card > small.wl-market-card__shock { grid-column: 1 / -1; text-align: left; align-self: stretch; color: #ffc867; opacity: .92; }`,
    to: ``
  },
  /* ── 四、行情事件文案 ───────────────────────────────────── */
  {
    name: 'M24 缺货事件文案不写持续天数',
    file: CORE,
    from: `text:'「'+categoryName(cat)+'」类物资出现缺货，价格上涨（持续 '+dur0+' 天）。'`,
    to: `text:'「'+categoryName(cat)+'」类物资出现缺货，价格上涨。'`
  },
  {
    name: 'M25 涌入事件文案不写持续天数',
    file: CORE,
    from: `text:'「'+categoryName(cat)+'」类物资大量涌入，价格暴跌（持续 '+dur1+' 天）。'`,
    to: `text:'「'+categoryName(cat)+'」类物资大量涌入，价格暴跌。'`
  },
  {
    name: 'M26 断供事件文案不写持续天数',
    file: CORE,
    from: `text:'「'+categoryName(cat)+'」类物资彻底断供，价格飙升（持续 '+dur2+' 天）。'`,
    to: `text:'「'+categoryName(cat)+'」类物资彻底断供，价格飙升。'`
  },
  {
    name: 'M27 缺货事件文案写死天数',
    file: CORE,
    from: `text:'「'+categoryName(cat)+'」类物资出现缺货，价格上涨（持续 '+dur0+' 天）。'`,
    to: `text:'「'+categoryName(cat)+'」类物资出现缺货，价格上涨（持续 3 天）。'`
  },
  /* ── 五、常量与判定分叉 ─────────────────────────────────── */
  {
    name: 'M28 冲击时长回到内联（常量表被架空）',
    file: CORE,
    from: `          var dur0=_randInt(MARKET_SHOCKS.shortage.duration[0],MARKET_SHOCKS.shortage.duration[1]);`,
    to: `          var dur0=_randInt(3,5);`
  },
  {
    name: 'M29 涌入时长回到内联',
    file: CORE,
    from: `          var dur1=_randInt(MARKET_SHOCKS.surplus.duration[0],MARKET_SHOCKS.surplus.duration[1]);`,
    to: `          var dur1=_randInt(2,3);`
  },
  {
    name: 'M30 断供时长回到内联',
    file: CORE,
    from: `          var dur2=_randInt(MARKET_STOCKOUT_DURATION[0],MARKET_STOCKOUT_DURATION[1]);`,
    to: `          var dur2=_randInt(5,7);`
  },
  {
    name: 'M31 缺货冲击的 delta 被改（口径与声明分叉）',
    file: CORE,
    from: `          market.pendingShocks.push(_newShock(cat, MARKET_SHOCKS.shortage.delta, dur0));`,
    to: `          market.pendingShocks.push(_newShock(cat, 0.9, dur0));`
  },
  {
    name: 'M32 涌入冲击的 delta 被改',
    file: CORE,
    from: `          market.pendingShocks.push(_newShock(cat, MARKET_SHOCKS.surplus.delta, dur1));`,
    to: `          market.pendingShocks.push(_newShock(cat, -0.9, dur1));`
  },
  {
    name: 'M33 断供系数常量被改（3.0 → 2.0）',
    file: CORE,
    from: `  var MARKET_STOCKOUT_COEF = 3.0;`,
    to: `  var MARKET_STOCKOUT_COEF = 2.0;`
  },
  {
    name: 'M34 断供天数被写死 3 天（与声明的 5~7 分叉）',
    file: CORE,
    from: `  var MARKET_STOCKOUT_DURATION = [5,7];`,
    to: `  var MARKET_STOCKOUT_DURATION = [3,3];`
  },
  {
    name: 'M35 缺货天数区间被写死（与实际判定分叉）',
    file: CORE,
    from: `    shortage: {delta: 0.5, duration:[3,5]},`,
    to: `    shortage: {delta: 0.5, duration:[1,2]},`
  },
  {
    name: 'M36 涌入天数区间被写死',
    file: CORE,
    from: `    surplus:  {delta:-0.4, duration:[2,3]}`,
    to: `    surplus:  {delta:-0.4, duration:[7,9]}`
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
