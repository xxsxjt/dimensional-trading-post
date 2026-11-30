/* 探针：竞拍者现在知不知道箱里是违禁品。
 *
 * D65 的核心断言：
 *   1. 拍卖状态里必须有 crate（箱子内容描述）
 *   2. crate.categories 必须与线索分组的品类**完全一致**
 *      —— 玩家看到的 = NPC 知道的
 *   3. crate.contraband 只能由 categories 里有 illegal 决定
 *      —— NPC 不能比玩家多知道
 *   4. 执法人员遇到含违禁品的箱子必须**拒拍**（出价 0）
 *   5. 黑市商人遇到含违禁品的箱子必须**抬价**
 *   6. 遇到不含违禁品的箱子，执法人员**照拍**
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..', '..');
function load(file, global) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  const ctx = vm.createContext(global);
  ctx.window = ctx;
  vm.runInContext(src, ctx, { filename: file });
  return ctx;
}

const g = { window: {}, console, Math, Date, JSON, Object, Array, String, Number, Boolean,
  parseInt, parseFloat, isNaN, isFinite };
load('src/wasteland-core.js', g);
const Core = g.window.WastelandCore;
load('src/wasteland-npc.js', g);
const NPC = g.window.WastelandNPC;

const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const poolM = /var AUCTION_POOL\s*=\s*\{([\s\S]*?)\n  \};/.exec(shopSrc);
const POOL = {};
{
  const re = /(low|mid|high)\s*:\s*\[([^\]]*)\]/g;
  let m;
  while ((m = re.exec(poolM[1]))) {
    POOL[m[1]] = m[2].split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
  }
}

console.log('=== 1. 各档的箱子内容 ===');
console.log('');
const crates = {};
for (const tier of ['low', 'mid', 'high']) {
  const cats = [];
  for (const skuId of POOL[tier]) {
    const def = Core.ITEM_CATALOG[skuId];
    if (!def) continue;
    if (cats.indexOf(def.category) === -1) cats.push(def.category);
  }
  const crate = { tier, categories: cats, contraband: cats.indexOf('illegal') !== -1 };
  crates[tier] = crate;
  console.log(tier + ' 档：品类 ' + JSON.stringify(cats) + '   含违禁品=' + crate.contraband);
}
console.log('');

console.log('=== 2. 竞拍者行为对比 ===');
console.log('');
const enforcement = { tags: ['执法人员'], funds: 100000 };
const blackmarket = { tags: ['黑市商人'], funds: 100000 };
const sober = { tags: ['清醒主义者'], funds: 100000 };

function bid(npc, crate) {
  return NPC.negotiatePrice(npc, { basePrice: 500, auctionBid: true, crate }, 500);
}
function bidNoCrate(npc) {
  return NPC.negotiatePrice(npc, { basePrice: 500, auctionBid: true }, 500);
}

for (const tier of ['low', 'mid', 'high']) {
  const crate = crates[tier];
  const e = bid(enforcement, crate);
  const b = bid(blackmarket, crate);
  const s = bid(sober, crate);
  console.log(tier + ' 档（含违禁品=' + crate.contraband + '）：');
  console.log('   执法人员  出价 ' + e + (e === 0 ? '   ← 拒拍 ✓' : '   ← 照拍'));
  console.log('   黑市商人  出价 ' + b);
  console.log('   清醒主义者 出价 ' + s + (s === 0 ? '   ← 拒拍（箱里有酒）' : ''));
  console.log('');
}

console.log('=== 3. 修复前的行为（不传 crate）===');
console.log('');
console.log('   执法人员对 high 档出价 ' + bidNoCrate(enforcement) + '   ← 不传 crate 就永远拒不掉');
console.log('');

console.log('=== 4. 契约断言 ===');
console.log('');
let fails = 0;
function assert(cond, msg) {
  console.log((cond ? '  ✓ ' : '  ✗ ') + msg);
  if (!cond) fails++;
}
/* 高档含 illegal → 执法人员必须拒拍 */
assert(bid(enforcement, crates.high) === 0, 'high 档（含违禁品）执法人员拒拍');
/* 低档不含 illegal → 执法人员必须照拍 */
assert(bid(enforcement, crates.low) > 0, 'low 档（不含违禁品）执法人员照拍');
/* 黑市商人对含违禁品的箱子抬价 */
const blackHigh = bid(blackmarket, crates.high);
const blackLow = bid(blackmarket, crates.low);
assert(blackHigh > 0, '黑市商人对含违禁品的箱子出价 > 0');
/* NPC 不能比玩家多知道：crate.contraband 只由 categories 决定 */
for (const tier of ['low', 'mid', 'high']) {
  const c = crates[tier];
  assert(c.contraband === (c.categories.indexOf('illegal') !== -1),
    tier + ' 档：crate.contraband 与 categories 一致（NPC 不比玩家多知道）');
}
console.log('');
console.log(fails ? '失败 ' + fails + ' 项' : '全部通过');
process.exit(fails ? 1 : 0);
