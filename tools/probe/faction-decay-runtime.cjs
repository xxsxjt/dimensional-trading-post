/* 探针：分阵营声望是不是只能涨不能跌。
 *
 * D60 的烂账判据是「风险 ≠ 0 且玩家在对方阵营的声望为负」。
 * 如果分阵营声望在真实游戏里**永远不跌**，
 * 那这个判据永远不成立 —— D60 造出来的烂账分支是走不到的死路。
 *
 * 【缺陷 D61 修前 / 修后的差别就在这个脚本里】
 * 修前：卖什么都不会扣分阵营声望 —— 最低值恒为 0。
 * 修后：卖假货（当场翻脸 / 延迟追责）会扣**对方阵营**，
 *       分阵营声望能跌到负数，D60 的违约分支才真正可达。
 *
 * 只读文件、不改文件 —— 纯诊断。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

function makeNode(tag) {
  const classes = new Set();
  const listeners = {};
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'', textContent:'',
    appendChild(child){this.children.push(child);return child;},
    addEventListener(type,cb){(listeners[type]||(listeners[type]=[])).push(cb);},
    setAttribute(key,value){this.attributes[key]=String(value);},
    getAttribute(key){return this.attributes[key]||null;},
    querySelectorAll(){return [];}, remove(){}, focus(){}
  };
  node.classList = {
    add(v){classes.add(v);node.className=[...classes].join(' ');},
    remove(v){classes.delete(v);node.className=[...classes].join(' ');},
    contains(v){classes.has(v);},
    toggle(v,force){const en=force==null?!classes.has(v):!!force;if(en)classes.add(v);else classes.delete(v);
      node.className=[...classes].join(' ');return en;}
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

const modules = ['wasteland-core','wasteland-npc','wasteland-shop'];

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
    renderGrid(){}, renderCounter(n,d,cb){callbacks.counter=cb;callbacks.counterData=d;},
    renderMarketBoard(){}, renderItemDetail(){}, renderAuction(){}, renderMarketTicker(){},
    renderBaseView(){}, renderEventLog(){}, renderContacts(){}, renderNpcQueue(n,d,cb){callbacks.queue={data:d,cb};},
    renderMachineZone(){}, renderDispatchPanel(){}, renderWorldPicker(){}, renderLootClaim(){},    renderReceivables(){}, renderIntelBoard(){}, renderReputation(){}
  };
  window.WastelandUI = ui;
  const math = Object.create(Math);
  math.random = rnd || makeRnd(0x5eed1e);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of modules) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks, rnd: math.random,
    core(){ return window.WastelandCore; },
    shop(){ return window.WastelandShop; },
    state(){ return window.WastelandShop.getState(); }};
}

/* getState() 是深拷贝 —— 要改活状态只能写存档再重载。 */
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}

/* ── 跑一局：每天接待商旅、卖假货、结束一天 ─────────────────── */
console.log('=== 跑 60 天，看分阵营声望会不会跌 ===\n');

let s = createSession();
const tracked = ['执法派','黑市派','拾荒者群体','势力派系','中立'];
const seen = {};      /* faction -> 最低值 */
tracked.forEach(f => seen[f] = 0);
let sawNegative = false;
let minOverall = 0;
let fakeSold = 0;     /* 卖出去的假货数 */
let realSold = 0;     /* 卖出去的真货数 */

for (let day = 1; day <= 60; day++) {
  const st = s.state();
  if (st.gameOver) { console.log(`  第 ${day} 天经营失败（gameOver），提前结束`); break; }
  const rep = st.reputation || {overall:0, factions:{}};
  tracked.forEach(function (f) {
    const v = Number(rep.factions && rep.factions[f]) || 0;
    if (v < seen[f]) seen[f] = v;
    if (v < 0) sawNegative = true;
  });
  if ((rep.overall || 0) < minOverall) minOverall = rep.overall;

  /* 把台面上所有货卖掉（如果柜台有商旅）。 */
  const npcs = st.todayNPCs || [];
  for (const npc of npcs) {
    try {
      s.callbacks.queue.cb.onActivate(npc.id);
      const cd = s.callbacks.counterData;
      const slots = cd && cd.slots || [];
      for (let i = 0; i < slots.length; i++) {
        if (slots[i]) { try { s.callbacks.counter.onSlotDrop({itemId: slots[i].id || slots[i].itemId, slotIdx: i}); } catch (e) {} }
      }
      try { s.callbacks.counter.onConfirm(); } catch (e) {}
    } catch (e) {}
  }

  /* 补一批货进仓库：两件假货 + 一件真货。
   *
   * 这是 D61 那一段的关键 —— 光「卖真货」永远扣不到分阵营声望。
   * 必须**卖假货**才会触发「当场翻脸 / 延迟追责」，
   * 那两条路径才是 D61 新接上的分阵营扣减。
   *
   * 假货用 `genuine: false` 直接造 —— 玩家眼里的真伪与买家眼里的真伪
   * 是两回事（见 D41），这里要的就是「买家识破、玩家不知情」。 */
  s = rewrite(s, function (x) {
    const core = s.core();
    Object.keys(x.grid.items || {}).forEach(function (id) { core.remove(x.grid, id); });
    const specs = [
      {quality: 3, genuine: false},
      {quality: 3, genuine: false},
      {quality: 3, genuine: true}
    ];
    specs.forEach(function (spec) {
      const item = core.createItem('iron_ingot_1kg', spec);
      for (let row = 0; row < x.grid.rows; row++) {
        for (let col = 0; col < x.grid.cols; col++) {
          if (core.canPlace(x.grid, item, col, row)) { core.place(x.grid, item, col, row); break; }
        }
      }
    });
  });

  /* 把这批货卖给第一个商旅。
   *
   * 注意：**柜台槽位一开始是空的** —— 货得先从仓库拖到柜台上。
   * 所以这里遍历的是**仓库里的货**（state.grid.items），
   * 不是柜台上的货（counterData.slots）。
   * 早先写成遍历柜台槽位，等于一件货都没摆上去，卖出 0 件，
   * 探针测的是「什么都没做」的游戏。 */
  const st2 = s.state();
  const buyer = (st2.todayNPCs || []).find(function (n) { return !n.intel; });
  if (buyer) {
    try {
      s.callbacks.queue.cb.onActivate(buyer.id);
      const gridIds = Object.keys(st2.grid.items || {});
      gridIds.forEach(function (itemId, idx) {
        try {
          s.callbacks.counter.onSlotDrop({itemId: itemId, slotIdx: idx});
          const live = s.state();
          const it = live._counterItems && live._counterItems[itemId];
          if (it && it.genuine === false) fakeSold++; else realSold++;
        } catch (e) {}
      });
      try { s.callbacks.counter.onConfirm(); } catch (e) {}
    } catch (e) {}
  }

  /* 结束今天。 */
  const btn = s.nodes.get('wl-end-day-btn');
  if (btn && btn.onclick) btn.onclick();
}

console.log('各阵营声望的**最低值**（全程）：');
tracked.forEach(function (f) {
  console.log(`  ${f.padEnd(6)} 最低 ${seen[f]}`);
});
console.log(`\n总体声望最低值：${minOverall}`);
console.log(`卖出去的真货 ${realSold} 件 / 假货 ${fakeSold} 件`);
console.log(`有没有出现过负的分阵营声望？ ${sawNegative ? '**有**' : '**没有**'}`);
if (sawNegative) {
  console.log('\n棘轮已经拆掉 —— 分阵营声望能变负：');
  console.log('  D60 的烂账分支（阵营声望 < 0）**可达**了。');
} else {
  console.log('\n分阵营声望还是只涨不跌 —— D60 的烂账分支仍然走不到。');
}
