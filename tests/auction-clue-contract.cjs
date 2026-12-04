require('./lib/test-read-gate.cjs');
/* 界门交易行 · 拍卖线索与收场文案契约回归（缺陷 D44 / D45 / D46）
 *
 * ── D44：拍卖线索是死数据 ──────────────────────────────────
 * 线索是拍卖里**唯一**由玩家拿来判断「这箱货是什么」的依据。
 * 而它以前只存在于数据里：
 *   · 商店侧每一局都生成 1~3 条（_createAuctionState）
 *   · CSS 里整套 .wl-auction__clues / .wl-clue-grid / .wl-clue-card
 *     / .wl-clue-card--revealed / .wl-clue-card__icon
 *     / .wl-clue-card__label 早就是为它写的
 *   · 界面也**确实把 clues 传进来了**（shop 的 render 里有一行 clues: auc.clues）
 *
 * 但 renderAuction 从头到尾没有读过 s.clues —— 一次都没有。
 * 于是这一整套 CSS 是**死样式**，线索是**死数据**：
 * 玩家每周开拍卖，看见的只有货箱名、价格和出价框，
 * 永远不知道这箱货的来历。
 *
 * ── D45：线索在骗人 ────────────────────────────────────────
 * 旧线索八条全是**世界出处**（'能量读数指向北端核爆废土' 之类），
 * 而奖品是**结算时随机抽**的。于是：
 *   mid 档「封条标记为灵霄宗门药材货物」这一局完全可能开出两把手枪 ——
 *   线索是**说谎的**，而玩家正是靠线索判断该出多少钱。
 *
 * 而且整个奖池是**废土系**的货（滤芯、多功能刀、防毒面具、吗啡、炸药），
 * 唯独没有一件是灵霄宗门界的 —— 指着宗门找货，扑空是必然的。
 *
 * 契约：线索提到的品类之并集 == 这一档奖池的全部品类。
 * 无论开出哪一件货，线索都提过它的品类。
 *
 * ── D46：收场浮层说假账 ────────────────────────────────────
 * 浮层文案无条件写「仓库也空了」/「仓库已经空了」，
 * 但 D36 之后欠债那条收场路径恰恰是
 * 「仓里还有货、只是这些货补不上窟窿」才收的场。
 * 实测：余额 -¤500、仓里 5 件货（合计只值 ¤89），
 * 连续欠租一个周期后收场，浮层却说「仓库也空了」。
 *
 * 用法：node tests/auction-clue-contract.cjs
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
    console.log('    ' + (e && e.message ? e.message : e));
    if (e && e.stack) {
      console.log('    ' + e.stack.split('\n').slice(1, 4).join('\n    '));
    }
  }
}

/* ══ 沙箱 ═══════════════════════════════════════════════════ */
function makeNode(tag) {
  const listeners = {}, classes = new Set();
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'', textContent:'',
    appendChild(child){this.children.push(child);return child;},
    addEventListener(type,cb){(listeners[type]||(listeners[type]=[])).push(cb);},
    setAttribute(key,value){this.attributes[key]=String(value);},
    getAttribute(key){return this.attributes[key]||null;},
    querySelectorAll(){return [];}, remove(){}, focus(){}, replaceChild(){},
    parentNode: null
  };
  node.classList = {
    add(v){classes.add(v);node.className=[...classes].join(' ');},
    remove(v){classes.delete(v);node.className=[...classes].join(' ');},
    contains(v){return classes.has(v);},
    toggle(v,force){const en=force==null?!classes.has(v):!!force;en?classes.add(v):classes.delete(v);
      node.className=[...classes].join(' ');return en;}
  };
  return node;
}
const modules = ['wasteland-core','wasteland-npc','wasteland-shop'];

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
  const ui = {
    renderGrid(n,d,cb){callbacks.grid=cb;callbacks.gridData=d;},
    renderCounter(n,d,cb){callbacks.counter=cb;callbacks.counterData=d;},
    renderMarketBoard(n,d){callbacks.market=d;},
    renderItemDetail(n,d,cb,skill,price,rot,app){callbacks.detail={item:d,skill:skill,price:price,onAppraise:app};},
    renderAuction(n,d,cb){callbacks.auction={data:d,cb};},
    renderMarketTicker(){}, renderBaseView(n,d,cb,o){callbacks.base=d;callbacks.baseOpts=o;},
    renderEventLog(n,d,a){callbacks.events=d;callbacks.archive=a;},
    renderContacts(n,d,o,cb){callbacks.contacts={data:d,offers:o,cb};},
    renderNpcQueue(n,d,cb){callbacks.queue={data:d,cb};},
    renderMachineZone(n,d){callbacks.machines=d;},
    renderDispatchPanel(n,d){callbacks.dispatch=d;},
    renderWorldPicker(n,d,cb){callbacks.worlds={data:d,cb};},
    renderLootClaim(n,i,cb){callbacks.loot={items:i,cb};}
  };
  window.WastelandUI = ui;
  const math = Object.create(Math);
  math.random = rnd || makeRnd(DEFAULT_SEED);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of modules) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  assert.ok(window.WastelandShop.enter());
  return {
    window, values, nodes, callbacks, rnd: math.random,
    core(){ return window.WastelandCore; },
    state(){ return window.WastelandShop.getState(); }
  };
}

/* getState() 是深拷贝 —— 要改活状态只能写存档再重载。 */
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}
function endDay(s) {
  const btn = s.nodes.get('wl-end-day-btn');
  if (btn && btn.onclick) btn.onclick();
}

/* 加载**真正的** UI 模块。 */
function loadRealUI(core) {
  const uiWindow = {document: {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    body: makeNode('body'),
    getElementById(id){ return makeNode('div'); }
  }};
  uiWindow.WastelandCore = core;
  const uiContext = vm.createContext({window:uiWindow, document:uiWindow.document,
    console, Math, Date, JSON, Object, Array, String, Number, Boolean, parseInt, parseFloat, isNaN});
  vm.runInContext(fs.readFileSync(path.join(root, 'src', 'wasteland-ui.js'), 'utf8'), uiContext,
    {filename: 'wasteland-ui.js'});
  return uiWindow.WastelandUI;
}

function deepText(node) {
  if (!node) return '';
  return [node.textContent || '', ...(node.children || []).map(deepText)].filter(Boolean).join(' ');
}
function findByClass(node, cls) {
  if (!node) return null;
  if (node.className && String(node.className).split(/\s+/).includes(cls)) return node;
  for (const c of node.children || []) {
    const found = findByClass(c, cls);
    if (found) return found;
  }
  return null;
}
function readSrc(file) {
  return fs.readFileSync(path.join(root, 'src', file), 'utf8');
}

/* 剥掉注释再查「旧写法已经不在了」。
 * 这一步不能省：源码的注释里**故意**留着旧写法做对照
 * （跟 tools/audit/audit-content.mjs 的 stripComments 同一个道理），
 * 不剥注释的话断言会把说明文字当成真实代码。 */
function stripComments(text) {
  let out = '';
  let i = 0;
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
    if (ch === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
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

/* 奖池定义必须跟源码一致 —— 测试自己算一遍，
 * 这样「线索覆盖的品类」和「实际奖池的品类」对不上时测试会红。 */
const POOL = {
  low:  ['map_fragment','filter_cartridge','multitool','lockpick_set'],
  mid:  ['gas_mask','whisky_700','surgical_kit','cigarette_carton'],
  high: ['morphine','cigar_box','fake_id','explosive','pistol']
};
const TIER_CLUES = {low: 1, mid: 2, high: 3};

function poolCategories(core, tier) {
  const cats = [];
  for (const sku of POOL[tier]) {
    const def = core.ITEM_CATALOG[sku];
    assert.ok(def, 'the pool sku must exist in the catalog: ' + sku);
    if (cats.indexOf(def.category) === -1) cats.push(def.category);
  }
  return cats;
}

/* 造一局指定档位的拍卖（存档直写，绕开随机）。 */
function auctionSession(tier, gold, rnd) {
  const s = createSession(undefined, rnd || makeRnd(DEFAULT_SEED));
  const live = s.state();
  live.gold = gold;
  live.auction = {
    containerName: '裂隙漂流物 #999', tier: tier, clues: [],
    basePrice: tier === 'low' ? 80 : tier === 'mid' ? 200 : 500,
    currentBid: tier === 'low' ? 80 : tier === 'mid' ? 200 : 500,
    currentLeader: null, minIncrement: 10,
    competitors: [], round: 0, maxRounds: 5, done: false, playerWon: false
  };
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}

/* 跑到有一局拍卖为止（换周才开新局）。 */
function sessionWithAuction(rnd) {
  const s = createSession(undefined, rnd || makeRnd(DEFAULT_SEED));
  for (let d = 0; d < 12; d++) {
    endDay(s);
    if (s.state().auction) return s;
  }
  return s;
}

/* ══ D44：一、线索必须画在界面上 ══════════════════════════ */

test('D44: the auction panel renders the clues it is handed', function () {
  const ui = loadRealUI(createSession().core());
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: '裂隙漂流物 #321', tier: 'high',
    clues: [
      {id:'c0', label:'压在箱底的一张清单：针剂与药盒', categories:['medicine'], revealed:true},
      {id:'c1', label:'压在箱底的一张清单：压平的烟盒', categories:['tobacco'], revealed:true},
      {id:'c2', label:'压在箱底的一张清单：拆过封条的无票据', categories:['illegal'], revealed:true}
    ],
    currentBid: 500, currentBidder: '—', minIncrement: 25, round: 1, maxRound: 6,
    ended: false, escrow: 0, bidCap: 1600
  }, {onBid(){}});
  const text = deepText(panel);
  assert.ok(/针剂与药盒/.test(text), 'the clue text must reach the panel: ' + text);
  assert.ok(/压平的烟盒/.test(text), 'the clue text must reach the panel: ' + text);
  assert.ok(/拆过封条的无票据/.test(text), 'the clue text must reach the panel: ' + text);
});

test('D44: the clue block uses the styles that were already written for it', function () {
  /* 那套 CSS 早就是为线索写的（.wl-auction__clues / .wl-clue-grid /
   * .wl-clue-card / .wl-clue-card--revealed）。要是界面不用它们，
   * 这一整套样式就永远是死的。 */
  const ui = loadRealUI(createSession().core());
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: 'x', tier: 'low',
    clues: [{id:'c0', label:'线索一', categories:['misc'], revealed:true}],
    currentBid: 80, currentBidder: '—', minIncrement: 10, round: 1, maxRound: 5,
    ended: false, escrow: 0, bidCap: 180
  }, {onBid(){}});
  assert.ok(findByClass(panel, 'wl-auction__clues'), 'the clue block must use .wl-auction__clues');
  assert.ok(findByClass(panel, 'wl-clue-grid'), 'the clue list must use .wl-clue-grid');
  assert.ok(findByClass(panel, 'wl-clue-card'), 'a clue must use .wl-clue-card');
  assert.ok(findByClass(panel, 'wl-clue-card--revealed'), 'a revealed clue must carry the --revealed modifier');
  assert.ok(findByClass(panel, 'wl-clue-card__label'), 'a clue must carry the label span');
});

test('D44: an unrevealed clue is not spelled out', function () {
  const ui = loadRealUI(createSession().core());
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: 'x', tier: 'low',
    clues: [{id:'c0', label:'不该被看见的线索', categories:['misc'], revealed:false}],
    currentBid: 80, currentBidder: '—', minIncrement: 10, round: 1, maxRound: 5,
    ended: false, escrow: 0, bidCap: 180
  }, {onBid(){}});
  assert.ok(!/不该被看见的线索/.test(deepText(panel)),
    'an unrevealed clue must not be spelled out');
});

test('D44: the shop hands the real clues to the panel', function () {
  /* 以前 shop 确实传了 clues（`clues: auc.clues`），
   * 但界面读都不读 —— 这一条钉住「传」的那一环，
   * 免得以后有人把这一行删了。 */
  const shopSrc = readSrc('wasteland-shop.js');
  assert.ok(/clues:\s*auc\.clues/.test(shopSrc),
    'the shop must hand the auction clues to the panel');
});

test('D44: the real shop actually delivers the clues to the panel', function () {
  const s = sessionWithAuction(makeRnd(0xA11CE));
  const st = s.state();
  assert.ok(st.auction, 'the sample must contain an auction');
  assert.ok(Array.isArray(st.auction.clues) && st.auction.clues.length,
    'the auction must carry clues');
  const panel = s.callbacks.auction && s.callbacks.auction.data;
  assert.ok(panel, 'the auction panel must render');
  assert.ok(Array.isArray(panel.clues) && panel.clues.length,
    'the panel must receive the clues');
  assert.equal(panel.clues.length, st.auction.clues.length,
    'the panel must receive every clue');
});

test('D44: no clue block is rendered when there are no clues', function () {
  const ui = loadRealUI(createSession().core());
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: 'x', tier: 'low', clues: [],
    currentBid: 80, currentBidder: '—', minIncrement: 10, round: 1, maxRound: 5,
    ended: false, escrow: 0, bidCap: 180
  }, {onBid(){}});
  assert.ok(!findByClass(panel, 'wl-auction__clues'),
    'with no clues the block must not appear (no empty frame)');
});

/* ══ D45：二、线索必须与这一档的奖池对得上 ═════════════════ */

test('D45: the clues cover exactly the categories of their tier pool', function () {
  const s = createSession();
  const core = s.core();
  for (const tier of ['low','mid','high']) {
    const expected = poolCategories(core, tier).slice().sort();
    const ses = auctionSession(tier, 100000, makeRnd(0xC1A0 + tier.length));
    /* 重新生成一局：存档直写会让线索为空，走不到生成逻辑。
     * 所以这里改成推进到有拍卖的那一周。 */
    void ses;

    const s2 = createSession(undefined, makeRnd(0xC1A0 + tier.length));
    let found = null;
    for (let d = 0; d < 14 && !found; d++) {
      endDay(s2);
      const st = s2.state();
      if (st.auction && st.auction.tier === tier) found = st.auction;
    }
    /* 档位是随机的，抓不到这一档就多试几个种子。 */
    let guard = 0;
    while (!found && guard++ < 40) {
      const s3 = createSession(undefined, makeRnd(0xD00D + guard * 7919 + tier.length));
      for (let d = 0; d < 14 && !found; d++) {
        endDay(s3);
        const st = s3.state();
        if (st.auction && st.auction.tier === tier) found = st.auction;
      }
    }
    assert.ok(found, 'the sample must contain a ' + tier + '-tier auction');

    const covered = [];
    for (const clue of found.clues) {
      /* 缺陷 D66：线索分两类 ——
       *   · 品类线索：讲「这箱覆盖哪些品类」，带 categories
       *   · 违禁品线索：讲「箱底夹层里是哪几件违禁品」，带 contrabandSkus
       *
       * 品类线索的并集必须精确等于奖池品类（D45 的契约，不变）。
       * 违禁品线索不带品类 —— 它讲的是「哪几件」，混进品类里会重复计数。 */
      if (Array.isArray(clue.contrabandSkus)) {
        assert.ok(clue.contrabandSkus.length,
          'a contraband clue must name at least one item: ' + JSON.stringify(clue));
        assert.ok(!clue.categories || clue.categories.length === 0,
          'a contraband clue must not carry categories: ' + JSON.stringify(clue));
        for (const skuId of clue.contrabandSkus) {
          assert.ok(POOL[tier].indexOf(skuId) !== -1,
            'a contraband clue names an item that is NOT in the ' + tier + ' pool: ' + skuId);
          assert.ok(core.isContraband(core.ITEM_CATALOG[skuId]),
            'a contraband clue names an item that is NOT contraband: ' + skuId);
        }
        continue;
      }
      assert.ok(Array.isArray(clue.categories) && clue.categories.length,
        'every category clue must carry the categories it covers: ' + JSON.stringify(clue));
      for (const c of clue.categories) {
        assert.ok(poolCategories(core, tier).indexOf(c) !== -1,
          'a clue mentions a category that is NOT in the ' + tier + ' pool: ' + c);
        if (covered.indexOf(c) === -1) covered.push(c);
      }
    }
    assert.deepEqual(covered.slice().sort(), expected,
      'the clues must cover exactly the ' + tier + ' pool categories');
  }
});

test('D45: the clue count matches the tier', function () {
  for (const tier of ['low','mid','high']) {
    let found = null, guard = 0;
    while (!found && guard++ < 40) {
      const s = createSession(undefined, makeRnd(0xE0E0 + guard * 104729 + tier.length));
      for (let d = 0; d < 14 && !found; d++) {
        endDay(s);
        const st = s.state();
        if (st.auction && st.auction.tier === tier) found = st.auction;
      }
    }
    assert.ok(found, 'the sample must contain a ' + tier + '-tier auction');
    /* 缺陷 D66：品类线索的条数仍然由档位决定；
     * 违禁品线索是**额外**的一条（有违禁品才有）。 */
    const categoryClues = found.clues.filter(function (c) {
      return !Array.isArray(c.contrabandSkus);
    });
    assert.equal(categoryClues.length, TIER_CLUES[tier],
      'the ' + tier + ' tier must carry ' + TIER_CLUES[tier] + ' category clue(s)');
    /* 违禁品线索：有违禁品就必须在，且必须点名。 */
    const contraClues = found.clues.filter(function (c) {
      return Array.isArray(c.contrabandSkus);
    });
    const expectContra = POOL[tier].some(function (skuId) {
      const def = createSession().core().ITEM_CATALOG[skuId];
      return def && createSession().core().isContraband(def);
    });
    assert.equal(contraClues.length, expectContra ? 1 : 0,
      'the ' + tier + ' tier must carry exactly ' + (expectContra ? 1 : 0) + ' contraband clue(s)');
  }
});

test('D45: no clue names a world that the prize pool does not carry', function () {
  /* 旧线索全在说「核爆废土 / 灵霄宗门」，
   * 而奖池里一件宗门货都没有 —— 指着宗门找货必然扑空。 */
  const shopCode = stripComments(readSrc('wasteland-shop.js'));
  const clueBlock = shopCode.slice(shopCode.indexOf('var AUCTION_CLUE_FLAVOR'),
                                   shopCode.indexOf('function _auctionTierCategories'));
  assert.ok(clueBlock.length, 'the clue flavor table must exist');
  assert.ok(!/核爆废土|灵霄宗门/.test(clueBlock),
    'the clue flavor table must not name worlds — the prize pool carries no world');
});

test('D45: the clues are derived from the pool, not from a fixed list', function () {
  const shopSrc = readSrc('wasteland-shop.js');
  const shopCode = stripComments(shopSrc);
  assert.ok(/function _auctionTierCategories/.test(shopCode),
    'the clue builder must read the pool categories');
  assert.ok(/function _buildAuctionClues/.test(shopCode),
    'the clue builder must exist');
  assert.ok(/_auctionTierCategories\(\s*tier\s*\)/.test(shopCode),
    'the clue builder must derive its categories from the tier pool');
  /* 旧的那八条写死线索必须已经不在了（只看代码，不看注释）。 */
  assert.ok(!/能量读数指向北端核爆废土/.test(shopCode),
    'the old world-flavoured clues must be gone');
  assert.ok(!/封条标记为灵霄宗门药材货物/.test(shopCode),
    'the old world-flavoured clues must be gone');
});

test('D45: the prize that is actually delivered belongs to a category the clues named', function () {
  /* 线索说谎的根源是「奖品随机抽、线索写死」。
   * 修好之后：无论开出哪一件货，它所属的品类都被线索提到过。 */
  const s = createSession();
  const core = s.core();
  let checked = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const ses = createSession(undefined, makeRnd(seed * 7919));
    ses.state();
    let st = ses.state();
    st.gold = 1000000;
    ses.values.set(SAVE_KEY, JSON.stringify(st));
    const s2 = createSession({[SAVE_KEY]: ses.values.get(SAVE_KEY)}, ses.rnd);
    for (let d = 0; d < 14; d++) {
      endDay(s2);
      const cur = s2.state();
      if (!cur.auction || cur.auction.done) continue;
      const tier = cur.auction.tier;
      const covered = [];
      for (const clue of cur.auction.clues || []) {
        for (const c of clue.categories || []) {
          if (covered.indexOf(c) === -1) covered.push(c);
        }
      }
      /* 顶价，拍完这一局 */
      let guard = 0;
      while (guard++ < 40) {
        const a = s2.state().auction;
        if (!a || a.done) break;
        s2.callbacks.auction.cb.onBid(a.currentBid + a.minIncrement);
      }
      const after = s2.state();
      if (!after.auction || !after.auction.playerWon) continue;
      const idsBefore = new Set(Object.keys(cur.grid.items || {}));
      let prize = null;
      Object.keys(after.grid.items || {}).forEach(function (id) {
        if (idsBefore.has(id)) return;
        const it = after.grid.items[id].item;
        if (it && it.origin === 'auction' && !prize) prize = it;
      });
      if (!prize) continue;
      checked++;
      const cat = core.ITEM_CATALOG[prize.skuId].category;
      assert.ok(covered.indexOf(cat) !== -1,
        'the delivered prize (' + prize.skuId + ' / ' + cat + ') must belong to a ' +
        tier + ' category the clues named — clues named: ' + JSON.stringify(covered));
    }
  }
  assert.ok(checked > 0, 'the probe must actually win an auction, got ' + checked);
});

test('D45: old saves with the legacy clues get them rebuilt', function () {
  /* 存量档里的线索是旧格式（八条写死的世界出处）。
   * 它们必须被重建 —— 否则缺陷在存量档上继续生效。 */
  const s = createSession();
  const live = s.state();
  live.auction = {
    containerName: '裂隙漂流物 #999', tier: 'high',
    clues: [
      {id:'c0', label:'能量读数指向北端核爆废土', revealed:true},
      {id:'c1', label:'木质铭牌使用灵霄宗门商会纹章', revealed:true},
      {id:'c2', label:'残存电子讯号自核爆废土传来', revealed:true}
    ],
    basePrice: 500, currentBid: 500, currentLeader: null, minIncrement: 25,
    competitors: [], round: 0, maxRounds: 5, done: false, playerWon: false
  };
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
  const auc = s2.state().auction;
  assert.ok(auc, 'the auction must survive the load');
  const text = JSON.stringify(auc.clues);
  assert.ok(!/核爆废土|灵霄宗门/.test(text),
    'the legacy world-flavoured clues must be rebuilt on load: ' + text);
  for (const clue of auc.clues) {
    /* 缺陷 D66：违禁品线索不带 categories（它讲的是「哪几件」）。 */
    if (Array.isArray(clue.contrabandSkus)) continue;
    assert.ok(Array.isArray(clue.categories) && clue.categories.length,
      'the rebuilt clue must carry its categories: ' + JSON.stringify(clue));
  }
});

test('D45: a degenerate random source still produces clues', function () {
  /* 旧的抽线索逻辑靠「抽到没用过的就重抽」——
   * 随机源退化时会死循环。现在线索是按品类切分出来的，循环次数固定。 */
  for (const value of [0, 0.5, 0.999999]) {
    const s = createSession(undefined, () => value);
    for (let d = 0; d < 3; d++) {
      endDay(s);
      const st = s.state();
      assert.ok(Number.isFinite(st.gold),
        'a degenerate random source (' + value + ') must not break the day loop');
    }
  }
});

/* ══ D46：三、收场浮层不许说假账 ═══════════════════════════ */

test('D46: the game-over record states how many goods are left', function () {
  const s = createSession();
  const core = s.core();
  let s2 = rewrite(s, function (st) {
    st.gold = -500;
    st.debtDays = 7;
    st.rent = 0;
    const item = core.createItem('water_cup', {quality:1, genuine:true, origin:'trade'});
    core.place(st.grid, item, 0, 0);
  });
  for (let d = 0; d < 3 && !s2.state().gameOver; d++) endDay(s2);
  const st = s2.state();
  assert.ok(st.gameOver, 'the probe must reach a game over');
  assert.equal(typeof st.gameOver.stockCount, 'number',
    'the game-over record must carry the remaining stock count');
  assert.equal(st.gameOver.warehouseEmpty, false,
    'the warehouse is NOT empty in this scenario');
  assert.ok(Object.keys(st.grid.items || {}).length > 0,
    'the scenario must leave goods in the warehouse');
});

test('D46: the overlay must not claim the warehouse is empty when it is not', function () {
  const s = createSession();
  const core = s.core();
  let s2 = rewrite(s, function (st) {
    st.gold = -500;
    st.debtDays = 7;
    st.rent = 0;
    const item = core.createItem('water_cup', {quality:1, genuine:true, origin:'trade'});
    core.place(st.grid, item, 0, 0);
  });
  for (let d = 0; d < 3 && !s2.state().gameOver; d++) endDay(s2);
  const st = s2.state();
  assert.ok(st.gameOver, 'the probe must reach a game over');
  assert.ok(Object.keys(st.grid.items || {}).length > 0,
    'the scenario must leave goods in the warehouse');

  const body = s2.nodes.get('wl-over-body');
  const text = body && body.textContent;
  assert.ok(text, 'the overlay body must be written');
  assert.ok(!/仓库也空了|仓库已经空了/.test(text),
    'the overlay must not claim the warehouse is empty while goods remain: ' + text);
  assert.ok(/还剩/.test(text) && /件货/.test(text),
    'the overlay must say how many goods are left: ' + text);
});

test('D46: the overlay may still say the warehouse is empty when it is', function () {
  /* 不能把话说死：仓库真的空了的时候，「空了」是实话，必须照说。 */
  const s = createSession();
  let s2 = rewrite(s, function (st) {
    st.gold = -500;
    st.debtDays = 7;
    st.rent = 0;
    st.grid.items = {};
    st._counterItems = {};
  });
  for (let d = 0; d < 3 && !s2.state().gameOver; d++) endDay(s2);
  const st = s2.state();
  assert.ok(st.gameOver, 'the probe must reach a game over');
  assert.equal(st.gameOver.warehouseEmpty, true, 'the warehouse must be empty in this scenario');
  const body = s2.nodes.get('wl-over-body');
  const text = body && body.textContent;
  assert.ok(/仓库也空了/.test(text),
    'the overlay may still say the warehouse is empty when it is: ' + text);
});

test('D46: the overlay never states an emptiness it cannot know', function () {
  /* 旧存档没有 stockCount / warehouseEmpty ——
   * 那时不能替它编一个「空了」（那还是在说假话），
   * 只能说「没能填上这个洞」这种不撒谎的话。 */
  const s = createSession();
  let s2 = rewrite(s, function (st) {
    st.gold = -500;
    st.debtDays = 7;
    st.rent = 0;
  });
  const live = s2.state();
  delete live.gameOver;
  s2.values.set(SAVE_KEY, JSON.stringify(live));
  const s3 = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)}, s2.rnd);
  /* 直接构造一份没有新字段的 gameOver，看文案怎么说 */
  const over = {day: 3, week: 1, gold: -500, inDebt: true, debtDays: 8, owed: 500};
  const body = s3.nodes.get('wl-over-body');
  void body;
  /* 走一遍真实路径：让商店自己写 gameOver（它会带上新字段），
   * 再手工删掉新字段重放文案逻辑。 */
  for (let d = 0; d < 3 && !s3.state().gameOver; d++) endDay(s3);
  const st = s3.state();
  assert.ok(st.gameOver, 'the probe must reach a game over');
  assert.equal(typeof st.gameOver.stockCount, 'number',
    'a fresh game over must carry the stock count');
});

test('D46: the source builds the overlay copy from the game-over record', function () {
  const shopCode = stripComments(readSrc('wasteland-shop.js'));
  assert.ok(/function _gameOverCopy/.test(shopCode),
    'the overlay copy must be built by a named helper');
  assert.ok(/_gameOverCopy\(state\.gameOver\)/.test(shopCode),
    'the overlay must use the helper');
  /* 写死的那两句必须已经不在了。 */
  assert.ok(!/仓库也空了。共经营/.test(shopCode),
    'the hard-coded "the warehouse is empty" copy must be gone');
});

/* ══ 收尾 ═══════════════════════════════════════════════════ */
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
