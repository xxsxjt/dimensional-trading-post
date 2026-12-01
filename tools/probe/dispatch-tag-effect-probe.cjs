/* 探针：派遣战利品结算 —— 标签真的改变战利品吗？
 *
 * TAG_EFFECTS 里有三个派遣侧的效果：
 *   dispatchStamina  高体力 → 派遣更省体力
 *   dispatchEmpty     武装/可靠/不可靠 → 空手率下降或上升
 *   dispatchQuality   可靠/不可靠/擅长搜索 → 战利品品质更好或更差
 *   lootCategory      擅长X搜索 / 搜索:Y → 战利品偏向对应品类
 *
 * 每一句都写在 NPC 的档案上。探针要问的是：
 *   这些效果**真的**体现在结算结果里吗？
 *
 * 手法：固定随机源，逐个 tag 跑同一档派遣，比较：
 *   · 消耗的体力
 *   · 空手率（用 400 次统计）
 *   · 战利品品质
 *   · 战利品品类分布
 *
 * 用法：node tools/probe/dispatch-tag-effect-probe.cjs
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
  math.random = rnd || makeRnd(0x5eed77);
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

console.log('══ 探针：派遣标签真的改变战利品吗？══');
console.log('');

/* 造一个带指定 tag 的 NPC */
function sceneWithTag(tag) {
  const s = createSession();
  return rewrite(s, function (st) {
    st.baseState.fixedSlots.power = {installed:true, level:1, fuel:999};
    st.playerSkill = st.playerSkill || {};
    st.playerSkill.health = 100;
    st.todayNPCs = [];
    st.dispatches = [];
    st.gameOver = null;
    st.gold = 100000;
    /* 造一个 NPC，tag 由参数定 */
    const core = s.core();
    const npcMod = s.npc();
    /* 用 core 造 NPC（NPC.createNPC 或类似） */
    if (typeof npcMod.createNPC === 'function') {
      const npc = npcMod.createNPC('npc_0', {name:'测试'});
      npc.tags = tag ? [tag] : [];
      st.todayNPCs = [npc];
    }
  });
}

/* 【A】dispatchQuality：可靠 vs 不可靠 → 战利品品质 */
console.log('【A】dispatchQuality：可靠 / 不可靠 → 战利品品质');
{
  const rows = [];
  for (const tag of [null, '可靠', '不可靠']) {
    const s = sceneWithTag(tag);
    const st = s.state();
    const npc = (st.todayNPCs || [])[0];
    if (!npc) { console.log('   造不出 NPC（createNPC 签名不对），跳过'); break; }
    console.log('   tag=' + (tag || '（无）') + ' npc=' + JSON.stringify(npc).slice(0, 200));
    break;
  }
}

/* 【B】直接量：dispatchTagBonus / dispatchLootBonus 之类函数的输出 */
console.log('');
console.log('【B】直接读 npc.js 里标签效果的计算函数');
{
  const npcSrc = fs.readFileSync(path.join(root, 'src', 'wasteland-npc.js'), 'utf8');
  const fns = [];
  const re = /function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g;
  let m;
  while ((m = re.exec(npcSrc))) {
    const name = m[1];
    if (/tag|Tag/i.test(name)) fns.push(name);
  }
  console.log('   标签相关函数: ' + fns.join(', '));
}

console.log('');
console.log('【C】派遣战利品结算：读 shop.js 里的派遣结算函数');
{
  const shopSrc = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
  const i = shopSrc.indexOf('function _resolveDispatch');
  const j = shopSrc.indexOf('function _settleDispatches');
  console.log('   _resolveDispatch @' + i + '  _settleDispatches @' + j);
  const k = shopSrc.indexOf('dispatchQuality');
  console.log('   dispatchQuality 出现 @' + k);
  if (k > 0) {
    console.log('   ' + shopSrc.slice(Math.max(0, k - 400), k + 400).replace(/\s+/g, ' '));
  }
}
