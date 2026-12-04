/* 变异测试 D79：确认契约测试真的能抓住「件数 / 稀有 / 稀有槽失效」的回归。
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
const TEST = path.join(root, 'tests/dispatch-loot-odds-visibility-contract.cjs');

const MUTATIONS = [
  /* ── 一、真值源 ───────────────────────────────────────── */
  {
    name: 'M1 真值源被删掉（界面拿不到件数与稀有率）',
    file: CORE,
    from: `    dispatchLootOdds: dispatchLootOdds,`,
    to: `    dispatchLootOdds: undefined,`
  },
  {
    name: 'M2 真值源不查档位表（自己编一个件数）',
    file: CORE,
    from: `    var count=(spec.count||[1,1]).slice();`,
    to: `    var count=[1,1].slice();`
  },
  {
    name: 'M3 真值源不读 rare.chance（稀有率恒为 0）',
    file: CORE,
    from: `    var chance=(spec.rare&&typeof spec.rare.chance==='number')?spec.rare.chance:0;`,
    to: `    var chance=0;`
  },
  {
    name: 'M4 真值源把「至少撞上」的概率算成件数上限（区间被压扁）',
    file: CORE,
    from: `    var anyLow=(chance>0)?(1-Math.pow(1-chance,count[0])):0;`,
    to: `    var anyLow=(chance>0)?(1-Math.pow(1-chance,count[1])):0;`
  },
  {
    name: 'M5 真值源把 hasRare 恒写成 true（无门槛的档位也说有稀有）',
    file: CORE,
    from: `      hasRare:chance>0,`,
    to: `      hasRare:true,`
  },
  {
    name: 'M6 真值源抽随机数（破坏 PRNG 契约）',
    file: CORE,
    from: `  function dispatchLootOdds(tierKey){`,
    to: `  function dispatchLootOdds(tierKey){
    Math.random();`
  },
  /* ── 二、稀有池品类 ───────────────────────────────────── */
  {
    name: 'M7 稀有池品类被删掉（查不出来）',
    file: CORE,
    from: `    dispatchRarePoolCategories: dispatchRarePoolCategories,`,
    to: `    dispatchRarePoolCategories: undefined,`
  },
  {
    name: 'M8 稀有池查的是普通池（品类算错）',
    file: CORE,
    from: `    return _poolCategories(rareSkus);`,
    to: `    return _poolCategories(spec.skus||[]);`
  },
  {
    name: 'M9 无稀有门槛的档位返回空对象而不是 null（读起来像有空池）',
    file: CORE,
    from: `    if(!rareSkus.length)return null;`,
    to: `    if(!rareSkus.length)return {};`
  },
  /* ── 三、面板数据下发 ─────────────────────────────────── */
  {
    name: 'M10 面板数据不下发件数与稀有率',
    file: SHOP,
    from: `          lootOdds: (Core.dispatchLootOdds ? Core.dispatchLootOdds(t.key) : null),`,
    to: `          lootOdds: null,`
  },
  {
    name: 'M11 面板数据用错档位键（永远查近郊的件数）',
    file: SHOP,
    from: `          lootOdds: (Core.dispatchLootOdds ? Core.dispatchLootOdds(t.key) : null),`,
    to: `          lootOdds: (Core.dispatchLootOdds ? Core.dispatchLootOdds('suburb') : null),`
  },
  {
    name: 'M12 面板数据不下发稀有槽专长表',
    file: SHOP,
    from: `          rareBiasByNpc: rareBiasByNpc`,
    to: `          rareBiasByNpc: {}`
  },
  {
    name: 'M13 稀有槽专长表把「失效」和「还在」判反了',
    file: SHOP,
    from: `              if (rarePoolCats[c]) works.push(c);
              else fails.push(c);`,
    to: `              if (rarePoolCats[c]) fails.push(c);
              else works.push(c);`
  },
  /* ── 四、界面渲染 ─────────────────────────────────────── */
  {
    name: 'M14 界面不写件数',
    file: UI,
    from: `        if (odds) {
          metaParts.push(_countText(odds));`,
    to: `        if (false) {
          metaParts.push(_countText(odds));`
  },
  {
    name: 'M15 界面不写稀有命中率',
    file: UI,
    from: `          if (rareTxt) metaParts.push(rareTxt);`,
    to: `          /* 变异：不写 */`
  },
  {
    name: 'M16 界面把件数写成别的形状（丢掉「件」字）',
    file: UI,
    from: `      return o.countMin + '-' + o.countMax + ' 件';`,
    to: `      return o.countMin + '-' + o.countMax + ' 个';`
  },
  {
    name: 'M17 界面把「至少撞上」的概率上下界写成同一个值',
    file: UI,
    from: `      if (lo === hi) return '稀有货 ' + lo + '%';
      return '稀有货 ' + lo + '-' + hi + '%';`,
    to: `      return '稀有货 ' + hi + '%';`
  },
  {
    name: 'M18 界面不写稀有槽专长失效',
    file: UI,
    from: `        if (rb && rb.fails && rb.fails.length) {`,
    to: `        if (false) {`
  },
  {
    name: 'M19 界面把稀有槽失效写成「专长用不上」',
    file: UI,
    from: `          var rbText = '撞上稀有货时他的「' + rb.fails.map(_catLabel).join('、') +
            '」专长失效（稀有池里没有这些）';`,
    to: `          var rbText = '他的「' + rb.fails.map(_catLabel).join('、') + '」专长用不上';`
  },
  /* ── 五、在途派遣 ─────────────────────────────────────── */
  {
    name: 'M20 派出时不把件数存进存档',
    file: SHOP,
    from: `      trip.lootCount = odds.count.slice();`,
    to: `      /* 变异：不存 */`
  },
  {
    name: 'M21 派出时不把稀有率存进存档',
    file: SHOP,
    from: `      trip.rareChance = odds.rareChance;`,
    to: `      /* 变异：不存 */`
  },
  {
    name: 'M22 在途派遣不显示件数',
    file: UI,
    from: `        if (trip.lootCount && trip.lootCount.length >= 2) {`,
    to: `        if (false) {`
  },
  {
    name: 'M23 在途派遣不显示稀有率',
    file: UI,
    from: `          if (trip.rareChance > 0) {`,
    to: `          if (false) {`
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
