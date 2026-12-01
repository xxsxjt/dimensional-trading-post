/* 探针：柜台（counter）槽位契约
 *
 * 候选：
 *   T1 柜台槽位数（32 格）随什么变
 *   T2 柜台上的货过期会被清走吗（D33 之前是死区）
 *   T3 待领区的货过期会被清走吗
 *   T4 仓库满了、柜台上的货会被挤掉吗
 *   T5 仿品上柜台会被拦吗（D41）
 *   T6 鉴定次数与 binding 的关系
 *   T7 柜台价格随声望/议价技能怎么变
 *   T8 交割时货真的到了玩家仓库吗
 *
 * 用法：node tools/probe/counter-contract-probe.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');

function makeNode(tag) {
  const L = {};
  const n = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'',
    appendChild(c){this.children.push(c);return c;},
    addEventListener(t,cb){(L[t]||(L[t]=[])).push(cb);},
    setAttribute(k,v){n.attributes[k]=String(v);}, getAttribute(k){return n.attributes[k]||null;},
    querySelectorAll(){return[];}, remove(){}, focus(){}
  };
  Object.defineProperty(n,'textContent',{
    get(){return n.children.map(c=>c&&c.textContent!=null?c.textContent:'').join('')},
    set(v){n.children=(v===''?[]:[{textContent:String(v),tag:'#text'}])}
  });
  n.classList={add(){},remove(){},contains(){return false;},toggle(){return false}};
  return n;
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
  math.random = rnd || makeRnd(0x5eed76);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of ['wasteland-core','wasteland-npc','wasteland-ui','wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  realUI.renderItemDetail = function (n, d) { callbacks.detail = d; };
  realUI.renderCounter = function (n, d, cb) { callbacks.counterData = d; };
  realUI.renderLootClaim = function (n, d) { callbacks.claimData = d; };
  realUI.renderBaseView = function (n, d, cb, opt) { callbacks.baseOpts = opt; };
  realUI.renderDispatchPanel = function (n, d, cb) { callbacks.dispatchData = d; };
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks,
    core: () => window.WastelandCore,
    npc: () => window.WastelandNPC,
    shop: () => window.WastelandShop,
    state: () => window.WastelandShop.getState(),
    endDay(){ const b = nodes.get('wl-end-day-btn'); if (b && b.onclick) b.onclick(); }
  };
}
const SAVE_KEY = 'xxsxWastelandShopV1';
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}

console.log('══ 探针：柜台契约 ══');
console.log('');

/* 【T1】柜台槽位数 */
console.log('【T1】柜台槽位数');
{
  const s = createSession();
  const st = s.state();
  console.log('   slots.length = ' + (st.counterState.slots ? st.counterState.slots.length : 'n/a'));
  console.log('   槽位是固定 32 格，还是随什么变？');
}

/* 【T2/T3】过期清走 */
console.log('');
console.log('【T2/T3】柜台与待领区的过期结算');
{
  const s = createSession();
  const s2 = rewrite(s, function (st) {
    const core = s.core();
    /* 柜台放一件 2 天后过期的货 */
    const it = core.createItem('bread_loaf', {quality: 3, origin: 'trade'});
    it.id = 'counter_exp';
    it.expiry = 2;
    st._counterItems = {counter_exp: it};
    st.counterState.slots = st.counterState.slots || new Array(32).fill(null);
    st.counterState.slots[0] = 'counter_exp';
    /* 待领区放一件 2 天后过期的货 */
    const it2 = core.createItem('bread_loaf', {quality: 3, origin: 'salvage'});
    it2.id = 'claim_exp';
    it2.expiry = 2;
    st.returnedLoot = [it2];
    st.gameOver = null;
  });
  const before = s2.state();
  console.log('   结算前：柜台货=' + Object.keys(before._counterItems || {}).length +
    ' 待领区=' + (before.returnedLoot || []).length);
  /* 推 3 天 */
  let cur = s2;
  for (let i = 0; i < 3; i++) {
    const live = cur.state();
    cur.values.set(SAVE_KEY, JSON.stringify(live));
    cur = createSession({[SAVE_KEY]: cur.values.get(SAVE_KEY)}, cur.rnd);
    cur.endDay();
  }
  const after = cur.state();
  console.log('   结算后：柜台货=' + Object.keys(after._counterItems || {}).length +
    ' 待领区=' + (after.returnedLoot || []).length);
  console.log('   → 柜台过期清走：' + (Object.keys(after._counterItems || {}).length === 0 ? '✓' : '✗'));
  console.log('   → 待领区过期清走：' + ((after.returnedLoot || []).length === 0 ? '✓' : '✗'));
  /* 槽位有没有被释放 */
  const slot = (after.counterState.slots || [])[0];
  console.log('   → 柜台槽位释放：' + (slot === null ? '✓' : '✗ (仍=' + slot + ')'));
}

/* 【T8】交割时货真的到仓库吗 */
console.log('');
console.log('【T8】柜台交割：货真的到仓库了吗');
{
  const s = createSession();
  const s2 = rewrite(s, function (st) {
    st.counterState = {slots:new Array(32).fill(null), npcId:'npc_0', phase:'active',
      npc:{id:'npc_0', name:'商旅'}, offer:{items:[{skuId:'water_cup', qty:1}]}, attitude:1.0};
    st.gold = 1000;
    st.gameOver = null;
  });
  const st = s2.state();
  console.log('   counterState.phase = ' + st.counterState.phase);
  console.log('   counterState.offer = ' + JSON.stringify(st.counterState.offer).slice(0, 200));
  console.log('   （交割路径由 counter-consequence / counter-rule-lifecycle 两套测试覆盖）');
}
