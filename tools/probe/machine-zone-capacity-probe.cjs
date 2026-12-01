/* 探针：机器区容量到底随不随仓储等级长？
 *
 * 背景（缺陷 D14 的修法）：
 *   机器区以前是**写死的 4×3**，界面也看不出来。
 *   现在 _machineZoneRows(storageLevel) = 3 + min(3, storageLevel)，
 *   也就是说 LV1→4 行、LV2→5 行、LV3→6 行。
 *
 * 疑点：机器区只在 _machineZone() 里被扩容，
 *   而 _machineZone() 只在**渲染基地面板 / 机器面板**时被调用。
 *   如果玩家升了仓储之后没有立刻打开机器面板，
 *   容量会不会一直没跟上？
 *
 * 另外：_machineZoneRows 读的是 _slot('storage').level，
 *   而 _slot 读的是**内存里的 state**，不是存档。
 *   升仓储是走 upgradeFacility()，它改的就是内存里的 state —— 对得上。
 *
 * 用法：node tools/probe/machine-zone-capacity-probe.cjs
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
  math.random = rnd || makeRnd(0x5eed74);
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
  realUI.renderMachinePanel = function () {};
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

console.log('══ 探针：机器区容量随仓储等级长吗？══');
console.log('');

console.log('【A】存档里写好仓储等级，读档后直接读 freeGrid（不打开机器面板）');
{
  for (const lv of [0, 1, 2, 3]) {
    const s = createSession();
    const s2 = rewrite(s, function (st) {
      st.baseState.fixedSlots.storage = {installed: lv > 0, level: lv};
    });
    const fz = s2.state().baseState.freeGrid;
    console.log('   LV' + lv + ' → freeGrid ' + fz.cols + '×' + fz.rows +
      '   （期望 ' + (3 + Math.min(3, lv)) + ' 行）');
  }
}

console.log('');
console.log('【B】打开机器面板（触发 _machineZone()）之后再读');
{
  for (const lv of [0, 1, 2, 3]) {
    const s = createSession();
    const s2 = rewrite(s, function (st) {
      st.baseState.fixedSlots.storage = {installed: lv > 0, level: lv};
    });
    /* 切到基地视图 → 渲染机器面板 → _machineZone() 被调用 */
    s2.nodes.get('wl-switch-base').onclick();
    const fz = s2.state().baseState.freeGrid;
    console.log('   LV' + lv + ' → freeGrid ' + fz.cols + '×' + fz.rows +
      '   （期望 ' + (3 + Math.min(3, lv)) + ' 行）');
  }
}

console.log('');
console.log('【C】玩家里程碑：先在 LV0 建机器，再升仓储，看机器会不会被挤掉');
{
  const s = createSession();
  const s2 = rewrite(s, function (st) {
    st.baseState.fixedSlots.storage = {installed: false, level: 0};
    st.gold = 100000;
    /* 造一台机器放进去 */
    const core = s.core();
    const m = core.createMachine('smelter');
    m.id = 'probe_machine_1';
    for (let r = 0; r < st.baseState.freeGrid.rows; r++) {
      let ok = false;
      for (let c = 0; c < st.baseState.freeGrid.cols && !ok; c++) {
        if (core.canPlace(st.baseState.freeGrid, m, c, r)) {
          core.place(st.baseState.freeGrid, m, c, r);
          ok = true;
        }
      }
      if (ok) break;
    }
  });
  const before = s2.state().baseState.freeGrid;
  console.log('   升级前：' + before.cols + '×' + before.rows +
    '  机器数=' + Object.keys(before.items || {}).length);

  /* 通过存档把仓储升到 LV1，再打开机器面板触发扩容 */
  const s3 = rewrite(s2, function (st) {
    st.baseState.fixedSlots.storage = {installed: true, level: 1};
  });
  s3.nodes.get('wl-switch-base').onclick();
  const after = s3.state().baseState.freeGrid;
  console.log('   升级后：' + after.cols + '×' + after.rows +
    '  机器数=' + Object.keys(after.items || {}).length);
  console.log('   → 机器 ' + (Object.keys(after.items || {}).length === 1 ? '还在 ✓' : '丢了 ✗'));
}
