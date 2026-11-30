/* 探针：旧存档里的拍卖局，D66 的修复到底生效没有？
 *
 * D66 改了 crate.contraband 的**判据**（从「只看 illegal 品类」改成
 * 「Core.isContraband」），还给箱子加了 contrabandSkus / contrabandNames，
 * 给线索加了违禁线索卡。
 *
 * 但迁移函数 _migrateAuctionClues 只在 `!auc.crate` 时补 crate ——
 * D65 时代的存档**已经有 crate 了**，而且是按老判据算的。
 *
 * 于是：
 *   · low 档的旧 crate.contraband 仍然是 false（老判据说它干净）
 *   · 旧 crate 没有 contrabandSkus / contrabandNames
 *   · 旧线索没有 categories 字段吗？有（D45 加的）→ 不重建 → 也没有违禁线索卡
 *
 * 结论候选：旧存档上的 D66 修复**完全没生效**。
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
  return {window, values, nodes, callbacks, core(){ return window.WastelandCore; },
    state(){ return window.WastelandShop.getState(); }};
}

/* 造一个「D65 时代的旧存档」：
 *   · crate 是老判据算出来的（low 档 → contraband:false）
 *   · crate 没有 contrabandSkus / contrabandNames
 *   · clues 是 D45 格式（有 categories，但没有违禁线索卡）
 */
function d65eraSave() {
  const s = createSession();
  const st = s.state();
  st.week = 2;
  st.gold = 100000;
  st.auction = {
    tier: 'low',
    containerName: '封存维度货箱',
    /* D45 时代的线索：有 categories，没有违禁卡 */
    clues: [
      {id:'c0', label:'压在箱底的一张清单：来源不明的杂件、防护器械与工具',
       categories:['misc','equipment'], revealed:true}
    ],
    /* D65 时代的 crate：老判据，low 档说「不违禁」，也没有点名字段 */
    crate: {
      tier: 'low',
      categories: ['misc','equipment'],
      contraband: false
    },
    basePrice: 80, currentBid: 80, currentLeader: null, minIncrement: 10,
    competitors: [], round: 0, maxRounds: 3, done: false, playerWon: false
  };
  s.values.set(SAVE_KEY, JSON.stringify(st));
  return s.values.get(SAVE_KEY);
}

console.log('=== 旧存档（D65 时代）上的 D66 修复有没有生效 ===');
const raw = d65eraSave();
const s2 = createSession({[SAVE_KEY]: raw});
const auc = s2.state().auction;
console.log('迁移后 crate：', JSON.stringify(auc.crate));
console.log('迁移后 clues：', JSON.stringify(auc.clues.map(c => ({label:c.label, cats:c.categories, contra:c.contrabandSkus}))));
console.log('');
console.log('crate.contraband = ' + auc.crate.contraband + '（D66 要求 low 档为 true）');
console.log('crate.contrabandNames = ' + JSON.stringify(auc.crate.contrabandNames) + '（D66 要求点名开锁工具套装）');
const hasContraClue = auc.clues.some(c => Array.isArray(c.contrabandSkus) && c.contrabandSkus.length);
console.log('清单里有违禁线索卡 = ' + hasContraClue + '（D66 要求有）');
