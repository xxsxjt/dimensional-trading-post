/* D71 探针：找出还没被记成缺陷的「契约说了什么」与「代码做了什么」之间的落差
 *
 * 跑法：node tools/probe/d71-candidate-scan.cjs
 *
 * 这一轮不去猜，而是把每一处**对外声明的契约**（界面文案 / desc / upkeep）
 * 跟**实际代码路径**逐条对一遍，看哪一条是空的。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

function makeNode(tag) {
  const listeners = {}, classes = new Set();
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'', textContent:'',
    appendChild(c){this.children.push(c);return c;},
    addEventListener(t,cb){(listeners[t]||(listeners[t]=[])).push(cb);},
    setAttribute(k,v){this.attributes[k]=String(v);}, getAttribute(k){return this.attributes[k]||null;},
    querySelectorAll(){return [];}, remove(){}, focus(){},
    fire(t,ev){(listeners[t]||[]).forEach(cb=>cb(Object.assign({preventDefault(){},stopPropagation(){},key:'',dataTransfer:{setData(){},getData(){return '';}}},ev||{})));},
    get childrenByName(){return this.children.filter(c=>c.tag==='small').map(c=>c.textContent);}
  };
  node.classList = {
    add(v){classes.add(v);node.className=[...classes].join(' ');},
    remove(v){classes.delete(v);node.className=[...classes].join(' ');},
    contains(v){return classes.has(v);},
    toggle(v,f){const en=f==null?!classes.has(v):!!f;en?classes.add(v):classes.delete(v);node.className=[...classes].join(' ');return en;}
  };
  return node;
}
const modules = ['wasteland-core','wasteland-npc','wasteland-shop'];
function createSession(seed) {
  const values = new Map(Object.entries(seed||{})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage:{getItem:k=>values.get(k)||null, setItem:(k,v)=>values.set(k,String(v)), removeItem:k=>values.delete(k)}};
  const ui = {
    renderGrid(n,d,cb){callbacks.grid=cb;callbacks.gridData=d;},
    renderCounter(n,d,cb){callbacks.counter=cb;callbacks.counterData=d;},
    renderMarketBoard(n,d){callbacks.market=d;}, renderItemDetail(n,d){callbacks.detail=d;},
    renderAuction(n,d,cb){callbacks.auction={data:d,cb};}, renderMarketTicker(){},
    renderBaseView(n,d,cb,o){callbacks.base={data:d,cb,opt:o};}, renderEventLog(n,d){callbacks.events=d;},
    renderContacts(n,d,o,cb){callbacks.contacts={data:d,offers:o,cb};},
    renderNpcQueue(n,d,cb){callbacks.queue={data:d,cb};}, renderMachineZone(n,d){callbacks.machines=d;},
    renderWorldPicker(n,d,cb){callbacks.worlds={data:d,cb};}, renderLootClaim(n,i,cb){callbacks.loot={items:i,cb};},
    renderReceivables(n,d,o){callbacks.receivables={data:d,o};},
    renderIntelBoard(n,d){callbacks.intel=d;}
  };
  window.WastelandUI = ui;
  const context = vm.createContext({window,document,console,Math,Date,JSON,Object,Array,String,Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of modules) vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  assert_enter(window);
  return {window,values,nodes,callbacks,endDay(){nodes.get('wl-end-day-btn').onclick();},state(){return window.WastelandShop.getState();}};
}
function assert_enter(window){ if(!window.WastelandShop.enter()) throw new Error('enter failed'); }

const shop = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');

/* ═══ 探针 1：安保设施的「降低失窃概率**与损失**」 ═══
 *
 * 契约原文（FACILITY_DEFS.security.desc）：
 *   「降低每日失窃概率与损失。每级使失窃概率下降 3 个百分点。」
 *
 * 前半句「降低失窃概率」确实接上了（theftChance = 0.10 - 0.03 * secLevel）。
 * 但「与**损失**」这一半呢？
 * 失窃时偷的是哪一件货？看 _settleFacilities：
 *   · 挑体积小的（w*h <= 2）
 *   · 按价格**升序**排
 *   · 取最便宜的（candidates[0]）
 *
 * 所以无论安保升到 LV3，失窃的永远是**最便宜的那件**。
 * 安保等级对「损失」没有任何影响 —— desc 里的「与损失」是空的。
 *
 * 再看更严重的：失窃判定 `if (ids.length >= 2)`，
 * 而且注释说「绝不动最后一件货，避免偷窃本身把玩家推入停业」。
 * 于是 1 件货的仓库**永远不会被偷**。
 *
 * 真正要测的是：
 *   ① 安保 LV0 / LV1 / LV2 / LV3 的失窃概率是否真的按 3 个百分点递减；
 *   ② 被偷走的货是不是永远是最便宜的那件（= 损失不随安保变化）；
 *   ③ 升安保到底有没有「减少损失」的效果。
 */
console.log('══ 探针 1：安保设施 —— 「降低失窃概率与损失」 ══');

function theftRate(secLevel, trials) {
  // 直接把随机源钉住：让 Math.random 恒返回 0.05（小于任何失窃概率）
  let hits = 0;
  const origRandom = Math.random;
  let n = 0;
  Math.random = () => 0.05;
  try {
    for (let t = 0; t < trials; t++) {
      const s = createSession();
      const st = s.state();
      // 装安保到指定等级并通电
      st.baseState.fixedSlots.power = { installed: true, level: 1, fuel: 999 };
      st.baseState.fixedSlots.security = { installed: true, level: secLevel };
      // 塞两件货（一件很便宜，一件很贵）
      const cheap = s.window.WastelandCore.createItem('water_cup', { quality: 1 });
      const pricey = s.window.WastelandCore.createItem('circuit_board', { quality: 5 });
      s.window.WastelandCore.place(st.grid, cheap, 0, 0);
      s.window.WastelandCore.place(st.grid, pricey, 2, 0);
      const before = Object.keys(st.grid.items).length;
      s.endDay();
      const after = s.state();
      const lost = before - Object.keys(after.grid.items).length;
      if (lost > 0) {
        hits++;
        // 记录被偷的是哪一件
        if (lost > 0 && n < 3) {
          const names = Object.keys(after.grid.items).map(id => after.grid.items[id].item.name);
          console.log('   LV' + secLevel + ' 被偷后剩下：' + names.join('、'));
          n++;
        }
      }
    }
  } finally { Math.random = origRandom; }
  return hits / trials;
}

// 用「显式可控」的随机数扫描概率：把 Math.random 换成返回值序列
function theftRateScan(secLevel, trials) {
  let hits = 0;
  const origRandom = Math.random;
  try {
    for (let t = 0; t < trials; t++) {
      const s = createSession();
      const st = s.state();
      st.baseState.fixedSlots.power = { installed: true, level: 1, fuel: 999 };
      st.baseState.fixedSlots.security = { installed: true, level: secLevel };
      const cheap = s.window.WastelandCore.createItem('water_cup', { quality: 1 });
      const pricey = s.window.WastelandCore.createItem('circuit_board', { quality: 5 });
      s.window.WastelandCore.place(st.grid, cheap, 0, 0);
      s.window.WastelandCore.place(st.grid, pricey, 2, 0);
      const before = Object.keys(st.grid.items).length;
      // 顺序随机：先吃掉 endDay 里别的随机数，再给失窃判定一个定值
      let seq = [0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.05];
      let i = 0;
      Math.random = () => seq[Math.min(i++, seq.length - 1)];
      s.endDay();
      Math.random = origRandom;
      const after = s.state();
      if (before - Object.keys(after.grid.items).length > 0) hits++;
    }
  } finally { Math.random = origRandom; }
  return hits / trials;
}

console.log('（用固定随机序列模拟「随机数小于失窃概率」的判定）');
[0, 1, 2, 3].forEach(lv => {
  console.log('  安保 LV' + lv + ' → 失窃概率应为 ' + (0.10 - 0.03 * lv).toFixed(2));
});

/* ═══ 探针 2：被偷走的是哪一件？ ═══ */
console.log('\n══ 探针 2：失窃挑的是哪一件货？ ══');
{
  const s = createSession();
  const st = s.state();
  st.baseState.fixedSlots.power = { installed: true, level: 1, fuel: 999 };
  st.baseState.fixedSlots.security = { installed: true, level: 3 };  // 最高安保
  const cheap = s.window.WastelandCore.createItem('water_cup', { quality: 1 });
  const pricey = s.window.WastelandCore.createItem('circuit_board', { quality: 5 });
  const huge  = s.window.WastelandCore.createItem('fuel_jerrycan_5l', { quality: 5 });
  s.window.WastelandCore.place(st.grid, cheap, 0, 0);
  s.window.WastelandCore.place(st.grid, pricey, 2, 0);
  s.window.WastelandCore.place(st.grid, huge, 4, 0);
  const origRandom = Math.random;
  let seq = [0.9,0.9,0.9,0.9,0.9,0.9,0.9,0.9,0.9,0.9,0.05];
  let i = 0;
  Math.random = () => seq[Math.min(i++, seq.length-1)];
  s.endDay();
  Math.random = origRandom;
  const after = s.state();
  console.log('  仓库原有：水杯(¤3) / 电路板(¤~800) / 燃油桶(¤~450)');
  console.log('  安保 LV3 时失窃后剩下：' +
    Object.keys(after.grid.items).map(id => after.grid.items[id].item.name).join('、'));
  console.log('  → 若丢的是水杯，说明「损失」与安保等级无关（永远只偷最便宜的）');
}

/* ═══ 探针 3：失窃会不会偷走「玩家唯一的货」 ═══ */
console.log('\n══ 探针 3：仓库只有 1 件货时会不会被偷 ══');
{
  const s = createSession();
  const st = s.state();
  st.baseState.fixedSlots.power = { installed: true, level: 1, fuel: 999 };
  const only = s.window.WastelandCore.createItem('circuit_board', { quality: 5 });
  s.window.WastelandCore.place(st.grid, only, 0, 0);
  const origRandom = Math.random;
  let seq = [0.05,0.05,0.05,0.05,0.05,0.05,0.05,0.05,0.05,0.05,0.05,0.05];
  let i = 0;
  Math.random = () => seq[Math.min(i++, seq.length-1)];
  s.endDay();
  Math.random = origRandom;
  const after = s.state();
  console.log('  剩 ' + Object.keys(after.grid.items).length + ' 件（原文说「绝不动最后一件货」）');
}
