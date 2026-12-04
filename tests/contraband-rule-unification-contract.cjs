require('./lib/test-read-gate.cjs');
/* 违禁品判据统一契约回归（缺陷 D66）
 *
 * ── D66：同一个「违禁品」在游戏里有五套判据 ──────────────────────
 *
 * 违禁品是这游戏里最要紧的一个属性：
 *   · 界面上它闪红边挂 ⚡（玩家看得见）
 *   · 柜台侧执法人员**拒收**它
 *   · 黑市商人给它**抬价**
 *   · 拍卖竞拍者会据此**拒拍 / 加价**
 *
 * 所以判据必须**只有一套**。
 *
 * 修复前，这个判据被抄成了五份：
 *   core.createItem        （三判据）
 *   shop._isContrabandItem （三判据）
 *   npc._isContraband      （三判据）
 *   shop 报价单             （三判据）
 *   D65 的 crate.contraband （**只认 illegal 品类** ← 最窄的一份）
 *
 * 判据本体（三选一，任何一条命中即算违禁）：
 *   1. 目录里标了 contraband:true
 *   2. 标签里含 'illegal'      ← 管制药品、开锁工具走这条
 *   3. 品类是 'illegal'
 *
 * ── 缺口长在哪 ────────────────────────────────────────────────
 *
 * 第 2 条被漏掉了。low 档奖池：
 *   map_fragment / filter_cartridge / multitool / **lockpick_set**
 *
 * lockpick_set（开锁工具套装）：
 *   category = equipment   ← 不是 illegal
 *   tags     = ['tool','lockpick','illegal']   ← 违禁写在这里
 *
 * 于是：
 *   游戏自己认它是违禁品（仓库里闪 ⚡，柜台执法人员拒收）
 *   D65 的箱子说「这箱里没有违禁品」（categories 里没有 illegal 品类）
 *
 * 后果（实测 400 局 low 档拍卖）：
 *   · 界面**不写**违禁警告
 *   · 执法人员**照拍**（他「看见」的箱子是干净的）
 *   · 玩家付了 ¤80~180 拍回来，才发现是一件 ⚡ 违禁品
 *   · 而这件货在**柜台**侧执法人员是拒收的 ——
 *     同一件货，拍卖能买到、柜台卖不掉
 *
 * D63 立下的规矩是「违禁品是货本身的属性，玩家在按下『收下』之前就该知道」。
 * 柜台那条路做到了（D63 给报价单加了违禁标记），拍卖这条路没做到。
 *
 * ── 修法：判据统一 + 知识契约对称 ──────────────────────────────
 *
 * 1. Core.isContraband —— 违禁品的**唯一**判据。
 *    core / shop / npc / ui 全部来问它，不许自己抄。
 *
 * 2. crate.contraband 改用 Core.isContraband 推导。
 *    low 档因此变成「有违禁品」的一档。
 *
 * 3. 【知识契约的对称面】
 *    NPC 知道的必须是玩家看得见的。
 *    现在 NPC 知道 low 档箱里有违禁品 —— 玩家也必须能从箱底清单上
 *    看到同一件事，否则玩家会撞上「对面没人跟价，但我看不出为什么」。
 *
 *    所以线索里多一条专门写违禁品的：
 *      「箱底夹层：开锁工具套装（无票据）」
 *    界面上的警告也点名是哪几件。
 *
 * 这个套件守十件事：
 *   一、Core 必须导出唯一的违禁判据
 *   二、core / shop / npc / ui 都不许自己抄判据
 *   三、箱子的违禁判据必须与游戏自己的完全一致
 *   四、low 档必须被算成违禁箱（标签违禁的漏网之鱼）
 *   五、箱子里必须点名哪几件是违禁品
 *   六、箱底清单必须有一条线索点名那些违禁品（知识契约）
 *   七、线索点名的必须与箱子点名的完全一致
 *   八、界面必须写明是哪几件违禁品
 *   九、执法人员对 low 档必须拒拍（真实链路）
 *   十、柜台侧与拍卖侧的判据必须一致（同一件货不会「拍卖能买柜台不能卖」）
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

/* ══════════════════════════════════════════════════════════
 * 奖池
 * ══════════════════════════════════════════════════════════*/
const shopSrc = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
const coreSrc = fs.readFileSync(path.join(root,'src','wasteland-core.js'),'utf8');
const npcSrc  = fs.readFileSync(path.join(root,'src','wasteland-npc.js'),'utf8');
const uiSrc   = fs.readFileSync(path.join(root,'src','wasteland-ui.js'),'utf8');

/* 去掉注释 —— 「判据不许被抄成多份」这条必须看**代码**。
 *
 * 注释里写着「Core.isContraband」并不能说明代码真的调了它；
 * 反过来，把注释删了也不能说明代码没在抄判据。
 * 所以这条断言必须在去掉注释的源码上做。
 *
 * （这正是变异 M9/M10/M11 溜过去的原因：正则匹到了注释。）
 *
 * 剥法用 tools/audit/strip-comments.cjs —— 它还认得**正则字面量**。
 * src/wasteland-ui.js 第 74 行有 `.replace(/"/g, '&quot;')`，
 * 只认引号的扫描器会从那儿起一直以为自己在字符串里，
 * 后面的真注释一个都剥不掉 —— 于是「ui 不许自己抄判据」这条
 * 会被注释里的字面量喂饱，测的其实是注释不是代码。
 */
const stripComments = require(path.join(root, 'tools', 'audit', 'strip-comments.cjs')).stripComments;
const shopCode = stripComments(shopSrc);
const coreCode = stripComments(coreSrc);
const npcCode  = stripComments(npcSrc);
const uiCode   = stripComments(uiSrc);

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

/* 独立实现一遍游戏的违禁判据 —— 不能复用被测代码，
 * 否则测的是测试自己的算式（这在 D65 的 M8/M10 上栽过一次）。 */
function gameSaysContraband(core, def) {
  if (!def) return false;
  if (def.contraband === true) return true;
  if (def.category === 'illegal') return true;
  return Array.isArray(def.tags) && def.tags.indexOf('illegal') !== -1;
}

/* 真代码算出来的 crate：从真实拍卖状态里取。 */
function realCrate(tier) {
  for (let guard = 0; guard < 300; guard++) {
    const seed = 0xC7A7E + guard * 7919 + tier.length;
    const s = createSession(undefined, makeRnd(seed));
    const opened = rewrite(s, function (st) { st.week = 2; delete st.auction; });
    const auc = opened.state().auction;
    if (auc && auc.tier === tier && auc.crate) return auc.crate;
  }
  throw new Error('could not open a ' + tier + ' tier auction');
}

/* 真实拍卖局（走 _npcAuctionBid 真链路） */
function liveAuction(competitors, crate) {
  const s = createSession(undefined, function () { return 0.5; });
  return rewrite(s, function (st) {
    st.week = 2;
    st.gold = 100000;
    st.auction = {
      containerName: '裂隙漂流物 #999', tier: 'high',
      clues: [{id:'c0', label:'拆过封条的无票据', categories:['illegal'], revealed:true}],
      crate: crate,
      basePrice: 500, currentBid: 500, currentLeader: null, minIncrement: 25,
      competitors: competitors, round: 0, maxRounds: 8, done: false, playerWon: false
    };
  });
}
function bidder(name, tags) {
  return {name:name, tags:tags, funds:100000,
    worldId:'w', worldName:'废土', worldMark:'☢', worldColor:'#fff'};
}

/* ══════════════════════════════════════════════════════════
 * 一、Core 必须导出唯一的违禁判据
 * ══════════════════════════════════════════════════════════*/
test('D66 Core 必须导出 isContraband（违禁品的唯一判据）', function () {
  const core = createSession().core();
  assert.equal(typeof core.isContraband, 'function',
    'Core must export isContraband — the single source of truth');
  /* 三条判据都要真的生效 */
  assert.equal(core.isContraband({category:'illegal', tags:[]}), true,
    'the illegal category must count');
  assert.equal(core.isContraband({category:'equipment', tags:['tool','illegal']}), true,
    'an illegal tag must count');
  assert.equal(core.isContraband({contraband:true, category:'equipment', tags:[]}), true,
    'the catalog flag must count');
  assert.equal(core.isContraband({category:'equipment', tags:['tool']}), false,
    'ordinary goods must not count');
  assert.equal(core.isContraband(null), false, 'null must not count');
  /* 字符串 = skuId */
  assert.equal(core.isContraband('lockpick_set'), true,
    'lockpick_set is contraband and must be reachable by skuId');
  assert.equal(core.isContraband('multitool'), false,
    'multitool is not contraband');
});

/* ══════════════════════════════════════════════════════════
 * 二、core / shop / npc / ui 都不许自己抄判据
 * ══════════════════════════════════════════════════════════*/
test('D66 判据不许被抄成多份', function () {
  /* 这一条必须在**去掉注释**的源码上做 ——
   * 注释里写着「Core.isContraband」并不说明代码真的调了它。
   * （变异 M9/M10/M11 就是匹到注释溜过去的。） */
  /* shop：_isContrabandItem 必须转交给 Core.isContraband */
  assert.ok(/function _isContrabandItem[\s\S]{0,400}?Core\.isContraband/.test(shopCode),
    'shop._isContrabandItem must delegate to Core.isContraband');
  /* npc：_isContraband 必须转交。
   *
   * 这里要求的是**守卫**（typeof Core.isContraband === 'function'），
   * 不仅仅是「出现过 Core.isContraband」——
   * 因为 npc/ui 保留了一份本地兜底（这两个模块可能被单独加载），
   * 而「`if (false) { Core.isContraband(item) }`」里也出现过这个名字，
   * 却是一条死路。守卫才是「真的在走共享判据」的证据。 */
  assert.ok(/function _isContraband[\s\S]{0,700}?typeof\s+Core\.isContraband/.test(npcCode),
    'npc._isContraband must delegate to Core.isContraband behind a live guard');
  /* ui：isContraband 必须转交（同样要求守卫）。
   *
   * 这里用的是小写的 `core`（= window.WastelandCore）——
   * 审计有一条「界面里不许出现裸 Core 标识符」，
   * 而 ui.js 里没有模块级的 Core，局部变量也叫 Core 会被那条打红。 */
  assert.ok(/function isContraband\s*\(\s*item\s*\)[\s\S]{0,700}?typeof\s+core\.isContraband/.test(uiCode),
    'ui.isContraband must delegate to WastelandCore.isContraband behind a live guard');
  /* core：createItem 必须用同一套 */
  assert.ok(/item\.contraband\s*=\s*isContraband\s*\(\s*item\s*\)/.test(coreCode),
    'core.createItem must use the shared predicate');
  /* 报价单里的那两处内联判据必须消失 */
  assert.ok(!/sku\.contraband\s*===\s*true\s*\|\|\s*sku\.category\s*===\s*'illegal'/.test(shopCode),
    'the inline catalog rule in the visitor offer must be gone');
  /* npc / ui 的本地兜底必须是**有条件的** ——
   * 只有 Core 不在时才用（这两个模块可能被单独加载）。
   * 无条件抄一份 = 判据又变成多份。 */
  [['npc', npcCode], ['ui', uiCode]].forEach(function (pair) {
    const name = pair[0], body = pair[1];
    const hasLocalRule =
      /category\s*===?\s*'illegal'/.test(body) &&
      /tags\.indexOf\('illegal'\)/.test(body);
    if (!hasLocalRule) return;
    assert.ok(/typeof\s+(Core|core)\.isContraband/.test(body),
      name + ' carries a local copy of the rule but never asks Core for it');
  });
});

/* ══════════════════════════════════════════════════════════
 * 三、箱子的违禁判据必须与游戏自己的完全一致
 * ══════════════════════════════════════════════════════════*/
test('D66 crate.contraband 必须与游戏自己的违禁判据完全一致', function () {
  const core = createSession().core();
  for (const tier of ['low','mid','high']) {
    const expected = POOL[tier].some(function (skuId) {
      return gameSaysContraband(core, core.ITEM_CATALOG[skuId]);
    });
    const crate = realCrate(tier);
    assert.equal(crate.contraband, expected,
      tier + ' tier: the crate must agree with the game-wide contraband rule');
  }
});

/* ══════════════════════════════════════════════════════════
 * 四、low 档必须被算成违禁箱（标签违禁的漏网之鱼）
 * ══════════════════════════════════════════════════════════*/
test('D66 low 档含标签违禁品，必须被算成违禁箱', function () {
  const core = createSession().core();
  /* 先确认奖池里确实有一件「只有标签违禁」的货 ——
   * 否则这条断言永远成立，等于没守。 */
  const def = core.ITEM_CATALOG['lockpick_set'];
  assert.ok(def, 'lockpick_set must exist in the catalog');
  assert.notEqual(def.category, 'illegal',
    'lockpick_set must not be an illegal-category item — it is the tag-only case');
  assert.ok(Array.isArray(def.tags) && def.tags.indexOf('illegal') !== -1,
    'lockpick_set must carry the illegal tag');
  assert.ok(POOL.low.indexOf('lockpick_set') !== -1,
    'lockpick_set must be in the low tier pool');
  /* 而 low 档的箱子里**没有** illegal 品类 ——
   * 这正是 D65 漏掉它的地方（只看 categories）。 */
  const crate = realCrate('low');
  assert.equal(crate.categories.indexOf('illegal'), -1,
    'the low tier must not have the illegal category — that is exactly the gap');
  /* 但它必须仍然被算成违禁箱。 */
  assert.equal(crate.contraband, true,
    'the low tier crate carries lockpick_set and must be flagged as contraband');
});

/* ══════════════════════════════════════════════════════════
 * 五、箱子里必须点名哪几件是违禁品
 * ══════════════════════════════════════════════════════════*/
test('D66 箱子必须点名哪几件是违禁品', function () {
  const core = createSession().core();
  for (const tier of ['low','mid','high']) {
    const crate = realCrate(tier);
    const expected = POOL[tier].filter(function (skuId) {
      return gameSaysContraband(core, core.ITEM_CATALOG[skuId]);
    });
    assert.ok(Array.isArray(crate.contrabandSkus),
      tier + ' tier: the crate must carry contrabandSkus');
    assert.deepEqual(crate.contrabandSkus.slice().sort(), expected.slice().sort(),
      tier + ' tier: the crate must name exactly the contraband items');
    /* 显示名也要给（清单上写的是名字，不是 skuId） */
    assert.ok(Array.isArray(crate.contrabandNames), tier + ' tier: contrabandNames must exist');
    assert.equal(crate.contrabandNames.length, crate.contrabandSkus.length,
      tier + ' tier: every contraband sku must have a display name');
  }
  const low = realCrate('low');
  assert.ok(low.contrabandNames.indexOf('开锁工具套装') !== -1 ||
    low.contrabandSkus.indexOf('lockpick_set') !== -1,
    'the low tier crate must name lockpick_set');
});

/* ══════════════════════════════════════════════════════════
 * 六、箱底清单必须有一条线索点名那些违禁品（知识契约）
 * ══════════════════════════════════════════════════════════*/
test('D66 箱底清单必须点名违禁品（NPC 知道的玩家也得知道）', function () {
  for (const tier of ['low','mid','high']) {
    let found = null, guard = 0;
    while (!found && guard++ < 80) {
      const s = createSession(undefined, makeRnd(0xD66D + guard * 7919 + tier.length));
      for (let d = 0; d < 14 && !found; d++) {
        s.endDay();
        const st = s.state();
        if (st.auction && st.auction.tier === tier) found = st.auction;
      }
    }
    assert.ok(found, 'the sample must contain a ' + tier + '-tier auction');
    const crate = found.crate;
    const contraClues = found.clues.filter(function (c) {
      return Array.isArray(c.contrabandSkus);
    });
    if (!crate.contraband) {
      assert.equal(contraClues.length, 0,
        tier + ' tier is clean and must carry no contraband clue');
      continue;
    }
    assert.equal(contraClues.length, 1,
      tier + ' tier must carry exactly one contraband clue');
    const clue = contraClues[0];
    assert.ok(clue.label && clue.label.length,
      'the contraband clue must have readable text');
    /* 点名的必须跟箱子点名的完全一致 */
    assert.deepEqual(clue.contrabandSkus.slice().sort(), crate.contrabandSkus.slice().sort(),
      tier + ' tier: the clue must name exactly what the crate names');
    /* 名字必须写在文案里 —— 玩家要能对得上号 */
    for (const name of crate.contrabandNames) {
      assert.ok(clue.label.indexOf(name) !== -1,
        'the clue must spell out "' + name + '": ' + clue.label);
    }
  }
});

/* ══════════════════════════════════════════════════════════
 * 七、线索的品类并集仍然精确等于奖池品类（D45 的契约不受影响）
 * ══════════════════════════════════════════════════════════*/
test('D66 违禁品线索不许混进品类线索', function () {
  const core = createSession().core();
  for (const tier of ['low','mid','high']) {
    let found = null, guard = 0;
    while (!found && guard++ < 80) {
      const s = createSession(undefined, makeRnd(0xE66E + guard * 7919 + tier.length));
      for (let d = 0; d < 14 && !found; d++) {
        s.endDay();
        const st = s.state();
        if (st.auction && st.auction.tier === tier) found = st.auction;
      }
    }
    assert.ok(found, 'the sample must contain a ' + tier + '-tier auction');
    const expected = [];
    for (const skuId of POOL[tier]) {
      const c = core.ITEM_CATALOG[skuId].category;
      if (expected.indexOf(c) === -1) expected.push(c);
    }
    const covered = [];
    for (const clue of found.clues) {
      if (Array.isArray(clue.contrabandSkus)) {
        assert.ok(!clue.categories || clue.categories.length === 0,
          'a contraband clue must not carry categories: ' + JSON.stringify(clue));
        continue;
      }
      for (const c of clue.categories || []) {
        if (covered.indexOf(c) === -1) covered.push(c);
      }
    }
    assert.deepEqual(covered.slice().sort(), expected.slice().sort(),
      tier + ' tier: the category clues must still cover exactly the pool categories');
  }
});

/* ══════════════════════════════════════════════════════════
 * 八、界面必须写明是哪几件违禁品
 * ══════════════════════════════════════════════════════════*/
test('D66 拍卖界面必须写明是哪几件违禁品', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: '裂隙漂流物 #321', tier: 'low',
    /* 注意：线索里**故意不写**违禁品名字 ——
     * 否则这条断言会被线索卡片代劳，
     * 界面的警告行挂了就挂不出来了（变异 M8 就是这么溜过去的）。
     * 这一条只测警告行本身。 */
    clues: [{id:'c0', label:'打包的零件料', categories:['equipment'], revealed:true}],
    crate: {tier:'low', categories:['misc','equipment'], contraband:true,
      contrabandSkus:['lockpick_set'], contrabandNames:['开锁工具套装']},
    currentBid: 80, currentBidder: '—', minIncrement: 10, round: 1, maxRound: 5,
    ended: false, escrow: 0, bidCap: 180
  }, {onBid(){}});
  const text = panel.textContent;
  assert.ok(/违禁/.test(text), 'the panel must warn about contraband: ' + text);
  assert.ok(/开锁工具套装/.test(text),
    'the warning line must name the contraband items: ' + text);
  assert.ok(/执法人员/.test(text) && /黑市/.test(text),
    'the panel must explain who will not bid and who will pay more: ' + text);
});

test('D66 干净的箱子不写违禁警告', function () {
  const s = createSession();
  const ui = s.ui();
  const panel = makeNode('div');
  ui.renderAuction(panel, {
    containerName: '裂隙漂流物 #111', tier: 'mid',
    clues: [{id:'c0', label:'打包的零件料', categories:['equipment'], revealed:true}],
    crate: {tier:'mid', categories:['equipment','alcohol','medicine','tobacco'], contraband:false,
      contrabandSkus:[], contrabandNames:[]},
    currentBid: 200, currentBidder: '—', minIncrement: 10, round: 1, maxRound: 5,
    ended: false, escrow: 0, bidCap: 560
  }, {onBid(){}});
  assert.ok(!/违禁/.test(panel.textContent),
    'a clean crate must not carry the contraband warning: ' + panel.textContent);
});

/* ══════════════════════════════════════════════════════════
 * 九、执法人员对 low 档必须拒拍（真实链路）
 * ══════════════════════════════════════════════════════════*/
test('D66 真实拍卖局里执法人员不拍 low 档', function () {
  const crate = realCrate('low');
  assert.equal(crate.contraband, true, 'the low tier crate must be contraband');
  const s = liveAuction([bidder('铁面', ['执法人员'])], crate);
  s.endDay();
  const auc = s.state().auction;
  assert.equal(auc.currentLeader, null,
    'the law-enforcement bidder must not take the lead on the low tier crate');
  assert.equal(auc.currentBid, 500,
    'the law-enforcement bidder must not raise the price on the low tier crate');
});

test('D66 真实拍卖局里黑市商人对 low 档抬价', function () {
  const crate = realCrate('low');
  const s = liveAuction([bidder('灰爷', ['黑市商人'])], crate);
  s.endDay();
  const auc = s.state().auction;
  assert.equal(auc.currentLeader, '灰爷',
    'the black-market dealer must take the lead on the low tier crate');
  assert.ok(auc.currentBid > 500,
    'the black-market dealer must raise the price (got ' + auc.currentBid + ')');
});

/* ══════════════════════════════════════════════════════════
 * 十、柜台侧与拍卖侧的判据必须一致
 * ══════════════════════════════════════════════════════════*/
test('D66 同一件货，柜台与拍卖必须判得一样', function () {
  const core = createSession().core();
  const npc = createSession().npc();
  const law = {tags:['执法人员'], funds:100000};
  for (const skuId of POOL.low.concat(POOL.high)) {
    const def = core.ITEM_CATALOG[skuId];
    if (!def) continue;
    const isContra = gameSaysContraband(core, def);
    const item = core.createItem(skuId, {quality:3, genuine:true, origin:'trade'});
    /* 柜台侧 */
    const counter = npc.negotiatePrice(law, item, 100);
    const counterRefuses = (counter === 0);
    /* 拍卖侧：把同一件货放进一个只含它的箱子里 */
    const crate = {tier:'low', categories:[def.category], contraband:isContra,
      contrabandSkus: isContra ? [skuId] : [], contrabandNames: isContra ? [def.name] : []};
    const auction = npc.negotiatePrice(law, {basePrice:100, auctionBid:true, crate}, 100);
    const auctionRefuses = (auction === 0);
    assert.equal(counterRefuses, auctionRefuses,
      skuId + ': the counter and the auction must judge identically ' +
      '(counter=' + counter + ', auction=' + auction + ')');
    if (isContra) {
      assert.ok(counterRefuses, skuId + ' is contraband — the counter must refuse it');
      assert.ok(auctionRefuses, skuId + ' is contraband — the auction must refuse it');
    }
  }
});

test('D66 柜台侧执法人员拒收 lockpick_set（不许被拍卖的修复带坏）', function () {
  const core = createSession().core();
  const npc = createSession().npc();
  const item = core.createItem('lockpick_set', {quality:3, genuine:true, origin:'trade'});
  const price = npc.negotiatePrice({tags:['执法人员'], funds:100000}, item, 100);
  assert.equal(price, 0,
    'the law-enforcement buyer must still refuse lockpick_set at the counter (got ' + price + ')');
});

/* ══════════════════════════════════════════════════════════
 * 收尾
 * ══════════════════════════════════════════════════════════*/
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
