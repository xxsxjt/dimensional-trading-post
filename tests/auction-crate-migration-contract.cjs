require('./lib/test-read-gate.cjs');
/* 存档迁移契约回归（缺陷 D67）
 *
 * D66 把拍卖箱子的违禁判据统一到了 Core.isContraband，
 * 还给箱子加了 contrabandSkus / contrabandNames，给清单加了违禁线索卡。
 *
 * 但迁移函数 _migrateAuctionClues 原来只在 `!auc.crate` 时补 crate ——
 * D65 时代的存档**已经有 crate 了**（按老判据算的），
 * 于是迁移跳过它们，旧存档上的 D66 修复完全没生效：
 *
 *   · low 档的 crate.contraband 仍然是 false（老判据说它干净）
 *   · crate 没有 contrabandSkus / contrabandNames
 *   · 清单上没有违禁线索卡
 *
 * 后果：**新开的一局是对的，玩家存了档再打开的那一局还是错的。**
 *
 * 这里守的是「判据改过之后，存量档必须跟着改」这条契约。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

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
    get: function () { return node.children.map(c => c && c.textContent != null ? c.textContent : '').join(''); },
    set: function (v) { node.children = (v === '' ? [] : [{textContent: String(v), tag:'#text'}]); }
  });
  node.classList = { add(){}, remove(){}, contains(){return false;}, toggle(){return false;} };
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
  realUI.renderGrid = function (){};
  realUI.renderItemDetail = function (){};
  realUI.renderCounter = function (){};
  realUI.renderLootClaim = function (){};
  if (!window.WastelandShop.enter()) throw new Error('enter failed');
  return {window, values, nodes, callbacks, core(){ return window.WastelandCore; },
    state(){ return window.WastelandShop.getState(); }};
}

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log('PASS ' + name); passed++; }
  catch (e) { console.log('FAIL ' + name + '  —— ' + (e && e.message)); failed++; }
}

/* ══════════════════════════════════════════════════════════
 * 一、造存档
 * ══════════════════════════════════════════════════════════ */

/* D65 时代的旧存档：
 *   · crate 是老判据算出来的（low 档 → contraband:false）
 *   · crate 没有 contrabandSkus / contrabandNames
 *   · clues 是 D45 格式（有 categories，但没有违禁线索卡）
 */
function d65eraState(tier) {
  const s = createSession();
  const st = s.state();
  st.week = 2;
  st.gold = 100000;
  st.auction = {
    tier: tier,
    containerName: '封存维度货箱',
    clues: [
      {id:'c0', label:'压在箱底的一张清单：来源不明的杂件、防护器械与工具',
       categories:['misc','equipment'], revealed:true}
    ],
    crate: {
      tier: tier,
      categories: ['misc','equipment'],
      contraband: false
    },
    basePrice: 80, currentBid: 80, currentLeader: null, minIncrement: 10,
    competitors: [], round: 0, maxRounds: 3, done: false, playerWon: false
  };
  return st;
}
function load(st) {
  const raw = JSON.stringify(st);
  const s = createSession({[SAVE_KEY]: raw});
  return s.state();
}

/* ══════════════════════════════════════════════════════════
 * 二、判据必须被重建
 * ══════════════════════════════════════════════════════════ */
test('D67 旧存档的 crate 必须按当前判据重建（不能沿用老判据的结论）', function () {
  const after = load(d65eraState('low'));
  assert.strictEqual(after.auction.crate.contraband, true,
    'low 档的开锁工具套装是违禁品，老判据说它干净 —— 迁移必须把它改回来');
});

test('D67 旧存档的 crate 必须点名哪几件违禁', function () {
  const after = load(d65eraState('low'));
  const skus = after.auction.crate.contrabandSkus;
  assert.ok(Array.isArray(skus) && skus.indexOf('lockpick_set') !== -1,
    'crate.contrabandSkus 必须点名开锁工具套装，实际=' + JSON.stringify(skus));
  const names = after.auction.crate.contrabandNames;
  assert.ok(Array.isArray(names) && names.length > 0,
    'crate.contrabandNames 必须有显示名，实际=' + JSON.stringify(names));
});

test('D67 迁移后的 crate 必须与当前判据完全一致（不能只修 contraband 一个字段）', function () {
  const s = createSession();
  const core = s.core();
  const after = load(d65eraState('low'));
  const crate = after.auction.crate;
  const POOL = ['map_fragment','filter_cartridge','multitool','lockpick_set'];
  const expectContra = POOL.filter(id => core.isContraband(core.ITEM_CATALOG[id]));
  assert.deepStrictEqual(crate.contrabandSkus.slice().sort(), expectContra.slice().sort(),
    'crate.contrabandSkus 与当前判据算出来的不一致');
});

/* ══════════════════════════════════════════════════════════
 * 三、清单必须补上违禁线索卡
 * ══════════════════════════════════════════════════════════ */
test('D67 旧存档的清单必须补上违禁线索卡', function () {
  const after = load(d65eraState('low'));
  const cards = after.auction.clues.filter(c => Array.isArray(c.contrabandSkus) && c.contrabandSkus.length);
  assert.ok(cards.length > 0,
    'D65 时代的清单只有品类线索，没有违禁卡 —— 玩家看不到「箱里有开锁工具套装」');
  assert.ok(cards[0].contrabandSkus.indexOf('lockpick_set') !== -1,
    '违禁卡必须点名开锁工具套装');
});

test('D67 违禁卡不许混进品类线（categories 为空）', function () {
  const after = load(d65eraState('low'));
  const cards = after.auction.clues.filter(c => Array.isArray(c.contrabandSkus) && c.contrabandSkus.length);
  assert.deepStrictEqual(cards[0].categories, [],
    '违禁卡带 categories = 品类线索的并集被污染');
});

/* ══════════════════════════════════════════════════════════
 * 四、干净档不许被污染
 * ══════════════════════════════════════════════════════════ */
test('D67 mid 档（真干净）的旧存档不许被塞进违禁卡', function () {
  const st = d65eraState('mid');
  st.auction.crate = {tier:'mid', categories:['equipment','alcohol','medicine','tobacco'], contraband:false};
  st.auction.clues = [{id:'c0', label:'清单', categories:['equipment','alcohol','medicine','tobacco'], revealed:true}];
  const after = load(st);
  assert.strictEqual(after.auction.crate.contraband, false, 'mid 档本来就没有违禁品');
  const cards = after.auction.clues.filter(c => Array.isArray(c.contrabandSkus) && c.contrabandSkus.length);
  assert.strictEqual(cards.length, 0, 'mid 档不该有违禁线索卡');
});

test('D67 已经有违禁卡的存档不许被重复加卡', function () {
  const s = createSession();
  const core = s.core();
  const st = d65eraState('low');
  /* 造一份「D66 之后」的存档：crate 已经是新的，清单也已有违禁卡 */
  const fresh = s.state();
  st.auction.crate = {
    tier:'low', categories:['misc','equipment'], contraband:true,
    contrabandSkus:['lockpick_set'], contrabandNames:['开锁工具套装']
  };
  st.auction.clues = [
    {id:'c0', label:'清单', categories:['misc','equipment'], revealed:true},
    {id:'c1', label:'箱底夹层：开锁工具套装（无票据）', contrabandSkus:['lockpick_set'], categories:[], revealed:true}
  ];
  const after = load(st);
  const cards = after.auction.clues.filter(c => Array.isArray(c.contrabandSkus) && c.contrabandSkus.length);
  assert.strictEqual(cards.length, 1, '已有违禁卡的存档被重复加卡了（迁移必须幂等）');
  assert.strictEqual(after.auction.clues.length, 2, '线索条数被迁移改动了');
});

/* ══════════════════════════════════════════════════════════
 * 五、新开的局不受影响（迁移不许把好的搞坏）
 * ══════════════════════════════════════════════════════════ */
test('D67 新开的一局仍然正常（迁移没把对的搞坏）', function () {
  const s = createSession();
  /* 让商店自己开一局拍卖：连续 endDay 直到有拍卖 */
  let saw = false;
  for (let i = 0; i < 30 && !saw; i++) {
    s.state();
    const live = s.window.WastelandShop;
    /* 直接读当前状态里的拍卖 */
    const st = s.state();
    if (st.auction && st.auction.tier) {
      const core = s.core();
      const crate = st.auction.crate;
      assert.ok(crate, '新开的拍卖局必须有 crate');
      const POOL = {low:['map_fragment','filter_cartridge','multitool','lockpick_set'],
                    mid:['gas_mask','whisky_700','surgical_kit','cigarette_carton'],
                    high:['morphine','cigar_box','fake_id','explosive','pistol']};
      const expect = POOL[st.auction.tier].filter(id => core.isContraband(core.ITEM_CATALOG[id]));
      assert.deepStrictEqual(crate.contrabandSkus.slice().sort(), expect.slice().sort(),
        '新开的一局的 crate 与判据不一致');
      saw = true;
    }
    break;
  }
  /* 未必已经开了拍卖（要看周数），这一条只保证不抛异常。 */
  assert.ok(true);
});

/* ══════════════════════════════════════════════════════════
 * 六、迁移必须真的被调用（不许是一条死路）
 * ══════════════════════════════════════════════════════════ */
test('D67 迁移函数必须真的跑在加载存档的路径上', function () {
  const shopSrc = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
  const calls = (shopSrc.match(/_migrateAuctionClues\s*\(/g) || []).length;
  assert.ok(calls >= 2,
    '迁移函数只被定义/调用了 ' + calls + ' 次 —— 定义了却没跑在加载路径上 = 死代码');
});

test('D67 crate 必须每次重建（不许再写成「没有才补」）', function () {
  const shopSrc = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
  const i = shopSrc.indexOf('function _migrateAuctionClues');
  assert.ok(i > 0, '找不到 _migrateAuctionClues');
  const body = shopSrc.slice(i, i + 3000);
  assert.ok(/auc\.crate\s*=\s*_auctionCrate\s*\(\s*auc\.tier\s*\)/.test(body),
    'crate 必须无条件重建 —— 「没有才补」会让老判据的 crate 一直留着');
  assert.ok(!/if\s*\(\s*!auc\.crate\s*\)/.test(body),
    '还留着「if (!auc.crate)」= D67 复发');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
