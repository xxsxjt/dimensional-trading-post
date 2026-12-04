require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D65 的修复逐条撤掉，
 * 确认 tests/auction-crate-awareness-contract.cjs **真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/auction-crate-awareness-contract-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const NPC  = path.join(root, 'src', 'wasteland-npc.js');
const UI   = path.join(root, 'src', 'wasteland-ui.js');

/* 源码是 CRLF 行尾（Windows 上编辑出来的）。
 * 锚点写成 LF 换行符会永远匹配不到 —— 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n，并且再准备一份 LF 版本，两种都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D65：拍卖状态里不再带 crate —— 竞拍者回到「什么都不知道」 */
    name: 'M1 拍卖状态不再带 crate',
    file: SHOP,
    from: `      crate:         _auctionCrate(tier),`,
    to: `      /* mutated: the auction state carries no crate */`
  },
  {
    /* D65 / D67：迁移里不再给旧存档补 crate。
     *
     * D67 把「没有才补」改成了「每次重建」——
     * 老判据算出来的 crate 必须被换掉，
     * 否则判据改过之后存量档不会跟着改。 */
    name: 'M2 旧存档迁移不再重建 crate',
    file: SHOP,
    from: `    auc.crate = _auctionCrate(auc.tier);`,
    to: `    /* mutated: existing auctions never get a rebuilt crate */`
  },
  {
    /* D65：抬价时不把 crate 传给 npc —— 回到空壳调用 */
    name: 'M3 抬价时不传 crate（回到空壳 item）',
    file: SHOP,
    from: `        crate: auc.crate || null
      }, auc.basePrice);`,
    to: `        /* mutated: the crate is not passed down */
      }, auc.basePrice);`
  },
  {
    /* D65：crate 的品类不再由 _auctionTierCategories 推 —— NPC 和玩家各说各话 */
    name: 'M4 crate 的品类不再与线索同源',
    file: SHOP,
    from: `  function _auctionCrate(tier) {
    var cats = _auctionTierCategories(tier);`,
    to: `  function _auctionCrate(tier) {
    var cats = [];`
  },
  {
    /* D65：crate.contraband 不再由货品判据决定 —— NPC 开始「知道」玩家看不见的东西 */
    name: 'M5 crate.contraband 不再只由货品判据决定',
    file: SHOP,
    from: `    var contraSkus = _auctionTierContrabandSkus(tier);`,
    to: `    var contraSkus = [];`
  },
  {
    /* D65：npc 侧不读 crate —— 拍卖分支退回「瞎猜」 */
    name: 'M6 npc 侧的拍卖分支不读 crate',
    file: NPC,
    from: `      var crate=item.crate||null;`,
    to: `      var crate=null;`
  },
  {
    /* D65：执法人员不再拒拍违禁品 */
    name: 'M7 执法人员不再拒拍违禁品',
    file: NPC,
    from: `      if(tags.indexOf('执法人员')!==-1&&seesContraband)return 0;`,
    to: `      /* mutated: the law-enforcement bidder never refuses */`
  },
  {
    /* D65：黑市商人不再对违禁品抬价 */
    name: 'M8 黑市商人不再对违禁品抬价',
    file: NPC,
    from: `      if(tags.indexOf('黑市商人')!==-1&&seesContraband)bid*=rand(1.2,1.5);`,
    to: `      /* mutated: the black-market dealer no longer pays extra */`
  },
  {
    /* D65：清醒主义者不再对酒拒拍（同一类死分支） */
    name: 'M9 清醒主义者不再对酒拒拍',
    file: NPC,
    from: `      if(tags.indexOf('清醒主义者')!==-1&&seesAlcohol)return 0;`,
    to: `      /* mutated: the teetotalist never refuses */`
  },
  {
    /* D65：crate 的违禁判据退化成「只看 contraband 标志」，
   * 而 categories 里的 illegal 就不算数了 —— 执法人员会对 high 档照拍。 */
    name: 'M10 crate 违禁判据不看 categories',
    file: NPC,
    from: `    if(Array.isArray(crate.categories)&&crate.categories.indexOf('illegal')!==-1)return true;`,
    to: `    /* mutated: the categories are no longer consulted */`
  },
  {
    /* D65：界面上不再写「箱里有违禁品」 */
    name: 'M11 拍卖界面不再写箱里有违禁品',
    file: UI,
    from: `    if (crate && crate.contraband) {`,
    to: `    if (false) {`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'auction-crate-awareness-contract.cjs')],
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
  console.log('基线就红 —— 先修好再谈变异测试：');
  console.log(baseline.out);
  process.exit(1);
}
console.log('基线：测试全绿');
console.log('');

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
    console.log('MISSED ' + m.name + '  ← 测试抓不住这条！');
    console.log(r.out);
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加断言');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
