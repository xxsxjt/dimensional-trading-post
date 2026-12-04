require('./lib/test-read-gate.cjs');
/* 拍卖竞拍者知情权契约回归（缺陷 D65）
 *
 * ── D65：竞拍者对「箱里是什么」完全无知 ──────────────────────────
 *
 * 拍卖是这游戏里信息最不透明的场合：
 * 玩家靠「本周线索」（箱底清单、拣货单）判断这箱货是什么，
 * 这是 D45 修好的一条 —— 线索现在真的画在界面上了。
 *
 * 但 NPC 那边完全是另一回事。
 *
 *   _npcAuctionBid 传给 negotiatePrice 的 item 只有：
 *       { basePrice: auc.basePrice, auctionBid: true }
 *
 *   没有 category、没有 tags、没有 contraband。
 *
 * 而 npc.js 的拍卖分支里有这两行：
 *     if(tags.indexOf('黑市商人')!==-1&&_isContraband(item))bid*=rand(1.2,1.5);
 *     if(tags.indexOf('执法人员')!==-1&&_isContraband(item))return 0;
 *
 * _isContraband 对一个空壳 item 恒为 false ——
 * 所以这两行是**死分支**，从来没执行过。
 *
 * 后果：
 *   · 执法人员照样举牌拍违禁品 —— 该拒的没拒
 *   · 黑市商人对违禁品不抬价 —— 该抬的没抬
 *   · 「嗜酒」「清醒主义者」「医疗工作者」在拍卖上同样全是死分支
 *
 * 最荒唐的是：玩家能看见箱底清单写着「拆过封条的无票据」，
 * NPC 却连箱里有没有违禁品都不知道。
 * 一边能判断、另一边不能 —— 这跟 D63 之前
 * 「看不出是违禁品却被拒收」是同一种毛病，只是方向反了。
 *
 * ── 修法：把箱子内容交给竞拍者 ──────────────────────────────
 *
 *  1. 拍卖状态新增 `crate` 字段：这一档箱里的品类 + 有没有违禁品。
 *
 *  2. npc.js 的拍卖分支改判 crate：
 *     箱里有违禁品 → 执法人员**拒拍**（出价 0）、黑市商人**抬价**
 *     箱里有酒      → 嗜酒抬价、清醒主义者拒拍
 *     箱里有药品    → 医疗工作者抬价
 *
 *  3. 【NPC 不能比玩家多知道】
 *     crate.contraband **只**由 categories 里有没有 illegal 决定，
 *     不按奖池里某件货的 illegal 标签决定。
 *
 *     理由：奖池里 morphine（category=medicine，tags 含 illegal）
 *     和 lockpick_set（category=equipment，tags 含 illegal）
 *     的违禁只体现在**标签**上，而线索只讲**品类** ——
 *     玩家从清单上**看不出**这一箱里有管制药品。
 *     如果 NPC 按标签判，玩家就会撞上「对面没人跟价，但我看不出为什么」。
 *
 *     判据是：**NPC 知道的 = 玩家能看到的**。
 *
 *  4. 界面上写一行：箱里有违禁品 → 执法人员不会跟价，黑市商人会加价。
 *     玩家据此知道自己买的是什么，也知道对面为什么不跟价。
 *
 * 这个套件守九件事：
 *   一、拍卖状态里必须有 crate
 *   二、crate.categories 必须与线索分组的品类完全一致
 *   三、crate.contraband 只能由 categories 里有 illegal 决定
 *   四、执法人员对含违禁品的箱子必须拒拍
 *   五、执法人员对不含违禁品的箱子必须照拍
 *   六、黑市商人对含违禁品的箱子必须抬价
 *   七、清醒主义者对含酒的箱子必须拒拍（同一类死分支，一起修）
 *   八、界面必须写明「箱里有违禁品」
 *   九、源码里不许再有「只传空壳 item」的调用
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
    remove(v){ node.className=String(node.className||'').split(/\s+/).filter(function(c){return c && c!==v;}).join(' '); },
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
  /* 这里用**真 UI 模块**，但把会碰 DOM 的渲染函数换成收集器。
   *
   * 为什么不全 mock：早期版本把 window.WastelandUI 整个换成空壳，
   * 结果拿到的是假 renderGrid，测了个寂寞（D63 那次就栽在这）。
   * 现在只换掉「会往 DOM 里画」的入口，
   * renderAuction 保留**真身** —— D65 要测的就是它画没画出那行字。 */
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
  /* 注意：**不要**把 renderAuction 换成空壳。
   * 这个套件要测的就是真界面画没画出「箱里有违禁品」那行字，
   * 换成桩就等于测了个寂寞（D63 那次就栽在「把 UI 整个 mock 掉」上）。 */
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

/* 写存档再重载 —— getState() 是深拷贝，想改活状态只能走这条路。 */
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}

/* ══════════════════════════════════════════════════════════
 * 奖池与箱子
 * ══════════════════════════════════════════════════════════*/
const shopSrc = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
const npcSrc = fs.readFileSync(path.join(root,'src','wasteland-npc.js'),'utf8');
const uiSrc = fs.readFileSync(path.join(root,'src','wasteland-ui.js'),'utf8');

const POOL = (() => {
  const m = /var AUCTION_POOL\s*=\s*\{([\s\S]*?)\n  \};/.exec(shopSrc);
  assert.ok(m, 'AUCTION_POOL must exist in shop.js');
  const out = {};
  const re = /(low|mid|high)\s*:\s*\[([^\]]*)\]/g;
  let x;
  while ((x = re.exec(m[1]))) {
    out[x[1]] = x[2].split(',').map(s => s.trim().replace(/^'|'$/g,'')).filter(Boolean);
  }
  return out;
})();

/* 独立实现一遍「这一档的品类」—— 不能复用被测代码，否则测的是自己。
 * 这只是**判据**：说明「玩家看到的清单覆盖了哪些品类」。 */
function tierCategories(core, tier) {
  const cats = [];
  for (const skuId of POOL[tier]) {
    const def = core.ITEM_CATALOG[skuId];
    assert.ok(def, 'the pool sku must exist in the catalog: ' + skuId);
    if (cats.indexOf(def.category) === -1) cats.push(def.category);
  }
  return cats;
}

/* ══════════════════════════════════════════════════════════
 * 真货：从**真实拍卖状态**里取出 crate
 *
 * 不能自己算 —— 那样测的是「测试自己的算式」，
 * 源码里的 _auctionCrate 改坏了测试也不会红。
 * 变异 M4 / M5 就是这么溜过去的。
 *
 * 办法：把存档推进到第 2 周（mount 时商店自己开一局拍卖），
 * 再从 state.auction.crate 里读出来 —— 那是真代码算出来的。
 * 档位是随机的，所以多换几个种子直到撞上想要的档位。
 * ══════════════════════════════════════════════════════════*/
function realCrate(tier) {
  let guard = 0;
  while (guard++ < 200) {
    const seed = 0xC7A7E + guard * 7919 + tier.length;
    const s = createSession(undefined, makeRnd(seed));
    const opened = rewrite(s, function (st) {
      st.week = 2;
      delete st.auction;
    });
    const auc = opened.state().auction;
    if (!auc) continue;
    if (auc.tier !== tier) continue;
    assert.ok(auc.crate, 'a fresh auction must carry a crate');
    return auc.crate;
  }
  throw new Error('could not open a ' + tier + ' tier auction');
}

/* ══════════════════════════════════════════════════════════
 * 固定随机源
 *
 * 价格比较必须**可复现**，否则测试就是掷骰子：
 * 「黑市商人对违禁品出价更高」这种断言，
 * 用真随机数跑有一半概率两边都落在同一个区间里 ——
 * 于是「黑市商人不再抬价」这条缺陷重犯时测试也不会红。
 *
 * 固定成 0.5 之后：
 *   rand(1.2,1.5) = 1.35 → 违禁箱出价 500*1.35 = 675
 *   rand(1.02,1.12) = 1.07 → 普通箱出价 500*1.07 = 535
 * 两条路都落在**互不相交**的区间上，断言才是硬的。
 * ══════════════════════════════════════════════════════════*/
function fixedSession(value) {
  return createSession(undefined, function () { return value; });
}

/* 造一局真实的拍卖，竞拍者由测试指定 —— 走的是 _npcAuctionBid 真链路。
 *
 * 缺陷 D67：档位必须跟 crate 对得上。
 *
 * 以前这里写死了 tier:'high'，而调用方传进来的 crate 可能是 mid 档的 ——
 * 也就是**档位和箱子对不上**。
 * D67 之前迁移只在「没有 crate」时补，所以这份矛盾被原样留着；
 * D67 之后迁移每次按 tier 重建 crate，矛盾立刻被抹平 ——
 * 于是「mid 档的干净箱」被换成了 high 档的违禁箱，
 * 执法人员当然不举牌。
 *
 * 现在档位从 crate 上取：二者必须一致，
 * 这正是 D67 之后世界里的真实约束。 */
function liveAuction(competitors, crate) {
  const s = fixedSession(0.5);
  const tier = crate.tier;
  const base = tier === 'low' ? 80 : tier === 'mid' ? 200 : 500;
  return rewrite(s, function (st) {
    st.week = 2;
    st.gold = 100000;
    st.auction = {
      containerName: '裂隙漂流物 #999', tier: tier,
      clues: [{id:'c0', label:'拆过封条的无票据', categories:['illegal'], revealed:true}],
      crate: crate,
      basePrice: base, currentBid: base, currentLeader: null,
      minIncrement: tier === 'low' ? 10 : 25,
      competitors: competitors, round: 0, maxRounds: 8, done: false, playerWon: false
    };
  });
}
function bidder(name, tags) {
  return {name:name, tags:tags, funds:100000,
    worldId:'w', worldName:'废土', worldMark:'◈', worldColor:'#fff'};
}

/* ══════════════════════════════════════════════════════════
 * 一、拍卖状态里必须有 crate
 * ══════════════════════════════════════════════════════════*/
test('D65 拍卖状态里有 crate（箱子内容描述）', function () {
  assert.ok(/_auctionCrate\s*\(/.test(shopSrc), 'shop.js must build the crate via _auctionCrate()');
  assert.ok(/crate\s*:\s*_auctionCrate\s*\(\s*tier\s*\)/.test(shopSrc),
    'the auction state must carry crate: _auctionCrate(tier)');
  /* 旧存档也要补：迁移里得给存量拍卖局补上 crate。
   *
   * 缺陷 D67：这里原来要求的是「if (!auc.crate) 才补」——
   * 而那正是 D67 的根因：老判据算出来的 crate 会被原样留下，
   * 于是判据改过（D66）之后存量档不会跟着改。
   * 现在迁移**无条件重建** crate（它是 tier 的纯函数，重建零代价）。 */
  assert.ok(/auc\.crate\s*=\s*_auctionCrate\s*\(\s*auc\.tier\s*\)/.test(shopSrc),
    'the save migration must rebuild the crate for existing auctions');
  assert.ok(!/if\s*\(\s*!\s*auc\.crate\s*\)\s*auc\.crate\s*=/.test(shopSrc),
    '「没有才补」= D67 复发：老判据的 crate 会被一直留着');
});

/* ══════════════════════════════════════════════════════════
 * 二、crate 的品类必须与线索分组的品类完全一致
 * ══════════════════════════════════════════════════════════*/
test('D65 crate 的品类与奖池品类完全一致（玩家看到的 = NPC 知道的）', function () {
  const core = createSession().core();
  /* crate 的品类必须直接取自 _auctionTierCategories —— 那是线索分组的输入。
   * 如果它另起炉灶自己算一份，NPC 和玩家就会各说各话。 */
  const crateFn = /function _auctionCrate[\s\S]*?\n  \}/.exec(shopSrc);
  assert.ok(crateFn, '_auctionCrate must exist');
  assert.ok(/_auctionTierCategories\s*\(\s*tier\s*\)/.test(crateFn[0]),
    '_auctionCrate must derive its categories from _auctionTierCategories()');
  for (const tier of ['low','mid','high']) {
    const expected = tierCategories(core, tier).slice().sort();
    const crate = realCrate(tier);
    assert.deepEqual(crate.categories.slice().sort(), expected,
      tier + ' tier: crate categories must match the pool categories');
  }
});

/* ══════════════════════════════════════════════════════════
 * 三、crate.contraband 必须与游戏自己的违禁判据一致（缺陷 D66 修订）
 * ══════════════════════════════════════════════════════════*/
test('D65/D66 crate.contraband 与游戏自己的违禁判据完全一致', function () {
  const core = createSession().core();
  for (const tier of ['low','mid','high']) {
    const crate = realCrate(tier);
    /* 独立实现一遍「这一档里有没有违禁品」—— 不能复用被测代码，
     * 否则测的是测试自己的算式。判据取游戏的**唯一**那套：Core.isContraband。 */
    const expected = POOL[tier].some(function (skuId) {
      const def = core.ITEM_CATALOG[skuId];
      return !!(def && core.isContraband(def));
    });
    assert.equal(crate.contraband, expected,
      tier + ' tier: the crate must agree with the game-wide contraband rule');
  }
  /* 缺陷 D66 的核心：low 档奖池里有**标签违禁**的货（开锁工具套装），
   * 它的品类不是 illegal —— 所以只看 categories 会整档漏掉。
   *
   * 这一条守的是「箱子不许比游戏自己更宽松」：
   * 以前 low 档箱子说「干净」，而游戏认开锁工具套装是违禁品，
   * 于是玩家付了钱才发现拿回一件 ⚡，而柜台侧执法人员是拒收它的。 */
  let sawTagOnly = false;
  for (const tier of ['low','mid','high']) {
    for (const skuId of POOL[tier]) {
      const def = core.ITEM_CATALOG[skuId];
      if (!def || def.category === 'illegal') continue;
      if (Array.isArray(def.tags) && def.tags.indexOf('illegal') !== -1) {
        sawTagOnly = true;
        assert.notEqual(def.category, 'illegal',
          skuId + ' must be a tag-only illegal item for this rule to apply');
      }
    }
  }
  assert.ok(sawTagOnly,
    'the pool should contain at least one tag-only illegal item — ' +
    'otherwise this rule is never exercised');
  /* 而 low 档确实含标签违禁品 —— 所以它**必须**被算成违禁箱。 */
  const low = realCrate('low');
  assert.equal(low.contraband, true,
    'the low tier carries a tag-only illegal item (lockpick_set) and must be flagged');
  /* 箱子里要点名是哪几件 —— 知识契约的对称面。 */
  assert.ok(Array.isArray(low.contrabandSkus) && low.contrabandSkus.length > 0,
    'the crate must name the contraband items it carries');
  assert.ok(low.contrabandSkus.indexOf('lockpick_set') !== -1,
    'the low tier crate must name lockpick_set as contraband');
});

/* ══════════════════════════════════════════════════════════
 * 四、执法人员对含违禁品的箱子必须拒拍
 * ══════════════════════════════════════════════════════════*/
test('D65 执法人员对含违禁品的箱子拒拍（出价 0）', function () {
  const s = createSession();
  const npc = s.npc();
  const high = realCrate('high');
  assert.equal(high.contraband, true, 'the high tier must contain the illegal category');
  const price = npc.negotiatePrice(
    {tags:['执法人员'], funds:100000},
    {basePrice:500, auctionBid:true, crate: high}, 500);
  assert.equal(price, 0,
    'the law-enforcement bidder must refuse a crate containing contraband (got ' + price + ')');
});

/* ══════════════════════════════════════════════════════════
 * 五、执法人员对不含违禁品的箱子必须照拍
 * ══════════════════════════════════════════════════════════*/
test('D65 执法人员对不含违禁品的箱子照拍', function () {
  const s = createSession();
  const npc = s.npc();
  /* 缺陷 D66：mid 档是唯一真正「干净」的一档 ——
   * low 档含开锁工具套装（标签违禁），以前被判成干净，
   * 现在必须算违禁箱（见第三条）。 */
  const crate = realCrate('mid');
  assert.equal(crate.contraband, false, 'the mid tier must be a clean crate');
  const price = npc.negotiatePrice(
    {tags:['执法人员'], funds:100000},
    {basePrice:500, auctionBid:true, crate}, 500);
  assert.ok(price > 0,
    'the law-enforcement bidder must still bid on a clean crate (got ' + price + ')');
});

/* ══════════════════════════════════════════════════════════
 * 六、黑市商人对含违禁品的箱子必须抬价
 * ══════════════════════════════════════════════════════════*/
test('D65 黑市商人对含违禁品的箱子抬价', function () {
  const s = fixedSession(0.5);
  const npc = s.npc();
  const high = realCrate('high');
  /* 缺陷 D66：对照的「干净箱」必须用 **mid** 档 ——
   * low 档含开锁工具套装，现在也算违禁箱了，拿它当对照会两边都抬价。 */
  const mid = realCrate('mid');
  assert.equal(mid.contraband, false, 'the mid tier must be a clean crate');
  /* 同一个黑市商人，对违禁箱出价必须高于对普通箱的出价。
   * 用同一个基准价，排除起拍价的干扰；
   * 用固定随机源，两条路落在互不相交的区间上，断言才是硬的。 */
  const onContraband = npc.negotiatePrice(
    {tags:['黑市商人'], funds:100000},
    {basePrice:500, auctionBid:true, crate: high}, 500);
  const onClean = npc.negotiatePrice(
    {tags:['黑市商人'], funds:100000},
    {basePrice:500, auctionBid:true, crate: mid}, 500);
  assert.ok(onContraband > 0, 'the black-market dealer must bid on a contraband crate');
  assert.ok(onContraband > onClean,
    'the black-market dealer must pay more for contraband (' + onContraband + ' vs ' + onClean + ')');
});

/* ══════════════════════════════════════════════════════════
 * 七、清醒主义者对含酒的箱子必须拒拍（同一类死分支）
 * ══════════════════════════════════════════════════════════*/
test('D65 清醒主义者对含酒的箱子拒拍（嗜酒/清醒主义者也不再是死分支）', function () {
  const s = createSession();
  const npc = s.npc();
  const mid = realCrate('mid');
  assert.ok(mid.categories.indexOf('alcohol') !== -1, 'the mid tier must contain alcohol');
  const price = npc.negotiatePrice(
    {tags:['清醒主义者'], funds:100000},
    {basePrice:500, auctionBid:true, crate: mid}, 500);
  assert.equal(price, 0,
    'the teetotalist must refuse a crate containing alcohol (got ' + price + ')');
});

/* ══════════════════════════════════════════════════════════
 * 八、界面必须写明「箱里有违禁品」
 * ══════════════════════════════════════════════════════════*/
test('D65 拍卖界面写明「箱里有违禁品」', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: '裂隙漂流物 #321', tier: 'high',
    clues: [{id:'c0', label:'拆过封条的无票据', categories:['illegal'], revealed:true}],
    crate: {tier:'high', categories:['medicine','tobacco','illegal'], contraband:true},
    currentBid: 500, currentBidder: '—', minIncrement: 25, round: 1, maxRound: 6,
    ended: false, escrow: 0, bidCap: 1600
  }, {onBid(){}});
  const text = panel.textContent;
  assert.ok(/违禁品/.test(text), 'the panel must say the crate carries contraband: ' + text);
  assert.ok(/执法人员/.test(text) && /黑市/.test(text),
    'the panel must explain who will not bid and who will pay more: ' + text);
});

test('D65 干净的箱子不写违禁警告', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: '裂隙漂流物 #111', tier: 'low',
    clues: [{id:'c0', label:'打包的零件料', categories:['equipment'], revealed:true}],
    crate: {tier:'low', categories:['misc','equipment'], contraband:false},
    currentBid: 80, currentBidder: '—', minIncrement: 10, round: 1, maxRound: 5,
    ended: false, escrow: 0, bidCap: 180
  }, {onBid(){}});
  assert.ok(!/违禁品/.test(panel.textContent),
    'a clean crate must not carry the contraband warning: ' + panel.textContent);
});

/* ══════════════════════════════════════════════════════════
 * 九、真实链路：竞拍者真的拿到 crate
 * ══════════════════════════════════════════════════════════*/
test('D65 商店把 crate 交给竞拍者（不再是空壳 item）', function () {
  assert.ok(/crate\s*:\s*auc\.crate\s*\|\|\s*null/.test(shopSrc),
    'the shop must hand the crate to the bidders');
  /* 旧写法：只传 { basePrice, auctionBid: true } 的空壳。 */
  const shellCall = /NPC\.negotiatePrice\s*\(\s*npc\s*,\s*\{\s*basePrice\s*:\s*auc\.basePrice\s*,\s*auctionBid\s*:\s*true\s*\}/.exec(shopSrc);
  assert.equal(shellCall, null,
    'the empty-shell negotiatePrice call must be gone — it is the root of D65');
});

test('D65 真实拍卖局里执法人员不举牌（空壳 item 就抓不住这条）', function () {
  /* 这一条走**整条真实链路**：
   *   存档 → mount → endDay → _advanceAuctionDaily → _npcAuctionBid
   *           → NPC.negotiatePrice
   *
   * 只有走完这条路，商店那一层「有没有把 crate 传下去」才被覆盖。
   * 直接调 negotiatePrice 的测试根本碰不到商店那层。 */
  const crate = realCrate('high');
  assert.equal(crate.contraband, true, 'the high tier crate must be contraband');
  const s = liveAuction([bidder('铁面', ['执法人员'])], crate);
  s.endDay();
  const auc = s.state().auction;
  assert.equal(auc.currentLeader, null,
    'the law-enforcement bidder must not take the lead on a contraband crate');
  assert.equal(auc.currentBid, 500,
    'the law-enforcement bidder must not raise the price on a contraband crate');
});

test('D65 真实拍卖局里黑市商人举牌并抬价（空壳 item 就抓不住这条）', function () {
  const crate = realCrate('high');
  const s = liveAuction([bidder('灰爷', ['黑市商人'])], crate);
  s.endDay();
  const auc = s.state().auction;
  assert.equal(auc.currentLeader, '灰爷',
    'the black-market dealer must take the lead on a contraband crate');
  assert.ok(auc.currentBid > 500,
    'the black-market dealer must raise the price on a contraband crate (got ' + auc.currentBid + ')');
});

test('D65 真实拍卖局里执法人员对干净的箱子照样举牌', function () {
  /* 缺陷 D66：干净的对照箱改用 **mid** 档 ——
   * low 档含开锁工具套装，现在也算违禁箱了。 */
  const crate = realCrate('mid');
  assert.equal(crate.contraband, false, 'the mid tier crate must be clean');
  const s = liveAuction([bidder('铁面', ['执法人员'])], crate);
  s.endDay();
  const auc = s.state().auction;
  assert.equal(auc.currentLeader, '铁面',
    'the law-enforcement bidder must still bid on a clean crate');
});

test('D66 真实拍卖局里执法人员不拍 low 档（标签违禁的箱子也拒拍）', function () {
  /* 这一条是 D66 的**端到端**验证：
   * low 档箱里装着开锁工具套装（category=equipment、tags 含 illegal），
   * 以前箱子说「干净」→ 执法人员照拍 → 玩家拍回一件 ⚡ 违禁品。
   *
   * 走的是整条真实链路：
   *   存档 → mount → endDay → _advanceAuctionDaily → _npcAuctionBid
   *        → NPC.negotiatePrice
   */
  const crate = realCrate('low');
  assert.equal(crate.contraband, true,
    'the low tier crate carries lockpick_set and must be flagged as contraband');
  const s = liveAuction([bidder('铁面', ['执法人员'])], crate);
  s.endDay();
  const auc = s.state().auction;
  assert.equal(auc.currentLeader, null,
    'the law-enforcement bidder must not take the lead on the low tier crate');
  /* low 档起拍价是 ¤80（不是 high 的 ¤500）——
   * 缺陷 D67 之前这里写死了 500，测试自己跟档位对不上，
   * 却因为「执法人员不举牌」而照样绿。 */
  assert.equal(auc.currentBid, 80,
    'the law-enforcement bidder must not raise the price on the low tier crate (got ' + auc.currentBid + ')');
});

test('D65 crate 判据退化时执法人员仍会拒拍（只看 categories 也算知情）', function () {
  /* 【NPC 不能比玩家多知道】的另一半：
   * 箱子的违禁信息**由 categories 推导**，
   * 所以即便 contraband 标志丢了，categories 里还有 illegal 时
   * 执法人员依然该拒拍 —— 那正是玩家从清单上看得到的信息。
   *
   * 这条守的是「判据不许只看一个标志」：
   * 只认 contraband 标志的话，标志一丢就又开始乱拍。 */
  const s = fixedSession(0.5);
  const npc = s.npc();
  const crate = {tier:'high', categories:['medicine','tobacco','illegal']};
  const price = npc.negotiatePrice(
    {tags:['执法人员'], funds:100000},
    {basePrice:500, auctionBid:true, crate}, 500);
  assert.equal(price, 0,
    'the categories alone must be enough to refuse (got ' + price + ')');
});

test('D65 旧存档没有 crate 时行为不变（不凭空多知道）', function () {
  /* 迁移会给存量拍卖局补上 crate，但 negotiatePrice 本身
   * 在拿不到 crate 时必须退回旧判据 ——
   * 不能因为「箱里可能有违禁品」就凭空拒拍。 */
  const s = fixedSession(0.5);
  const npc = s.npc();
  const price = npc.negotiatePrice(
    {tags:['执法人员'], funds:100000},
    {basePrice:500, auctionBid:true}, 500);
  assert.ok(price > 0,
    'without a crate the bidder must behave exactly as before (got ' + price + ')');
});

/* ══════════════════════════════════════════════════════════
 * 收尾
 * ══════════════════════════════════════════════════════════*/
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
