/* 探针：派遣「空手而归」与电力等级的契约
 *
 * 候选：
 *   D1 电力等级 → 空手率下降（_emptyHandedChance）
 *   D2 派遣名额随电力等级（_dispatchCap）
 *   D3 界面上的派遣名额跟实际限制一致
 *   D4 空手率在界面上看得见吗
 *   D5 机器等级 → 失败率下降（recipeFailChance）
 *   D6 机器等级 → 界面看得见吗
 *
 * 用法：node tools/probe/dispatch-power-relief-probe.cjs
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
  math.random = rnd || makeRnd(0x5eed75);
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
  /* 派遣面板的 options 是**第二个参数** d（不是第四个 opt）。 */
  realUI.renderDispatchPanel = function (n, d, cb) { callbacks.dispatchOpts = d; };
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks,
    core: () => window.WastelandCore,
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

console.log('══ 探针：派遣与电力的契约 ══');
console.log('');

/* 【D1/D2】电力等级 → 名额 & 空手率 */
console.log('【D1/D2】电力等级 → 派遣名额');
{
  const rows = [];
  for (const lv of [0, 1, 2, 3]) {
    const s = createSession();
    const s2 = rewrite(s, function (st) {
      st.baseState.fixedSlots.power = {installed: lv > 0, level: lv, fuel: lv > 0 ? 999 : 0};
      st.playerSkill = st.playerSkill || {};
      st.playerSkill.health = 100;
    });
    s2.nodes.get('wl-switch-shop') && s2.nodes.get('wl-switch-shop').onclick();
    const opt = s2.callbacks.dispatchOpts;
    const tiers = (opt && opt.tiers) || {};
    const firstKey = Object.keys(tiers)[0];
    rows.push({
      lv: lv,
      cap: opt ? opt.cap : '?',
      inFlight: opt ? opt.inFlight : '?',
      powerOnline: opt ? opt.powerOnline : '?',
      keys: opt ? Object.keys(opt) : [],
      firstTier: firstKey ? firstKey + ' = ' + JSON.stringify(tiers[firstKey]).slice(0, 300) : 'n/a'
    });
  }
  rows.forEach(r => {
    console.log('   LV' + r.lv + ' → cap=' + r.cap + ' inFlight=' + r.inFlight +
      ' powerOnline=' + r.powerOnline);
  });
  if (rows[0].firstTier !== 'n/a') {
    console.log('');
    console.log('   面板里第一个档位的数据: ' + rows[0].firstTier);
  }
}

/* 【D5】机器等级 → 失败率 */
console.log('');
console.log('【D5】机器等级 → 配方失败率');
{
  const core = createSession().core();
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-core.js'), 'utf8');
  const i = src.indexOf('function recipeFailChance');
  const j = src.indexOf('function createMachine');
  console.log('   ' + src.slice(i, j).trim());
  console.log('');
  const recipes = ['melt_iron', 'build_radio', 'alchemy_marrow'];
  for (const rid of recipes) {
    const rec = core.RECIPE_DEFS[rid];
    if (!rec) continue;
    const vals = [1, 2, 3].map(lv => {
      const base = rec.failChance || 0;
      const relief = Math.max(0, (lv || 1) - 1) * 0.04;
      return Math.max(0.02, base - relief);
    });
    console.log('   ' + rid + ': base=' + rec.failChance +
      ' → LV1=' + vals[0] + ' LV2=' + vals[1] + ' LV3=' + vals[2]);
  }
}

/* 【D6】机器等级在界面上看得见吗 */
console.log('');
console.log('【D6】机器等级在界面上看得见吗');
{
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-ui.js'), 'utf8');
  const hits = [];
  if (/失败率/.test(src)) hits.push('失败率');
  if (/failChance/.test(src)) hits.push('failChance');
  if (/machineLevel/.test(src)) hits.push('machineLevel');
  console.log('   wasteland-ui.js 命中: ' + (hits.join(', ') || '（无）'));
  const shopSrc = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
  const sh = [];
  if (/failChance/.test(shopSrc)) sh.push('failChance');
  if (/失败率/.test(shopSrc)) sh.push('失败率');
  if (/machineLevel/.test(shopSrc)) sh.push('machineLevel');
  console.log('   wasteland-shop.js 命中: ' + (sh.join(', ') || '（无）'));
}
