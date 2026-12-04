/* 契约测试 D81：机器失败的产物，界面上必须看得见。
 *
 * 这条缺陷的形状：
 *
 *   core 的 RECIPE_DEFS 里，每道有失败率的配方都声明了 `failOutput`：
 *     melt_iron    → 炉渣×1        （成功得 铁锭1kg×2，值 ¤40）
 *     build_radio  → 烧毁电路×2     （成功得 自制电台×2，值 ¤640）
 *     alchemy_marrow → 废丹×3      （成功得 洗髓丹×1，值 ¤1200）
 *     grow_lingcao → 培养土2kg×1   （成功得 灵草×6，值 ¤108）
 *
 *   失败**不是「什么都没有」** —— 玩家拿到的是一堆废料。
 *   而机器区的配方卡只写「失败率 8%」：
 *     **失败时出什么货、值多少、占几格，一个字都没有。**
 *
 *   两件玩家做决策必须知道的事，都被藏起来了：
 *     ① 亏多少 —— 自制电台成功 ¤640，失败 ¤24，差 616；
 *                 洗髓丹成功 ¤1200，失败 ¤66，差 1134。
 *     ② 堵不堵仓库 —— 疗伤丹失败出 2 格而成品只占 1 格，
 *                     洗髓丹失败出 3 格而成品只占 1 格。
 *                 失败不只是亏钱，还堵格子。
 *
 * 本套件守六件事：
 *   ① 成功 / 失败产物的口径只有一处（core），不许界面自己拼；
 *   ② 口径本身对：名字、数量、单价、总额、占格数；
 *   ③ 面板数据必须下发；
 *   ④ 界面上必须写出失败产物、值多少、差多少；
 *   ⑤ 失败产物比成品还占地方时必须说出来；
 *   ⑥ 开工事件与结算事件必须点名失败产物（不许只写「副产物」）。
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

/* ══ 沙箱 ═══════════════════════════════════════════════════ */
function makeNode(tag) {
  const listeners = {};
  const node = {
    tag, className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
    textContent: '',
    appendChild(child) { this.children.push(child); return child; },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      return child;
    },
    addEventListener(type, cb) { (listeners[type] || (listeners[type] = [])).push(cb); },
    setAttribute(k, v) { node.attributes[k] = String(v); },
    getAttribute(k) { return node.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {},
    fire(type, ev) {
      (listeners[type] || []).forEach(cb => cb(Object.assign(
        {preventDefault() {}, stopPropagation() {}, key: '', dataTransfer: {setData() {}, getData() { return ''; }}},
        ev || {})));
    }
  };
  node.classList = {add() {}, remove() {}, contains() { return false; }, toggle() {}};
  Object.defineProperty(node, 'textContent', {
    get() { return node.children.map(c => (c && c.textContent != null ? c.textContent : '')).join(''); },
    set(v) { node.children = (v === '' ? [] : [{textContent: String(v), tag: '#text'}]); }
  });
  return node;
}
const modules = ['wasteland-core', 'wasteland-npc', 'wasteland-shop', 'wasteland-ui'];
function createSession(seed) {
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}),
    body: makeNode('body'),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage: {
    getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k)}};
  const context = vm.createContext({window, document, console, Math: Object.create(Math), Date, JSON, Object, Array,
    String, Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of modules) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  ['renderGrid', 'renderCounter', 'renderNpcQueue', 'renderWorldPicker', 'renderAuction',
   'renderContacts', 'renderMarketBoard', 'renderItemDetail', 'renderEventLog',
   'renderMachineZone', 'renderBaseView', 'renderLootClaim', 'renderDispatchPanel', 'renderMarketTicker'
  ].forEach(function (name) {
    const orig = realUI[name];
    if (typeof orig !== 'function') return;
    realUI[name] = function (node, data, cb) {
      const r = orig.apply(this, arguments);
      if (name === 'renderMachineZone') { callbacks.machines = data; callbacks.machinesCb = cb; }
      else if (name === 'renderBaseView') { callbacks.baseNode = node; callbacks.baseCb = cb; }
      else if (name === 'renderDispatchPanel') { callbacks.dispatch = cb; }
      return r;
    };
  });
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks, context,
    /* 确定性随机：把沙箱里的 Math.random 钉死，
     * 这样「必定失败」这种分支才能被确定地走到。 */
    forceRandom(fn) { context.Math.random = fn; },
    core() { return window.WastelandCore; },
    state() { return window.WastelandShop.getState(); }
  };
}
function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
}
function deepText(node) {
  let t = node.textContent || '';
  (node.children || []).forEach(function (c) { t += deepText(c); });
  return t;
}
function walk(node, out) {
  out.push(node);
  (node.children || []).forEach(function (c) { walk(c, out); });
  return out;
}
/* 机器区场景：一台指定机器。
 * 机器有归属世界（丹炉/符台/灵田在宗门界，熔炉/装配台/化工台在废土），
 * 场景必须把店开在机器所属的界，否则那台机器是「外来的手艺」，
 * 界面根本不会列它的配方。 */
function machineScene(machineKey) {
  const s = createSession();
  const s2 = rewrite(s, function (st) {
    st.gold = 999999;
    const core = s.core();
    const def = core.machineDef(machineKey);
    if (def && def.world) st.worldId = def.world;
    const machine = core.createMachine(machineKey);
    core.place(st.baseState.freeGrid, machine, 0, 0);
  });
  s2.nodes.get('wl-switch-base').onclick();
  return s2;
}
function machineZoneText(sess) {
  const UI = sess.window.WastelandUI;
  const container = makeNode('div');
  UI.renderMachineZone(container, sess.callbacks.machines, {
    onBuy: function () {}, onProduce: function () {}, onScrap: function () {}, onUpgrade: function () {}
  });
  return {text: deepText(container), tree: container};
}

const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n      ' + e.message); }
}
function loadCoreAlone() {
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  vm.runInContext(coreSrc, context, {filename: 'wasteland-core.js'});
  return context.window.WastelandCore;
}

/* ══ 一、口径只有一处 ═════════════════════════════════════ */
console.log('\n[一] 成功 / 失败产物的口径只有一处');

test('D81: core 必须导出 recipeFailOutput 与 recipeSuccessOutput', function () {
  assert.ok(/recipeFailOutput\s*:\s*recipeFailOutput/.test(coreSrc),
    'recipeFailOutput 必须被导出 —— 界面要查表，不许自己拼');
  assert.ok(/recipeSuccessOutput\s*:\s*recipeSuccessOutput/.test(coreSrc),
    'recipeSuccessOutput 必须被导出');
});

test('D81: 口径函数不许抽随机数（PRNG 契约）', function () {
  ['function recipeFailOutput', 'function recipeSuccessOutput'].forEach(function (sig) {
    const i = coreSrc.indexOf(sig);
    assert.ok(i > 0, 'core 必须有 ' + sig);
    const j = coreSrc.indexOf('\n  function ', i + 10);
    const body = coreSrc.slice(i, j > 0 ? j : i + 1200);
    assert.ok(!/Math\.random\s*\(/.test(body),
      sig + ' 抽了随机数 —— 会把种子流往后推');
  });
});

test('D81: 界面不许自己拼失败产物（不许直接读 recipe.failOutput）', function () {
  assert.ok(uiSrc.indexOf('recipe.failOutput') < 0,
    '界面自己去读 recipe.failOutput 了 —— 口径会跟 core 分叉');
  assert.ok(/d\.failOutputs/.test(uiSrc), '界面必须从商店下发的 failOutputs 取数据');
});

test('D81: shop 不许自己拼失败产物', function () {
  assert.ok(/Core\.recipeFailOutput/.test(shopSrc),
    'shop 必须调 Core.recipeFailOutput');
  assert.ok(/failOutputs\s*:/.test(shopSrc), 'shop 必须下发 failOutputs');
  assert.ok(/successOutputs\s*:/.test(shopSrc), 'shop 必须下发 successOutputs');
});

/* ══ 二、口径本身 ═════════════════════════════════════════ */
console.log('\n[二] 口径本身');

test('D81: 每道有失败率的配方都必须有失败产物口径', function () {
  const C = loadCoreAlone();
  const RECIPES = C.RECIPE_DEFS || {};
  let withFail = 0;
  Object.keys(RECIPES).forEach(function (rid) {
    const r = RECIPES[rid];
    if (!r.failChance) return;
    withFail++;
    const fo = C.recipeFailOutput(r);
    assert.ok(fo, rid + ' 必须有失败产物口径 —— 实测：null');
    assert.ok(fo.name, rid + ' 的失败产物必须有名字');
    assert.ok(fo.qty >= 1, rid + ' 的失败产物数量必须 ≥ 1');
    assert.ok(typeof fo.totalValue === 'number', rid + ' 的失败产物必须有价值');
    assert.ok(fo.cells >= 1, rid + ' 的失败产物必须报告占格数');
  });
  assert.ok(withFail >= 20, '至少要检查 20 道有失败率的配方 —— 实测：' + withFail);
});

test('D81: 失败产物的名字数量价值必须与目录一致', function () {
  const C = loadCoreAlone();
  const RECIPES = C.RECIPE_DEFS || {};
  const CAT = C.ITEM_CATALOG || {};
  Object.keys(RECIPES).forEach(function (rid) {
    const r = RECIPES[rid];
    if (!r.failChance || !r.failOutput) return;
    const fo = C.recipeFailOutput(r);
    const item = CAT[r.failOutput.skuId];
    assert.ok(item, rid + ' 的失败产物 ' + r.failOutput.skuId + ' 不在目录里');
    assert.equal(fo.name, item.name, rid + ' 的失败产物名字对不上');
    assert.equal(fo.qty, r.failOutput.qty, rid + ' 的失败产物数量对不上');
    assert.equal(fo.unitPrice, item.basePrice, rid + ' 的失败产物单价对不上');
    assert.equal(fo.totalValue, item.basePrice * r.failOutput.qty, rid + ' 的失败产物总额对不上');
    assert.equal(fo.cells, (item.w || 1) * (item.h || 1) * r.failOutput.qty,
      rid + ' 的失败产物占格数对不上');
  });
});

test('D81: 成功产物口径必须与目录一致', function () {
  const C = loadCoreAlone();
  const RECIPES = C.RECIPE_DEFS || {};
  const CAT = C.ITEM_CATALOG || {};
  Object.keys(RECIPES).forEach(function (rid) {
    const r = RECIPES[rid];
    const so = C.recipeSuccessOutput(r);
    assert.ok(so, rid + ' 必须有成功产物口径');
    const item = CAT[r.output.skuId];
    assert.equal(so.name, item.name, rid + ' 的成功产物名字对不上');
    assert.equal(so.totalValue, item.basePrice * r.output.qty, rid + ' 的成功产物总额对不上');
    assert.equal(so.cells, (item.w || 1) * (item.h || 1) * r.output.qty,
      rid + ' 的成功产物占格数对不上');
  });
});

test('D81: 失败产物的价值必须低于成功产物（失败真的是亏）', function () {
  const C = loadCoreAlone();
  const RECIPES = C.RECIPE_DEFS || {};
  Object.keys(RECIPES).forEach(function (rid) {
    const r = RECIPES[rid];
    if (!r.failChance) return;
    const so = C.recipeSuccessOutput(r);
    const fo = C.recipeFailOutput(r);
    assert.ok(fo.totalValue < so.totalValue,
      rid + ' 的失败产物不该比成功产物还值钱 —— 失败值 ' + fo.totalValue +
      ' 成功值 ' + so.totalValue);
  });
});

/* ══ 三、面板数据必须下发 ═════════════════════════════════ */
console.log('\n[三] 面板数据必须下发');

test('D81: 面板数据必须下发成功与失败产物', function () {
  const s = machineScene('smelter');
  const d = s.callbacks.machines;
  assert.ok(d.failOutputs, '面板数据必须下发 failOutputs');
  assert.ok(d.successOutputs, '面板数据必须下发 successOutputs');
  assert.ok(d.failOutputs.melt_iron, '熔炼铁锭的失败产物必须下发');
  assert.ok(d.successOutputs.melt_iron, '熔炼铁锭的成功产物必须下发');
});

test('D81: 下发的失败产物必须与 core 口径一致', function () {
  const C = loadCoreAlone();
  const s = machineScene('smelter');
  const d = s.callbacks.machines;
  Object.keys(d.failOutputs).forEach(function (rid) {
    const truth = C.recipeFailOutput(C.RECIPE_DEFS[rid]);
    assert.deepEqual(d.failOutputs[rid], truth,
      rid + ' 的失败产物与 core 不一致 —— 实测：' + JSON.stringify(d.failOutputs[rid]));
  });
});

/* ══ 四、界面上必须写出来 ═════════════════════════════════ */
console.log('\n[四] 界面上必须写出来');

test('D81: 配方行必须写出失败产物是什么', function () {
  const s = machineScene('smelter');
  const z = machineZoneText(s);
  assert.ok(/失败出\s*炉渣/.test(z.text),
    '熔炉的配方行必须写出「失败出 炉渣」—— 实测：' + z.text.slice(0, 500));
});

test('D81: 配方行必须写出失败产物的价值', function () {
  const s = machineScene('smelter');
  const z = machineZoneText(s);
  /* 熔炼铁锭失败得 炉渣×1，值 ¤6 —— 必须精确出现这一串，
   * 不能只断言「有个 ¤N」，否则「成功值 ¤40」会把它顶过去。 */
  assert.ok(/失败出 炉渣×1（约 ¤6）/.test(z.text),
    '必须精确写出「失败出 炉渣×1（约 ¤6）」—— 实测：' + z.text.slice(0, 600));
});

test('D81: 配方行必须写出失败比成功差多少', function () {
  const s = machineScene('smelter');
  const z = machineZoneText(s);
  /* 成功 铁锭1kg×2 = ¤40，失败 ¤6，差 ¤34。 */
  assert.ok(/成功值约 ¤40/.test(z.text),
    '必须写出「成功值约 ¤40」—— 实测：' + z.text.slice(0, 600));
  assert.ok(/这一炉差 ¤34/.test(z.text),
    '必须写出「这一炉差 ¤34」—— 实测：' + z.text.slice(0, 600));
});

test('D81: 失败产物比成品还占地方时必须说出来', function () {
  /* 丹炉：疗伤丹失败出 废丹×2（2 格），成品 疗伤丹×1（1 格） */
  const s = machineScene('alchemy_furnace');
  const z = machineZoneText(s);
  assert.ok(/且占 2 格（成品只占 1 格）/.test(z.text),
    '必须写出「且占 2 格（成品只占 1 格）」—— 实测：' + z.text.slice(0, 900));
});

test('D81: 每台机器的每道配方都必须写出失败产物', function () {
  const C = loadCoreAlone();
  const RECIPES = C.RECIPE_DEFS || {};
  const MACHINES = C.MACHINE_DEFS || {};
  let checked = 0;
  Object.keys(MACHINES).forEach(function (mk) {
    const def = MACHINES[mk];
    const s = machineScene(mk);
    const z = machineZoneText(s);
    (def.recipes || []).forEach(function (rid) {
      if (!RECIPES[rid] || !RECIPES[rid].failChance) return;
      const fo = C.recipeFailOutput(RECIPES[rid]);
      const re = new RegExp('失败出\\s*' + fo.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      assert.ok(re.test(z.text),
        mk + '/' + rid + ' 必须写出「失败出 ' + fo.name + '」—— 实测：' + z.text.slice(0, 800));
      checked++;
    });
  });
  assert.ok(checked >= 20, '至少要检查 20 道配方 —— 实测：' + checked);
});

/* ══ 五、事件必须点名 ═════════════════════════════════════ */
console.log('\n[五] 开工与结算事件必须点名失败产物');

test('D81: 开工事件必须点名失败产物', function () {
  const s = createSession();
  const s2 = rewrite(s, function (st) {
    st.gold = 999999;
    const core = s.core();
    const machine = core.createMachine('smelter');
    core.place(st.baseState.freeGrid, machine, 0, 0);
    st.baseState.fixedSlots.power = {installed: true, level: 1, fuel: 999};
  });
  s2.nodes.get('wl-switch-base').onclick();
  const machineId = Object.keys(s2.state().baseState.freeGrid.items)[0];
  /* 给足原料 */
  const st = s2.state();
  const core = s2.core();
  for (let i = 0; i < 8; i++) {
    const item = core.createItem('junk_metal', {quality: 3, genuine: true, origin: 'trade'});
    let placed = false;
    for (let row = 0; row < st.grid.rows && !placed; row++) {
      for (let col = 0; col < st.grid.cols && !placed; col++) {
        if (core.canPlace(st.grid, item, col, row)) { core.place(st.grid, item, col, row); placed = true; }
      }
    }
  }
  s2.values.set(SAVE_KEY, JSON.stringify(st));
  const s3 = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)});
  s3.nodes.get('wl-switch-base').onclick();
  const mid = Object.keys(s3.state().baseState.freeGrid.items)[0];
  s3.callbacks.machinesCb.onProduce(mid, 'melt_iron');
  const evts = (s3.state().todayEvents || []).filter(function (e) { return e.type === 'produce'; });
  assert.ok(evts.length, '必须有开工事件');
  const desc = evts[evts.length - 1].desc || '';
  assert.ok(/炉渣/.test(desc),
    '开工事件必须点名失败产物「炉渣」—— 实测：' + desc);
  assert.ok(!/只出副产物/.test(desc),
    '开工事件不许再写「失败只出副产物」这种空话 —— 实测：' + desc);
});

test('D81: 失败结算事件必须点名拿到了什么', function () {
  const s = createSession();
  const s2 = rewrite(s, function (st) {
    st.gold = 999999;
    const core = s.core();
    const machine = core.createMachine('smelter');
    core.place(st.baseState.freeGrid, machine, 0, 0);
    st.baseState.fixedSlots.power = {installed: true, level: 1, fuel: 999};
  });
  s2.nodes.get('wl-switch-base').onclick();
  const st = s2.state();
  const core = s2.core();
  for (let i = 0; i < 8; i++) {
    const item = core.createItem('junk_metal', {quality: 3, genuine: true, origin: 'trade'});
    let placed = false;
    for (let row = 0; row < st.grid.rows && !placed; row++) {
      for (let col = 0; col < st.grid.cols && !placed; col++) {
        if (core.canPlace(st.grid, item, col, row)) { core.place(st.grid, item, col, row); placed = true; }
      }
    }
  }
  s2.values.set(SAVE_KEY, JSON.stringify(st));
  const s3 = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)});
  s3.nodes.get('wl-switch-base').onclick();
  const mid = Object.keys(s3.state().baseState.freeGrid.items)[0];
  s3.callbacks.machinesCb.onProduce(mid, 'melt_iron');
  /* 钉死随机数：判定失败那一处是 `Math.random() < recipeFailChance(...)`，
   * 返回 0 必定失败。
   * 注意 resolveProduction 里还有品质/纯度的随机数，
   * 一次性全钉 0 会让品质恒为最低 —— 但这不影响本条断言
   * （我们只关心事件文案，不关心货的品质）。 */
  s3.forceRandom(function () { return 0; });
  /* 推进到结算（熔炼铁锭 1 天）。
   * 注意：endDay 每次都会清空 todayEvents ——
   * 所以必须**逐日检查**，推进到结算事件出现为止，
   * 不能一口气推 6 天（那样第 1 天的结算事件会被后面的 endDay 抹掉）。 */
  let bad = null;
  for (let d = 0; d < 6 && !bad; d++) {
    const btn = s3.nodes.get('wl-end-day-btn');
    if (btn && btn.onclick) btn.onclick();
    const all = (s3.state().todayEvents || []);
    bad = all.filter(function (e) { return e.type === 'produce_bad'; })[0] || null;
  }
  assert.ok(bad, '必须出现一条失败结算事件 —— 钉死随机数后仍没失败，说明判定路径变了');
  const desc = bad.desc || '';
  assert.ok(/炉渣/.test(desc),
    '失败结算事件必须点名「炉渣」—— 实测：' + desc);
  assert.ok(/¤6/.test(desc),
    '失败结算事件必须报出值 ¤6 —— 实测：' + desc);
});

/* ══ 六、老存档不许崩 ═════════════════════════════════════ */
console.log('\n[六] 老存档');

test('D81: 拿不到 failOutputs 时界面不许崩', function () {
  const s = machineScene('smelter');
  const data = s.callbacks.machines;
  delete data.failOutputs;
  delete data.successOutputs;
  const UI = s.window.WastelandUI;
  const container = makeNode('div');
  UI.renderMachineZone(container, data, {
    onBuy: function () {}, onProduce: function () {}, onScrap: function () {}, onUpgrade: function () {}
  });
  const text = deepText(container);
  assert.ok(/失败率/.test(text), '老存档也必须渲染出配方行 —— 实测：' + text.slice(0, 300));
});

test('D81: 界面必须在没有 failOutputs 时跳过那一行而不是崩', function () {
  assert.ok(/d\.failOutputs\s*&&\s*d\.failOutputs\[rid\]/.test(uiSrc),
    '界面没有 failOutputs 的兜底 —— 老存档会崩');
});

console.log('\n' + '-'.repeat(56));
console.log('D81 contract: ' + passed + ' pass / ' + failed + ' fail');
console.log('-'.repeat(56));
process.exit(failed ? 1 : 0);
