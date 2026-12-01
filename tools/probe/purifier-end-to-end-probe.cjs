/* 探针：D72 的端到端实战验证
 *
 * 契约测试是「造场景 → 测一件事」。
 * 这一轮反过来：**真的玩一局** ——
 * 装净水器、派队、打捞、领战利品，看净化在真实流程里生效。
 *
 * 要验的四件事：
 *   ① 打捞物进待领区后，**领的时候**有没有被提价
 *   ② 提价后货的品质/纯度真的变了吗
 *   ③ 待领区里的货提价后，价格涨了吗（提价 = 更值钱）
 *   ④ 仓库满了、货被挤到待领区时，提价还发不发生
 *
 * 用法：node tools/probe/purifier-end-to-end-probe.cjs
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
  math.random = rnd || makeRnd(0x5eed78);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of ['wasteland-core','wasteland-npc','wasteland-ui','wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  realUI.renderItemDetail = function (n, d) { callbacks.detail = d; };
  realUI.renderCounter = function () {};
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

console.log('══ 探针：净水器端到端 ══');
console.log('');

/* 造一局：LV1 净水器 + 电力，然后领一批打捞物 */
function scene(lv) {
  const s = createSession();
  return rewrite(s, function (st) {
    st.baseState.fixedSlots.power = {installed:true, level:1, fuel:999};
    st.baseState.fixedSlots.water_purifier = {installed:true, level: lv};
    st.baseState.timers = st.baseState.timers || {filter:12, theft:0};
    st.baseState.timers.filter = 999;
    st.playerSkill = st.playerSkill || {};
    st.playerSkill.health = 100;
    st.gold = 100000;
    st.gameOver = null;
  });
}

/* 直接用待领区（returnedLoot）模拟「打捞回来了，还没领」 */
function claimScenario(lv, label) {
  const s = scene(lv);
  const core = s.core();
  /* 造三件待领的打捞物 */
  const live = s.state();
  live.returnedLoot = [];
  const specs = [
    {sku:'water_cup', cat:'water'},
    {sku:'fuel_jerrycan_5l', cat:'chemical'},
    {sku:'canned_meat', cat:'food'}
  ];
  specs.forEach(function (sp, i) {
    const it = core.createItem(sp.sku, {quality:3, origin:'salvage'});
    it.id = 'claim_' + sp.sku;
    if (it.puritySystem) it.purity = 3;
    it.notes = '打捞：' + sp.cat;
    live.returnedLoot.push(it);
  });
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);

  const before = s2.state().returnedLoot.map(function (it) {
    return it.skuId + ':' + (it.puritySystem ? '纯度' + it.purity : '品质' + it.quality);
  });
  /* 领货 */
  const claim = s2.shop().claimLoot || s2.shop().claimReturnedLoot || s2.shop().collectLoot;
  console.log('   ' + label);
  console.log('      领之前: ' + JSON.stringify(before));
  if (typeof claim !== 'function') {
    console.log('      领货 API 没找到（候选: claimLoot / claimReturnedLoot / collectLoot）');
    console.log('      可用 API: ' + Object.keys(s2.shop()).filter(k=>/claim|collect|loot/i.test(k)).join(', '));
    return null;
  }
  const r = claim();
  const after = s2.state().returnedLoot.map(function (it) {
    return it.skuId + ':' + (it.puritySystem ? '纯度' + it.purity : '品质' + it.quality);
  });
  console.log('      领之后: ' + JSON.stringify(after) + '   (返回 ' + JSON.stringify(r) + ')');
  return {before: before, after: after};
}

console.log('【①】领战利品时净化真的发生吗');
const r1 = claimScenario(1, 'LV1（应提 1 级，只动水与化学品）');
console.log('');
const r3 = claimScenario(3, 'LV3（应提 2 级，且多动食物与药品）');
console.log('');

console.log('【②】待领区里的货在领之前就被提价了吗');
{
  const s = scene(1);
  const core = s.core();
  const live = s.state();
  live.returnedLoot = [];
  const it = core.createItem('water_cup', {quality:3, origin:'salvage'});
  it.id = 'probe_claim';
  if (it.puritySystem) it.purity = 3;
  live.returnedLoot.push(it);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
  const g = s2.state().returnedLoot[0];
  console.log('   读档后待领区那件货：' + g.skuId +
    ' 纯度=' + g.purity + ' 品质=' + g.quality);
  console.log('   → ' + (g.purity === 3 ? '还没提价（等领的时候才提）' : '读档时就提价了'));
}
