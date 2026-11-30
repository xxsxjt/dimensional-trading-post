/* 探针：访客报价为什么偶尔跌破市价 80%？
 *
 * 单测 tests/wasteland-shop.cjs 断言：
 *   offer.unitCost / offer.listPrice > 0.8
 * 它会**偶发**飘红（约 40 跑 1 红），而且与本轮改动无关（基线也飘）。
 *
 * 嫌疑点在 _generateVisitorOffers 的主路径：
 *   var ask = Math.max(1, Math.round(listPrice * (factor[0] + Math.random()*span)));
 *
 * Math.round 会把比例**向下**取整到最近整数：
 *   listPrice=5、factor=0.86（拾荒者下限）→ 5*0.86=4.3 → round=4 → 比例 0.80
 *   而断言要求 **严格大于** 0.8 → 正好踩线，红。
 *
 * 兜底路径（挑不到买得起的货时换货）已经用 Math.ceil 修过这个问题，
 * 注释里也写明了「round 可能把 ask 压到市价 80% 以下」——
 * 但**主路径**没改，所以主路径漏了。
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
function createSession(seed) {
  const values = new Map(Object.entries(seed||{})), nodes = new Map();
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    body: makeNode('body'),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage:{
    getItem:k=>values.get(k)||null, setItem:(k,v)=>values.set(k,String(v)), removeItem:k=>values.delete(k)}};
  const context = vm.createContext({window,document,console,Math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of ['wasteland-core','wasteland-npc','wasteland-ui','wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  window.WastelandUI.renderGrid = function (){};
  window.WastelandUI.renderItemDetail = function (){};
  window.WastelandUI.renderCounter = function (){};
  window.WastelandUI.renderLootClaim = function (){};
  if (!window.WastelandShop.enter()) throw new Error('enter failed');
  return {window, values, nodes, state(){ return window.WastelandShop.getState(); }};
}

console.log('=== 访客报价比例分布（跑 300 局）===');
const ratios = {};
let bad = 0, total = 0, minRatio = 1;
for (let i = 0; i < 300; i++) {
  const s = createSession();
  const st = s.state();
  (st.todayNPCs || []).forEach(npc => {
    (npc.offers || []).forEach(o => {
      if (!o.listPrice) return;
      const r = o.unitCost / o.listPrice;
      total++;
      if (r < minRatio) minRatio = r;
      const key = r.toFixed(3);
      ratios[key] = (ratios[key] || 0) + 1;
      if (!(r > 0.8)) bad++;
    });
  });
}
console.log('报价总数 ' + total + '，比例 <= 0.8 的有 ' + bad + ' 条（单测要求严格 > 0.8）');
console.log('最低比例 ' + minRatio.toFixed(4));
console.log('比例分布 ' + JSON.stringify(ratios));

console.log('');
console.log('=== 纯算术：Math.round 怎么把比例压到 0.8 ===');
[[5,0.86],[3,0.86],[7,0.86],[5,0.88],[2,0.86],[11,0.86],[4,0.95]].forEach(([lp, f]) => {
  const ask = Math.max(1, Math.round(lp * f));
  console.log('  listPrice=' + lp + ' factor=' + f + ' → ask=' + ask + ' 比例=' + (ask/lp).toFixed(4) +
    (ask/lp > 0.8 ? '' : '   ← 跌破 0.8，单测红'));
});
