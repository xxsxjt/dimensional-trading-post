require('./lib/test-read-gate.cjs');
/* 拍卖收场记录契约回归（缺陷 D69）
 *
 * ── D69：拍卖说「你拍到了」，可玩家一件货都没拿到 ──────────────
 *
 * 拍卖的胜负以前只按「**出价领先**」判定：
 *
 *   auc.playerWon = (auc.currentLeader === 'player')
 *
 * 可这一局还有两种「领先了却什么都没拿到」：
 *
 *   ① 仓库放不下 → 货没入库、钱也没扣（事件是 auction_refused）；
 *   ② 换周兜底收场 → 货没入库、钱也没扣（事件是 auction_lost）。
 *
 * 而 playerWon（以及 state.lastAuctionResult.playerWon）
 * 是**界面上唯一**说了算的地方：
 *   · 结局横幅「拍得！成交 ¤80」
 *   · 「上一局：你拍到了 · 成交 ¤80 · 第 6/6 拍」
 *
 * 于是这两种情况下玩家看到的是「你拍到了」，
 * 仓库里却一件货也没有 —— 而玩家正是靠这一句决定
 * 要不要再囤货、要不要清仓。
 *
 * 这跟 D46「收场浮层说假账」是同一种毛病，只是发生在拍卖上。
 *
 * ── 修法：胜负按**实际交付**写 ────────────────────────────────
 *
 *   outcome = 'won'      货入库了、钱扣了 → 算拍到
 *   outcome = 'refused'  仓库放不下，没交货没扣钱 → 没拍到
 *   outcome = 'lost'     别人拍走了 → 没拍到
 *   outcome = 'void'     兜底收场，没交货没扣钱 → 没拍到
 *
 * 这个套件守九件事：
 *   一、赢拍时快照必须说 playerWon=true、outcome='won'
 *   二、仓库放不下时快照必须说 playerWon=false、outcome='refused'
 *   三、兜底收场时快照必须说 playerWon=false、outcome='void'
 *   四、落拍时快照必须说 playerWon=false、outcome='lost'
 *   五、playerWon 必须与「仓库里真的多了一件拍卖货」一致
 *   六、界面结局横幅不许在没交货时写「拍得！」
 *   七、界面「上一局」不许在没交货时写「你拍到了」
 *   八、兜底事件不许写「由 player 拍得」（那是说谎）
 *   九、源码里不许再有「按出价领先判胜负」的写法
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

let passed = 0, failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name);
    console.log('     ' + (e && e.message ? e.message : e));
  }
}

/* ══════════════════════════════════════════════════════════
 * 沙箱
 * ══════════════════════════════════════════════════════════*/
function makeNode(tag) {
  const listeners = {};
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'',
    appendChild(child){this.children.push(child);return child;},
    addEventListener(type,cb){(listeners[type]||(listeners[type]=[])).push(cb);},
    setAttribute(key,value){this.attributes[key]=String(value);},
    getAttribute(key){return this.attributes[key]||null;},
    querySelectorAll(){return [];}, remove(){}, focus(){}
  };
  Object.defineProperty(node, 'textContent', {
    get: function () {
      return node.children.map(function (c) {
        return c && c.textContent != null ? c.textContent : '';
      }).join('');
    },
    set: function (v) {
      node.children = (v === '' ? [] : [{textContent: String(v), tag:'#text'}]);
    }
  });
  node.classList = {
    add(v){ if(!v) return; const l=String(node.className||'').split(/\s+/).filter(Boolean); if(l.indexOf(v)===-1) l.push(v); node.className=l.join(' '); },
    remove(v){ node.className=String(node.className||'').split(/\s+/).filter(function(c){return c&&c!==v;}).join(' '); },
    contains(v){ return String(node.className||'').split(/\s+/).indexOf(v)!==-1; },
    toggle(v,force){ const has=String(node.className||'').split(/\s+/).indexOf(v)!==-1; const en=force==null?!has:!!force; if(en) this.add(v); else this.remove(v); return en; }
  };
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
const DEFAULT_SEED = 0x5eed1e;

function createSession(seed, rnd) {
  const values = new Map(Object.entries(seed||{})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    body: makeNode('body'),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage:{
    getItem:k=>values.get(k)||null, setItem:(k,v)=>values.set(k,String(v)), removeItem:k=>values.delete(k)}};
  const math = Object.create(Math);
  math.random = rnd || makeRnd(DEFAULT_SEED);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of ['wasteland-core','wasteland-npc','wasteland-ui','wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  realUI.renderItemDetail = function (n, d) { callbacks.detail = d; };
  realUI.renderCounter = function () {};
  realUI.renderLootClaim = function () {};
  /* renderAuction 保留**真身** —— D69 要测的就是它画没画出那行字。 */
  assert.ok(window.WastelandShop.enter(), 'the shop must start');
  return {
    window, document, callbacks, context, values, nodes, rnd: math.random,
    core: () => window.WastelandCore,
    npc: () => window.WastelandNPC,
    ui: () => window.WastelandUI,
    shop: () => window.WastelandShop,
    state: () => window.WastelandShop.getState(),
    endDay(){ const b = nodes.get('wl-end-day-btn'); if (b && b.onclick) b.onclick(); }
  };
}

function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}

const shopSrc = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
const uiSrc = fs.readFileSync(path.join(root,'src','wasteland-ui.js'),'utf8');

/* 剥掉注释再查「旧写法已经不在了」。
 * 源码的注释里**故意**留着旧写法做对照，
 * 不剥注释的话断言会把说明文字当成真实代码。 */
function stripComments(text) {
  let out = '', i = 0;
  const n = text.length;
  let quote = null;
  while (i < n) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\') { out += text[i + 1] || ''; i += 2; continue; }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i++; continue; }
    if (ch === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
const shopCode = stripComments(shopSrc);
const uiCode = stripComments(uiSrc);

function deepText(node) {
  if (!node) return '';
  return [node.textContent || '', ...(node.children || []).map(deepText)].filter(Boolean).join(' ');
}

/* ══════════════════════════════════════════════════════════
 * 场景构造
 * ══════════════════════════════════════════════════════════*/

/* 一局低档拍卖，玩家领先，再走一拍就结算。 */
function baseAuction(st, tier) {
  const base = tier === 'low' ? 80 : tier === 'mid' ? 200 : 500;
  st.auction = {
    containerName: '裂隙漂流物 #999', tier: tier,
    clues: [], crate: null,
    basePrice: base, currentBid: base, currentLeader: null,
    minIncrement: tier === 'low' ? 10 : 25,
    competitors: [], round: 0, maxRounds: 5, done: false, playerWon: false
  };
  return st;
}

/* 场景 A：正常赢拍（仓库空着）。 */
function scenarioWin(seed) {
  const s = createSession(undefined, makeRnd(seed || 0xA11));
  let st = s.state();
  st.gold = 100000; st.week = 2;
  baseAuction(st, 'low');
  st.auction.currentLeader = 'player';
  st.auction.currentBid = 80;
  st.auction.round = 4; st.auction.maxRounds = 5;
  const s2 = rewrite(s, function (live) {
    live.gold = 100000; live.week = 2;
    baseAuction(live, 'low');
    live.auction.currentLeader = 'player';
    live.auction.currentBid = 80;
    live.auction.round = 4; live.auction.maxRounds = 5;
  });
  s2.endDay();
  return s2.state();
}

/* 场景 B：赢拍，但仓库放不下 → 不扣钱、不给货。 */
function scenarioRefused(seed) {
  const s = createSession(undefined, makeRnd(seed || 0xB22));
  const core = s.core();
  let st = s.state();
  st.gold = 100000; st.week = 2;
  baseAuction(st, 'low');
  st.auction.currentLeader = 'player';
  st.auction.currentBid = 80;
  st.auction.round = 4; st.auction.maxRounds = 5;
  const s2 = rewrite(s, function (live) {
    live.gold = 100000; live.week = 2;
    baseAuction(live, 'low');
    live.auction.currentLeader = 'player';
    live.auction.currentBid = 80;
    live.auction.round = 4; live.auction.maxRounds = 5;
  });
  /* 把仓库塞满 —— 每格都要新实例，同一个实例只能放一次。
   *
   * 【为什么先把吃的喝的清掉】
   *   生存层（v0.1 缺口 V1）每天结算会从仓库里**取用**一件 food 与一件 water。
   *   开局仓库里就有矿泉水和罐头 —— 它们会被吃掉，
   *   于是结算时腾出一格，拍卖的货就**放得下**了，
   *   快照于是说 playerWon=true。
   *   这一条守的是「仓库满时拒绝交货」，
   *   所以必须保证结算那一刻仓库真的是**一格不空**，
   *   而且不会因为吃饭而腾出格子。 */
  const live = s2.state();
  const keep = [];
  Object.keys(live.grid.items || {}).forEach(function (id) {
    const it = live.grid.items[id].item;
    if (it && (it.category === 'food' || it.category === 'water')) {
      core.remove(live.grid, id);
    } else {
      keep.push(id);
    }
  });
  for (let row = 0; row < live.grid.rows; row++) {
    for (let col = 0; col < live.grid.cols; col++) {
      const filler = core.createItem('map_fragment', {quality:2, origin:'trade'});
      if (core.canPlace(live.grid, filler, col, row)) core.place(live.grid, filler, col, row);
    }
  }
  /* 一格都不能空 —— 否则「仓库放不下」这个前提就不成立。 */
  for (let i = 0; i < live.grid.cells.length; i++) {
    if (live.grid.cells[i] == null) {
      const filler = core.createItem('map_fragment', {quality:2, origin:'trade'});
      const c = i % live.grid.cols, r = Math.floor(i / live.grid.cols);
      if (!core.canPlace(live.grid, filler, c, r)) {
        throw new Error('the warehouse could not be filled at cell ' + i);
      }
      core.place(live.grid, filler, c, r);
    }
  }
  s2.values.set(SAVE_KEY, JSON.stringify(live));
  const s3 = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)}, s2.rnd);
  s3.endDay();
  return s3.state();
}

/* 场景 C：换周兜底收场（拍数推不满）→ 不扣钱、不给货。 */
function scenarioVoid(seed) {
  const s = createSession(undefined, makeRnd(seed || 0xC33));
  let st = s.state();
  st.gold = 100000; st.week = 1; st.day = 7; st.rent = 0;
  baseAuction(st, 'low');
  st.auction.currentLeader = 'player';
  st.auction.currentBid = 80;
  st.auction.round = 1; st.auction.maxRounds = 100;
  st.auction.done = false; st.auction.settledBy = null;
  st.lastAuctionResult = null;
  const s2 = rewrite(s, function (live) {
    live.gold = 100000; live.week = 1; live.day = 7; live.rent = 0;
    baseAuction(live, 'low');
    live.auction.currentLeader = 'player';
    live.auction.currentBid = 80;
    live.auction.round = 1; live.auction.maxRounds = 100;
    live.auction.done = false; live.auction.settledBy = null;
    live.lastAuctionResult = null;
  });
  s2.endDay();
  return s2.state();
}

/* 场景 D：落拍（别人领先）。 */
function scenarioLost(seed) {
  const s = createSession(undefined, makeRnd(seed || 0xD44));
  const s2 = rewrite(s, function (live) {
    live.gold = 100000; live.week = 2;
    baseAuction(live, 'low');
    live.auction.currentLeader = '豪客甲';
    live.auction.currentBid = 90;
    live.auction.round = 4; live.auction.maxRounds = 5;
  });
  s2.endDay();
  return s2.state();
}

/* 仓库里有多少件拍卖来的货。 */
function auctionPrizes(st) {
  return Object.keys(st.grid.items || {})
    .map(function (id) { return st.grid.items[id].item; })
    .filter(function (it) { return it && it.origin === 'auction'; });
}

/* ══════════════════════════════════════════════════════════
 * 一、赢拍：快照必须说拍到了
 * ══════════════════════════════════════════════════════════*/
test('D69 赢拍时快照说 playerWon=true、outcome=won', function () {
  const st = scenarioWin();
  const r = st.lastAuctionResult;
  assert.ok(r, 'the settlement must record a snapshot');
  assert.equal(r.playerWon, true, 'a delivered prize must count as a win');
  assert.equal(r.outcome, 'won', 'the outcome must be won: ' + JSON.stringify(r));
  assert.equal(auctionPrizes(st).length, 1, 'the prize must be in the warehouse');
});

/* ══════════════════════════════════════════════════════════
 * 二、仓库放不下：快照不许说拍到了
 * ══════════════════════════════════════════════════════════*/
test('D69 仓库放不下时快照说 playerWon=false、outcome=refused', function () {
  const st = scenarioRefused();
  const r = st.lastAuctionResult;
  assert.ok(r, 'the settlement must record a snapshot');
  assert.equal(r.playerWon, false,
    'the player got nothing — the snapshot must not claim a win');
  assert.equal(r.outcome, 'refused', 'the outcome must be refused: ' + JSON.stringify(r));
  assert.equal(auctionPrizes(st).length, 0, 'no prize may be delivered');
  /* 钱也不能扣 —— 这是 D17/D10 早就定下的契约。 */
  assert.equal(st.gold, 100000, 'the money must not be charged: ' + st.gold);
});

/* ══════════════════════════════════════════════════════════
 * 三、兜底收场：快照不许说拍到了
 * ══════════════════════════════════════════════════════════*/
test('D69 兜底收场时快照说 playerWon=false、outcome=void', function () {
  const st = scenarioVoid();
  const r = st.lastAuctionResult;
  assert.ok(r, 'the settlement must record a snapshot');
  assert.equal(r.playerWon, false,
    'a void settlement delivered nothing — it must not claim a win');
  assert.equal(r.outcome, 'void', 'the outcome must be void: ' + JSON.stringify(r));
  assert.equal(auctionPrizes(st).length, 0, 'no prize may be delivered');
  assert.equal(st.gold, 100000, 'the money must not be charged: ' + st.gold);
});

/* ══════════════════════════════════════════════════════════
 * 四、落拍：快照不许说拍到了
 * ══════════════════════════════════════════════════════════*/
test('D69 落拍时快照说 playerWon=false、outcome=lost', function () {
  const st = scenarioLost();
  const r = st.lastAuctionResult;
  assert.ok(r, 'the settlement must record a snapshot');
  assert.equal(r.playerWon, false, 'a lost auction must not claim a win');
  assert.equal(r.outcome, 'lost', 'the outcome must be lost: ' + JSON.stringify(r));
});

/* ══════════════════════════════════════════════════════════
 * 五、playerWon 必须与「真的多了一件货」一致
 * ══════════════════════════════════════════════════════════*/
test('D69 playerWon 与「仓库真的多了一件拍卖货」永远一致', function () {
  /* 这一条走**真实的拍卖链路**（玩家顶价到底），
   * 横跨低/中/高三档与多个种子：
   * 只要快照说「你拍到了」，仓库里就必须真有那件货。 */
  let checked = 0;
  for (const tier of ['low', 'mid', 'high']) {
    for (let seed = 1; seed <= 12; seed++) {
      const s = createSession(undefined, makeRnd(seed * 7919 + tier.length));
      const s2 = rewrite(s, function (live) {
        live.gold = 1000000; live.week = 2;
        baseAuction(live, tier);
        live.auction.currentLeader = 'player';
        live.auction.currentBid = live.auction.basePrice;
        live.auction.round = 4; live.auction.maxRounds = 5;
      });
      const before = s2.state();
      const beforeIds = new Set(Object.keys(before.grid.items || {}));
      s2.endDay();
      const after = s2.state();
      const r = after.lastAuctionResult;
      if (!r) continue;
      checked++;
      const delivered = Object.keys(after.grid.items || {}).filter(function (id) {
        if (beforeIds.has(id)) return false;
        const it = after.grid.items[id].item;
        return it && it.origin === 'auction';
      });
      if (r.playerWon) {
        assert.equal(delivered.length, 1,
          tier + ' 档：快照说拍到了，仓库里就必须真的多一件拍卖货 —— ' +
          '实际多 ' + delivered.length + ' 件');
      } else {
        assert.equal(delivered.length, 0,
          tier + ' 档：快照说没拍到，仓库里就不该有拍卖货 —— ' +
          '实际多 ' + delivered.length + ' 件');
      }
      assert.equal(r.playerWon, (r.outcome === 'won'),
        'playerWon must agree with the outcome: ' + JSON.stringify(r));
    }
  }
  assert.ok(checked > 0, 'the probe must actually settle auctions, got ' + checked);
});

/* ══════════════════════════════════════════════════════════
 * 六、界面结局横幅不许在没交货时写「拍得！」
 * ══════════════════════════════════════════════════════════*/
test('D69 结局横幅在 outcome=refused 时不许写「拍得」', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: '裂隙漂流物 #999', tier: 'low', clues: [],
    currentBid: 80, ended: true, won: false, outcome: 'refused',
    lastResult: null
  }, {onBid(){}});
  const text = deepText(panel);
  assert.ok(!/拍得！/.test(text), 'the banner must not claim a win: ' + text);
  assert.ok(/未能拍到/.test(text), 'the banner must say the player lost it: ' + text);
  assert.ok(/仓库放不下/.test(text),
    'the banner must explain WHY (the warehouse was full): ' + text);
  assert.ok(/未扣除|没扣/.test(text),
    'the banner must say the money was not charged: ' + text);
});

test('D69 结局横幅在 outcome=void 时不许写「拍得」', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: '裂隙漂流物 #999', tier: 'low', clues: [],
    currentBid: 80, ended: true, won: false, outcome: 'void',
    lastResult: null
  }, {onBid(){}});
  const text = deepText(panel);
  assert.ok(!/拍得！/.test(text), 'the banner must not claim a win: ' + text);
  assert.ok(/未能拍到/.test(text), 'the banner must say the player lost it: ' + text);
});

test('D69 结局横幅在真的拍到时照旧写「拍得！成交」', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: '裂隙漂流物 #999', tier: 'low', clues: [],
    currentBid: 250, ended: true, won: true, outcome: 'won',
    lastResult: null
  }, {onBid(){}});
  const text = deepText(panel);
  assert.ok(/拍得！成交 ¤250/.test(text), 'a real win must be announced: ' + text);
});

/* ══════════════════════════════════════════════════════════
 * 七、界面「上一局」不许在没交货时写「你拍到了」
 * ══════════════════════════════════════════════════════════*/
test('D69 「上一局」在 outcome=refused 时不许写「你拍到了」', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: 'x', tier: 'low', clues: [], currentBid: 0, currentBidder: '—',
    minIncrement: 1, round: 1, maxRound: 6, ended: false,
    lastResult: {tier:'low', settledBy:'rounds', playerWon:false, outcome:'refused',
      round:5, maxRounds:5, currentBid:80}
  }, {onBid(){}});
  const text = deepText(panel);
  assert.ok(!/你拍到了/.test(text),
    'the last-round line must not claim a win: ' + text);
  assert.ok(/没拍到/.test(text), 'the last-round line must say it was lost: ' + text);
  assert.ok(/仓库放不下/.test(text),
    'the last-round line must explain why: ' + text);
});

test('D69 「上一局」在 outcome=void 时不许写「你拍到了」', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: 'x', tier: 'low', clues: [], currentBid: 0, currentBidder: '—',
    minIncrement: 1, round: 1, maxRound: 6, ended: false,
    lastResult: {tier:'low', settledBy:'fallback', playerWon:false, outcome:'void',
      round:1, maxRounds:6, currentBid:80}
  }, {onBid(){}});
  const text = deepText(panel);
  assert.ok(!/你拍到了/.test(text),
    'the last-round line must not claim a win: ' + text);
  assert.ok(/未交货/.test(text) || /没拍到/.test(text),
    'the last-round line must say what happened: ' + text);
});

test('D69 「上一局」在真的拍到时照旧写「你拍到了」', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: 'x', tier: 'low', clues: [], currentBid: 0, currentBidder: '—',
    minIncrement: 1, round: 1, maxRound: 6, ended: false,
    lastResult: {tier:'low', settledBy:'rounds', playerWon:true, outcome:'won',
      round:6, maxRounds:6, currentBid:250}
  }, {onBid(){}});
  const text = deepText(panel);
  assert.ok(/你拍到了/.test(text), 'a real win must be reported: ' + text);
  assert.ok(/250/.test(text), 'the last-round line must show the final price: ' + text);
});

test('D69 旧存档没有 outcome 时按 playerWon 兜底（不崩、不说谎）', function () {
  /* 存量档的快照里没有 outcome 字段。
   * 那时只能按 playerWon 兜底 —— 但必须还能说清楚。 */
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: 'x', tier: 'low', clues: [], currentBid: 0, currentBidder: '—',
    minIncrement: 1, round: 1, maxRound: 6, ended: false,
    lastResult: {tier:'low', settledBy:'rounds', playerWon:true,
      round:6, maxRounds:6, currentBid:250}
  }, {onBid(){}});
  assert.ok(/你拍到了/.test(deepText(panel)),
    'a legacy snapshot that claims a win must still read as a win');
});

/* ══════════════════════════════════════════════════════════
 * 八、兜底事件不许写「由 player 拍得」
 * ══════════════════════════════════════════════════════════*/
test('D69 兜底收场的事件不许写「由 player 拍得」', function () {
  const st = scenarioVoid();
  const ev = (st.todayEvents || []).filter(function (e) { return e.type === 'auction_lost'; });
  assert.ok(ev.length, 'the void settlement must leave an event');
  const desc = ev[0].desc || '';
  assert.ok(!/由 player 拍得/.test(desc),
    'a void settlement delivered nothing — the copy must not say the player won: ' + desc);
  assert.ok(/作废|未交货/.test(desc),
    'the copy must say the settlement was void: ' + desc);
});

/* ══════════════════════════════════════════════════════════
 * 九、源码里不许再有「按出价领先判胜负」的写法
 * ══════════════════════════════════════════════════════════*/
test('D69 源码不许再按「出价领先」判胜负', function () {
  assert.ok(!/auc\.playerWon\s*=\s*\(\s*auc\.currentLeader\s*===\s*'player'\s*\)/.test(shopCode),
    'the win flag must not be decided by "the player was leading"');
  assert.ok(/outcome\s*=\s*placed\s*\?\s*'won'\s*:\s*'refused'/.test(shopCode),
    'the outcome must be decided by whether the prize was actually placed');
  assert.ok(/auc\.playerWon\s*=\s*\(\s*outcome\s*===\s*'won'\s*\)/.test(shopCode),
    'the win flag must follow the outcome');
  /* 收场快照必须带 outcome。 */
  assert.ok(/outcome\s*:\s*outcome/.test(shopCode),
    'the snapshot must carry the outcome');
  assert.ok(/function _recordAuctionResult/.test(shopCode),
    'the snapshot must be written by one named helper');
});

test('D69 界面必须按 outcome 分出三种收场', function () {
  assert.ok(/outcome\s*===\s*'refused'/.test(uiCode),
    'the banner must handle the refused case');
  assert.ok(/outcome\s*===\s*'void'/.test(uiCode),
    'the banner must handle the void case');
  assert.ok(/outcome\s*===\s*'won'/.test(uiCode),
    'the banner must handle the won case');
  /* 旧写法「按 s.won 二选一」必须已经不在了。 */
  assert.ok(!/s\.won\s*\?\s*'拍得！成交/.test(uiCode),
    'the banner must not be a two-way branch on s.won any more');
});

/* ══════════════════════════════════════════════════════════
 * 收尾
 * ══════════════════════════════════════════════════════════*/
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
