/* 探针：下一轮缺陷候选（D73 候选池）
 *
 * 逐条把「文案/界面承诺」与「代码实际做的事」对一遍。
 * 只报告**能测出来的**差异 —— 看见差异才算缺陷，看不见就放过。
 *
 * 候选：
 *   C1 仓储等级 → 仓库行数        （文案说 10×8 → 10×9 → 10×10 → 10×11）
 *   C2 机器区行数随仓储等级增长     （_machineZoneRows）
 *   C3 电力等级 → 派遣名额         （文案说「上限降到 1」）
 *   C4 电力升级真的有用吗
 *   C5 机器等级 → 失败率           （machineLevel 参与 recipeFailChance）
 *   C6 机器等级 → 产出品质
 *   C7 人脉订购数量 → 到货件数
 *   C8 分期付款 → 到期未付的后果
 *   C9 派遣档位 → 回收天数与名牌
 *   C10 机器区拆机真的能腾格子
 *
 * 用法：node tools/probe/next-defect-candidates.cjs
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
  math.random = rnd || makeRnd(0x5eed73);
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
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks,
    core: () => window.WastelandCore,
    shop: () => window.WastelandShop,
    state: () => window.WastelandShop.getState(),
    endDay(){ const b = nodes.get('wl-end-day-btn'); if (b && b.onclick) b.onclick(); }
  };
}

function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set('xxsxWastelandShopV1', JSON.stringify(live));
  return createSession({'xxsxWastelandShopV1': s.values.get('xxsxWastelandShopV1')}, s.rnd);
}

const findings = [];
function report(id, title, detail) {
  findings.push({id, title, detail});
  console.log('── ' + id + ' · ' + title);
  console.log('   ' + detail);
  console.log('');
}

/* ═══ C1 · 仓储等级 → 仓库行数 ═══════════════════════════════ */
console.log('══ 探针：下一轮缺陷候选 ═══');
console.log('');
console.log('【C1】仓储等级 → 仓库行数');
{
  const rows = [];
  for (const lv of [0, 1, 2, 3]) {
    const s = createSession();
    const s2 = rewrite(s, function (st) {
      st.baseState.fixedSlots.storage = {installed: lv > 0, level: lv};
      st.baseState.fixedSlots.power = {installed:true, level:1, fuel:999};
    });
    const g = s2.state().grid;
    rows.push('LV' + lv + ' → ' + g.cols + '×' + g.rows);
  }
  console.log('   ' + rows.join('   |   '));
  const expect = ['10×8', '10×9', '10×10', '10×11'];
  const got = rows.map(r => r.split('→ ')[1].replace(' ', ''));
  const ok = got.every((g, i) => g === expect[i]);
  console.log('   文案承诺 10×8 → 10×9 → 10×10 → 10×11：' + (ok ? '✓ 对得上' : '✗ 对不上'));
  if (!ok) report('C1', '仓储等级与仓库行数对不上', got.join(' / '));
}

/* ═══ C2 · 机器区行数随仓储等级 ═════════════════════════════ */
console.log('【C2】机器区行数随仓储等级增长');
{
  const rows = [];
  for (const lv of [0, 1, 2, 3]) {
    const s = createSession();
    const s2 = rewrite(s, function (st) {
      st.baseState.fixedSlots.storage = {installed: lv > 0, level: lv};
    });
    const fz = s2.state().baseState.freeGrid;
    rows.push('LV' + lv + ' → ' + fz.cols + '×' + fz.rows);
  }
  console.log('   ' + rows.join('   |   '));
  console.log('   （_machineZoneRows = 3 + min(3, storageLevel)）');
}

/* ═══ C3/C4 · 电力等级 → 派遣名额 ═══════════════════════════ */
console.log('【C3/C4】电力等级 → 派遣名额');
{
  const rows = [];
  for (const lv of [0, 1, 2, 3]) {
    const s = createSession();
    const s2 = rewrite(s, function (st) {
      st.baseState.fixedSlots.power = {installed: lv > 0, level: lv, fuel:999};
    });
    s2.nodes.get('wl-switch-dispatch') && s2.nodes.get('wl-switch-dispatch').onclick();
    const opt = s2.callbacks.dispatchOpts;
    rows.push('LV' + lv + ' → cap=' + (opt && opt.cap != null ? opt.cap : '?'));
  }
  console.log('   ' + rows.join('   |   '));
}

/* ═══ C5/C6 · 机器等级 → 失败率 / 产出 ══════════════════════ */
console.log('【C5/C6】机器等级 → 失败率与产出');
{
  const core = createSession().core();
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-core.js'), 'utf8');
  const i = src.indexOf('function recipeFailChance');
  console.log('   ' + (i > 0 ? src.slice(i, i + 700).split('\n').slice(0, 14).join('\n   ') : '没找到 recipeFailChance'));
}

console.log('══ 汇总 ══');
if (!findings.length) {
  console.log('本轮候选里没有量出差异。');
} else {
  console.log('量出差异的候选：');
  findings.forEach(f => console.log('  · ' + f.id + ' ' + f.title + ' —— ' + f.detail));
}
