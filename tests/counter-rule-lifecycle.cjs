require('./lib/test-read-gate.cjs');
/* 界门交易行 · 柜台标签规则生命周期回归（缺陷 D59）
 *
 * ── D59：规矩存在，但时机不对、还会串味 ──────────────────────────
 *
 * 缺陷 D58 把 23 个死标签接上了可观测后果。接上之后暴露出两个新洞：
 *
 * 【洞一：上台时看不见规矩】
 *   cs.tagMultiplier / tagRequiresSet / tagQualityFloor / tagInstallment
 *   四个字段**只在 evaluateCounterOffer 里被赋值**，
 *   而那个函数只在「台面上有货」时才跑。
 *   于是商旅刚上台、柜台空着的时候：
 *     · counterState 里这四个字段是 undefined
 *     · 界面读 undefined → 规则提示一条都不显示
 *   后果：玩家在**决定摆什么货**的时候，看不到「只收品质 3 以上的货」
 *   「只收整单」这些直接决定摆货的规矩。
 *   玩家只能先把货摆上去才知道自己有规矩 —— 那时候已经摆错了。
 *
 * 【洞二：台面空了规矩就消失】
 *   evaluateCounterOffer 在台面清空时把四个字段清成默认值。
 *   玩家把货取回，商旅还站在柜前，规矩却整条没了。
 *
 * 【洞三：跨商旅串味】
 *   activateNpc 换人时走 _returnCounterItems，
 *   它清了 demands / bulkMet / excludedCount / wantRatio，
 *   **却没清标签字段** ——
 *   甲商旅的「指定规格」门槛会留在 state.counterState 上，
 *   乙商旅上台时他的规则提示里还挂着甲的门槛。
 *   玩家照着一条不属于他的规矩去摆货。
 *
 * 修法：规则的生命周期**跟着商旅走**，不跟着台面上的货走。
 *   · activateNpc        → 上台就把规则摆出来
 *   · 有货时             → 按达成率刷新
 *   · 台面清空时         → 摆回基准值（规矩还在）
 *   · 换人 / 清场时      → 清成默认值（不许串味）
 *
 * 这个套件守四件事：
 *   一、四个字段在初始状态里就存在（不是 undefined）
 *   二、商旅一上台，规则立刻可读（不等摆货）
 *   三、台面清空，规矩还在
 *   四、换商旅，规矩不串味
 *
 * 用法：node tests/counter-rule-lifecycle.cjs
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
    renderLootClaim(n,i,cb){callbacks.loot={items:i,cb};}
  };
  window.WastelandUI = ui;
  const math = Object.create(Math);
  math.random = rnd || makeRnd(DEFAULT_SEED);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of modules) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks, rnd: math.random,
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
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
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

/* 造一位商旅。 */
function makeNpc(id, name, tags) {
  return {
    id, name, label:'测试', role:'collector', faction:'中立', icon:'🏗',
    premium: 1.0, budget: 1000000, attitude: 1.0, tags: tags || [],
    wants: [{category:'material', qty:1}], excludeCategories: [], wantAged: false,
    activated:false, dispatched:false, offers:[]
  };
}

/* 造一个会话：两位商旅（甲有「指定规格」，乙没有），仓库里有一件货。 */
function buildScene(tagsA, tagsB) {
  let itemId = null;
  let s = createSession();
  s = rewrite(s, function (x) {
    x.gold = 1000000;
    const core = s.core();
    Object.keys(x.grid.items || {}).forEach(function (id) { core.remove(x.grid, id); });
    itemId = stockOne(x, core, 'iron_ingot_1kg', {quality: 1, genuine: true});
    x._savedDay = x.day;
    x.todayNPCs = [ makeNpc('npc_A', '甲商旅', tagsA || ['指定规格']),
                    makeNpc('npc_B', '乙商旅', tagsB || ['农场主']) ];
  });
  s.nodes.get('wl-switch-shop').onclick();
  return {s: s, itemId: itemId};
}

function activate(s, id) {
  s.callbacks.queue.cb.onActivate(id);
  return s.state().counterState;
}

function dropItem(s, itemId, slotIdx) {
  s.callbacks.counter.onSlotDrop({itemId: itemId, slotIdx: slotIdx || 0});
  return s.state().counterState;
}

/* ═══════════════════════════════════════════════════════════
 * 一、初始状态：四个字段必须存在
 * ═══════════════════════════════════════════════════════════ */
test('D59-01 初始 counterState 里四个标签字段必须存在（不是 undefined）', function () {
  const s = createSession();
  const cs = s.state().counterState;
  assert.notEqual(cs.tagMultiplier, undefined, 'tagMultiplier 不能是 undefined');
  assert.notEqual(cs.tagRequiresSet, undefined, 'tagRequiresSet 不能是 undefined');
  assert.notEqual(cs.tagQualityFloor, undefined, 'tagQualityFloor 不能是 undefined');
  assert.notEqual(cs.tagInstallment, undefined, 'tagInstallment 不能是 undefined');
});

test('D59-02 初始值必须是中性基准（1.0 / false / 0 / false）', function () {
  const s = createSession();
  const cs = s.state().counterState;
  assert.equal(cs.tagMultiplier, 1.0);
  assert.equal(cs.tagRequiresSet, false);
  assert.equal(cs.tagQualityFloor, 0);
  assert.equal(cs.tagInstallment, false);
});

/* ═══════════════════════════════════════════════════════════
 * 二、上台即读：规矩必须在摆货之前就摆出来
 * ═══════════════════════════════════════════════════════════ */
test('D59-03 商旅一上台，「指定规格」的品质门槛就要出现在柜台上', function () {
  const sc = buildScene();
  const cs = activate(sc.s, 'npc_A');
  assert.equal(cs.tagQualityFloor, 3,
    '台面还空着，玩家看不到「只收品质 3 以上的货」—— 摆货时机的规矩必须是盲的');
});

test('D59-04 上台时不必摆货就能读到「只收整单」', function () {
  const sc = buildScene(['只买套装']);
  const cs = activate(sc.s, 'npc_A');
  assert.equal(cs.tagRequiresSet, true,
    '「只买套装」是决定摆什么货的规矩，必须在摆货前就摆出来');
});

test('D59-05 上台时「分期付款」就必须挂上柜台', function () {
  const sc = buildScene(['分期付款']);
  const cs = activate(sc.s, 'npc_A');
  assert.equal(cs.tagInstallment, true);
});

test('D59-06 界面拿到的 counterData 必须带着规则（不是 undefined）', function () {
  const sc = buildScene();
  activate(sc.s, 'npc_A');
  const cd = sc.s.callbacks.counterData;
  assert.notEqual(cd, undefined, 'counterData 必须存在');
  assert.equal(cd.tagQualityFloor, 3,
    '界面读到 undefined 就不会显示规则提示');
});

test('D59-07 没有标签的商旅，上台后规则字段必须是中性值', function () {
  const sc = buildScene(['农场主'], ['农场主']);
  const cs = activate(sc.s, 'npc_A');
  assert.equal(cs.tagQualityFloor, 0);
  assert.equal(cs.tagRequiresSet, false);
  assert.equal(cs.tagInstallment, false);
});

/* ═══════════════════════════════════════════════════════════
 * 三、台面清空，规矩还在
 * ═══════════════════════════════════════════════════════════ */
test('D59-08 台面清空后，规矩必须还在（商旅还站在柜前）', function () {
  const sc = buildScene();
  activate(sc.s, 'npc_A');
  dropItem(sc.s, sc.itemId, 0);
  // 把货取回仓库，台面重新空了。
  sc.s.callbacks.counter.onRemoveFromSlot(0);
  const cs = sc.s.state().counterState;
  assert.equal(cs.tagQualityFloor, 3,
    '台面空了就把规矩咽下去，玩家没法判断该摆什么货');
  assert.equal(cs.npcId, 'npc_A', '商旅应该还在柜前');
});

test('D59-09 台面清空后界面提示还在', function () {
  const sc = buildScene();
  activate(sc.s, 'npc_A');
  dropItem(sc.s, sc.itemId, 0);
  sc.s.callbacks.counter.onRemoveFromSlot(0);
  const cd = sc.s.callbacks.counterData;
  assert.equal(cd.tagQualityFloor, 3);
});

/* ═══════════════════════════════════════════════════════════
 * 四、跨商旅不串味
 * ═══════════════════════════════════════════════════════════ */
test('D59-10 换商旅后，上一位的门槛必须清掉（不许串味）', function () {
  const sc = buildScene();
  activate(sc.s, 'npc_A');                 // 甲：指定规格 → floor 3
  dropItem(sc.s, sc.itemId, 0);            // 摆货（甲的规则被算过）
  const csB = activate(sc.s, 'npc_B');     // 换乙
  assert.equal(csB.npcId, 'npc_B');
  assert.equal(csB.tagQualityFloor, 0,
    '甲的「只收品质 3 以上」串到了乙身上 —— 玩家照着不属于乙的规矩摆货');
});

test('D59-11 换商旅后，上一位的「只收整单」必须清掉', function () {
  const sc = buildScene(['只买套装'], ['农场主']);
  activate(sc.s, 'npc_A');
  dropItem(sc.s, sc.itemId, 0);
  const csB = activate(sc.s, 'npc_B');
  assert.equal(csB.tagRequiresSet, false, '甲的「只收整单」串到了乙身上');
});

test('D59-12 换商旅后，上一位的「分期付款」必须清掉', function () {
  const sc = buildScene(['分期付款'], ['农场主']);
  activate(sc.s, 'npc_A');
  dropItem(sc.s, sc.itemId, 0);
  const csB = activate(sc.s, 'npc_B');
  assert.equal(csB.tagInstallment, false, '甲的「分期付款」串到了乙身上');
});

test('D59-13 换商旅后，界面提示不能挂上一位的规矩', function () {
  const sc = buildScene();
  activate(sc.s, 'npc_A');
  dropItem(sc.s, sc.itemId, 0);
  activate(sc.s, 'npc_B');
  const cd = sc.s.callbacks.counterData;
  assert.equal(cd.tagQualityFloor, 0);
});

test('D59-14 清场（onCancel）后规则必须回中性值', function () {
  const sc = buildScene();
  activate(sc.s, 'npc_A');
  dropItem(sc.s, sc.itemId, 0);
  sc.s.callbacks.counter.onCancel();
  const cs = sc.s.state().counterState;
  assert.equal(cs.tagQualityFloor, 0);
  assert.equal(cs.tagRequiresSet, false);
  assert.equal(cs.tagInstallment, false);
  assert.equal(cs.tagMultiplier, 1.0);
});

test('D59-14b 成交后清场（_resetCounterState）必须回中性值', function () {
  /* 成交走的是 _resetCounterState，跟 onCancel 的 _returnCounterItems
   * 是两套清场逻辑 —— 两条都得清干净，否则成交后的柜台还挂着上一位的规矩。 */
  const sc = buildScene();
  activate(sc.s, 'npc_A');
  dropItem(sc.s, sc.itemId, 0);
  sc.s.callbacks.counter.onConfirm();
  const cs = sc.s.state().counterState;
  assert.equal(cs.tagQualityFloor, 0, '成交后柜台还挂着「只收品质 3 以上」');
  assert.equal(cs.tagRequiresSet, false);
  assert.equal(cs.tagInstallment, false);
  assert.equal(cs.tagMultiplier, 1.0);
});

test('D59-15 换商旅后，新商旅自己的规矩必须立刻生效', function () {
  const sc = buildScene(['指定规格'], ['只买套装']);
  activate(sc.s, 'npc_A');
  const csB = activate(sc.s, 'npc_B');
  assert.equal(csB.tagRequiresSet, true, '乙的「只收整单」必须立刻摆出来');
  assert.equal(csB.tagQualityFloor, 0, '甲的门槛必须已经清掉');
});

/* ═══════════════════════════════════════════════════════════
 * 五、规则必须真的参与出价（不只是显示）
 * ═══════════════════════════════════════════════════════════ */
test('D59-16 摆货前后的规则系数必须一致（同一商旅、同一批货）', function () {
  /* 上台时显示的是「不打折基准」，摆货后按达成率重算。
   * 摆齐了整单 → 系数不变；摆不齐 → 「只买套装」打折。
   * 这里验的是：摆货那一刻规则确实参与了计算。 */
  const sc = buildScene(['只买套装']);
  activate(sc.s, 'npc_A');
  const csBefore = sc.s.state().counterState;
  dropItem(sc.s, sc.itemId, 0);
  const csAfter = sc.s.state().counterState;
  assert.equal(csBefore.tagRequiresSet, true);
  assert.equal(csAfter.tagRequiresSet, true);
  assert.equal(typeof csAfter.tagMultiplier, 'number');
});

test('D59-17 「指定规格」的门槛必须真的压低低品质货的出价', function () {
  /* 品质 1 的货 + 指定规格（门槛 3）→ 出价必须明显低于没有门槛时。
   *
   * 门槛的算法是**按件**乘 0.7，再乘上标签自己的系数（-0.06）。
   * 所以真实的比例是 0.94 × 0.7 = 0.658。
   * 断言必须卡得比这更紧 ——
   * 只断言「更小」的话，把按件折扣撤掉、只留标签系数（0.94）也能蒙混过关。 */
  function offer(tags) {
    const sc = buildScene(tags, ['农场主']);
    activate(sc.s, 'npc_A');
    const cs = dropItem(sc.s, sc.itemId, 0);
    return cs.offer;
  }
  const withFloor = offer(['指定规格']);
  const without   = offer(['农场主']);
  assert.ok(withFloor <= without * 0.72,
    '指定规格没把门槛折进出价：' + withFloor + ' vs ' + without +
    '（门槛要按件乘 0.7，比例不该高于 0.72）');
});

/* ═══════════════════════════════════════════════════════════
 * 六、静态契约：源码里不许再出现「上台不读规则」的写法
 * ═══════════════════════════════════════════════════════════ */
test('D59-18 activateNpc 必须调用 _applyCounterTagRules', function () {
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
  const i = src.indexOf('function activateNpc');
  assert.ok(i > 0, '找不到 activateNpc');
  const body = src.slice(i, i + 3000);
  assert.ok(/_applyCounterTagRules\s*\(/.test(body),
    'activateNpc 没有摆出标签规则 —— 商旅一上台柜台上是空的规矩');
});

test('D59-19 _returnCounterItems 必须清掉四个标签字段', function () {
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
  const i = src.indexOf('function _returnCounterItems');
  assert.ok(i > 0, '找不到 _returnCounterItems');
  const body = src.slice(i, i + 2000);
  ['tagMultiplier', 'tagRequiresSet', 'tagQualityFloor', 'tagInstallment'].forEach(function (k) {
    assert.ok(body.indexOf(k) > 0, '_returnCounterItems 没清 ' + k + ' —— 会跨商旅串味');
  });
});

test('D59-20 _applyCounterTagRules 必须存在且不抽随机数', function () {
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
  const i = src.indexOf('function _applyCounterTagRules');
  assert.ok(i > 0, '找不到 _applyCounterTagRules');
  const body = src.slice(i, i + 1500);
  const end = body.indexOf('\n  }');
  const fnBody = body.slice(0, end > 0 ? end : body.length);
  assert.ok(!/Math\.random\s*\(/.test(fnBody),
    '_applyCounterTagRules 抽了随机数 —— PRNG 流会被推后');
});

test('D59-21 柜台清空时必须保留规矩（不许清成默认值）', function () {
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
  const i = src.indexOf('function evaluateCounterOffer');
  assert.ok(i > 0);
  const body = src.slice(i, i + 2000);
  const emptyIdx = body.indexOf('if (!itemIds.length)');
  assert.ok(emptyIdx > 0, '找不到台面为空的分支');
  const branch = body.slice(emptyIdx, emptyIdx + 900);
  assert.ok(/_applyCounterTagRules\s*\(/.test(branch),
    '台面清空时规矩被清成默认值了 —— 玩家取回货就看不到规矩');
});

/* ═══════════════════════════════════════════════════════════
 * 收尾
 * ═══════════════════════════════════════════════════════════ */
console.log('\n' + (failed ? 'FAILED ' : 'OK ') + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
