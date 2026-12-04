require('./lib/test-read-gate.cjs');
/* 界门交易行 · 分期付款应收账契约回归（缺陷 D60）
 *
 * ── D60：欠条是假的 ────────────────────────────────────────────────
 *
 * 缺陷 D58 给「分期付款」这个标签接上了后果：
 *   · 当场只付六成；
 *   · 四成记进 state.receivables；
 *   · 三天后回收。
 *
 * 接上之后暴露出三个洞：
 *
 * 【洞一：注释里的风险是假的】
 *   三处注释都写着「到期不还要扣声望（-5）」、
 *   「欠条不是白送 —— 它是一笔**有风险**的现金」。
 *   可全仓**没有一行代码扣过**。
 *   到期结算的代码是：
 *     if (state.day + 1 >= rec.dueDay) { state.gold += rec.amount; }
 *   ——**无条件**收钱。
 *
 *   于是分期付款成了**没有代价的选项**：
 *   玩家永远选分期，因为分期严格优于全款
 *   （当场拿六成 + 三天后白拿四成 = 白赚 40% 的现金流）。
 *
 * 【洞二：欠条完全不可见】
 *   全仓搜「receivable」：shop.js 里有 8 处，**ui.js 里一处都没有**。
 *   玩家选了分期，当场拿到六成，剩下四成去哪了、
 *   什么时候到、稳不稳 —— 界面上一个字都没有。
 *
 * 【洞三：风险没有判据】
 *   要让欠条有风险，就得有一个**玩家能预判**的判据。
 *   不能掷骰子（玩家无法预判，就谈不上做决策）。
 *   现在用的是**玩家看得见的东西**：玩家在这个阵营的声望
 *   （右侧声望板随时能看）。
 *
 * 这个套件守五件事：
 *   一、欠条记下了风险等级与阵营
 *   二、风险等级由对方属性决定（不是随机数）
 *   三、风险为 0 → 必收；风险不为 0 且阵营声望为负 → 烂账 + 扣声望
 *   四、欠条在界面上看得见（金额 / 债主 / 风险 / 还剩几天）
 *   五、PRNG 流没被推后
 *
 * 用法：node tests/receivable-contract.cjs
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

/* ═══════════════════════════════════════════════════════════
 * 工具
 * ═══════════════════════════════════════════════════════════ */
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
    contains(v){return classes.has(v);},
    toggle(v,force){const en=force==null?!classes.has(v):!!force;if(en)classes.add(v);else classes.delete(v);
      node.className=[...classes].join(' ');return en;}
  };
  return node;
}
const modules = ['wasteland-core','wasteland-npc','wasteland-shop'];

/* 加载**真的** UI 模块的会话 —— 欠条板是玩家实际盯着看的那块界面，
 * 测它必须用真的渲染函数，不是 mock 出来的空壳。
 *
 * 分成两个会话是有原因的：
 * 真 UI 会覆盖掉 mock 的 renderNpcQueue，于是 mock 里那条
 * 「点商旅卡片上柜台」的链路就断了 —— 而逻辑测试要走的正是那条链路。
 * 所以：逻辑用 mock 会话，渲染用真 UI 会话。 */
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
    renderDispatchPanel(n,d,cb){callbacks.dispatch=d;callbacks.dispatchCb=cb;},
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
    window, values, nodes, callbacks, rnd: math.random, renderSession: !!(moduleList && moduleList.indexOf('wasteland-ui') >= 0),
    core(){ return window.WastelandCore; },
    npc(){ return window.WastelandNPC; },
    shop(){ return window.WastelandShop; },
    state(){ return window.WastelandShop.getState(); }
  };
}

/* getState() 是深拷贝 —— 要改活状态只能写存档再重载。 */
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd,
    s.renderSession ? renderModules : modules);
}

/* 放一件指定 SKU 的货进仓库。返回那件货的 id。 */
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

function makeNpc(id, name, tags, extra) {
  const npc = {
    id, name, label:'测试', role:'collector', faction:'废土商盟', icon:'🏗',
    premium: 1.0, budget: 1000000, attitude: 1.0, tags: tags || [],
    wants: [{category:'material', qty:1}], excludeCategories: [], wantAged: false,
    activated:false, dispatched:false, offers:[]
  };
  if (extra) Object.keys(extra).forEach(function (k) { npc[k] = extra[k]; });
  return npc;
}

/* 造一个会话：一位「分期付款」的商旅 + 仓库里一件货。 */
function buildScene(tags, extra) {
  let itemId = null;
  let s = createSession();
  s = rewrite(s, function (x) {
    x.gold = 1000000;
    const core = s.core();
    Object.keys(x.grid.items || {}).forEach(function (id) { core.remove(x.grid, id); });
    itemId = stockOne(x, core, 'iron_ingot_1kg', {quality: 3, genuine: true});
    x._savedDay = x.day;
    x.todayNPCs = [makeNpc('npc_A', '甲商旅', tags || ['分期付款'], extra)];
  });
  s.nodes.get('wl-switch-shop').onclick();
  return {s: s, itemId: itemId};
}

/* 走一次完整的分期成交，返回成交后的状态与欠条。 */
function sellOnInstallment(tags, extra) {
  const sc = buildScene(tags, extra);
  sc.s.callbacks.queue.cb.onActivate('npc_A');
  sc.s.callbacks.counter.onSlotDrop({itemId: sc.itemId, slotIdx: 0});
  sc.s.callbacks.counter.onConfirm();
  const st = sc.s.state();
  return {s: sc.s, state: st, rec: (st.receivables || [])[0] || null};
}

/* 结束今天 —— 走真实的按钮，不调内部函数。 */
function endDay(s) {
  const btn = s.nodes.get('wl-end-day-btn');
  if (btn && btn.onclick) btn.onclick();
  return s;
}

/* ═══════════════════════════════════════════════════════════
 * 一、欠条记下了风险等级与阵营
 * ═══════════════════════════════════════════════════════════ */
test('D60-01 分期成交必须记下一张欠条', function () {
  const r = sellOnInstallment();
  assert.ok(r.rec, '成交后没有生成欠条');
  assert.ok(r.rec.amount > 0, '欠条金额必须是正数');
});

test('D60-02 欠条必须记下风险等级（risk）', function () {
  const r = sellOnInstallment();
  assert.notEqual(r.rec.risk, undefined, '欠条没记风险等级 —— 到期时无从判罚');
  assert.equal(typeof r.rec.risk, 'number');
});

test('D60-03 欠条必须记下阵营（到期判定要用玩家看得见的声望）', function () {
  const r = sellOnInstallment();
  assert.ok(r.rec.faction, '欠条没记阵营 —— 风险判据用不了玩家看得见的声望');
});

test('D60-04 欠条必须记下债主 id（界面要显示是谁欠的）', function () {
  const r = sellOnInstallment();
  assert.equal(r.rec.npcId, 'npc_A');
  assert.equal(r.rec.npcName, '甲商旅');
});

test('D60-05 到期日必须是成交日 + 3', function () {
  const r = sellOnInstallment();
  assert.equal(r.rec.dueDay, r.state.day + 3);
});

/* ═══════════════════════════════════════════════════════════
 * 二、风险等级由对方属性决定（不是随机数）
 * ═══════════════════════════════════════════════════════════ */
test('D60-06 「不可靠」必须比「可靠」风险更高', function () {
  const bad = sellOnInstallment(['分期付款', '不可靠']).rec.risk;
  const good = sellOnInstallment(['分期付款', '可靠']).rec.risk;
  assert.ok(bad > good, '不可靠 ' + bad + ' 没有高于 可靠 ' + good);
});

test('D60-07 「势力代表」必须比「情报贩子」风险低', function () {
  const backed = sellOnInstallment(['分期付款', '势力代表']).rec.risk;
  const shady = sellOnInstallment(['分期付款', '情报贩子']).rec.risk;
  assert.ok(backed < shady, '势力代表 ' + backed + ' 没有低于 情报贩子 ' + shady);
});

test('D60-08 风险等级必须落在 0~8', function () {
  const r = sellOnInstallment(['分期付款', '不可靠', '情报贩子', '嗜酒', '冲动']);
  assert.ok(r.rec.risk >= 0 && r.rec.risk <= 8, '风险跑出 0~8：' + r.rec.risk);
});

test('D60-09 风险读法不许抽随机数（PRNG 契约 + 玩家可预判）', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
  const i = src.indexOf('function _receivableRisk');
  assert.ok(i > 0, '找不到 _receivableRisk');
  let depth = 0, end = i;
  for (let k = i; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
  }
  const fn = src.slice(i, end);
  assert.ok(!/Math\.random\s*\(/.test(fn),
    '风险等级抽了随机数 —— 玩家无法预判，就谈不上做决策');
});

test('D60-10 同样的标签必须给出同样的风险（确定性）', function () {
  const a = sellOnInstallment(['分期付款', '不可靠']).rec.risk;
  const b = sellOnInstallment(['分期付款', '不可靠']).rec.risk;
  assert.equal(a, b, '同样的标签给出不同风险');
});

/* ═══════════════════════════════════════════════════════════
 * 三、到期结算：必收 / 烂账
 * ═══════════════════════════════════════════════════════════ */
test('D60-11 风险为 0 的欠条到期必须全额收回', function () {
  /* 「可靠」把风险压到 0（_receivableRisk：不可靠 +4、可靠 -2、势力代表 -2）。
   * 「分期付款 + 可靠 + 势力代表」= 0 风险 → 必收，没有任何悬念。 */
  const r = sellOnInstallment(['分期付款', '可靠', '势力代表']);
  assert.equal(r.rec.risk, 0, '这个组合应该是 0 风险，实际 ' + r.rec.risk);
  let s = r.s;
  s = rewrite(s, function (x) {
    x.day = r.rec.dueDay - 1;
  });
  const goldBefore = s.state().gold;
  const repBefore = s.state().reputation.overall;
  s = endDay(s);
  const st = s.state();
  assert.equal(st.receivables.length, 0, '到期后欠条应该被结算掉');
  assert.equal(st.gold, goldBefore + r.rec.amount, '0 风险的欠条必须全额收回');
  assert.equal(st.reputation.overall, repBefore, '0 风险不该扣声望');
});

test('D60-12 风险为 0 时即使声望很差也必须收回', function () {
  /* 风险 0 = 对方信用良好 —— 判定不该被声望左右。
   * 这是「信用良好」这条线的意义：玩家能预判。 */
  const r = sellOnInstallment(['分期付款', '可靠', '势力代表']);
  assert.equal(r.rec.risk, 0);
  let s = r.s;
  s = rewrite(s, function (x) {
    if (!x.reputation) x.reputation = {overall: 0, factions: {}};
    x.reputation.factions[r.rec.faction] = -50;
    x.day = r.rec.dueDay - 1;
  });
  const goldBefore = s.state().gold;
  s = endDay(s);
  const st = s.state();
  assert.equal(st.gold, goldBefore + r.rec.amount,
    '0 风险的欠条不能因为声望差就烂账 —— 那就不叫「信用良好」');
});

test('D60-13 阵营声望为负 + 风险不为 0 → 到期必须烂账并扣声望', function () {
  const r = sellOnInstallment(['分期付款', '不可靠']);
  assert.ok(r.rec.risk > 0, '这个场景的风险必须是正的');
  /* 玩家在这个阵营名声很差 → 对方拖着不还。 */
  let s = r.s;
  s = rewrite(s, function (x) {
    if (!x.reputation) x.reputation = {overall: 0, factions: {}};
    x.reputation.factions[r.rec.faction] = -20;
    /* 把日子推到到期前夜 */
    x.day = r.rec.dueDay - 1;
  });
  const goldBefore = s.state().gold;
  const repBefore = s.state().reputation.overall;
  s = endDay(s);
  const st = s.state();
  assert.equal(st.receivables.length, 0, '到期后欠条应该被结算掉');
  assert.equal(st.gold, goldBefore, '烂账不该收进钱');
  assert.ok(st.reputation.overall < repBefore,
    '烂账必须扣声望：' + repBefore + ' → ' + st.reputation.overall);
});

test('D60-14 烂账必须记一条事件（玩家要看得见）', function () {
  const r = sellOnInstallment(['分期付款', '不可靠']);
  let s = r.s;
  s = rewrite(s, function (x) {
    if (!x.reputation) x.reputation = {overall: 0, factions: {}};
    x.reputation.factions[r.rec.faction] = -20;
    x.day = r.rec.dueDay - 1;
  });
  s = endDay(s);
  const events = s.state().todayEvents || [];
  const hit = events.some(function (e) { return e && e.type === 'receivable_default'; });
  assert.ok(hit, '烂账没有事件记录 —— 玩家看不到发生了什么');
});

test('D60-15 阵营声望不差 → 到期必须全额收回', function () {
  const r = sellOnInstallment(['分期付款', '不可靠']);
  let s = r.s;
  s = rewrite(s, function (x) {
    if (!x.reputation) x.reputation = {overall: 0, factions: {}};
    x.reputation.factions[r.rec.faction] = 10;
    x.day = r.rec.dueDay - 1;
  });
  const goldBefore = s.state().gold;
  const repBefore = s.state().reputation.overall;
  s = endDay(s);
  const st = s.state();
  assert.equal(st.receivables.length, 0);
  assert.equal(st.gold, goldBefore + r.rec.amount, '到期没收进尾款');
  assert.equal(st.reputation.overall, repBefore, '正常收回不该扣声望');
});

test('D60-16 未到期的欠条不许提前结算', function () {
  const r = sellOnInstallment(['分期付款']);
  let s = r.s;
  s = rewrite(s, function (x) { x.day = r.rec.dueDay - 3; });
  const goldBefore = s.state().gold;
  s = endDay(s);
  const st = s.state();
  assert.equal(st.receivables.length, 1, '没到期的欠条被提前结算了');
  assert.equal(st.gold, goldBefore, '没到期就收钱了');
});

test('D60-17 结算必须走 _settleReceivables（不许再各写一份）', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
  const i = src.indexOf('function _settleReceivables');
  assert.ok(i > 0, '找不到 _settleReceivables');
  const fn = src.slice(i, i + 4000);
  assert.ok(/state\.gold\s*\+=\s*rec\.amount/.test(fn),
    '_settleReceivables 必须真的收钱');
  assert.ok(/applyEffect\s*\(/.test(fn),
    '_settleReceivables 必须真的能扣声望');
});

test('D60-18 到期判定必须用「即将到来的那一天」（day + 1）', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
  const i = src.indexOf('function _settleReceivables');
  const fn = src.slice(i, i + 4000);
  assert.ok(/state\.day\s*\+\s*1\s*<\s*rec\.dueDay/.test(fn),
    '到期判定必须用 state.day + 1（否则每张欠条晚一天到期）');
});

/* ═══════════════════════════════════════════════════════════
 * 四、欠条在界面上看得见
 * ═══════════════════════════════════════════════════════════ */
test('D60-19 界面必须有欠条板（wl-receivables）', function () {
  const html = fs.readFileSync(path.join(root,'wasteland.html'),'utf8');
  assert.ok(/id="wl-receivables"/.test(html), 'HTML 里没有 wl-receivables');
});

test('D60-20 商店必须把欠条接到界面上', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
  assert.ok(/getElementById\('wl-receivables'\)/.test(src),
    '商店没有渲染欠条板');
  assert.ok(/UI\.renderReceivables\s*\(/.test(src),
    '商店没有调用 renderReceivables');
});

test('D60-21 界面必须拿到欠条数据（含金额/债主/风险）', function () {
  const r = sellOnInstallment();
  const cd = r.s.callbacks.receivables;
  assert.ok(cd, '界面没有拿到欠条数据');
  assert.equal(cd.data.length, 1);
  assert.equal(cd.data[0].amount, r.rec.amount);
  assert.equal(cd.data[0].npcName, '甲商旅');
  assert.equal(cd.data[0].risk, r.rec.risk);
});

test('D60-22 欠条板必须有渲染函数并导出', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-ui.js'),'utf8');
  assert.ok(/function renderReceivables/.test(src), '没有 renderReceivables');
  assert.ok(/renderReceivables\s*:\s*renderReceivables/.test(src), '没有导出');
});

test('D60-23 欠条板必须显示金额、债主、风险等级', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-ui.js'),'utf8');
  const i = src.indexOf('function renderReceivables');
  assert.ok(i > 0);
  const fn = src.slice(i, i + 3000);
  assert.ok(/rec\.npcName/.test(fn), '欠条板没显示债主');
  assert.ok(/rec\.amount/.test(fn), '欠条板没显示金额');
  assert.ok(/rec\.risk/.test(fn), '欠条板没显示风险等级');
});

test('D60-24 欠条板必须有样式（没样式的板等于没画）', function () {
  const css = fs.readFileSync(path.join(root,'src','wasteland-shop.css'),'utf8');
  assert.ok(/\.wl-receivable-board/.test(css));
  assert.ok(/\.wl-receivable-row/.test(css));
});

test('D60-25 欠条板必须显示还剩几天', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-ui.js'),'utf8');
  const i = src.indexOf('function renderReceivables');
  const fn = src.slice(i, i + 3000);
  assert.ok(/rec\.dueDay/.test(fn), '欠条板没显示到期日');
});

/* ═══════════════════════════════════════════════════════════
 * 六、真的渲染出来（用真渲染函数，不是 mock 空壳）
 *
 * 上面那些是「源码里写了没有」的静态检查。
 * 这一节用**真的** renderReceivables 渲染一遍，
 * 看玩家实际看到的文字里有没有那几样东西。
 *
 * mock 的界面函数只会把数据存起来 ——
 * 也就是说，数据到了 UI 层就没人管了。
 * 玩家盯着的正是这块板，所以必须用真渲染函数测。
 *
 * 渲染用**独立的会话**：真 UI 会覆盖 mock 的 renderNpcQueue，
 * 于是「点商旅上柜台」那条链路就断了。
 * 逻辑走 mock 会话，渲染走真 UI 会话。 */
function collectText(node) {
  const texts = [];
  (function walk(n) {
    if (!n) return;
    if (n.textContent) texts.push(n.textContent);
    (n.children || []).forEach(walk);
  })(node);
  return texts.join(' | ');
}

/* 造一个「加载了真 UI」的会话，直接把欠条渲染到板上。 */
function renderBoard(tags) {
  /* 先用 mock 会话跑出欠条数据（那条链路需要 mock 的队列渲染）。 */
  const r = sellOnInstallment(tags);
  /* 再用同一份存档开一个真 UI 会话。 */
  const sess = createSession({[SAVE_KEY]: r.s.values.get(SAVE_KEY)}, r.s.rnd, renderModules);
  const container = sess.nodes.get('wl-receivables');
  assert.ok(container, '欠条板容器必须存在');
  sess.window.WastelandUI.renderReceivables(container, sess.state().receivables,
    {today: sess.state().day});
  return {sess: sess, text: collectText(container), rec: r.rec, state: sess.state()};
}

test('D60-26 真的渲染一遍：债主、金额、风险等级、到期日都要在文字里', function () {
  const b = renderBoard(['分期付款', '不可靠']);
  assert.ok(b.rec.risk > 0, '这个场景风险必须是正的');
  const text = b.text;
  assert.ok(text.length > 0, '欠条板必须渲染出东西');
  assert.ok(text.indexOf('甲商旅') >= 0, '板上没有债主的名字：' + text);
  assert.ok(text.indexOf(String(b.rec.amount)) >= 0, '板上没有金额：' + text);
  assert.ok(/信用|风险/.test(text), '板上没有风险说明：' + text);
  assert.ok(/到期/.test(text), '板上没有到期说明：' + text);
});

test('D60-27 真的渲染一遍：风险等级必须区分高低', function () {
  /* 高风险与低风险必须显示成不同的文字 ——
   * 「都写信用良好」等于没写，玩家照样判断不了。 */
  const low = renderBoard(['分期付款', '可靠', '势力代表']);
  const high = renderBoard(['分期付款', '不可靠', '情报贩子', '嗜酒', '冲动']);
  assert.equal(low.rec.risk, 0, '低风险场景应该是 0');
  assert.ok(high.rec.risk > low.rec.risk, '高风险场景应该更高');
  assert.notEqual(low.text, high.text, '高风险与低风险显示成了同一段文字');
});

test('D60-28 真的渲染一遍：没有欠条时必须显示空态', function () {
  const sess = createSession(undefined, undefined, renderModules);
  const container = sess.nodes.get('wl-receivables');
  sess.window.WastelandUI.renderReceivables(container, [], {today: sess.state().day});
  const text = collectText(container);
  assert.ok(text.length > 0, '空态也要有字');
  assert.ok(/没有|无/.test(text), '空态文案不对：' + text);
});

test('D60-29 真的渲染一遍：逾期赔多少声望必须写在板上', function () {
  /* 玩家判据之一就是「逾期要赔多少」——
   * 风险只写「信用不稳」而不写数字，玩家算不出代价。 */
  const b = renderBoard(['分期付款', '不可靠']);
  assert.ok(b.text.indexOf(String(b.rec.risk)) >= 0,
    '板上没写逾期赔多少声望（应为 ' + b.rec.risk + '）：' + b.text);
});

/* ═══════════════════════════════════════════════════════════
 * 五、收尾
 * ═══════════════════════════════════════════════════════════ */
console.log('\n' + (failed ? 'FAILED ' : 'OK ') + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
