/* D71 探针：安保设施的「降低失窃概率与损失」到底兑现了没有
 *
 * 跑法：node tools/probe/security-facility-loss-contract.cjs
 *
 * ── 契约原文 ────────────────────────────────────────────────
 * FACILITY_DEFS.security.desc：
 *   「降低每日失窃概率与损失。每级使失窃概率下降 3 个百分点。」
 *
 * 前半句「降低失窃概率」接上了：
 *   theftChance = max(0.01, 0.10 - 0.03 * secLevel)
 *
 * 后半句「与**损失**」呢？
 * 失窃时偷走哪一件？看 _settleFacilities：
 *   · 挑 w*h <= 2 的（挑不出就全都算）
 *   · 按 computePrice **升序**排
 *   · 取最便宜的那件（candidates[0]）
 *
 * 于是无论安保 LV0 还是 LV3，被偷走的永远是**仓库里最便宜的那件**。
 * 「损失」这一半对安保等级完全不敏感 —— 升到 LV3（总投入 ¤1380）
 * 对「一次失窃亏多少」零影响。
 *
 * ── 上一版探针为什么全是「没触发」 ──────────────────────────
 * 这一版修掉了三个**探针自身**的 bug（不是产品的）：
 *
 *   ① 随机源没进沙箱：`s2.rnd = ...` 是给宿主对象赋值，
 *      而沙箱里的 Math 是 `Object.create(Math)` 造的另一份，
 *      改宿主那份对沙箱毫无影响 —— 于是失窃判定用的还是真随机，
 *      4000 次只触发几次，看起来像「概率只有 0.35%」。
 *      修法：把可控随机源在 **createContext 之前**就装进 math。
 *
 *   ② `_uid()` 撞号：core 的 `_uid()` 是
 *      `Math.random().toString(36).slice(2,10) + Date.now().toString(36)`。
 *      随机源一旦恒定，同一毫秒里造的多件货会拿到**同一个 id**，
 *      `grid.items` 互相覆盖 —— 仓库里只剩 1 件。
 *      而失窃判定要求 `ids.length >= 2`，于是永远「没触发」。
 *      修法：造完货**显式改写 id**（probe_N），与随机源无关。
 *
 *   ③ 摆货硬摆坐标：1×2 的燃油桶跟邻件重叠、摆不进去的件被静默丢掉。
 *      修法：用 canPlace 逐格找位，摆不进去**报错**，并断言件数。
 *
 * 这个探针把契约逐条量出来：
 *   ① 失窃概率是否真的按 3 个百分点递减（LV0/1/2/3）
 *   ② 被偷走的是不是永远最便宜的那件（损失与安保无关）
 *   ③ 同一批货、同一颗随机数，各安保等级亏的市值是否完全相同
 *   ④ 仓库只有 1 件货时会不会被偷（契约说「绝不动最后一件货」）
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
    setAttribute(k,v){node.attributes[k]=String(v);}, getAttribute(k){return node.attributes[k]||null;},
    querySelectorAll(){return [];}, remove(){}, focus(){},
    fire(t,ev){(listeners[t]||[]).forEach(cb=>cb(Object.assign(
      {preventDefault(){},stopPropagation(){},key:'',dataTransfer:{setData(){},getData(){return ''}}},ev||{})));}
  };
  node.classList = {
    add(v){classes.add(v);node.className=[...classes].join(' ');},
    remove(v){classes.delete(v);node.className=[...classes].join(' ');},
    contains(v){return classes.has(v);},
    toggle(v,f){const en=f==null?!classes.has(v):!!f;en?classes.add(v):classes.delete(v);
      node.className=[...classes].join(' ');return en;}
  };
  return node;
}
const modules = ['wasteland-core','wasteland-npc','wasteland-shop'];

/* 建一个会话。
 *
 * rnd 必须在**建 context 之前**装进 math —— 沙箱里的 Math 是
 * `Object.create(Math)` 造出来的独立对象，事后再改宿主那份没用。 */
function createSession(seed, rnd) {
  const values = new Map(Object.entries(seed||{})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage:{
    getItem:k=>values.get(k)||null, setItem:(k,v)=>values.set(k,String(v)), removeItem:k=>values.delete(k)}};
  const ui = {
    renderGrid(n,d,cb){callbacks.grid=cb;callbacks.gridData=d;},
    renderCounter(n,d,cb){callbacks.counter=cb;},
    renderMarketBoard(n,d){callbacks.market=d;}, renderItemDetail(n,d){callbacks.detail=d;},
    renderAuction(n,d,cb){callbacks.auction={data:d,cb};}, renderMarketTicker(){},
    renderBaseView(n,d,cb,o){callbacks.base={data:d,opt:o};},
    renderEventLog(n,d){callbacks.events=d;},
    renderContacts(n,d,o,cb){callbacks.contacts={data:d,offers:o,cb};},
    renderNpcQueue(n,d,cb){callbacks.queue={data:d,cb};}, renderMachineZone(n,d){callbacks.machines=d;},
    renderWorldPicker(n,d,cb){callbacks.worlds={data:d,cb};}, renderLootClaim(n,i,cb){callbacks.loot={items:i,cb};},
    renderReceivables(n,d,o){callbacks.receivables={data:d,o};},
    renderIntelBoard(n,d){callbacks.intel=d;}
  };
  window.WastelandUI = ui;
  const math = Object.create(Math);
  math.random = rnd || Math.random;
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of modules) vm.runInContext(
    fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  if (!window.WastelandShop.enter()) throw new Error('enter failed');
  return {
    window, values, nodes, callbacks,
    core: () => window.WastelandCore,
    state: () => window.WastelandShop.getState(),
    endDay(){ const b = nodes.get('wl-end-day-btn'); if (b && b.onclick) b.onclick(); }
  };
}

/* 可控随机源：seq 是固定序列，用完就重复最后一个值。
 *
 * 用法两种：
 *   rndSeq([...])  —— 精确控制「哪一次判定拿到哪个数」
 *   rndSeq([])     —— 恒返回 fallback（默认 0.9，躲开绝大多数判定） */
function rndSeq(seq, fallback) {
  let i = 0;
  const fb = fallback === undefined ? 0.9 : fallback;
  return function () {
    if (!seq.length) return fb;
    const v = seq[Math.min(i, seq.length - 1)];
    i++;
    return v;
  };
}

/* 把一批货放进仓库 —— **逐个找空位**，不按固定坐标硬摆。
 *
 * 造完货立刻**显式改写 id**：`_uid()` 依赖 Math.random + Date.now，
 * 随机源一旦被接管，多件货可能拿到同一个 id 而互相覆盖。
 * 这里用 probe_N 强制唯一，与随机源彻底解耦。 */
function stockWarehouse(st, core, specs) {
  const placed = [];
  specs.forEach(function (spec, idx) {
    const it = core.createItem(spec.sku, { quality: spec.quality || 3 });
    /* 绕开 _uid 的撞号：id 必须唯一，否则 grid.items 互相覆盖。 */
    it.id = 'probe_' + idx + '_' + spec.sku;
    let ok = false;
    for (let r = 0; r < st.grid.rows && !ok; r++) {
      for (let c = 0; c < st.grid.cols && !ok; c++) {
        if (core.canPlace(st.grid, it, c, r)) {
          core.place(st.grid, it, c, r);
          ok = true;
        }
      }
    }
    if (!ok) throw new Error('摆不下：' + spec.sku);
    placed.push(it);
  });
  return placed;
}

/* 造一个「仓库里有指定几件货 + 安保等级为 lv」的存档。 */
function scene(s, lv, specs) {
  const st = s.state();
  const core = s.core();
  st.baseState.fixedSlots.power = { installed: true, level: 1, fuel: 999 };
  st.baseState.fixedSlots.security = { installed: true, level: lv };
  Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
  const placed = stockWarehouse(st, core, specs);
  st.todayNPCs = [];
  st.orders = [];
  st.dispatches = [];
  st.counterState = { slots: new Array(32).fill(null), npcId: null, phase: 'idle',
    npc: null, offer: null, attitude: 1.0 };
  st._counterItems = {};
  st.gameOver = null;
  st.gold = 100000;
  s.values.set(SAVE_KEY, JSON.stringify(st));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
  /* 摆了几件必须跟预期一致 —— 不一致说明场景本身有问题。 */
  const got = Object.keys(s2.state().grid.items).length;
  if (got !== placed.length) {
    throw new Error('仓库里只有 ' + got + ' 件，预期 ' + placed.length + ' 件');
  }
  return s2;
}

/* 失窃判定在 endDay 里的位置：先扣电、再判失窃。
 * 所以只要随机序列足够长，用一个「小于任何失窃概率」的值就能稳定触发。
 * 0.00 保证触发（theftChance 最小 0.01）。 */
function theftTriggerRnd() {
  return rndSeq([0.9, 0.9, 0.0]);
}

const WAREHOUSE = [
  { sku: 'water_cup',        quality: 1 },   // ¤3
  { sku: 'iron_ingot_1kg',   quality: 3 },   // ¤20
  { sku: 'canned_meat',      quality: 3 },   // ¤25
  { sku: 'fuel_jerrycan_5l', quality: 5 },   // ¤90
  { sku: 'circuit_board',    quality: 5 }    // ¤130
];

function marketSum(st, core) {
  let sum = 0;
  Object.keys(st.grid.items || {}).forEach(function (id) {
    sum += core.computePrice(st.market, st.grid.items[id].item);
  });
  return sum;
}

console.log('══ 探针 1：失窃概率随安保等级递减吗？（实测 400 次/档）══');
{
  const TRIALS = 400;
  [0, 1, 2, 3].forEach(function (lv) {
    let hits = 0;
    for (let t = 0; t < TRIALS; t++) {
      /* 每个 trial 用一个**恒定但可区分**的随机源：
       * 恒定 0.5 时，LV0/1/2 的 theftChance 都 > 0.5 会误判，
       * 所以这里按 trial 铺开一批落在 [0,1) 的定值，
       * 让「触发」的次数直接等于 chance 的量级。 */
      const s = createSession(undefined, rndSeq([]));
      const s2 = scene(s, lv, WAREHOUSE);
      /* 让随机源变成「第 t 次 trial 用 t/TRIALS 这个定值」——
       * 失窃判定抽到的那一个数若小于 theftChance 就触发。 */
      s2.rnd = null;
      /* 重建一个会话，这次把定值随机源装进去。 */
      const s3 = createSession(undefined, rndSeq([]));
      const st3 = s3.state();
      st3.baseState.fixedSlots.power = { installed: true, level: 1, fuel: 999 };
      st3.baseState.fixedSlots.security = { installed: true, level: lv };
      Object.keys(st3.grid.items || {}).forEach(function (id) { st3.grid && s3.core().remove(st3.grid, id); });
      stockWarehouse(st3, s3.core(), WAREHOUSE);
      s3.values.set(SAVE_KEY, JSON.stringify(st3));
      const s4 = createSession({[SAVE_KEY]: s3.values.get(SAVE_KEY)},
        rndSeq([ (t + 0.5) / TRIALS ]));
      s4.endDay();
      const ev = (s4.state().todayEvents || []).filter(function (e) { return e.type === 'theft'; });
      if (ev.length) hits++;
    }
    const expected = Math.max(0.01, 0.10 - 0.03 * lv);
    const got = hits / TRIALS;
    console.log('  LV' + lv + '  实测 ' + (got * 100).toFixed(1) +
      '%   契约值 ' + (expected * 100).toFixed(1) + '%' +
      (Math.abs(got - expected) < 0.03 ? '   ✓' : '   ✗ 偏离'));
  });
}

console.log('\n══ 探针 2：一次失窃的**损失**随安保等级变化吗？（强制触发）══');
{
  [0, 1, 2, 3].forEach(function (lv) {
    const s = createSession(undefined, rndSeq([]));
    const s2 = scene(s, lv, WAREHOUSE);
    const core = s2.core();
    const before = s2.state();
    const beforeSum = marketSum(before, core);
    const beforeNames = Object.keys(before.grid.items).map(function (id) {
      return before.grid.items[id].item.name;
    });
    /* 造一个会触发失窃的会话。 */
    const s3 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, theftTriggerRnd());
    s3.endDay();
    const after = s3.state();
    const afterSum = marketSum(after, core);
    const ev = (after.todayEvents || []).filter(function (e) { return e.type === 'theft'; });
    console.log('  LV' + lv + '  失窃前市值 ¤' + beforeSum +
      '  失窃后 ¤' + afterSum +
      '  损失 ¤' + (beforeSum - afterSum));
    console.log('        失窃前：' + beforeNames.join('、'));
    if (ev.length) console.log('        事件：' + ev[0].desc);
  });
}

console.log('\n══ 探针 3：升安保到底能不能少亏钱？（同一批货、同一颗随机数）══');
{
  const losses = {};
  [0, 1, 2, 3].forEach(function (lv) {
    const s = createSession(undefined, rndSeq([]));
    const s2 = scene(s, lv, WAREHOUSE);
    const core = s2.core();
    const beforeSum = marketSum(s2.state(), core);
    const s3 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, theftTriggerRnd());
    s3.endDay();
    losses[lv] = beforeSum - marketSum(s3.state(), core);
  });
  console.log('  LV0 损失 ¤' + losses[0]);
  console.log('  LV1 损失 ¤' + losses[1]);
  console.log('  LV2 损失 ¤' + losses[2]);
  console.log('  LV3 损失 ¤' + losses[3]);
  const allSame = losses[0] === losses[1] && losses[1] === losses[2] && losses[2] === losses[3];
  console.log('  → ' + (allSame
    ? '四个等级的损失**完全相同**：「与损失」这一半契约是空的（安保只降概率，不降损失）'
    : '损失随等级变化'));
}

console.log('\n══ 探针 4：安保 LV3 时偷走的是不是最便宜的那件？══');
{
  const s = createSession(undefined, rndSeq([]));
  const s2 = scene(s, 3, WAREHOUSE);
  const core = s2.core();
  const before = s2.state();
  const rows = Object.keys(before.grid.items).map(function (id) {
    const it = before.grid.items[id].item;
    return it.name + ' ¤' + core.computePrice(before.market, it);
  });
  const s3 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, theftTriggerRnd());
  s3.endDay();
  const after = s3.state();
  const ev = (after.todayEvents || []).filter(function (e) { return e.type === 'theft'; });
  console.log('  失窃前：' + rows.join(' / '));
  console.log('  失窃后剩下：' + Object.keys(after.grid.items).map(function (id) {
    return after.grid.items[id].item.name;
  }).join('、'));
  if (ev.length) console.log('  事件：' + ev[0].desc);
}

console.log('\n══ 探针 5：仓库只有 1 件货时会被偷吗？（契约说「绝不动最后一件货」）══');
{
  const s = createSession(undefined, rndSeq([]));
  const s2 = scene(s, 0, [{ sku: 'circuit_board', quality: 5 }]);
  const s3 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, theftTriggerRnd());
  s3.endDay();
  const after = s3.state();
  const ev = (after.todayEvents || []).filter(function (e) { return e.type === 'theft'; });
  console.log('  剩 ' + Object.keys(after.grid.items).length + ' 件' +
    (ev.length ? '  事件：' + ev[0].desc : '  （没触发失窃）'));
}
