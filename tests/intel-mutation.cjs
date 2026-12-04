require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D57 的修复逐条撤掉，
 * 确认 tests/intel-contract.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/intel-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const CORE = path.join(root, 'src', 'wasteland-core.js');
const UI   = path.join(root, 'src', 'wasteland-ui.js');

/* 每个变异：{ 名字, 文件, 从 [A] 换成 [B] }
 * 锚点要短、要唯一 —— 用整段代码当锚点太脆，源码一改就对不上。
 *
 * 注意：源码是 **CRLF** 行尾（Windows 上编辑出来的）。
 * 锚点如果写成 LF，换行符对不上就永远匹配不到 —— 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n，
 * 并且再准备一个 LF 版本，两种都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D57：买下情报什么都不排 —— 回到「付费买一句假消息」。 */
    name: 'M1 买情报不再排期（回到假消息）',
    file: SHOP,
    from: `    var def = npc.intelDef;
    var forecast = null;
    if (def) {`,
    to: `    var def = null;
    var forecast = null;
    if (def) {`
  },
  {
    /* D57：排期了但排的是个空壳（没有品类）—— 兑现时不产生任何冲击。 */
    name: 'M2 排期不记品类（兑现时无事发生）',
    file: SHOP,
    from: `        category: def.category,
        delta:    def.delta,`,
    to: `        category: null,
        delta:    def.delta,`
  },
  {
    /* D57：排期了但幅度是 0 —— 兑现了也没动静。 */
    name: 'M3 排期幅度归零（兑现了也没动静）',
    file: SHOP,
    from: `        delta:    def.delta,`,
    to: `        delta:    0,`
  },
  {
    /* D57：同一条情报可以反复买 —— 钱被扣一次又一次。 */
    name: 'M4 情报可以重复购买（反复扣钱）',
    file: SHOP,
    from: `    if (npc.activated) {
      state.todayEvents.push(_makeEvent('intel_fail', '情报已售',
        '这条情报你已经买过了，不会再付第二遍钱。'));
      render();
      return;
    }`,
    to: `    /* mutated: no once-only guard */`
  },
  {
    /* D57：核心里不兑现排期 —— 排了期，行情永远不动。 */
    name: 'M5 核心不兑现排期（排了期行情不动）',
    file: CORE,
    from: `          fc.delay--;
          if(fc.delay>0){ remainingForecasts.push(fc); return; }`,
    to: `          fc.delay--;
          remainingForecasts.push(fc);
          return;`
  },
  {
    /* D57：倒计时判反 —— 还没到期的先兑现，到期的反而拖着。 */
    name: 'M6 倒计时判反（提前兑现）',
    file: CORE,
    from: `          if(fc.delay>0){ remainingForecasts.push(fc); return; }`,
    to: `          if(fc.delay<=0){ remainingForecasts.push(fc); return; }`
  },
  {
    /* D57：兑现了不重算系数 —— 冲击进了队列，系数不动。 */
    name: 'M7 兑现后不重算系数',
    file: CORE,
    from: `        market.forecasts=remainingForecasts;
        Object.keys(affected).forEach(function(cat){ _recompute(cat); });`,
    to: `        market.forecasts=remainingForecasts;`
  },
  {
    /* D57：兑现时用错类别 —— 涨的是别的品类。 */
    name: 'M8 兑现时用错品类（涨错了东西）',
    file: CORE,
    from: `          var shock=_newShock(fc.category, fc.delta, fc.duration);`,
    to: `          var shock=_newShock('water', fc.delta, fc.duration);`
  },
  {
    /* D57：兑现时把幅度丢掉 —— 冲击是平的。 */
    name: 'M9 兑现时丢掉幅度',
    file: CORE,
    from: `          var shock=_newShock(fc.category, fc.delta, fc.duration);`,
    to: `          var shock=_newShock(fc.category, 0, fc.duration);`
  },
  {
    /* D57：兑现时不写持续天数 —— 冲击落地就散。 */
    name: 'M10 兑现时不写持续天数',
    file: CORE,
    from: `          var shock=_newShock(fc.category, fc.delta, fc.duration);`,
    to: `          var shock=_newShock(fc.category, fc.delta, 1);`
  },
  {
    /* D57：文案天数又用 delay+1 —— 嘴上说的兑现日与实际差一天。 */
    name: 'M11 文案天数又用 delay+1（差一天）',
    file: SHOP,
    from: `    var when = def.delay > 0 ? def.delay + ' 天后' : '明天';`,
    to: `    var when = def.delay > 0 ? (def.delay + 1) + ' 天后' : '明天';`
  },
  {
    /* D57：scheduleForecast 不校验品类 —— 排出不存在的品类。 */
    name: 'M12 scheduleForecast 不校验品类',
    file: CORE,
    from: `    if(!cat || !market.coefficients || market.coefficients[cat]===undefined) return null;`,
    to: `    if(!cat) return null;`
  },
  {
    /* D57：scheduleForecast 不校验 delta —— 排出零幅度。 */
    name: 'M13 scheduleForecast 不校验 delta',
    file: CORE,
    from: `    if(!isFinite(delta) || delta===0) return null;`,
    to: `    if(!isFinite(delta)) return null;`
  },
  {
    /* D57：情报贩子一露面就排期 —— 行情被情报白送淹掉。 */
    name: 'M14 情报贩子一露面就排期（白送冲击）',
    file: SHOP,
    from: `      var intel = conf.intel ? _pickIntel() : null;`,
    to: `      var intel = conf.intel ? _pickIntel() : null;
      if (intel) Core.scheduleForecast(state, {
        category: intel.def.category, delta: intel.def.delta,
        duration: intel.def.duration, delay: intel.def.delay });`
  },
  {
    /* D57：情报板上的天数又用 delay+1 —— 板上写的兑现日比实际晚一天，
     * 玩家照着板囤货，货到的时候行情已经平了。 */
    name: 'M15 情报板天数又用 delay+1（板与实际差一天）',
    file: UI,
    from: `      var when = fc.delay > 0 ? fc.delay + ' 天后' : '明天';`,
    to: `      var when = fc.delay > 0 ? (fc.delay + 1) + ' 天后' : '明天';`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'intel-contract.cjs')],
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
  /* 源码行尾可能不一致 —— 两种变体都试，命中哪个用哪个。 */
  let patched = null;
  for (const conv of [crlf, lf]) {
    const from = conv(m.from), to = conv(m.to);
    if (src.includes(from)) { patched = src.replace(from, to); break; }
  }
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
    console.log('       ' + line.slice(0, 170));
  } else {
    missed++;
    console.log('MISSED ' + m.name + '   <<< 这条测试抓不住这个缺陷！');
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加强');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
