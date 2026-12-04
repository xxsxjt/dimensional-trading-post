require('./lib/test-read-gate.cjs');
/* 界门交易行 · 分阵营声望衰减契约回归（缺陷 D61）
 *
 * ── D61：阵营声望是一根只涨不跌的棘轮 ──────────────────────────
 *
 * D60 落地之后，顺手复查它依赖的那个判据，发现了一个更底层的洞。
 *
 * D60 的欠条违约判定写的是：
 *
 *     var willDefault = risk > 0 && factionRep < 0;
 *
 * 「对方有风险，且**你在对方阵营里的名声已经烂了** → 这笔钱收不回来」。
 *
 * 听起来很合理。但全仓查下来，`state.reputation.factions` 是：
 *
 *   · 初始化为 0；
 *   · 唯一被写入的地方是「成交」处的 **+2**；
 *   · 所有负面后果（当场翻脸 -5、延迟追责 -5、欠租 -10）
 *     **只扣 overall**，一分都不扣分阵营。
 *
 * 也就是说：**分阵营声望只涨不跌**。
 * 它永远 ≥ 0，永远显示成一个正数或者 0。
 *
 * 于是 `factionRep < 0` 在自然玩法里**永远不成立** ——
 * 整个违约分支是**死代码**。
 * 分期付款的「逾期赔 N 点声望」在欠条板上写得清清楚楚，
 * 实际上一分都不会赔。
 *
 * 这是一个**循环依赖**：
 *   违约要靠「声望为负」，而「声望为负」只能靠违约产生。
 * 两条腿互相指着对方，谁也迈不出第一步。
 *
 * ── 修法：把假货的负面后果接到对方阵营上 ──────────────────────
 *
 * 语义上本来就该这样 —— 卖假货给一个拾荒者，
 * 丢的是**拾荒者群体**的脸，不是执法派的。
 *
 * 后果分级（NPC 层的 FACTION_CONSEQUENCE 表）：
 *
 *   face   （当场翻脸）→ 对方阵营 -6
 *   report （举报执法队）→ 对方阵营 -8 + 执法派 -8
 *   spread （放出风声）→ 对方阵营 -5
 *   note   （记在心里）→ 对方阵营 -3
 *   silent / nothing / forgive → **不扣**（没人追责，凭什么扣）
 *
 * 顺手把欠条板补上**该阵营的声望** ——
 * 判据摆在别的面板上，就不算判据。
 *
 * 这个套件守六件事：
 *   一、后果表结构完整（每种追责后果都有分阵营后果，且全为负）
 *   二、不追责的后果不许扣
 *   三、假货后果真的扣到**对方那个阵营**（不是随便一个）
 *   四、棘轮被拆掉：阵营声望必须能变负
 *   五、D60 的违约分支必须**变得可达**
 *   六、判据在欠条板上看得见
 *
 * 用法：node tests/faction-decay-contract.cjs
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
 * 沙箱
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
    contains(v){classes.has(v);},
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

/* 造一位商旅。
 *
 * faction 默认给「拾荒者群体」而不是「执法派」——
 * 因为「举报」这条后果要牵连执法派，如果对方本来就是执法派，
 * 两笔会打在同一个键上，测不出「牵连第三方」这件事。 */
function makeNpc(id, name, tags, extra) {
  const npc = {
    id, name, label:'测试', role:'scavenger', faction:'拾荒者群体', icon:'🏗',
    premium: 1.0, budget: 1000000, attitude: 1.0, tags: tags || [],
    wants: [{category:'material', qty:1}], excludeCategories: [], wantAged: false,
    activated:false, dispatched:false, offers:[]
  };
  if (extra) Object.keys(extra).forEach(function (k) { npc[k] = extra[k]; });
  return npc;
}

/* ── 确定性随机源：两个阶段 ───────────────────────────────────
 *
 * 【为什么不能用一个固定序列】
 * 货物 id 是 `Math.random().toString(36).slice(2,10) + Date.now().toString(36)`。
 * 随机源一旦被钉死，**两件货会拿到同一个 id** ——
 * 第二件把第一件顶掉，「摆两件货」实际只剩一件。
 * 读档时还会重新生成每日商旅，那儿也要抽随机数 ——
 * 消耗多少、什么时候消耗，全都不确定。
 *
 * 所以分成两个阶段：
 *   setup 阶段 → 返回 0.9~0.94 的**变化值**：
 *                id 各不相同，且恒 ≥ 0.6，
 *                不会误触「当场识破」（概率 0.3 / 0.6）。
 *   decisive 阶段 → 返回**一个常量**。
 *
 * 【为什么 decisive 用常量而不是序列】
 * resolveOutcome 里抽随机数的次数**不固定**：
 *   · '多疑' → 当场识破抽 1 次（0.6）；
 *   · '记仇' + '地头蛇' → 举报/散布抽 1 次（0.5）；
 *   · '记仇' 单独 → 散布/记下抽 1 次（0.4）。
 * 而「工具鉴定」（'鉴定专家:xxx'）**一次都不抽** ——
 * 它直接返回 {verdict:'fake'}。
 *
 * 序列的做法要求「第 n 次抽取恰好落在第 n 个判定上」，
 * 只要前面多抽或少抽一次，后面全体错位 —— 测出来的东西全是假的。
 * 查过 resolveOutcome 之后，最稳的做法是：
 * **挑一组标签，让判定路径只抽一次随机**，然后用常量定死。
 */
function makeDecisiveRnd(value) {
  let setupN = 0;
  const st = {phase: 'setup'};
  const fn = function () {
    if (st.phase === 'setup') {
      setupN++;
      return 0.9 + (setupN % 50) * 0.001;
    }
    return value;
  };
  fn.ctrl = st;
  return fn;
}

/* 钉死「当场翻脸」：
 *   '鉴定专家:material' → 工具鉴定分支，判为 fake，**一次随机都不消耗**；
 *   '多疑' → 当场识破概率 0.6。decisive 常量 0.1 < 0.6 → face。
 *   face 之后 resolveOutcome 直接返回，不再抽随机数。 */
const FACE = {tags: ['鉴定专家:material', '多疑'], value: 0.1};

/* 钉死「记在心里」（会追责）：
 *   '多疑' 不在 → 当场识破概率 0.3。decisive 常量 0.9 ≥ 0.3 → 不当场翻脸；
 *   '守法' → random < 0.6 ? 'report' : 'note'。同一个常量 0.9 ≥ 0.6 → note。
 *
 *   关键：**同一个常量同时跨过两道门**（0.3 与 0.6），
 *   所以不管 resolveOutcome 抽几次，结论都不变。 */
const NOTE = {tags: ['鉴定专家:material', '守法'], value: 0.9};

/* 钉死「举报了执法队」：
 *   '多疑' 不在 → 当场识破概率 0.3。常量必须 ≥ 0.3 才能不翻脸，
 *   但 '守法' 的举报门是 0.6 —— 要跨过 0.3 又要落进 0.6，
 *   取 0.4 正好：0.4 ≥ 0.3（不翻脸）且 0.4 < 0.6（举报）。 */
const REPORT = {tags: ['鉴定专家:material', '守法'], value: 0.4};

/* 钉死「放出风声」：
 *   '地头蛇' 单独出现 → 恒定 'spread'（与随机无关）。
 *   注意 '地头蛇' 不在 '记仇' 分支里，走的是最后那条恒定分支。 */
const SPREAD = {tags: ['鉴定专家:material', '地头蛇'], value: 0.9};

/* 钉死「不了了之」（不追责）：
 *   '软弱' → 恒定 'nothing'（与随机无关）。 */
const SILENT = {tags: ['鉴定专家:material', '软弱'], value: 0.9};

/* 造一个会话：一位（或几位）商旅 + 仓库里的货。
 *
 * npcs 形如 [{tags, extra}]，按顺序编号 npc_A / npc_B / … */
function sceneWith(spec, items, npcs) {
  let itemIds = [];
  const rnd = makeDecisiveRnd(spec.value);
  let s = createSession(undefined, rnd);
  s = rewrite(s, function (x) {
    x.gold = 1000000;
    const core = s.core();
    Object.keys(x.grid.items || {}).forEach(function (id) { core.remove(x.grid, id); });
    (items || [{quality: 3, genuine: false}]).forEach(function (spec2) {
      itemIds.push(stockOne(x, core, spec2.skuId || 'iron_ingot_1kg', spec2));
    });
    x.todayNPCs = (npcs || [{tags: spec.tags}]).map(function (n, i) {
      return makeNpc('npc_' + String.fromCharCode(65 + i),
        String.fromCharCode(65 + i) + '商旅', n.tags, n.extra);
    });
  });
  s.nodes.get('wl-switch-shop').onclick();
  return {s: s, itemIds: itemIds, rnd: rnd};
}

/* 走一次完整的成交 —— 成交那一刻切到 decisive 阶段。 */
function sell(sc, itemId, npcId) {
  sc.rnd.ctrl.phase = 'decisive';
  sc.s.callbacks.queue.cb.onActivate(npcId || 'npc_A');
  sc.s.callbacks.counter.onSlotDrop({itemId: itemId, slotIdx: 0});
  sc.s.callbacks.counter.onConfirm();
  sc.rnd.ctrl.phase = 'setup';
  return sc.s.state();
}

/* 结束今天 —— 走真实的按钮，不调内部函数。 */
function endDay(s) {
  const btn = s.nodes.get('wl-end-day-btn');
  if (btn && btn.onclick) btn.onclick();
  return s;
}

/* ═══════════════════════════════════════════════════════════
 * 一、后果表结构完整
 * ═══════════════════════════════════════════════════════════ */
test('D61-01 NPC 层必须导出 factionConsequence 与 FACTION_CONSEQUENCE', function () {
  const s = createSession();
  const NPC = s.npc();
  assert.equal(typeof NPC.factionConsequence, 'function',
    'factionConsequence 必须导出 —— 静态审计要核对「每种追责后果都有分阵营后果」');
  assert.ok(NPC.FACTION_CONSEQUENCE && typeof NPC.FACTION_CONSEQUENCE === 'object',
    'FACTION_CONSEQUENCE 必须导出 —— 规则表要让审计能直接读');
});

test('D61-02 每种会追责的后果都必须有分阵营后果，且全部为负', function () {
  const s = createSession();
  const NPC = s.npc();
  /* 会追责的后果 —— 这四种都代表买家**真的动了**：
   * 翻脸、记仇、传风、举报。 */
  const actionable = ['face', 'note', 'spread', 'report'];
  actionable.forEach(function (outcome) {
    const rule = NPC.FACTION_CONSEQUENCE[outcome];
    assert.ok(rule, '后果 "' + outcome + '" 没有分阵营后果 —— 它在棘轮上是个洞');
    /* 只看**非零**的 delta —— 表里写 other: 0 表示「不牵连第三方」，
     * 那是「没有第二笔」的意思，不是「一笔 +0 的扣减」。 */
    const deltas = [rule.self, rule.other].filter(function (v) {
      return typeof v === 'number' && v !== 0;
    });
    assert.ok(deltas.length > 0, '后果 "' + outcome + '" 的分阵营后果是空的');
    deltas.forEach(function (d) {
      assert.ok(d < 0, '后果 "' + outcome + '" 的分阵营 delta 必须是负数，实际 ' + d +
        ' —— 非负数等于「只涨不跌」的棘轮没被拆掉');
    });
  });
});

test('D61-03 不追责的后果必须没有分阵营后果', function () {
  const s = createSession();
  const NPC = s.npc();
  /* 这三种都不追责 —— 买家既没声张也没举报，
   * 凭什么扣分阵营声望？ */
  ['silent', 'nothing', 'forgive'].forEach(function (outcome) {
    assert.ok(!NPC.FACTION_CONSEQUENCE[outcome],
      '后果 "' + outcome + '" 不追责，不该有分阵营后果');
    assert.equal(NPC.factionConsequence(outcome, '拾荒者群体'), null,
      '后果 "' + outcome + '" 必须返回 null（不扣）');
  });
});

test('D61-04 后果表不许抽随机数（PRNG 契约 + 玩家可预判）', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-npc.js'),'utf8');
  const i = src.indexOf('function factionConsequence');
  assert.ok(i > 0, '找不到 factionConsequence');
  let depth = 0, end = i;
  for (let k = i; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
  }
  const fn = src.slice(i, end);
  assert.ok(!/Math\.random\s*\(/.test(fn),
    '后果表抽了随机数 —— 玩家无法预判要赔多少');
});

test('D61-05 阵营名必须真实存在（写不存在的键等于这笔账被静默丢掉）', function () {
  const s = createSession();
  const NPC = s.npc();
  assert.equal(NPC.factionConsequence('face', '不存在的阵营'), null,
    '不存在的阵营必须被拒绝 —— 否则那笔扣减被静默丢掉，注释说扣了代码没扣');
  assert.equal(NPC.factionConsequence('face', undefined), null);
  assert.equal(NPC.factionConsequence('face', ''), null);
  /* 但真实存在的阵营必须给出后果。 */
  NPC.FACTIONS.forEach(function (f) {
    const r = NPC.factionConsequence('face', f);
    assert.ok(r && r.factions && r.factions[f] < 0,
      '阵营 "' + f + '" 必须有负的分阵营后果');
  });
});

/* ═══════════════════════════════════════════════════════════
 * 二、行为：假货后果真的扣到对方那个阵营
 * ═══════════════════════════════════════════════════════════ */
test('D61-06 当场翻脸必须扣对方阵营的声望', function () {
  const sc = sceneWith(FACE);
  const before = sc.s.state().reputation.factions['拾荒者群体'];
  sell(sc, sc.itemIds[0]);
  const after = sc.s.state().reputation.factions['拾荒者群体'];
  assert.ok(after < before,
    '当场翻脸没有扣对方阵营声望：' + before + ' → ' + after +
    ' —— 分阵营声望还是只涨不跌的棘轮');
});

test('D61-07 当场翻脸必须扣的是**对方那个阵营**，不是随便一个', function () {
  const sc = sceneWith(FACE);
  sell(sc, sc.itemIds[0]);
  const f = sc.s.state().reputation.factions;
  assert.equal(f['执法派'], 0, '卖假货给拾荒者不该扣执法派 —— 扣错阵营等于罚错人');
  assert.equal(f['黑市派'], 0, '卖假货给拾荒者不该扣黑市派');
  assert.equal(f['势力派系'], 0, '卖假货给拾荒者不该扣势力派系');
});

test('D61-08 延迟追责到期后必须扣对方阵营的声望', function () {
  const sc = sceneWith(NOTE);
  sell(sc, sc.itemIds[0]);
  /* 卖完先看一眼：延迟反馈还没到期，分阵营不该动。
   *
   * 注意：正常成交本身会给**这个阵营** +2（那是「成交」的正向写入）。
   * 所以这里比的不是「等于 before」，而是「**没有被扣**」——
   * 扣是负向的，+2 之后仍然是净正。 */
  const afterSale = sc.s.state().reputation.factions['拾荒者群体'];
  let s = sc.s;
  for (let d = 0; d < 8; d++) s = endDay(s);
  const after = s.state().reputation.factions['拾荒者群体'];
  assert.ok(after < afterSale,
    '延迟追责到期后没有扣对方阵营声望：' + afterSale + ' → ' + after);
});

test('D61-09 举报执法队必须同时扣对方阵营与执法派', function () {
  const sc = sceneWith(REPORT);
  sell(sc, sc.itemIds[0]);
  const before = sc.s.state().reputation.factions;
  let s = sc.s;
  for (let d = 0; d < 8; d++) s = endDay(s);
  const after = s.state().reputation.factions;
  /* 正常成交给**对方阵营** +2，举报额外扣它 -8 并牵连执法派 -8。
   * 所以对方阵营的终值是 2 - 8 = -6（负数），执法派是 -8。 */
  assert.ok(after['拾荒者群体'] < before['拾荒者群体'],
    '举报没有扣对方阵营声望：' + before['拾荒者群体'] + ' → ' + after['拾荒者群体']);
  assert.ok(after['执法派'] < before['执法派'],
    '举报了执法队，执法派的名声却纹丝不动：' + before['执法派'] + ' → ' + after['执法派']);
});

test('D61-10 不追责的后果不许扣分阵营声望', function () {
  const sc = sceneWith(SILENT);
  sell(sc, sc.itemIds[0]);
  const afterSale = sc.s.state().reputation.factions;
  let s = sc.s;
  for (let d = 0; d < 8; d++) s = endDay(s);
  const after = s.state().reputation.factions;
  /* 正常成交会给**对方阵营** +2（正向写入，与追责无关）。
   * 「不了了之」不许有任何**扣减** —— 所以终值必须 ≥ 卖完那一刻的值。
   * 这里比的是「净变化 ≥ 0」，不是「等于 0」。 */
  Object.keys(afterSale).forEach(function (f) {
    assert.ok(after[f] >= afterSale[f],
      '「不了了之」不该扣 "' + f + '" 的声望：' + afterSale[f] + ' → ' + after[f] +
      ' —— 没人追责，凭什么扣');
  });
});

test('D61-11 老档商旅没有 faction 字段时也必须扣到归一后的阵营', function () {
  /* 老存档里的商旅没有 faction 字段（那是后来才加的）。
   * 如果后果那里只是「读 npc.faction，拿不到就跳过」，
   * 这一笔扣减会被静默丢掉 —— 那比不扣还糟。 */
  const sc = sceneWith(FACE, [{quality: 3, genuine: false}],
    [{tags: FACE.tags}]);
  /* 删掉 faction 字段 —— 模拟老档商旅。
   *
   * rewrite 会重开一个会话，但**随机源是同一个**（rewrite 把 s.rnd 传下去），
   * 所以阶段开关 ctrl 还在同一个对象上。 */
  let s = rewrite(sc.s, function (x) {
    delete x.todayNPCs[0].faction;
  });
  const before = s.state().reputation.factions['拾荒者群体'];
  /* 成交那一刻切到 decisive 阶段 —— rewrite 之后阶段已经回到 setup。 */
  sc.rnd.ctrl.phase = 'decisive';
  s.callbacks.queue.cb.onActivate('npc_A');
  s.callbacks.counter.onSlotDrop({itemId: sc.itemIds[0], slotIdx: 0});
  s.callbacks.counter.onConfirm();
  sc.rnd.ctrl.phase = 'setup';
  const after = s.state().reputation.factions['拾荒者群体'];
  assert.ok(after < before,
    '老档商旅（无 faction 字段）的假货后果被丢掉了：' + before + ' → ' + after);
});

/* ═══════════════════════════════════════════════════════════
 * 三、棘轮被拆掉 + D60 的违约分支变得可达
 * ═══════════════════════════════════════════════════════════ */
test('D61-12 自然玩法下阵营声望必须能跌到负数', function () {
  /* 这是 D61 的核心断言：
   * 以前 reputation.factions 永远 ≥ 0 —— 一根只涨不跌的棘轮。
   * 现在一次「当场翻脸」就能把它打到负数去。 */
  const sc = sceneWith(FACE);
  sell(sc, sc.itemIds[0]);
  const f = sc.s.state().reputation.factions;
  const min = Math.min.apply(null, Object.keys(f).map(function (k) { return f[k]; }));
  assert.ok(min < 0,
    '阵营声望全程没有跌到负数（最低 ' + min + '）—— 棘轮还在，D60 的违约分支仍然是死代码');
});

test('D61-13 D60 的违约分支必须变得可达（声望为负 → 高风险欠条真的烂账）', function () {
  /* 端到端复现那条循环依赖：
   *   1. 先卖一件假货给拾荒者 → 拾荒者群体声望变负；
   *   2. 再跟一个**分期付款 + 不可靠**的拾荒者成交真货 → 记下一张有风险的欠条；
   *   3. 到期 → 该阵营声望为负 → **这笔尾款收不回来**，赔声望。
   *
   * 第 3 步在 D61 修之前**永远走不到** —— 那时候声望不可能为负。 */
  const sc = sceneWith(FACE,
    [{quality: 3, genuine: false}, {quality: 3, genuine: true}],
    [{tags: FACE.tags},
     {tags: ['鉴定专家:material', '分期付款', '不可靠']}]);
  let s = sc.s;

  /* 第一步：卖假货，把拾荒者群体的名声搞臭。 */
  sell(sc, sc.itemIds[0], 'npc_A');
  const repAfterCheat = s.state().reputation.factions['拾荒者群体'];
  assert.ok(repAfterCheat < 0,
    '卖完假货，拾荒者群体的声望应该变负，实际 ' + repAfterCheat);

  /* 第二步：跟乙商旅分期成交真货 → 记下一张欠条。 */
  sell(sc, sc.itemIds[1], 'npc_B');
  const rec = (s.state().receivables || [])[0];
  assert.ok(rec, '分期成交后没有记下欠条');
  assert.ok(rec.risk > 0, '这张欠条的风险必须是正的，实际 ' + rec.risk);
  assert.equal(rec.faction, '拾荒者群体',
    '欠条记的阵营必须是拾荒者群体，实际 ' + rec.faction);

  /* 第三步：推到到期前夜，然后结束这一天。 */
  s = rewrite(s, function (x) { x.day = rec.dueDay - 1; });
  const goldBefore = s.state().gold;
  s = endDay(s);
  const st = s.state();

  assert.equal(st.receivables.length, 0, '到期后欠条应该被结算掉');
  assert.equal(st.gold, goldBefore,
    '阵营声望为负 + 风险不为 0 → 这笔尾款**不该**收得回来（收回来了 = 违约分支还是死的）');
  const hit = (st.todayEvents || []).some(function (e) {
    return e && e.type === 'receivable_default';
  });
  assert.ok(hit, '烂账没有事件记录 —— 玩家看不到发生了什么');
});

test('D61-14 阵营声望为正时，高风险欠条照样全额收回（判据必须真的起作用）', function () {
  /* 反向对照：判据必须是「声望为负」，不是「卖过假货就一定烂账」。
   * 名声好的时候，账还是收得回来 —— 否则玩家补不回名声。 */
  const sc = sceneWith(NOTE,
    [{quality: 3, genuine: true}],
    [{tags: ['鉴定专家:material', '分期付款', '不可靠']}]);
  sell(sc, sc.itemIds[0], 'npc_A');
  const rec = (sc.s.state().receivables || [])[0];
  assert.ok(rec && rec.risk > 0, '这张欠条的风险必须是正的');

  let s = rewrite(sc.s, function (x) {
    x.reputation.factions['拾荒者群体'] = 10;
    x.day = rec.dueDay - 1;
  });
  const goldBefore = s.state().gold;
  s = endDay(s);
  assert.equal(s.state().gold, goldBefore + rec.amount,
    '阵营声望为正时，高风险欠条也必须全额收回');
});

/* ═══════════════════════════════════════════════════════════
 * 四、判据在欠条板上看得见
 * ═══════════════════════════════════════════════════════════ */
test('D61-15 商店必须把声望板交给欠条板', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
  const i = src.indexOf('UI.renderReceivables');
  assert.ok(i > 0, '商店没有调用 renderReceivables');
  const fn = src.slice(i, i + 400);
  /* 必须传的是**真的 state.reputation**，不是随便一个键。
   * 只卡 `reputation:` 是不够的 —— 传 `reputation: null` 也照样匹配，
   * 而板子拿到 null 就等于没有判据。 */
  assert.ok(/reputation\s*:\s*state\.reputation/.test(fn),
    'renderReceivables 没拿到真的 state.reputation —— 欠条板看不到判据，判据就等于没有');
});

test('D61-15b 欠条板必须真的收到声望数据（端到端）', function () {
  /* 上面那条是静态检查，这条走真实链路：
   * 商店渲染欠条板时，交给界面的 opts 里必须带着分阵营声望。
   * 静态检查会漏「传了但传的是空壳」，这条不会。 */
  const sc = sceneWith(NOTE, [{quality: 3, genuine: true}],
    [{tags: ['鉴定专家:material', '分期付款', '不可靠']}]);
  sell(sc, sc.itemIds[0], 'npc_A');
  const cd = sc.s.callbacks.receivables;
  assert.ok(cd, '商店没有把欠条交给界面');
  assert.ok(cd.opts && cd.opts.reputation && cd.opts.reputation.factions,
    '欠条板没拿到分阵营声望 —— 判据不在决策点上');
  assert.equal(typeof cd.opts.reputation.factions['拾荒者群体'], 'number',
    '欠条板拿到的分阵营声望里没有欠条所属阵营那一项');
});

test('D61-16 欠条板必须显示该阵营的声望', function () {
  const src = fs.readFileSync(path.join(root,'src','wasteland-ui.js'),'utf8');
  const i = src.indexOf('function renderReceivables');
  assert.ok(i > 0, '找不到 renderReceivables');
  const fn = src.slice(i, i + 3000);
  assert.ok(/rec\.faction/.test(fn), '欠条板没显示这一行所属的阵营');
  assert.ok(/reputation/.test(fn), '欠条板没读声望');
});

test('D61-17 欠条板必须有样式（没样式的判据等于没画）', function () {
  const css = fs.readFileSync(path.join(root,'src','wasteland-shop.css'),'utf8');
  /* 三个都要有：
   *   .wl-receivable-rep      —— 判据那一行的基础样式
   *   .wl-receivable-rep--ok  —— 声望为正的样子
   *   .wl-receivable-rep--bad —— 声望为负的样子
   *
   * 只卡第一条是不够的：把 --bad 删掉，正负两种就长得一样 ——
   * 玩家在板上分不出「稳」和「会烂账」。 */
  assert.ok(/\.wl-receivable-rep\b/.test(css), '欠条板上的阵营声望没有样式');
  assert.ok(/\.wl-receivable-rep--ok\b/.test(css),
    '阵营声望为正的样式没了 —— 玩家分不出正负');
  assert.ok(/\.wl-receivable-rep--bad\b/.test(css),
    '阵营声望为负的样式没了 —— 玩家分不出正负');
});

/* 真渲染：正负必须显示成**不同的文字**。
 * 只写「阵营声望」而不写正负，玩家还是判断不了这笔账稳不稳。 */
function collectText(node) {
  const texts = [];
  (function walk(n) {
    if (!n) return;
    if (n.textContent) texts.push(n.textContent);
    (n.children || []).forEach(walk);
  })(node);
  return texts.join(' | ');
}

function renderBoard(factionRep) {
  const sess = createSession(undefined, undefined, renderModules);
  const container = sess.nodes.get('wl-receivables');
  assert.ok(container, '欠条板容器必须存在');
  const rec = {
    npcName: '甲商旅', faction: '拾荒者群体', amount: 42,
    dueDay: sess.state().day + 3, risk: 5
  };
  const factions = {};
  factions['拾荒者群体'] = factionRep;
  sess.window.WastelandUI.renderReceivables(container, [rec], {
    today: sess.state().day,
    reputation: {overall: 0, factions: factions}
  });
  return collectText(container);
}

test('D61-18 真渲染：欠条板上必须写出阵营声望与数值', function () {
  const text = renderBoard(-6);
  assert.ok(text.indexOf('拾荒者群体') >= 0, '板上没有阵营名：' + text);
  assert.ok(text.indexOf('-6') >= 0, '板上没有声望数值：' + text);
});

test('D61-19 真渲染：声望为负与为正必须显示成不同的文字', function () {
  const bad = renderBoard(-6);
  const good = renderBoard(6);
  assert.notEqual(bad, good, '声望为负与为正显示成了同一段文字 —— 玩家读不出稳不稳');
  assert.ok(/会烂账/.test(bad), '声望为负时必须明确写出「会烂账」：' + bad);
  assert.ok(!/会烂账/.test(good), '声望为正时不该写「会烂账」：' + good);
});

/* ═══════════════════════════════════════════════════════════
 * 收尾
 * ═══════════════════════════════════════════════════════════ */
console.log('\n' + (failed ? 'FAILED ' : 'OK ') + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
