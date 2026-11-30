/* 探针：拍卖收场记录（lastAuctionResult）说的是不是真的。
 *
 * 三条路径：
 *   1. 玩家赢拍，货也入库了      → 快照 playerWon=true  （应该成立）
 *   2. 玩家赢拍，但仓库放不下    → 不扣钱、不给货，事件是 auction_refused
 *   3. 换周兜底结算（拍数推不满）→ 不扣钱、不给货，事件是 auction_lost
 *
 * 第 2、3 条里，快照是不是仍然说「你拍到了」？
 * 界面上「上一局」那行字是直接读快照的。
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
    endDay() { const b = nodes.get('wl-end-day-btn'); if (b && b.onclick) b.onclick(); }
  };
}
const SAVE_KEY = 'xxsxWastelandShopV1';

function baseAuction(st) {
  st.auction = {
    containerName: '探针箱', tier: 'low',
    clues: [], basePrice: 80, currentBid: 80, currentLeader: null, minIncrement: 10,
    competitors: [], round: 0, maxRounds: 5, done: false, playerWon: false
  };
}

/* ── 场景 1：正常赢拍 ─────────────────────────────────────── */
function scenarioNormalWin() {
  const s = createSession(undefined, makeRnd(0x1111));
  let st = s.state();
  st.gold = 100000; st.week = 2;
  baseAuction(st);
  st.auction.currentLeader = 'player';
  st.auction.currentBid = 80;
  st.auction.round = 4; st.auction.maxRounds = 5;
  s.values.set(SAVE_KEY, JSON.stringify(st));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, makeRnd(0x1111));
  s2.endDay();
  return s2.state();
}

/* ── 场景 2：赢拍但仓库放不下 ─────────────────────────────── */
function scenarioWarehouseFull() {
  const s = createSession(undefined, makeRnd(0x2222));
  const core = s.window.WastelandCore;
  let st = s.state();
  st.gold = 100000; st.week = 2;
  baseAuction(st);
  /* 把仓库塞满：留出一个 1x1 的缝，但奖品是 1x1 的货 —— 放得下。
     所以要用 1x2 的货占位，逼得放不下。
     low 档奖品是 1x1，所以要用连续的大件把每行都顶满。 */
  st.auction.currentLeader = 'player';
  st.auction.currentBid = 80;
  st.auction.round = 4; st.auction.maxRounds = 5;
  s.values.set(SAVE_KEY, JSON.stringify(st));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, makeRnd(0x2222));
  /* 现在塞满仓库：用 1x1 的小件把每一格都占掉，一格不剩。
     low 档的奖品是 1x1，所以只要没有空格就放不下。 */
  const st2 = s2.state();
  for (let row = 0; row < st2.grid.rows; row++) {
    for (let col = 0; col < st2.grid.cols; col++) {
      /* 每格都得是新实例 —— 同一个实例只能放一次。 */
      const small = core.createItem('map_fragment', {quality:2, origin:'trade'});   /* 1x1 */
      if (core.canPlace(st2.grid, small, col, row)) core.place(st2.grid, small, col, row);
    }
  }
  s2.values.set(SAVE_KEY, JSON.stringify(st2));
  console.log('   [debug] 塞完之后格子数 = ' +
    Object.keys(st2.grid.items || {}).length + ' / ' + (st2.grid.rows * st2.grid.cols));
  const s3 = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)}, makeRnd(0x2222));
  s3.endDay();
  return s3.state();
}

/* ── 场景 3：换周兜底结算 ─────────────────────────────────── */
function scenarioForcedFallback() {
  const s = createSession(undefined, makeRnd(0x3333));
  let st = s.state();
  st.gold = 100000; st.week = 1; st.day = 7; st.rent = 0;
  baseAuction(st);
  st.auction.currentLeader = 'player';
  st.auction.currentBid = 80;
  st.auction.round = 1; st.auction.maxRounds = 100;   /* 补拍推不满 */
  st.auction.done = false;
  st.auction.settledBy = null;
  st.lastAuctionResult = null;
  s.values.set(SAVE_KEY, JSON.stringify(st));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, makeRnd(0x3333));
  s2.endDay();
  return s2.state();
}

function report(label, st) {
  const r = st.lastAuctionResult;
  const evs = (st.todayEvents || []).map(e => e.type + ':' + (e.desc || '').slice(0, 60));
  const prizes = Object.keys(st.grid.items || {}).map(id => st.grid.items[id].item)
    .filter(it => it && it.origin === 'auction');
  console.log('── ' + label);
  console.log('   快照 playerWon = ' + (r ? r.playerWon : '(无快照)') +
              '  outcome = ' + (r ? (r.outcome || '(无 · 旧档)') : '-') +
              '  settledBy = ' + (r ? r.settledBy : '-') +
              '  currentBid = ' + (r ? r.currentBid : '-'));
  console.log('   事件：' + (evs.length ? evs.join(' | ') : '(无)'));
  console.log('   入库的拍卖货：' + (prizes.length ? prizes.map(p=>p.name).join('、') : '(无)'));
  console.log('');
}

console.log('=== 拍卖收场记录说的是不是真的 ===');
console.log('');
report('场景 1：正常赢拍（货入库了）', scenarioNormalWin());
report('场景 2：赢拍但仓库放不下（不扣钱、不给货）', scenarioWarehouseFull());
report('场景 3：换周兜底结算（不扣钱、不给货）', scenarioForcedFallback());
