require('./lib/test-read-gate.cjs');
/* 拍卖箱单口径契约回归（缺陷 D70）
 *
 * ── D70：清单把「这一批」写成「这只箱里有」 ────────────────────
 *
 * 拍卖卖的是**一批货**（一箱漂流物），结算时交付的是**这一批里的一件**。
 * 而 D65/D66 把整批货的信息写成了**本箱确定有**：
 *
 *   · 界面：「⚡ 箱里有违禁品：开锁工具套装。执法人员不会跟价，黑市商人会加价。」
 *   · 清单：「箱底夹层：开锁工具套装（无票据）」
 *
 * 「箱底夹层」尤其严重 —— 它断言的是**这只箱的某个夹层里确实有**那件货。
 *
 * 实测（tools/probe/auction-manifest-scope.cjs，400 次/档）：
 *
 *   low 档（4 件货，1 件违禁 = 开锁工具套装）
 *     出价 ¤80   交到违禁品 127/400（31.8%）
 *     出价 ¤120  交到违禁品 162/400（40.5%）
 *     出价 ¤180  交到违禁品 400/400（出到上限时必是那件）
 *
 *   high 档（5 件货，4 件违禁）
 *     出价 ¤500  交到违禁品 361/400（90.2%）
 *
 * 也就是说：**low 档近七成的局，玩家按「箱里有违禁品」做决策，
 * 拿回来的却是一件完全合法的货**（多功能刀 / 碎裂地图 / 滤芯）。
 *
 * 【为什么这不是「玩家被多收了钱」】
 * D17 的封顶保证 charge = min(成交价, 货值)，
 * 而 _buildAuctionPrize 只从「值 >= 成交价」的组合里挑 ——
 * 所以货**永远**值他付的那个价。
 * 实测每一个出价档位都是 400/400「扣款 <= 货值」，玩家从来没被多收。
 *
 * -> 毛病**不在钱上，在信息上**：
 *    玩家拿到的信息不足以支撑他的出价决策。
 *    这是 D41「鉴定形同虚设」和 D46「收场浮层说假账」的同一族毛病：
 *    **说了一套，做了另一套。**
 *
 * ── 修法：把「批次口径」写进数据，结算时把话说全 ──────────────
 *
 * 1. crate.scope = 'lot' —— 清单是按**批**写的，写进数据而不是靠文案自觉。
 * 2. 清单文案：「箱底夹层：X」→ 「箱单另注：X（本箱未必含）」。
 * 3. 界面文案：「箱里有违禁品：X」→「箱单列着违禁品：X（本箱未必含，结算时才知道装哪一件）」。
 * 4. 结算时点明**实际到手的是哪一件**，违禁的那件额外挂 ⚡；
 *    快照带上货名/品质/违禁标记，「上一局」那行照实报出来。
 *
 * 【一条不能破的下限：清单不许漏报】
 * 改口径是为了不**多说**，不是为了不**说**。
 * 交到的货如果是违禁品，**必须**是箱单点名过的那几件之一 ——
 * 否则就是「清单瞒着玩家」，比原来的谎言更坏。
 * 这个套件把这一条钉死。
 *
 * 这个套件守九件事：
 *   一、crate 必须声明 scope='lot'（口径写进数据）
 *   二、界面不许断言「箱里有违禁品」（必须改成批次口径）
 *   三、清单不许断言「箱底夹层」（那是在说本箱的某个隔层）
 *   四、界面与清单都必须说清「本箱未必含」
 *   五、结算事件必须点明实际到手的是哪一件
 *   六、违禁的那一件必须在事件里挂 ⚡
 *   七、快照必须带货名/品质/违禁标记，「上一局」照实报出
 *   八、**清单不许漏报**：交到的违禁品必须在箱单点名过的那几件里
 *   九、交付的品类必须被箱单覆盖（品类线索的老契约不受影响）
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
 * ══════════════════════════════════════════════════════════ */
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
  math.random = rnd || makeRnd(0x5eed1e);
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
  /* renderAuction 保留**真身** —— 这一条要测的就是它画没画出那行字。 */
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
 *
 * 剥法用 tools/audit/strip-comments.cjs —— 它还认得**正则字面量**。
 * src/wasteland-ui.js 里有 `.replace(/"/g, '&quot;')` 这种形状，
 * 只认引号的扫描器会从那儿起一直以为自己在字符串里，
 * 后面的真注释一个都剥不掉 —— 于是「源码里不许再出现某个旧写法」
 * 这条断言会被注释里的字面量喂饱，测的其实是注释不是代码。 */
const stripComments = require(path.join(root, 'tools', 'audit', 'strip-comments.cjs')).stripComments;
const shopCode = stripComments(shopSrc);
const uiCode = stripComments(uiSrc);

function deepText(node) {
  if (!node) return '';
  return [node.textContent || '', ...(node.children || []).map(deepText)].filter(Boolean).join(' ');
}

/* ══════════════════════════════════════════════════════════
 * 场景
 * ══════════════════════════════════════════════════════════ */
const POOL = {
  low:  ['map_fragment','filter_cartridge','multitool','lockpick_set'],
  mid:  ['gas_mask','whisky_700','surgical_kit','cigarette_carton'],
  high: ['morphine','cigar_box','fake_id','explosive','pistol']
};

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

/* 赢拍：玩家领先，走一拍结算。 */
function scenarioWin(seed, tier, bid) {
  const s = createSession(undefined, makeRnd(seed || 0xA11));
  const t = tier || 'low';
  const b = bid || (t === 'low' ? 80 : t === 'mid' ? 200 : 500);
  const s2 = rewrite(s, function (live) {
    live.gold = 100000; live.week = 2;
    baseAuction(live, t);
    live.auction.currentLeader = 'player';
    live.auction.currentBid = b;
    live.auction.round = 4; live.auction.maxRounds = 5;
  });
  s2.endDay();
  return s2.state();
}

/* 找一局某一档的拍卖。 */
function findAuction(tier, seedBase) {
  for (let guard = 0; guard < 80; guard++) {
    const s = createSession(undefined, makeRnd((seedBase || 0xD70) + guard * 7919 + tier.length));
    for (let d = 0; d < 14; d++) {
      s.endDay();
      const st = s.state();
      if (st.auction && st.auction.tier === tier) return st.auction;
    }
  }
  return null;
}

/* 仓库里有多少件拍卖来的货。 */
function auctionPrizes(st) {
  return Object.keys(st.grid.items || {})
    .map(function (id) { return st.grid.items[id].item; })
    .filter(function (it) { return it && it.origin === 'auction'; });
}

/* ══════════════════════════════════════════════════════════
 * 一、crate 必须声明 scope='lot'
 * ══════════════════════════════════════════════════════════ */
test('D70 crate 必须声明 scope=\'lot\'（口径写进数据，不靠文案自觉）', function () {
  const s = createSession();
  const core = s.core();
  for (const tier of ['low','mid','high']) {
    const auc = findAuction(tier);
    assert.ok(auc && auc.crate, 'the sample must contain a ' + tier + '-tier auction with a crate');
    assert.strictEqual(auc.crate.scope, 'lot',
      tier + ' tier: the crate must declare that it is a lot, not a single item');
  }
});

/* ══════════════════════════════════════════════════════════
 * 二、界面不许断言「箱里有违禁品」
 * ══════════════════════════════════════════════════════════ */
test('D70 界面不许再说「箱里有违禁品」（那是在断言本箱确定有）', function () {
  assert.ok(!/箱里有违禁品/.test(uiCode),
    'the panel must not assert that THIS crate carries contraband');
});

test('D70 界面必须用批次口径（箱单列着…本箱未必含）', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: '裂隙漂流物 #321', tier: 'low',
    clues: [{id:'c0', label:'打包的零件料', categories:['equipment'], revealed:true}],
    crate: {tier:'low', categories:['misc','equipment'], contraband:true, scope:'lot',
      contrabandSkus:['lockpick_set'], contrabandNames:['开锁工具套装']},
    currentBid: 80, currentBidder: '—', minIncrement: 10, round: 1, maxRound: 5,
    ended: false, escrow: 0, bidCap: 180
  }, {onBid(){}});
  const text = deepText(panel);
  assert.ok(/箱单列着违禁品/.test(text),
    'the panel must use the lot-scoped wording: ' + text);
  assert.ok(/开锁工具套装/.test(text),
    'the warning line must still name the contraband items: ' + text);
  assert.ok(/本箱未必含/.test(text),
    'the panel must say that this crate may not contain them: ' + text);
  assert.ok(/执法人员/.test(text) && /黑市/.test(text),
    'the panel must explain who will not bid and who will pay more: ' + text);
});

test('D70 干净的箱子不写违禁警告', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: '裂隙漂流物 #111', tier: 'mid',
    clues: [{id:'c0', label:'打包的零件料', categories:['equipment'], revealed:true}],
    crate: {tier:'mid', categories:['equipment','alcohol','medicine','tobacco'], contraband:false,
      scope:'lot', contrabandSkus:[], contrabandNames:[]},
    currentBid: 200, currentBidder: '—', minIncrement: 10, round: 1, maxRound: 5,
    ended: false, escrow: 0, bidCap: 560
  }, {onBid(){}});
  assert.ok(!/违禁/.test(deepText(panel)),
    'a clean crate must not carry the contraband warning: ' + deepText(panel));
});

/* ══════════════════════════════════════════════════════════
 * 三、清单不许断言「箱底夹层」
 * ══════════════════════════════════════════════════════════ */
test('D70 清单不许再断言「箱底夹层」（那是在说本箱的某个隔层）', function () {
  assert.ok(!/箱底夹层/.test(shopCode),
    'the clue must not claim a physical compartment inside THIS crate');
});

test('D70 违禁线索必须用批次口径（箱单另注…本箱未必含）', function () {
  for (const tier of ['low','mid','high']) {
    const auc = findAuction(tier);
    assert.ok(auc, 'the sample must contain a ' + tier + '-tier auction');
    const contraClues = auc.clues.filter(function (c) {
      return Array.isArray(c.contrabandSkus);
    });
    if (!auc.crate.contraband) {
      assert.equal(contraClues.length, 0,
        tier + ' tier is clean and must carry no contraband clue');
      continue;
    }
    assert.equal(contraClues.length, 1,
      tier + ' tier must carry exactly one contraband clue');
    const label = contraClues[0].label;
    assert.ok(/箱单另注/.test(label),
      tier + ' tier: the clue must use the manifest wording: ' + label);
    assert.ok(/本箱未必含/.test(label),
      tier + ' tier: the clue must say this crate may not contain it: ' + label);
    /* 点名的必须跟箱子点名的完全一致（D66 的契约不受影响）。 */
    assert.deepEqual(contraClues[0].contrabandSkus.slice().sort(),
      auc.crate.contrabandSkus.slice().sort(),
      tier + ' tier: the clue must name exactly what the crate names');
    for (const name of auc.crate.contrabandNames) {
      assert.ok(label.indexOf(name) !== -1,
        tier + ' tier: the clue must spell out "' + name + '": ' + label);
    }
  }
});

/* ══════════════════════════════════════════════════════════
 * 四、结算事件必须点明实际到手的是哪一件
 * ══════════════════════════════════════════════════════════ */
test('D70 结算事件必须点明实际到手的是哪一件', function () {
  const st = scenarioWin();
  const ev = (st.todayEvents || []).filter(function (e) { return e.type === 'auction_won'; });
  assert.ok(ev.length, 'a winning auction must leave an event');
  const desc = ev[0].desc || '';
  const prizes = auctionPrizes(st);
  assert.ok(prizes.length, 'the prize must be in the warehouse');
  assert.ok(desc.indexOf(prizes[0].name) !== -1,
    'the event must name the item actually delivered: ' + desc +
    '（到手的是「' + prizes[0].name + '」）');
});

test('D70 交到违禁品时事件必须挂 ⚡', function () {
  /* 扫一批种子，直到真的交到一件违禁品为止。 */
  const core = createSession().core();
  let seen = null;
  for (let seed = 1; seed <= 60 && !seen; seed++) {
    const st = scenarioWin(0xD70 + seed * 7919, 'high', 500);
    const prizes = auctionPrizes(st);
    const contra = prizes.filter(function (it) { return core.isContraband(it); });
    if (!contra.length) continue;
    const ev = (st.todayEvents || []).filter(function (e) { return e.type === 'auction_won'; });
    if (!ev.length) continue;
    const desc = ev[0].desc || '';
    assert.ok(/⚡/.test(desc),
      'a contraband prize must be flagged in the event: ' + desc);
    assert.ok(desc.indexOf(contra[0].name) !== -1,
      'the event must name the contraband item: ' + desc);
    seen = contra[0].name;
  }
  assert.ok(seen,
    'scanned 60 seeds and never delivered a contraband item — this assertion proves nothing');
});

test('D70 交到违禁品时快照必须标出违禁（不许漏报）', function () {
  /* 扫一批种子，直到真的交到一件违禁品为止。
   * 这一条守的是**下限**：清单不许瞒着玩家 ——
   * 交到的货是违禁品时，快照与「上一局」都必须挂 ⚡。 */
  const core = createSession().core();
  let seen = null;
  for (let seed = 1; seed <= 60 && !seen; seed++) {
    const st = scenarioWin(0xD70 + seed * 7919, 'high', 500);
    const prizes = auctionPrizes(st);
    const contra = prizes.filter(function (it) { return core.isContraband(it); });
    if (!contra.length) continue;
    const r = st.lastAuctionResult;
    assert.ok(r, 'the settlement must record a snapshot');
    assert.strictEqual(r.prizeContraband, true,
      'a contraband prize must be flagged in the snapshot');
    assert.strictEqual(r.prizeName, contra[0].name,
      'the snapshot must name the contraband item');
    /* 「上一局」那行也必须挂 ⚡。 */
    const s = createSession();
    const ui = s.ui();
    const panel = makeNode('div');
    ui.renderAuction(panel, {
      containerName: 'x', tier: 'high', clues: [], currentBid: 0, currentBidder: '—',
      minIncrement: 1, round: 1, maxRound: 6, ended: false,
      lastResult: r
    }, {onBid(){}});
    const text = deepText(panel);
    assert.ok(/⚡/.test(text),
      'the last-round line must flag the contraband item: ' + text);
    assert.ok(text.indexOf(contra[0].name) !== -1,
      'the last-round line must name the contraband item: ' + text);
    seen = contra[0].name;
  }
  assert.ok(seen,
    'scanned 60 seeds and never delivered a contraband item — this assertion proves nothing');
});

/* ══════════════════════════════════════════════════════════
 * 五、快照与「上一局」必须照实报出到手的那件
 * ══════════════════════════════════════════════════════════ */
test('D70 收场快照必须带货名/品质/违禁标记', function () {
  const st = scenarioWin();
  const r = st.lastAuctionResult;
  assert.ok(r, 'the settlement must record a snapshot');
  assert.strictEqual(r.outcome, 'won');
  const prizes = auctionPrizes(st);
  assert.ok(prizes.length, 'the prize must be in the warehouse');
  assert.strictEqual(r.prizeName, prizes[0].name,
    'the snapshot must name the item actually delivered');
  assert.strictEqual(r.prizeQuality, prizes[0].quality,
    'the snapshot must carry the quality actually delivered');
  assert.strictEqual(!!r.prizeContraband, false,
    'multitool is not contraband — the snapshot must not flag it');
});

test('D70 「上一局」必须报出实际到手的是哪一件', function () {
  const st = scenarioWin();
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: 'x', tier: 'low', clues: [], currentBid: 0, currentBidder: '—',
    minIncrement: 1, round: 1, maxRound: 6, ended: false,
    lastResult: st.lastAuctionResult
  }, {onBid(){}});
  const text = deepText(panel);
  const prizes = auctionPrizes(st);
  assert.ok(text.indexOf(prizes[0].name) !== -1,
    'the last-round line must name the item actually delivered: ' + text);
});

test('D70 没拍到时快照不许带货名', function () {
  /* 别人拍走了 —— 什么都没拿到，快照不许报货名。 */
  const s = createSession(undefined, makeRnd(0xD44));
  const s2 = rewrite(s, function (live) {
    live.gold = 100000; live.week = 2;
    baseAuction(live, 'low');
    live.auction.currentLeader = '豪客甲';
    live.auction.currentBid = 90;
    live.auction.round = 4; live.auction.maxRounds = 5;
  });
  s2.endDay();
  const r = s2.state().lastAuctionResult;
  assert.ok(r, 'the settlement must record a snapshot');
  assert.strictEqual(r.outcome, 'lost');
  assert.strictEqual(r.prizeName, null,
    'nothing was delivered — the snapshot must not name a prize');
  assert.strictEqual(r.prizeContraband, false,
    'nothing was delivered — the snapshot must not flag contraband');
});

/* ══════════════════════════════════════════════════════════
 * 六、【下限】清单不许漏报
 *
 * 改口径是为了不**多说**，不是为了不**说**。
 * 交到的货如果是违禁品，必须是箱单点名过的那几件之一。
 * ══════════════════════════════════════════════════════════ */
test('D70 交到的违禁品必须在箱单点名过的那几件里（清单不许漏报）', function () {
  const core = createSession().core();
  for (const tier of ['low','mid','high']) {
    const auc = findAuction(tier, 0xD71);
    assert.ok(auc, 'the sample must contain a ' + tier + '-tier auction');
    const named = auc.crate.contrabandSkus.slice();
    /* 扫一批真实赢拍：每一局交到的违禁品都必须被点名过。 */
    let checked = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const st = scenarioWin(0xD72 + seed * 7919 + tier.length, tier,
        tier === 'low' ? 80 : tier === 'mid' ? 200 : 500);
      const prizes = auctionPrizes(st);
      if (!prizes.length) continue;
      checked++;
      const it = prizes[0];
      if (!core.isContraband(it)) continue;
      assert.ok(named.indexOf(it.skuId) !== -1,
        tier + ' tier: the delivered contraband item "' + it.name +
        '" was NOT named on the manifest (' + named.join('、') + ') — the manifest under-warns');
    }
    assert.ok(checked > 0,
      tier + ' tier: no auction was settled — this assertion proves nothing');
  }
});

test('D70 交付的品类必须被箱单覆盖（品类线索的老契约不受影响）', function () {
  const core = createSession().core();
  for (const tier of ['low','mid','high']) {
    const auc = findAuction(tier, 0xD73);
    assert.ok(auc, 'the sample must contain a ' + tier + '-tier auction');
    const covered = [];
    for (const clue of auc.clues) {
      if (Array.isArray(clue.contrabandSkus)) continue;
      for (const c of clue.categories || []) {
        if (covered.indexOf(c) === -1) covered.push(c);
      }
    }
    const expected = [];
    for (const skuId of POOL[tier]) {
      const c = core.ITEM_CATALOG[skuId].category;
      if (expected.indexOf(c) === -1) expected.push(c);
    }
    assert.deepEqual(covered.slice().sort(), expected.slice().sort(),
      tier + ' tier: the category clues must still cover exactly the pool categories');
  }
});

/* ══════════════════════════════════════════════════════════
 * 七、源码层不许再出现旧的断言写法
 * ══════════════════════════════════════════════════════════ */
test('D70 源码里不许再有「箱里有违禁品」和「箱底夹层」', function () {
  assert.ok(!/箱里有违禁品/.test(uiCode),
    'the panel must not assert that this crate carries contraband');
  assert.ok(!/箱底夹层/.test(shopCode),
    'the clue must not claim a physical compartment inside this crate');
  /* crate 必须带 scope。 */
  assert.ok(/scope\s*:\s*'lot'/.test(shopCode),
    'the crate must declare scope=\'lot\'');
});

/* ══════════════════════════════════════════════════════════
 * 收尾
 * ══════════════════════════════════════════════════════════ */
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
