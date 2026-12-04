require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D44 / D45 / D46 的修复逐条撤掉，
 * 确认 tests/auction-clue-contract.cjs **真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 13 次单点变异，每次只撤掉一处修复，
 * 然后跑 tests/auction-clue-contract.cjs，看它是不是真的报红。
 *
 * 用法：node tests/auction-clue-contract-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI   = path.join(root, 'src', 'wasteland-ui.js');

/* 每个变异：{ 名字, 文件, 从 [A] 换成 [B] }
 * 锚点要短、要唯一 —— 用整段代码当锚点太脆，源码一改就对不上。
 *
 * 注意：源码是**混合行尾** —— 老代码是 CRLF（Windows 上编辑出来的），
 * 后来用脚本插进去的新段落是 LF。锚点如果只按一种行尾去匹配，
 * 换行符对不上就永远匹配不到 —— 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里三种行尾都试一遍。 */
function variants(s) {
  const out = [s, s.replace(/\r?\n/g, '\r\n'), s.replace(/\r?\n/g, '\n')];
  return out.filter((v, i) => out.indexOf(v) === i);
}

const MUTATIONS = [
  /* ── D44：界面不再画线索 ───────────────────────────── */
  {
    name: 'M1 renderAuction 不把线索挂到面板上（线索重新变死数据）',
    file: UI,
    from: `      clueBox.appendChild(clueGrid);
      container.appendChild(clueBox);`,
    to: `      clueBox.appendChild(clueGrid);
      /* 变异：不挂上去 */`
  },
  {
    name: 'M2 renderAuction 不再读 s.clues（线索字段不被消费）',
    file: UI,
    from: `    var clues = Array.isArray(s.clues) ? s.clues : [];
    if (clues.length) {`,
    to: `    var clues = [];
    if (clues.length) {`
  },
  {
    name: 'M3 线索卡片不带 --revealed 修饰（揭开状态不再区分）',
    file: UI,
    from: `          class: 'wl-clue-card' + (revealed ? ' wl-clue-card--revealed' : ''),`,
    to: `          class: 'wl-clue-card',`
  },
  {
    name: 'M4 未揭开的线索把内容直接写出来（盲视失效）',
    file: UI,
    from: `          revealed ? esc(clue.label || '') : '线索尚未查明'));`,
    to: `          esc(clue.label || '')));`
  },
  {
    name: 'M5 商店侧不再把线索传给界面（面板拿不到线索）',
    file: SHOP,
    from: `          containerName: auc.containerName, tier: auc.tier, clues: auc.clues,`,
    to: `          containerName: auc.containerName, tier: auc.tier, clues: [],`
  },

  /* ── D45：线索与奖池脱节 ───────────────────────────── */
  {
    name: 'M6 线索品类不再从奖池读（线索与奖池脱钩）',
    file: SHOP,
    from: `  function _auctionTierCategories(tier) {
    var pool = AUCTION_POOL[tier] || AUCTION_POOL.low;
    var cats = [];`,
    to: `  function _auctionTierCategories(tier) {
    var pool = [];
    var cats = [];`
  },
  {
    name: 'M7 线索分组只用第一组（大部分品类没人提）',
    file: SHOP,
    from: `    var per = Math.ceil(cats.length / n);
    var groups = [];
    for (var i = 0; i < cats.length; i += per) {
      groups.push(cats.slice(i, i + per));
    }`,
    to: `    var per = cats.length;
    var groups = [];
    for (var i = 0; i < cats.length; i += per) {
      groups.push(cats.slice(i, i + per));
    }`
  },
  {
    name: 'M8 线索品类被换掉（线索说的品类不在奖池里）',
    file: SHOP,
    from: `      var cats = groups[i];
      var parts = [];`,
    to: `      var cats = ['illegal'];
      var parts = [];`
  },
  {
    name: 'M9 线索条数不再随档位走（低档也给三条）',
    file: SHOP,
    from: `    var want = tier === 'low' ? 1 : tier === 'mid' ? 2 : 3;`,
    to: `    var want = 3;`
  },
  {
    name: 'M10 旧存档的旧线索不再重建（缺陷在存量档上继续生效）',
    file: SHOP,
    from: `    if (!needRebuild) return;
    auc.clues = _buildAuctionClues(auc.tier);`,
    to: `    if (!needRebuild) return;
    /* 变异：不再重建 */`
  },

  /* ── D46：收场浮层说假账 ───────────────────────────── */
  {
    name: 'M11 收场记录不再记剩余库存（浮层失去依据）',
    file: SHOP,
    from: `      stockCount: Object.keys(state.grid && state.grid.items ? state.grid.items : {}).length,
      warehouseEmpty: !Object.keys(state.grid && state.grid.items ? state.grid.items : {}).length,`,
    to: `      /* 变异：不再记录库存 */`
  },
  {
    name: 'M12 浮层又无条件写「仓库也空了」（旧假话复活）',
    file: SHOP,
    from: `    if (empty === true) {
      tail = '仓库也空了。';
    } else if (empty === false) {
      var n = over.stockCount || 0;
      var worth = Math.round(over.liquidValue || 0);
      tail = '仓库里还剩 ' + n + ' 件货，合计只值 ¤' + worth + '，补不上这个洞。';
    } else {`,
    to: `    if (true) {
      tail = '仓库也空了。';
    } else if (empty === false) {
      var n = over.stockCount || 0;
      var worth = Math.round(over.liquidValue || 0);
      tail = '仓库里还剩 ' + n + ' 件货，合计只值 ¤' + worth + '，补不上这个洞。';
    } else {`
  },
  {
    name: 'M13 浮层不再报剩余件数（只说空不空，不说还剩多少）',
    file: SHOP,
    from: `      tail = '仓库里还剩 ' + n + ' 件货，合计只值 ¤' + worth + '，补不上这个洞。';`,
    to: `      tail = '仓库里的货补不上这个洞。';`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath, [path.join(root, 'tests', 'auction-clue-contract.cjs')],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
    return {ok: true, out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

/* 备份 */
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
console.log('基线：测试全绿。');
console.log('');

let caught = 0, missed = 0;
for (const m of MUTATIONS) {
  const src = backups[m.file];
  let applied = null;
  for (const from of variants(m.from)) {
    if (src.includes(from)) { applied = from; break; }
  }
  if (applied === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了？）');
    missed++;
    continue;
  }
  const to = applied.includes('\r\n')
    ? m.to.replace(/\r?\n/g, '\r\n')
    : m.to.replace(/\r?\n/g, '\n');
  fs.writeFileSync(m.file, src.replace(applied, to));
  const r = runTests();
  fs.writeFileSync(m.file, backups[m.file]);   /* 还原 */
  if (!r.ok) {
    caught++;
    const line = (r.out.split('\n').find(l => /AssertionError|Error:/.test(l)) || '').trim();
    console.log('CAUGHT ' + m.name);
    console.log('       ' + line.slice(0, 160));
  } else {
    missed++;
    console.log('MISSED ' + m.name + '   <<< 这条测试抓不住这个缺陷！');
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加断言。');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
