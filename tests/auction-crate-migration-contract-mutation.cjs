require('./lib/mutation-guard.cjs');
/* 存档迁移契约的变异套件（缺陷 D67）
 *
 * 每条变异注入一个「D67 复发」的具体形态，
 * 然后跑 tests/auction-crate-migration-contract.cjs，
 * 断言它**必须红** —— 测试抓不住就等于没写。
 */
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');

/* 源码是 CRLF 行尾（Windows 上编辑出来的）。
 * 锚点如果写成 LF，换行符对不上就永远匹配不到 → 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n，并且再准备一份 LF 版本，两种都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D67 原文：crate 只在「没有」时补。老判据算出来的 crate 会被原样留下。 */
    name: 'M1 crate 退回「没有才补」（老判据的 crate 留着）',
    file: SHOP,
    from: `    auc.crate = _auctionCrate(auc.tier);`,
    to: `    if (!auc.crate) auc.crate = _auctionCrate(auc.tier);`
  },
  {
    /* D67 原文：crate 不重建 —— 判据改过之后存量档不会跟着改。 */
    name: 'M2 crate 完全不重建',
    file: SHOP,
    from: `    auc.crate = _auctionCrate(auc.tier);`,
    to: `    /* mutated: the crate is never rebuilt */`
  },
  {
    /* 只重建 contraband 这一个字段 —— 点名那一半仍然缺失。 */
    name: 'M3 crate 只重建 contraband 一个字段（点名那半丢了）',
    file: SHOP,
    from: `    auc.crate = _auctionCrate(auc.tier);`,
    to: `    if (!auc.crate) auc.crate = _auctionCrate(auc.tier);
    else {
      auc.crate.contraband = _auctionTierContrabandSkus(auc.tier).length > 0;
    }`
  },
  {
    /* 违禁线索卡不补 —— 玩家仍然看不到「箱里有开锁工具套装」。 */
    name: 'M4 清单不补违禁线索卡',
    file: SHOP,
    from: `    if (!needRebuild) {
      var contraSkus = _auctionTierContrabandSkus(auc.tier);
      if (contraSkus.length) {
        var hasContraClue = false;
        for (var j = 0; j < clues.length; j++) {
          if (clues[j] && Array.isArray(clues[j].contrabandSkus) && clues[j].contrabandSkus.length) {
            hasContraClue = true;
            break;
          }
        }
        if (!hasContraClue) needRebuild = true;
      }
    }`,
    to: `    /* mutated: the contraband clue card is never demanded */`
  },
  {
    /* 违禁卡被塞进品类线 —— 品类线索的并集被污染。 */
    name: 'M5 违禁卡被塞进品类线',
    file: SHOP,
    from: `        contrabandSkus: contraSkus.slice(),
        categories: [],`,
    to: `        contrabandSkus: contraSkus.slice(),
        categories: cats.slice(),`
  },
  {
    /* 重建的 crate 不带点名字段 —— 「知道有违禁但不知道是哪几件」。 */
    name: 'M6 重建的 crate 不带点名字段',
    file: SHOP,
    from: `      contrabandSkus: contraSkus,
      /* 违禁品的**显示名** —— 清单上写的是名字，不是 skuId。 */
      contrabandNames: contraSkus.map(function (skuId) {
        var def = Core.ITEM_CATALOG[skuId];
        return def ? (def.name || skuId) : skuId;
      })`,
    to: `      contrabandSkus: contraSkus`
  },
  {
    /* 迁移函数不再被调用 —— 整个修复变成死代码。 */
    name: 'M7 迁移不再被调用（修复变死代码）',
    file: SHOP,
    from: `    _migrateAuctionClues();`,
    to: `    /* mutated: the migration is no longer called */`
  },
  {
    /* 重建的 crate 用老判据 —— 判据没统一，D66 复发。 */
    name: 'M8 重建的 crate 退回老判据（只看 illegal 品类）',
    file: SHOP,
    from: `    if (Core.isContraband(def) && out.indexOf(skuId) === -1) out.push(skuId);`,
    to: `    if (def.category === 'illegal' && out.indexOf(skuId) === -1) out.push(skuId);`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'auction-crate-migration-contract.cjs')],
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
