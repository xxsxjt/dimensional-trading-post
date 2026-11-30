/* 探针（D70）：拍卖箱的「清单承诺」与「实际到手」差多少。
 *
 * 这一份要把三件事分开量清楚，别混成一句「玩家多付了钱」：
 *
 *   ① 清单声称（宣称有违禁品 / 点名了哪几件）
 *   ② 实际到手（是不是违禁品 / 是不是清单点名的那几件 / 属于哪个品类）
 *   ③ 玩家到底付了多少（出价 vs 实际扣款 vs 货的市场价值）
 *
 * ③ 这一栏最要紧：D17 已经把结算封顶写成
 *     charge = min(currentBid, prizeValue)
 * 而 _buildAuctionPrize 只从「值 >= 成交价」的组合里挑 ——
 * 也就是说玩家拿到的货**永远值他出的那个价**。
 * 所以「黑市溢价让玩家为合法货多付钱」这句话**可能是错的**，
 * 这一份就是去把它验掉 —— 报告里不能写没量过的话。
 *
 * 【配货逻辑说明】
 * 这里手写一份 _buildAuctionPrize 的等价逻辑（枚举 sku × 品质 2~5，
 * 过滤出 value >= paid 的组合，随机取一个）。
 * 手写而不是调真函数，是因为真函数是 shop 的内部私有函数、
 * 没有对外导出；手写的版本与 src/wasteland-shop.js 的
 * _buildAuctionPrize 逐行对应，改动时两处要一起改。
 * 真正的守门由契约测试 tests/auction-crate-manifest-scope-contract.cjs 负责 ——
 * 它走**真实拍卖链路**（赢拍 → 看仓库里多出来的货），不靠这份手写。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..', '..');

function makeNode(tag) {
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'',
    appendChild(c){ this.children.push(c); return c; },
    addEventListener(){},
    setAttribute(k,v){ this.attributes[k]=String(v); },
    getAttribute(k){ return this.attributes[k] || null; },
    querySelectorAll(){ return []; }, remove(){}, focus(){}
  };
  Object.defineProperty(node, 'textContent', {
    get(){ return node.children.map(c => c && c.textContent != null ? c.textContent : '').join(''); },
    set(v){ node.children = (v === '' ? [] : [{textContent:String(v), tag:'#text'}]); }
  });
  node.classList = { add(){}, remove(){}, contains(){ return false; }, toggle(){} };
  return node;
}
function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function createSession(seed, rnd) {
  const values = new Map(Object.entries(seed || {}));
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}), body: makeNode('body'),
    getElementById(id){ return makeNode('div'); }
  };
  const window = {document, localStorage:{
    getItem:k=>values.get(k)||null, setItem:(k,v)=>values.set(k,String(v)), removeItem:k=>values.delete(k)}};
  const math = Object.create(Math);
  math.random = rnd || makeRnd(0x5eed1e);
  const context = vm.createContext({window, document, console, Math:math, Date, JSON, Object, Array,
    String, Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core','wasteland-npc','wasteland-ui','wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  window.WastelandUI.renderGrid = function(){};
  window.WastelandUI.renderItemDetail = function(){};
  window.WastelandUI.renderCounter = function(){};
  window.WastelandUI.renderLootClaim = function(){};
  window.WastelandShop.enter();
  return {window, state: () => window.WastelandShop.getState()};
}

const POOL = {
  low:  ['map_fragment','filter_cartridge','multitool','lockpick_set'],
  mid:  ['gas_mask','whisky_700','surgical_kit','cigarette_carton'],
  high: ['morphine','cigar_box','fake_id','explosive','pistol']
};
/* 各档起拍价与出价上限（D17 用奖池最高货值算出来的那条线）。 */
const BASE = {low: 80, mid: 200, high: 500};
const TRIALS = 400;

/* 每档在本行情下的实际出价上限（= 奖池最高货值）。 */
function ceilingOf(Core, market, tier) {
  let best = 0;
  for (const sku of POOL[tier]) {
    for (let q = 2; q <= 5; q++) {
      const v = Core.computePrice(market, Core.createItem(sku, {quality: q, origin: 'auction'}));
      if (v > best) best = v;
    }
  }
  return best;
}

console.log('=== 拍卖承诺 vs 实际到手（D70 量化） ===\n');

for (const tier of ['low','mid','high']) {
  const s = createSession(undefined, makeRnd(0xD70 + tier.length));
  const Core = s.window.WastelandCore;
  const st = s.state();
  const market = st.market;

  const poolContra = POOL[tier].filter(id => Core.isContraband(Core.ITEM_CATALOG[id]));
  const poolContraNames = poolContra.map(id => Core.ITEM_CATALOG[id].name);
  const poolCats = [];
  for (const id of POOL[tier]) {
    const c = Core.ITEM_CATALOG[id].category;
    if (poolCats.indexOf(c) === -1) poolCats.push(c);
  }
  const cap = ceilingOf(Core, market, tier);

  console.log(tier + ' 档：奖池 ' + POOL[tier].length + ' 件，其中违禁 ' + poolContra.length +
    ' 件（' + (poolContraNames.join('、') || '无') + '）');
  console.log('   清单品类：' + poolCats.join('、'));
  console.log('   起拍 ¤' + BASE[tier] + '   出价上限 ¤' + cap);
  console.log('');

  /* _buildAuctionPrize 的等价实现（见文件头说明）。 */
  function buildPrize(paid) {
    const affordable = [];
    let best = null, bestVal = -1;
    for (const sku of POOL[tier]) {
      for (let q = 2; q <= 5; q++) {
        const item = Core.createItem(sku, {quality: q, origin: 'auction'});
        const val = Core.computePrice(market, item);
        if (val >= paid) affordable.push({item: item, value: val});
        if (val > bestVal) { bestVal = val; best = item; }
      }
    }
    if (affordable.length) return affordable[Math.floor(Math.random() * affordable.length)].item;
    return best;
  }

  /* 在几个有代表性的出价档位上各测一遍 ——
   * 违禁概率**随出价变化**（出价越高，能兜底的货越少），
   * 只测一个点会得出误导性的结论。 */
  const pays = [];
  for (const p of [BASE[tier], Math.round(BASE[tier] * 1.25), Math.round(BASE[tier] * 1.5),
                   Math.round(cap * 0.75), cap]) {
    if (p >= BASE[tier] && p <= cap && pays.indexOf(p) === -1) pays.push(p);
  }

  console.log('   出价   到手违禁    到手是点名那件   品类被覆盖   扣款>货值');
  for (const paid of pays) {
    let n = 0, delivContra = 0, namedMatch = 0, catCovered = 0, overpay = 0;
    let sumCharge = 0, sumValue = 0;
    for (let t = 0; t < TRIALS; t++) {
      const prize = buildPrize(paid);
      if (!prize) break;
      n++;
      const val = Core.computePrice(market, prize);
      const charge = Math.min(paid, val);
      sumCharge += charge; sumValue += val;
      if (charge > val) overpay++;
      if (Core.isContraband(prize)) delivContra++;
      if (poolContraNames.indexOf(prize.name) !== -1) namedMatch++;
      if (poolCats.indexOf(prize.category) !== -1) catCovered++;
    }
    if (!n) continue;
    console.log('   ¤' + String(paid).padEnd(5) +
      String(delivContra + '/' + n).padEnd(12) +
      String(namedMatch + '/' + n).padEnd(18) +
      String(catCovered + '/' + n).padEnd(14) +
      String(overpay + '/' + n).padEnd(6) +
      '（平均扣款 ¤' + (sumCharge/n).toFixed(1) + '，平均货值 ¤' + (sumValue/n).toFixed(1) + '）');
  }
  console.log('');
}
