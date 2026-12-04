require('./lib/test-read-gate.cjs');
/* 界门交易 · 总体声誉后果契约回归（缺陷 D62）
 *
 * ── D62：总体声誉是一根只进不出的棘轮 ─────────────────────────
 *
 * D61 把「分阵营声望」的棘轮拆掉了（阵营声望现在会真的变负）。
 * 顺手复查它旁边那个总开关 —— `state.reputation.overall` ——
 * 发现的是同一个病的另一副面孔。
 *
 * 全仓查下来，`reputation.overall` 是：
 *
 *   · 初始化为 0
 *   · 被**五个地方**写：
 *       正常成交      +2
 *       假货当场翻脸  -5
 *       假货延迟追责  -5
 *       房租违约      -10
 *       欠条违约      -risk
 *   · 被**一个地方**读：
 *       _refreshContacts 里的人脉解锁门槛 `rep >= def.minRep`
 *
 * 而那道门槛全是**正数**：10 / 15 / 20 / 25。
 *
 * 于是负声誉是**死维度**：
 *
 *   · 掉到 -5   → 没有任何门槛会因此关闭（门槛都 ≥ 10）
 *   · 掉到 -100 → 没有任何门槛会因此关闭
 *   · 而且 `if (contact.unlocked) return;` —— 解锁是**一次性**的，
 *     掉了也关不上
 *
 * 结论：**总体声誉的负区间完全没有后果。**
 * 那些 -5 / -10 / -risk 全是「白扣」——
 * 玩家只丢了一个屏幕上的数字，出价、态度、需求、租金、欠条、
 * 结局判定，一样都不动。
 *
 * 探针实证（tools/probe/overall-rep-consequence.cjs）：
 *   rep = 0 / -10 / -50 / -100 十个字段逐项比对，
 *   十个字段**全部逐字相同**。声誉为负 = 声誉为零。
 *
 * ── 修法：把总体声誉接进柜台出价 ────────────────────────────
 *
 * 语义上本来就该这样：**没人愿意跟名声烂的人做生意。**
 *
 * 系数表在 NPC 层（NPC.reputationFactor），纯查表，不抽随机数：
 *
 *   overall ≥   0  →  ×1.00
 *   overall ≥ -20  →  ×0.95
 *   overall ≥ -40  →  ×0.90
 *   overall ≥ -60  →  ×0.85
 *   overall ≥ -80  →  ×0.80
 *   否则        →  ×0.75   （地板）
 *
 * 两条设计约束：
 *
 *   一、**正声誉不加价**。
 *      正声誉的回报是「人脉解锁」，已经写在门槛里了。
 *      如果这里再加成 1.05，就会出现一条套利链：
 *      刷声誉 → 出价更高 → 赚更多 → 声誉更高。
 *      而且这张表要防的正是「负区间的后果」，不是「给正区间开新玩法」。
 *
 *   二、**表的顺序是契约的一部分**。
 *      查表取第一个命中的档，所以表必须按 min 从大到小排。
 *      排反了会静默取错档 —— 详见 NPC.reputationFactor 的注释。
 *      这个坑测不出来（只断言「负数 < 零」的话两种排法都过），
 *      所以本套件**显式断言表的顺序**和**单调性**。
 *
 * 这个套件守八件事：
 *   一、系数表结构完整、且顺序正确（min 从大到小）
 *   二、系数单调不增，且有地板（不会压到 0）
 *   三、非负声誉系数恒为 1.00（不给正区间开套利）
 *   四、柜台出价真的受声誉影响（负声誉压价）
 *   五、正声誉的出价与基线**完全一致**（不许偷偷加价）
 *   六、声誉系数被记在柜台上，界面看得见因果
 *   七、声望板 / 柜台 / 兜底渲染三处都看得见后果
 *   八、存档迁移后系数不丢、旧档不崩
 *
 * 用法：node tests/rep-consequence-contract.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

let passed = 0, failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name);
    console.log('    ' + (e && e.message ? e.message : e));
    if (e && e.stack) {
      console.log('    ' + e.stack.split('\n').slice(1, 4).join('\n    '));
    }
  }
}

/* ══════════════════════════════════════════════════════════
 * 沙箱
 * ══════════════════════════════════════════════════════════*/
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
const modules = ['wasteland-core','wasteland-npc','wasteland-shop'];
/* 渲染要用**真的** UI 模块 —— 声望板和柜台是玩家实际盯着看的那两块界面，
 * 测它必须用真的渲染函数，不是 mock 出来的空壳。 */
const renderModules = ['wasteland-core','wasteland-npc','wasteland-ui','wasteland-shop'];

function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const DEFAULT_SEED = 0x5eed1e;

function createSession(seed, rnd, moduleList) {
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
    renderGrid(n,d,cb){callbacks.grid=cb;callbacks.gridData=d;},
    renderCounter(n,d,cb){callbacks.counter=cb;callbacks.counterData=d;},
    renderMarketBoard(n,d){callbacks.market=d;},
    renderItemDetail(n,d,cb,skill,price,rot,app,reappraise,opts){
      callbacks.detail={item:d,skill:skill,price:price,onAppraise:app,onReappraise:reappraise,opts:opts};},
    renderAuction(n,d,cb){callbacks.auction={data:d,cb};},
    renderMarketTicker(){}, renderBaseView(n,d,cb,o){callbacks.base=d;callbacks.baseOpts=o;},
    renderEventLog(n,d,a){callbacks.events=d;callbacks.archive=a;},
    renderContacts(n,d,o,cb){callbacks.contacts={data:d,offers:o,cb};},
    renderNpcQueue(n,d,cb){callbacks.queue={data:d,cb};},
    renderMachineZone(n,d){callbacks.machines=d;},
    renderDispatchPanel(n,d,cb){callbacks.dispatch=d;},
    renderWorldPicker(n,d,cb){callbacks.worlds={data:d,cb};},
    renderLootClaim(n,i,cb){callbacks.loot={items:i,cb};},
    renderReceivables(n,d,o){callbacks.receivables={data:d,opts:o};},
    renderIntelBoard(n,d){callbacks.intel=d;},
    renderReputation(n,d){callbacks.reputation=d;}
  };
  window.WastelandUI = ui;
  const math = Object.create(Math);
  math.random = rnd || makeRnd(DEFAULT_SEED);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of (moduleList || modules)) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks, rnd: math.random,
    renderSession: !!(moduleList && moduleList.indexOf('wasteland-ui') >= 0),
    core(){ return window.WastelandCore; },
    npc(){ return window.WastelandNPC; },
    state(){ return window.WastelandShop.getState(); }
  };
}

/* getState() 是深拷贝 —— 要改活状态只能写存档再重载 */
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd,
    s.renderSession ? renderModules : modules);
}

/* 放一件货进仓库。返回那件货的 id。 */
function stockOne(st, core, skuId, opts) {
  const o = opts || {};
  const item = core.createItem(skuId, {
    quality: o.quality == null ? 3 : o.quality,
    genuine: o.genuine == null ? true : o.genuine,
    origin: o.origin || 'trade',
    appraised: o.appraised,
    appraisal: o.appraisal
  });
  for (let row = 0; row < st.grid.rows; row++) {
    for (let col = 0; col < st.grid.cols; col++) {
      if (core.canPlace(st.grid, item, col, row)) {
        core.place(st.grid, item, col, row);
        return item.id;
      }
    }
  }
  return null;
}

/* 造一位商旅 */
function makeNpc(id, name, tags, extra) {
  const npc = {
    id, name, label:'测试', role:'scavenger', faction:'拾荒者群', icon:'🏗',
    premium: 1.0, budget: 1000000, attitude: 1.0, tags: tags || [],
    wants: [{category:'material', qty:1}], excludeCategories: [], wantAged: false,
    activated:false, dispatched:false, offers:[]
  };
  if (extra) Object.keys(extra).forEach(function (k) { npc[k] = extra[k]; });
  return npc;
}

/* ══════════════════════════════════════════════════════════
 * 场景
 * ══════════════════════════════════════════════════════════*/

/* 造一份存档：指定总体声誉 + 一件货 + 一位商旅 */
function buildSave(overall, extra) {
  const s = createSession(undefined, makeRnd(DEFAULT_SEED));
  const live = s.state();
  live.gold = 1000000;
  live.reputation = live.reputation || {};
  live.reputation.overall = overall;
  const core = s.core();
  Object.keys(live.grid.items || {}).forEach(function (id) { core.remove(live.grid, id); });
  stockOne(live, core, 'iron_ingot_1kg', {quality:3, genuine:true});
  live.todayNPCs = [makeNpc('npc_A', 'A商旅', [])];
  if (extra) extra(live);
  return live;
}

/* 用指定存档开一个会话（可选带真 UI） */
function sessionWith(save, withUI) {
  return createSession({[SAVE_KEY]: JSON.stringify(save)},
    makeRnd(DEFAULT_SEED), withUI ? renderModules : modules);
}

/* 放货上柜台，返回出价（**不**确认成交 —— 确认会把柜台清空） */
function offerAt(save) {
  const s = sessionWith(save);
  s.nodes.get('wl-switch-shop').onclick();
  s.callbacks.queue.cb.onActivate('npc_A');
  const items = s.state().grid.items || {};
  const itemId = items[Object.keys(items)[0]].item.id;
  s.callbacks.counter.onSlotDrop({itemId: itemId, slotIdx: 0});
  return s.state().counterState.offer;
}

/* ══════════════════════════════════════════════════════════
 * 一、系数表结构完整，且顺序正确
 * ══════════════════════════════════════════════════════════*/
test('D62-01 NPC 层导出 REP_FACTOR_TABLE 和 reputationFactor', function () {
  const s = sessionWith(buildSave(0));
  const npc = s.npc();
  assert.ok(npc, 'WastelandNPC 应该存在');
  assert.ok(Array.isArray(npc.REP_FACTOR_TABLE), 'REP_FACTOR_TABLE 应该是数组');
  assert.equal(typeof npc.reputationFactor, 'function', 'reputationFactor 应该是函数');
});

test('D62-02 系数表每档都有 min 和 factor，且 factor 在 (0, 1] 区间', function () {
  const s = sessionWith(buildSave(0));
  const table = s.npc().REP_FACTOR_TABLE;
  assert.ok(table.length >= 5, '至少要有 5 档才能覆盖负区间');
  table.forEach(function (row) {
    assert.equal(typeof row.min, 'number', '每档要有数字 min');
    assert.equal(typeof row.factor, 'number', '每档要有数字 factor');
    assert.ok(row.factor > 0 && row.factor <= 1, 'factor 必须落在 (0, 1]，档位 ' + row.min);
    assert.ok(Number.isFinite(row.factor), 'factor 不能是 NaN');
  });
});

test('D62-03 系数表按 min 从大到小排（查表取第一个命中档，顺序反了会静默取错档）', function () {
  const s = sessionWith(buildSave(0));
  const table = s.npc().REP_FACTOR_TABLE;
  for (let i = 1; i < table.length; i++) {
    assert.ok(table[i - 1].min > table[i].min,
      '表必须从大到小排：第 ' + i + ' 档 min=' + table[i].min +
      ' 不该大于前一档 min=' + table[i - 1].min);
  }
});

test('D62-04 系数表覆盖到 -100 及以下（负声誉不能有「查不到档」的死区）', function () {
  const s = sessionWith(buildSave(0));
  const table = s.npc().REP_FACTOR_TABLE;
  const minMin = Math.min.apply(null, table.map(function (r) { return r.min; }));
  assert.ok(minMin <= -100, '表必须覆盖到 -100 以下，最低档 min 应 ≤ -100，实际 ' + minMin);
});

/* ══════════════════════════════════════════════════════════
 * 二、系数单调不增，且有地板
 * ══════════════════════════════════════════════════════════*/
test('D62-05 reputationFactor 单调不增：名声越差，系数越低', function () {
  const s = sessionWith(buildSave(0));
  const f = s.npc().reputationFactor;
  const points = [-1, -5, -10, -20, -21, -30, -40, -41, -50, -60, -61, -80, -81, -100, -150];
  for (let i = 1; i < points.length; i++) {
    const hi = f(points[i - 1]), lo = f(points[i]);
    assert.ok(lo <= hi,
      'f(' + points[i] + ')=' + lo + ' 必须 ≤ f(' + points[i - 1] + ')=' + hi);
  }
});

test('D62-06 reputationFactor 有地板：再烂也压到 0.75 就停（不把玩家打死）', function () {
  const s = sessionWith(buildSave(0));
  const f = s.npc().reputationFactor;
  assert.ok(f(-100) > 0, 'f(-100) 必须 > 0');
  assert.ok(f(-9999) > 0, 'f(-9999) 必须 > 0');
  assert.ok(f(-9999) <= 1, '系数不能超过 1');
  assert.equal(f(-9999), f(-100), '地板档以下应该是同一个系数，不该继续跌');
});

test('D62-07 reputationFactor 对非负声誉恒返回 1.00（正区间不开套利）', function () {
  const s = sessionWith(buildSave(0));
  const f = s.npc().reputationFactor;
  [0, 1, 5, 30, 100, 9999].forEach(function (v) {
    assert.equal(f(v), 1.0, 'f(' + v + ') 必须恰好是 1.0');
  });
});

test('D62-08 reputationFactor 对非法输入兜底为 1.0（不崩、不白送折扣）', function () {
  const s = sessionWith(buildSave(0));
  const f = s.npc().reputationFactor;
  [undefined, null, NaN, 'abc', {}, []].forEach(function (v) {
    assert.equal(f(v), 1.0, 'f(' + String(v) + ') 必须兜底 1.0');
  });
});

test('D62-09 reputationFactor(-10) 落在 0.95 档，不能和 -100 同档', function () {
  const s = sessionWith(buildSave(0));
  const f = s.npc().reputationFactor;
  assert.equal(f(-10), 0.95, '-10 属于 [-20, 0) 档');
  assert.equal(f(-100), 0.75, '-100 属于地板档');
  assert.notEqual(f(-10), f(-100), '掉一点点名声和掉到底不能压得一样狠');
});

/* ══════════════════════════════════════════════════════════
 * 三、柜台出价真的受声誉影响
 * ══════════════════════════════════════════════════════════*/
test('D62-10 负声誉压价：rep=-50 的出价低于 rep=0', function () {
  const base = offerAt(buildSave(0));
  const neg  = offerAt(buildSave(-50));
  assert.ok(base > 0 && neg > 0, '两次出价都必须有效（正数），实际 ' + base + ' / ' + neg);
  assert.ok(neg < base, 'rep=-50 的出价必须低于 rep=0：' + neg + ' < ' + base);
});

test('D62-11 压价随声誉单调下降：0 > -10 > -50 > -100', function () {
  const offers = [0, -10, -50, -100].map(function (o) { return offerAt(buildSave(o)); });
  offers.forEach(function (o) { assert.ok(o > 0, '出价必须有效，实际 ' + o); });
  for (let i = 1; i < offers.length; i++) {
    assert.ok(offers[i] < offers[i - 1],
      '出价必须随声誉单调下降，实际 ' + offers.join(' → '));
  }
});

test('D62-12 压价幅度大致对应系数：-100 时约剩 75%', function () {
  const base = offerAt(buildSave(0));
  const neg  = offerAt(buildSave(-100));
  const ratio = neg / base;
  assert.ok(ratio > 0.70 && ratio < 0.80,
    'rep=-100 时出价应约为基线的 75%，实际比例 ' + ratio.toFixed(3));
});

test('D62-13 正声誉的出价与 rep=0 完全一致（不许偷偷加价）', function () {
  const base = offerAt(buildSave(0));
  const pos  = offerAt(buildSave(30));
  assert.equal(pos, base, '正声誉必须与基线出价逐分相同，不能有加价套利');
});

/* ══════════════════════════════════════════════════════════
 * 四、声誉系数被记在柜台上
 * ══════════════════════════════════════════════════════════*/
test('D62-14 声誉系数被记在柜台上（cs.repFactor），界面才有东西可显示', function () {
  const s = sessionWith(buildSave(-50));
  s.nodes.get('wl-switch-shop').onclick();
  s.callbacks.queue.cb.onActivate('npc_A');
  const items = s.state().grid.items || {};
  s.callbacks.counter.onSlotDrop({itemId: items[Object.keys(items)[0]].item.id, slotIdx: 0});
  const cs = s.state().counterState;
  assert.equal(Number.isFinite(cs.repFactor), true, 'cs.repFactor 必须是有限数字');
  assert.ok(cs.repFactor < 1, 'rep=-50 时 cs.repFactor 必须 < 1，实际 ' + cs.repFactor);
  assert.equal(cs.repFactor, 0.85, 'rep=-50 属于 [-60, -40) 档');
});

test('D62-15 正声誉时 cs.repFactor 恒为 1.0', function () {
  const s = sessionWith(buildSave(30));
  s.nodes.get('wl-switch-shop').onclick();
  s.callbacks.queue.cb.onActivate('npc_A');
  const items = s.state().grid.items || {};
  s.callbacks.counter.onSlotDrop({itemId: items[Object.keys(items)[0]].item.id, slotIdx: 0});
  const cs = s.state().counterState;
  assert.equal(cs.repFactor, 1.0, '正声誉时 cs.repFactor 必须是 1.0');
});

test('D62-16 声誉系数在柜台清空时被复位（下一位商旅不继承上一位的系数）', function () {
  const s = sessionWith(buildSave(-50));
  s.nodes.get('wl-switch-shop').onclick();
  s.callbacks.queue.cb.onActivate('npc_A');
  const items = s.state().grid.items || {};
  s.callbacks.counter.onSlotDrop({itemId: items[Object.keys(items)[0]].item.id, slotIdx: 0});
  assert.ok(s.state().counterState.repFactor < 1, '上台后系数应该已经生效');
  s.callbacks.counter.onReject();
  assert.equal(s.state().counterState.repFactor, 1.0,
    '柜台清空后 cs.repFactor 必须复位为 1.0');
});

test('D62-16b 系数必须在**每次出价**时重算（上台那一刻的快照不算数）', function () {
  /* 缺陷 D62 的接线要求是「每次算价都按**当前**声望」，
   * 不是「商旅上台那一刻的快照」。
   *
   * 如果只在 activateNpc 里赋值一次，那么：
   *   上台时声誉 -10 → 系数 0.95
   *   上台后因为别的机制掉到 -80 → 系数该是 0.80
   * 但快照还停在 0.95 —— 玩家白掉了一档声誉。
   *
   * 这条也守着 evaluateCounterOffer 里的那次赋值 ——
   * 少了它，系数就永远是上台那一刻的旧值。 */
  const s = sessionWith(buildSave(-10));
  s.nodes.get('wl-switch-shop').onclick();
  s.callbacks.queue.cb.onActivate('npc_A');
  assert.equal(s.state().counterState.repFactor, 0.95,
    '上台时声誉 -10，系数应是 0.95');

  /* 上台之后声誉掉到 -80 —— 改存档再重载 */
  const live = s.state();
  live.reputation.overall = -80;
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = sessionWith(live);
  s2.nodes.get('wl-switch-shop').onclick();
  s2.callbacks.queue.cb.onActivate('npc_A');
  const items = s2.state().grid.items || {};
  s2.callbacks.counter.onSlotDrop({itemId: items[Object.keys(items)[0]].item.id, slotIdx: 0});
  assert.equal(s2.state().counterState.repFactor, 0.80,
    '声誉掉到 -80 后出价时的系数必须是 0.80，不是上台时的 0.95 快照');
});

/* ══════════════════════════════════════════════════════════
 * 五、界面看得见因果（真渲染）
 * ══════════════════════════════════════════════════════════*/
function collectText(node) {
  const texts = [];
  (function walk(n) {
    if (!n) return;
    if (n.className) texts.push('[' + n.className + ']');
    if (n.textContent) texts.push(n.textContent);
    (n.children || []).forEach(walk);
  })(node);
  return texts.join(' | ');
}

function findByClass(node, cls) {
  const out = [];
  (function walk(n) {
    if (!n) return;
    if (n.className && String(n.className).split(/\s+/).indexOf(cls) >= 0) out.push(n);
    (n.children || []).forEach(walk);
  })(node);
  return out;
}

test('D62-17 真渲染：柜台必须显示「压价」提示，并写出系数', function () {
  const s = sessionWith(buildSave(-50), true);
  /* 真 UI 会话里，商店的 render() 会自己调 UI.renderCounter。
   * 但「上台 + 摆货」需要走真界面的按钮，链条太长 ——
   * 这里直接喂一份柜台状态给真的 renderCounter，
   * 测的是**渲染函数本身**：它认不认 repFactor、说不说后果。 */
  const live = s.state();
  live.counterState.npcId = 'npc_A';
  live.counterState.npc = live.todayNPCs[0];
  live.counterState.phase = 'active';
  live.counterState.repFactor = 0.85;
  live.counterState.slots = live.counterState.slots.map(function (v, i) {
    return i === 0 ? 'item_1' : v;
  });
  const counterEl = s.nodes.get('wl-counter');
  s.window.WastelandUI.renderCounter(counterEl, live.counterState, {});
  const nodes = findByClass(counterEl, 'wl-counter-hint--bad');
  assert.ok(nodes.length >= 1, '柜台必须渲染出 .wl-counter-hint--bad');
  const txt = collectText(nodes[0]);
  assert.ok(/0\.85/.test(txt), '提示里必须写出系数 0.85，实际：' + txt);
  assert.ok(/名声/.test(txt), '提示里必须说明是名声的问题，实际：' + txt);
});

test('D62-18 真渲染：正声誉时柜台不显示压价提示', function () {
  const s = sessionWith(buildSave(30), true);
  const live = s.state();
  live.counterState.npcId = 'npc_A';
  live.counterState.npc = live.todayNPCs[0];
  live.counterState.phase = 'active';
  live.counterState.repFactor = 1.0;
  const counterEl = s.nodes.get('wl-counter');
  s.window.WastelandUI.renderCounter(counterEl, live.counterState, {});
  const nodes = findByClass(counterEl, 'wl-counter-hint--bad');
  assert.equal(nodes.length, 0, '正声誉时不该出现压价提示');
});

test('D62-19 真渲染：声望板在总体声誉为负时必须说明它会压价', function () {
  const s = sessionWith(buildSave(-50), true);
  const board = s.nodes.get('wl-reputation');
  s.window.WastelandUI.renderReputation(board, s.state().reputation);
  const nodes = findByClass(board, 'wl-reputation-note');
  assert.ok(nodes.length >= 1, '声望板必须渲染出 .wl-reputation-note');
  const txt = collectText(nodes[0]);
  assert.ok(/0\.85/.test(txt), '声望板必须写出系数 0.85，实际：' + txt);
  assert.ok(/压价/.test(txt), '声望板必须说明后果是压价，实际：' + txt);
});

test('D62-20 真渲染：声望板在总体声誉非负时不显示压价说明', function () {
  const s = sessionWith(buildSave(30), true);
  const board = s.nodes.get('wl-reputation');
  s.window.WastelandUI.renderReputation(board, s.state().reputation);
  const nodes = findByClass(board, 'wl-reputation-note');
  assert.equal(nodes.length, 0, '正声誉时声望板不该出现压价说明');
});

test('D62-21 兜底渲染（没有 UI 模块时）也必须显示压价后果', function () {
  /* 商店在缺 UI 模块时走 _renderCounterFallback。
   * 如果兜底路径不显示后果，玩家在某些载入方式下就看不到原因。 */
  const src = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
  const i = src.indexOf('function _renderCounterFallback');
  assert.ok(i > 0, '找不��� _renderCounterFallback');
  const fn = src.slice(i, i + 4000);
  assert.ok(/repFactor/.test(fn), '兜底渲染没读 repFactor');
  assert.ok(/压价|声誉/.test(fn), '兜底渲染没说明压价后果');
});

test('D62-21b 真跑兜底渲染：没有 renderCounter 时也必须写出压价系数', function () {
  /* 上一条是静态检查（源码里有没有那个词）。
   * 这条走**真的**兜底路径 —— 把 mock UI 的 renderCounter 摘掉，
   * 让商店自己走 _renderCounterFallback，
   * 然后检查真的 DOM 里有没有压价提示。
   *
   * 只做静态检查的话，「读了 repFactor 但没写进文本」照样过。 */
  const s = sessionWith(buildSave(-50));
  /* 摘掉 renderCounter —— 商店会掉进 fallback 分支 */
  delete s.window.WastelandUI.renderCounter;
  s.nodes.get('wl-switch-shop').onclick();
  s.callbacks.queue.cb.onActivate('npc_A');
  const items = s.state().grid.items || {};
  s.callbacks.counter.onSlotDrop({itemId: items[Object.keys(items)[0]].item.id, slotIdx: 0});
  const counterEl = s.nodes.get('wl-counter');
  const txt = collectText(counterEl);
  assert.ok(/压价/.test(txt), '兜底渲染没显示压价后果，实际：' + txt);
  assert.ok(/0\.85/.test(txt), '兜底渲染必须写出系数 0.85，实际：' + txt);
});

test('D62-22 兜底渲染必须真的有可见文本（不能只算不算）', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
  const i = src.indexOf('function _renderCounterFallback');
  const fn = src.slice(i, i + 4000);
  /* 必须把系数写进文本里（toFixed 之类），不是只做条件判断 */
  assert.ok(/repFactor[^;]{0,120}toFixed/.test(fn) || /toFixed[^;]{0,120}repFactor/.test(fn),
    '兜底渲染没有把系数写进可见文本');
});

/* ══════════════════════════════════════════════════════════
 * 六、样式
 * ══════════════════════════════════════════════════════════*/
test('D62-23 压价提示和声望说明都必须有样式（没样式的提示等于没画）', function () {
  const css = fs.readFileSync(path.join(root,'src','wasteland-shop.css'),'utf8');
  assert.ok(/\.wl-counter-hint--bad\b/.test(css), '压价提示没有样式');
  assert.ok(/\.wl-reputation-note\b/.test(css), '声望说明没有样式');
});

/* ══════════════════════════════════════════════════════════
 * 七、存档迁移
 * ══════════════════════════════════════════════════════════*/
test('D62-24 旧存档（没有 counterState.repFactor）迁移后不崩，且系数正确', function () {
  const save = buildSave(-50);
  delete save.counterState.repFactor;
  const s = sessionWith(save);
  const cs = s.state().counterState;
  assert.ok(cs, 'counterState 必须存在');
  assert.equal(Number.isFinite(cs.repFactor), true, '迁移后 repFactor 必须是有限数字');
  assert.ok(cs.repFactor >= 0.75 && cs.repFactor <= 1.0, '迁移后系数应在合理范围，实际 ' + cs.repFactor);
});

test('D62-25 旧存档迁移后，柜台出价也会受声誉影响', function () {
  const save = buildSave(-50);
  delete save.counterState.repFactor;
  const s = sessionWith(save);
  s.nodes.get('wl-switch-shop').onclick();
  s.callbacks.queue.cb.onActivate('npc_A');
  const items = s.state().grid.items || {};
  s.callbacks.counter.onSlotDrop({itemId: items[Object.keys(items)[0]].item.id, slotIdx: 0});
  const offer = s.state().counterState.offer;
  const base = offerAt(buildSave(0));
  assert.ok(offer > 0, '出价必须有效，实际 ' + offer);
  assert.ok(offer < base, '迁移后的存档也要被声誉压价：' + offer + ' < ' + base);
});

test('D62-26 正声誉的旧存档迁移后，系数仍是 1.0（不许凭空给折扣）', function () {
  const save = buildSave(30);
  delete save.counterState.repFactor;
  const s = sessionWith(save);
  assert.equal(s.state().counterState.repFactor, 1.0,
    '正声誉迁移后系数必须是 1.0，不能凭空打折');
});

/* ══════════════════════════════════════════════════════════
 * 收尾
 * ══════════════════════════════════════════════════════════*/
console.log('\n' + (failed ? 'FAILED ' : 'OK ') + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
