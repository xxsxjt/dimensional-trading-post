/* 探针：总体声誉（reputation.overall）变成负数之后，会发生什么？
 *
 * 缺陷 D61 的姊妹问题：
 * D61 查出来「分阵营声望只涨不跌」，修完了。
 * 这一条查的是**总体声誉**：
 * 游戏里到处在扣它（卖假货 -5、欠租 -10、烂账 -risk），
 * 扣得玩家直心疼 —— 可它到底是**干什么用的**？
 *
 * 判据很简单：把总体声誉打到 -100，看看游戏跟 0 有什么**可观测**的差别。
 * 没有差别 = 那些扣分是**白扣的** —— 罚了数字，没罚事。
 *
 * 【探针自检】第一版这个脚本**量了个寂寞**：
 * 它没往柜台上摆货，于是 counterState.offer 一直是 null，
 * 「出价有没有变」这一栏量的其实是 null == null。
 * 探针也必须先自检：**量到的那个数是真的吗？**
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
    renderMachineZone(){}, renderDispatchPanel(){}, renderWorldPicker(){}, renderLootClaim(){},
    renderReceivables(){}, renderIntelBoard(){}, renderReputation(){}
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
    state(){ return window.WastelandShop.getState(); }};
}

/* 造一份「同样的世界，只有总体声誉不同」的存档。 */
function makeWorld(repOverall) {
  const s = createSession();
  const core = s.core();
  const live = s.state();
  live.gold = 100000;
  live.reputation.overall = repOverall;
  /* 成交次数要**够** —— 人脉解锁的条件是「声誉够 AND 成交够」，
   * 成交不够的话声誉那一半永远不成立，测出来的必然是「都没解锁」。 */
  live.tradeCount = 50;
  /* 摆三件真货上柜台 —— 不摆货就量不到出价。 */
  Object.keys(live.grid.items || {}).forEach(function (id) { core.remove(live.grid, id); });
  for (let i = 0; i < 3; i++) {
    const item = core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'});
    for (let row = 0; row < live.grid.rows; row++) {
      let placed = false;
      for (let col = 0; col < live.grid.cols; col++) {
        if (core.canPlace(live.grid, item, col, row)) {
          core.place(live.grid, item, col, row); placed = true; break;
        }
      }
      if (placed) break;
    }
  }
  /* 固定一位商旅：需求与预算都一样，只有总体声誉不同。 */
  live.todayNPCs = [{
    id: 'npc_test', name: '测试商旅', label: '测试', role: 'collector',
    faction: '中立', icon: '🏗', premium: 1.0, budget: 1000000,
    attitude: 1.0, tags: [], wants: [{category: 'material', qty: 8}],
    excludeCategories: [], wantAged: false,
    activated: false, dispatched: false, offers: []
  }];
  live.counterState = {npcId:null, npc:null, slots:new Array(32).fill(null),
    phase:'idle', offer:null, attitude:1.0};
  live._counterItems = {};
  live.worldLocked = false;
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, makeRnd(0x5eed1e));
}

/* 把货摆上柜台。 */
function loadCounter(sess) {
  sess.nodes.get('wl-switch-shop').onclick();
  const target = (sess.callbacks.queue.data || []).filter(function (n) {
    return n.id === 'npc_test';
  })[0];
  if (!target) return false;
  sess.callbacks.queue.cb.onActivate(target.id);
  Object.keys(sess.state().grid.items).forEach(function (id, idx) {
    sess.callbacks.counter.onSlotDrop({
      itemId: sess.state().grid.items[id].item.id, slotIdx: idx});
  });
  return true;
}

/* 量一份存档的可观测快照。
 *
 * 分两个阶段量：
 *   · 出价 —— 在**成交之前**量（成交会把柜台清空，之后 offer 变 null）
 *   · 人脉 —— 在**成交之后**量（解锁只在成交那一刻触发） */
function snapshot(repOverall) {
  /* 阶段一：出价（不成交）。 */
  const s1 = makeWorld(repOverall);
  loadCounter(s1);
  const cs = s1.state().counterState || {};
  const offer = cs.offer;
  const attitude = cs.attitude;
  const tagMultiplier = cs.tagMultiplier;
  const wantRatio = cs.wantRatio;

  /* 阶段二：成交之后的人脉状态。 */
  const s2 = makeWorld(repOverall);
  loadCounter(s2);
  try { s2.callbacks.counter.onConfirm(); } catch (e) {}
  const st2 = s2.state();

  return {
    offer: offer,
    attitude: attitude,
    unlockedContacts: (st2.contacts || []).filter(function (c) { return c.unlocked; }).length,
    totalContacts: (st2.contacts || []).length,
    tagMultiplier: tagMultiplier,
    wantRatio: wantRatio,
    gameOver: st2.gameOver,
    rent: st2.rent,
    debtDays: st2.debtDays
  };
}

console.log('=== 总体声誉为负，游戏跟为 0 有什么差别？ ===\n');

/* 【阳性对照】声誉是**正**的时候，人脉应该解锁 ——
 * 不先证明这条机制在正数侧是活的，就不能断言负数侧是死的。
 * 只测负数侧的话，可能整个声誉机制压根没接上，
 * 那「负数没影响」就只是「机制没实现」的另一个说法。 */
const positive = snapshot(30);
console.log('阳性对照：总体声誉 +30，成交 50 次 → 解锁人脉 ' +
  positive.unlockedContacts + ' / ' + positive.totalContacts + ' 个');
if (!positive.unlockedContacts) {
  console.log('  阳性对照失败 —— 声誉机制在正数侧也没接上。');
  console.log('  这一版探针测不出结论，先修阳性对照。');
  process.exit(2);
}
console.log('');

const variants = [0, -10, -50, -100];
const snaps = {};
variants.forEach(function (rep) {
  snaps[rep] = snapshot(rep);
});

/* 探针自检：出价必须真的算出来了，否则后面全是 null == null。 */
const sampleOffer = snaps[0].offer;
if (!sampleOffer || sampleOffer <= 0) {
  console.log('探针自检失败：柜台上没算出出价（offer=' + sampleOffer + '）。');
  console.log('  量到的是空气 —— 探针先修好再下结论。');
  process.exit(2);
}
console.log('探针自检：出价 = ' + sampleOffer + '（有效）\n');

/* 逐字段对比。 */
const keys = Object.keys(snaps[0]);
console.log('字段'.padEnd(20) + variants.map(v => ('rep=' + v).padEnd(18)).join(''));
console.log('-'.repeat(20 + variants.length * 18));
keys.forEach(function (k) {
  const vals = variants.map(v => String(snaps[v][k]));
  const same = vals.every(v => v === vals[0]);
  console.log((same ? '  ' : '* ') + k.padEnd(18) + vals.map(v => v.padEnd(18)).join(''));
});

console.log('\n（带 * 的行 = 有差别）');

const diffs = keys.filter(function (k) {
  const vals = variants.map(v => String(snaps[v][k]));
  return !vals.every(v => v === vals[0]);
});
if (!diffs.length) {
  console.log('\n结论：总体声誉从 0 到 -100，游戏**没有任何可观测差别**。');
  console.log('  那些 -5 / -10 / -risk 的扣分是**白扣的** ——');
  console.log('  玩家只丢了一个屏幕上的数字，没有任何实际后果。');
} else {
  console.log('\n结论：总体声誉为负确实有差别，差在：' + diffs.join('、'));
  /* 压价必须是**单调**的：名声越差，价越低。
   * 只断言「负数 < 零」的话，系数表排反了也照样过 ——
   * 所以这里额外量一量单调性。 */
  const offers = variants.map(v => snaps[v].offer);
  let monotonic = true;
  for (let i = 1; i < offers.length; i++) {
    if (!(offers[i] < offers[i - 1])) monotonic = false;
  }
  console.log('  出价随声誉单调下降：' + (monotonic ? '是' : '**否**') +
    '（' + offers.join(' → ') + '）');
  if (!monotonic) {
    console.log('  系数表排反了 —— 掉一点点名声和掉到底压得一样狠。');
    process.exit(2);
  }
}
