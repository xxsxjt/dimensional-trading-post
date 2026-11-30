/* 探针：low 档成交时真正开出的奖品里，有多大概率是违禁品。
 *
 * D66 的结论是「low 档的开锁工具套装被漏判成干净货」。
 * 这里把那个百分比坐实 —— 用的���**真实结算路径**
 * （_buildAuctionPrize 的 affordable 池 + Math.random）。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');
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
  return {window, values, nodes, callbacks, rnd: math.random, core(){ return window.WastelandCore; },
    state(){ return window.WastelandShop.getState(); }};
}
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}

const core = createSession().core();
const POOL = {
  low:  ['map_fragment','filter_cartridge','multitool','lockpick_set'],
  mid:  ['gas_mask','whisky_700','surgical_kit','cigarette_carton'],
  high: ['morphine','cigar_box','fake_id','explosive','pistol']
};

/* 复刻 _buildAuctionPrize 的选池逻辑（用真实 Core.computePrice） */
function pickPrize(session, tier, paid) {
  const market = session.state().market;
  const pool = POOL[tier];
  let best = null, bestVal = -1;
  const affordable = [];
  for (const sku of pool) {
    if (!core.ITEM_CATALOG[sku]) continue;
    for (let q = 2; q <= 5; q++) {
      const item = core.createItem(sku, { quality: q, origin: 'auction' });
      const val = core.computePrice(market, item);
      if (val >= paid) affordable.push({item, value: val});
      if (val > bestVal) { bestVal = val; best = item; }
    }
  }
  if (affordable.length) {
    const p = affordable[Math.floor(session.rnd() * affordable.length)];
    return p.item;
  }
  return best;
}

console.log('=== 各档成交后真正开出的奖品种类分布 ===');
for (const tier of ['low','mid','high']) {
  const base = tier === 'low' ? 80 : tier === 'mid' ? 200 : 500;
  const stats = {};
  let n = 0, contra = 0;
  for (let seed = 1; seed <= 2000; seed++) {
    const s = createSession(undefined, makeRnd(seed * 7919));
    const s2 = rewrite(s, (st) => { st.week = 2; st.gold = 1000000; });
    const prize = pickPrize(s2, tier, base);
    if (!prize) continue;
    n++;
    const cat = core.ITEM_CATALOG[prize.skuId].category;
    stats[cat] = (stats[cat] || 0) + 1;
    if (core.isContraband(prize)) contra++;
  }
  console.log(tier + ' 档（起拍价 ' + base + '）抽 ' + n + ' 次：');
  console.log('   品类分布 ' + JSON.stringify(stats));
  console.log('   其中违禁品比例 = ' + ((contra/n)*100).toFixed(1) + '%');
}
