/* 探针：拍卖箱底清单（承诺）与实际到手的货（现实）对不对得上。
 *
 * D65/D66 把「箱里有违禁品：开锁工具套装」写进了清单和界面，
 * 竞拍者也据此拒拍 / 抬价。
 *
 * 但结算时 _buildAuctionPrize 是从**奖池**里随机抽**一件**。
 * 于是要验三件事：
 *   1. 清单说「有违禁品」的那几档，实际到手的是不是违禁品？
 *   2. 界面点名的那些名字，跟实际到手的名字是不是同一件？
 *   3. 竞拍者据以决策的 crate.contraband 与到手结果是否一致？
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..', '..');

function makeNode(tag) {
  const listeners = {};
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'',
    appendChild(c){ this.children.push(c); return c; },
    addEventListener(t,cb){ (listeners[t]||(listeners[t]=[])).push(cb); },
    setAttribute(k,v){ this.attributes[k]=String(v); },
    getAttribute(k){ return this.attributes[k]||null; },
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
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}), body: makeNode('body'),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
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
  const ui = window.WastelandUI;
  ui.renderGrid = function(){}; ui.renderItemDetail = function(){};
  ui.renderCounter = function(){}; ui.renderLootClaim = function(){};
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks,
    state: () => window.WastelandShop.getState(),
    endDay() {
      const b = nodes.get('wl-end-day-btn');
      if (b && b.onclick) b.onclick();
    }
  };
}

const SAVE_KEY = 'xxsxWastelandShopV1';

/* ── 跑一局：造一个指定档位的拍卖，让玩家以最低价赢拍，看拿到什么 ── */
function runTier(tier, trials, seedBase) {
  const stats = {
    tier,
    declaredContraband: 0,     // 清单/界面声称「有违禁品」
    deliveredContraband: 0,    // 实际到手的是违禁品
    declaredNames: new Set(),
    deliveredNames: new Set(),
    mismatchedName: 0,         // 点名的名字里没有到手那件
    noPrize: 0,
  };
  for (let i = 0; i < trials; i++) {
    const s = createSession(undefined, makeRnd(seedBase + i * 7919));
    const core = s.window.WastelandCore;
    const pool = {
      low:  ['map_fragment','filter_cartridge','multitool','lockpick_set'],
      mid:  ['gas_mask','whisky_700','surgical_kit','cigarette_carton'],
      high: ['morphine','cigar_box','fake_id','explosive','pistol']
    }[tier];

    const st = s.state();
    st.week = 2;
    st.gold = 1000000;
    st.auction = {
      containerName: '探针箱', tier: tier,
      clues: [{id:'c0', label:'清单', categories:[], revealed:true}],
      crate: null, basePrice: 1, currentBid: 1, currentLeader: null, minIncrement: 1,
      competitors: [], round: 0, maxRounds: 5, done: false, playerWon: false
    };
    /* 让商店侧按当前判据生成 crate —— 走真实迁移/开局路径 */
    s.values.set(SAVE_KEY, JSON.stringify(st));
    const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, makeRnd(seedBase + i * 7919));
    const st2 = s2.state();
    st2.auction.tier = tier;
    /* 用 shop 内部函数不方便，直接照判据重建 crate（判据唯一来源 = Core.isContraband） */
    const cats = [], contraSkus = [], contraNames = [];
    for (const skuId of pool) {
      const def = core.ITEM_CATALOG[skuId];
      if (!def) continue;
      if (cats.indexOf(def.category) === -1) cats.push(def.category);
      if (core.isContraband(def)) { contraSkus.push(skuId); contraNames.push(def.name); }
    }
    const crate = {tier, categories:cats, contraband: contraSkus.length>0,
      contrabandSkus:contraSkus, contrabandNames:contraNames};
    st2.auction.crate = crate;
    /* 让玩家出价并赢拍 */
    st2.auction.currentBid = 1;
    st2.auction.currentLeader = 'player';
    st2.auction.round = 4;      /* maxRounds 5 → 再走一拍就结算 */
    st2.auction.maxRounds = 5;
    st2.auction.done = false;
    st2.auction.playerWon = false;
    s2.values.set(SAVE_KEY, JSON.stringify(st2));
    const s3 = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)}, makeRnd(seedBase + i * 7919));
    s3.endDay();
    const after = s3.state();
    const grid = after.grid && after.grid.items ? after.grid.items : {};
    const items = Object.keys(grid).map(k => grid[k].item).filter(Boolean);
    const prize = items[items.length - 1];
    if (!prize) { stats.noPrize++; continue; }

    if (crate.contraband) {
      stats.declaredContraband++;
      stats.declaredNames.forEach(n => {});
      crate.contrabandNames.forEach(n => stats.declaredNames.add(n));
    }
    const isContra = core.isContraband(prize);
    if (isContra) {
      stats.deliveredContraband++;
      stats.deliveredNames.add(prize.name);
    }
    if (crate.contraband) {
      const names = crate.contrabandNames;
      if (names.indexOf(prize.name) === -1) stats.mismatchedName++;
    }
  }
  return stats;
}

const TRIALS = 400;
console.log('=== 拍卖箱底清单 vs 实际到手（每档 ' + TRIALS + ' 局）===');
console.log('');
for (const tier of ['low','mid','high']) {
  const st = runTier(tier, TRIALS, 0x9000 + tier.length * 131);
  console.log(tier + ' 档：');
  console.log('   清单声称有违禁品的局数：' + st.declaredContraband + '/' + TRIALS);
  console.log('   实际到手是违禁品的局数：' + st.deliveredContraband + '/' + TRIALS);
  console.log('   清单点的名字里没有到手那件的局数：' + st.mismatchedName + '/' + TRIALS);
  console.log('   清单点名的违禁品：' + (st.declaredNames.size ? [...st.declaredNames].join('、') : '（无）'));
  console.log('   实际到手的违禁品：' + (st.deliveredNames.size ? [...st.deliveredNames].join('、') : '（无）'));
  console.log('');
}
