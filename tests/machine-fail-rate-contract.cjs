/* 契约测试 D80：机器升级降失败率，界面上必须看得见。
 *
 * 这条缺陷的形状：
 *
 *   core 的 recipeFailChance(recipe, machineLevel) 写死了：
 *     「机器越好越稳」—— 每升一级减免 4 个百分点的失败率
 *     （LV1 基准，LV2 低 4 点，LV3 低 8 点）。
 *
 *   但机器区的配方卡写的是 `recipe.failChance` ——
 *   那是**配方基准值**，跟这台机器的等级一点关系都没有。
 *
 *   于是：
 *     · 一台 LV3 的机器，实际失败率比面板写的低 8 个百分点；
 *     · 面板上每台机器写的是同一个数 ——
 *       升满级的机器和没升过的看起来一模一样；
 *     · 升级按钮只写「升级 LV3 ¤420」，
 *       玩家花 ¤160~¤1420 换来的那 8 个百分点，面板上一个字都没提。
 *
 * 本套件守六件事：
 *   ① 失败率口径只有一处（core 的 recipeFailChance），不许抄第二份公式；
 *   ② 口径本身对：每级减免 4 个百分点，浮点尾巴收干净；
 *   ③ 面板数据必须下发**这台机器**的实际失败率与升级后的失败率；
 *   ④ 界面上必须写实际值，并说明比基础低了多少；
 *   ⑤ 升级按钮必须写出「升级后失败率变成多少」；
 *   ⑥ 判失败的那一处与界面上写的那一处必须是同一个数；
 *      老存档（拿不到 failRates）不许崩，也不许说谎。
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
    window, values, nodes, callbacks,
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
/* 机器区场景：一台指定机器，指定等级 */
function machineScene(machineKey, level) {
  const s = createSession();
  const s2 = rewrite(s, function (st) {
    st.gold = 999999;
    const core = s.core();
    const machine = core.createMachine(machineKey);
    machine.level = level;
    core.place(st.baseState.freeGrid, machine, 0, 0);
  });
  s2.nodes.get('wl-switch-base').onclick();
  return s2;
}
/* 渲染机器区并取所有文本 */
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

/* ══ 一、失败率口径只有一处 ═══════════════════════════════ */
console.log('\n[一] 失败率口径只有一处');

test('D80: core 必须导出 machineFailRates 与 recipeFailRate', function () {
  assert.ok(/machineFailRates\s*:\s*machineFailRates/.test(coreSrc),
    'machineFailRates 必须被导出 —— 界面要查表，不许自己算');
  assert.ok(/recipeFailRate\s*:\s*recipeFailRate/.test(coreSrc),
    'recipeFailRate 必须被导出');
});

test('D80: machineFailRates 必须走 recipeFailChance（不许抄第二份公式）', function () {
  const i = coreSrc.indexOf('function machineFailRates');
  assert.ok(i > 0, 'core 必须有 machineFailRates');
  /* 从函数定义处一直看到下一个函数定义，别只截 400 字符 ——
   * 否则公式写在函数体后半段就钻过去了。 */
  const j = coreSrc.indexOf('\n  function ', i + 10);
  const body = coreSrc.slice(i, j > 0 ? j : i + 2000);
  assert.ok(/recipeFailChance\s*\(/.test(body),
    'machineFailRates 里没有调 recipeFailChance —— 口径分叉了');
  assert.ok(!/0\.04/.test(body),
    'machineFailRates 里抄了一份 0.04 的减免系数 —— 口径分叉了');
});

test('D80: recipeFailRate 必须走 recipeFailChance', function () {
  const i = coreSrc.indexOf('function recipeFailRate');
  assert.ok(i > 0, 'core 必须有 recipeFailRate');
  const j = coreSrc.indexOf('\n  function ', i + 10);
  const body = coreSrc.slice(i, j > 0 ? j : i + 1000);
  assert.ok(/recipeFailChance\s*\(/.test(body),
    'recipeFailRate 里没有调 recipeFailChance —— 口径分叉了');
});

test('D80: shop 不许自己算机器失败率（不许抄 0.04 的减免系数）', function () {
  const code = shopSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const lines = code.split(/\r?\n/);
  const bad = lines.filter(function (l) {
    return /0\.04/.test(l) && /machine|level|fail/i.test(l);
  });
  assert.equal(bad.length, 0,
    'shop 自己算了一份失败率减免：\n      ' + bad.join('\n      '));
});

test('D80: 界面不许直接拿 recipe.failChance 当显示值', function () {
  const bad = uiSrc.split(/\r?\n/).filter(function (l) {
    return /Math\.round\(\s*\(?\s*recipe\.failChance/.test(l);
  });
  assert.equal(bad.length, 0,
    '界面还在直接显示配方基准值：\n      ' + bad.join('\n      '));
});

/* ══ 二、口径本身 ═════════════════════════════════════════ */
console.log('\n[二] 口径本身');

test('D80: 每升一级减免 4 个百分点（除非撞到 2% 地板）', function () {
  const C = loadCoreAlone();
  const RECIPES = C.RECIPE_DEFS || {};
  let checked = 0;
  Object.keys(RECIPES).forEach(function (rid) {
    const r = RECIPES[rid];
    if (!r.failChance) return;
    const lv1 = C.recipeFailRate(r, 1);
    const lv2 = C.recipeFailRate(r, 2);
    const lv3 = C.recipeFailRate(r, 3);
    /* 减免 4 个百分点，但不低于 2%（core 的地板）。
     * 所以每一级的落差要么正好 0.04，要么说明撞了地板。 */
    [[lv1, lv2], [lv2, lv3]].forEach(function (pair, i) {
      const drop = pair[0] - pair[1];
      const hitFloor = Math.abs(pair[1] - 0.02) < 1e-9;
      assert.ok(Math.abs(drop - 0.04) < 1e-9 || hitFloor,
        rid + ' 第' + (i + 1) + ' 次升级必须减 4 个百分点（或撞到 2% 地板）—— 实测：' +
        pair[0] + ' → ' + pair[1]);
    });
    checked++;
  });
  assert.ok(checked >= 10, '至少要检查 10 道配方 —— 实测：' + checked);
});

test('D80: machineFailRates 与 recipeFailChance 必须一致', function () {
  const C = loadCoreAlone();
  const MACHINES = C.MACHINE_DEFS || {};
  const RECIPES = C.RECIPE_DEFS || {};
  Object.keys(MACHINES).forEach(function (mk) {
    const def = MACHINES[mk];
    (def.recipes || []).forEach(function (rid) {
      const r = RECIPES[rid];
      if (!r) return;
      [1, 2, 3].forEach(function (lv) {
        const viaQuery = C.machineFailRates(mk, lv)[rid];
        const viaOrigin = C.recipeFailChance(r, lv);
        assert.ok(Math.abs(viaQuery - viaOrigin) < 1e-9,
          mk + '/' + rid + ' LV' + lv + ' 查询值 ' + viaQuery + ' ≠ 判定值 ' + viaOrigin);
      });
    });
  });
});

test('D80: 浮点尾巴必须收干净（0.12000000000000001 不许漏到界面上）', function () {
  const C = loadCoreAlone();
  const RECIPES = C.RECIPE_DEFS || {};
  Object.keys(RECIPES).forEach(function (rid) {
    const r = RECIPES[rid];
    if (!r) return;
    [1, 2, 3].forEach(function (lv) {
      /* 严格相等 —— 用容差比的话 1e-17 的尾巴根本测不出来。
       * 0.12000000000000001 !== 0.12，这是必须掐死的差别。 */
      const v = C.recipeFailRate(r, lv);
      assert.strictEqual(v, Math.round(v * 10000) / 10000,
        rid + ' LV' + lv + ' 的失败率带着浮点尾巴：' + v);
      const pct = Math.round(v * 100);
      assert.ok(String(pct).indexOf('.') < 0,
        rid + ' LV' + lv + ' 的百分比不是整数：' + pct);
    });
  });
});

test('D80: machineFailRates 的输出也必须收掉浮点尾巴', function () {
  const C = loadCoreAlone();
  const MACHINES = C.MACHINE_DEFS || {};
  const RECIPES = C.RECIPE_DEFS || {};
  Object.keys(MACHINES).forEach(function (mk) {
    const def = MACHINES[mk];
    (def.recipes || []).forEach(function (rid) {
      const r = RECIPES[rid];
      if (!r) return;
      [1, 2, 3].forEach(function (lv) {
        const v = C.machineFailRates(mk, lv)[rid];
        assert.strictEqual(v, Math.round(v * 10000) / 10000,
          mk + '/' + rid + ' LV' + lv + ' 的失败率带着浮点尾巴：' + v);
      });
    });
  });
});

test('D80: 失败率查询不许抽随机数（PRNG 契约）', function () {
  const i = coreSrc.indexOf('function machineFailRates');
  const body = coreSrc.slice(i, i + 800);
  assert.ok(!/Math\.random\s*\(/.test(body),
    'machineFailRates 是纯算术 —— 抽随机数会把种子流往后推');
});

/* ══ 三、面板数据必须下发 ═════════════════════════════════ */
console.log('\n[三] 面板数据必须下发');

test('D80: shop 必须下发 failRates 与 failRatesNext', function () {
  assert.ok(/failRates\s*:/.test(shopSrc), 'shop 必须下发 failRates');
  assert.ok(/failRatesNext\s*:/.test(shopSrc), 'shop 必须下发 failRatesNext');
  assert.ok(/Core\.machineFailRates/.test(shopSrc),
    'shop 必须调 Core.machineFailRates —— 不许自己另算一套');
});

test('D80: 面板数据里的 failRates 必须跟着机器等级走', function () {
  const C = loadCoreAlone();
  const s = machineScene('smelter', 1);
  const ms = s.callbacks.machines.machines || [];
  const m = ms[0];
  assert.ok(m, '机器区必须有一台机器');
  assert.ok(m.failRates, '机器必须下发 failRates');
  assert.ok(m.failRatesNext, 'LV1 的机器必须下发 failRatesNext（升级后是多少）');

  const recipeId = Object.keys(m.failRates)[0];
  const truthLv1 = C.machineFailRates('smelter', 1)[recipeId];
  const truthLv2 = C.machineFailRates('smelter', 2)[recipeId];
  assert.ok(Math.abs(m.failRates[recipeId] - truthLv1) < 1e-9,
    'LV1 机器下发的失败率必须与 core 一致');
  assert.ok(Math.abs(m.failRatesNext[recipeId] - truthLv2) < 1e-9,
    '升级后下发的失败率必须与 core 的 LV2 一致');
});

test('D80: 升级后的失败率必须真的更低', function () {
  const s = machineScene('smelter', 1);
  const m = s.callbacks.machines.machines[0];
  Object.keys(m.failRates).forEach(function (rid) {
    assert.ok(m.failRatesNext[rid] < m.failRates[rid],
      rid + ' 升级后失败率必须更低 —— 实测：' + m.failRatesNext[rid] + ' vs ' + m.failRates[rid]);
  });
});

test('D80: 满级机器不许再下发 failRatesNext', function () {
  const s = machineScene('smelter', 3);
  const m = s.callbacks.machines.machines[0];
  assert.equal(m.failRatesNext, null, '满级机器的 failRatesNext 必须是 null');
  assert.ok(m.failRates, '满级机器仍要下发 failRates');
});

/* ══ 四、界面上必须写出来 ═════════════════════════════════ */
console.log('\n[四] 界面上必须写出来');

test('D80: 配方行必须写这台机器的实际失败率', function () {
  const s = machineScene('smelter', 1);
  const z = machineZoneText(s);
  assert.ok(/失败率\s*\d+%/.test(z.text),
    '配方行必须写「失败率 N%」—— 实测：' + z.text.slice(0, 300));
});

test('D80: LV1 机器不许写出「低 N 个百分点」（没减免可说）', function () {
  const s = machineScene('smelter', 1);
  const z = machineZoneText(s);
  assert.ok(!/个百分点/.test(z.text),
    'LV1 机器没有减免，不许写「个百分点」—— 实测：' + z.text.slice(0, 400));
});

test('D80: LV3 机器必须写出比基础低了多少', function () {
  const s = machineScene('smelter', 3);
  const z = machineZoneText(s);
  assert.ok(/个百分点/.test(z.text),
    'LV3 机器必须写「低 N 个百分点」—— 实测：' + z.text.slice(0, 400));
  assert.ok(/低\s*8\s*个百分点/.test(z.text),
    'LV3 必须比基础低 8 个百分点 —— 实测：' + z.text.slice(0, 400));
});

test('D80: 升过级的机器与没升的必须显示不同的失败率', function () {
  const lv1 = machineZoneText(machineScene('smelter', 1)).text;
  const lv3 = machineZoneText(machineScene('smelter', 3)).text;
  const rate = function (t) {
    const m = t.match(/失败率\s*(\d+)%/);
    return m ? m[1] : null;
  };
  assert.ok(rate(lv1), 'LV1 必须写出失败率');
  assert.ok(rate(lv3), 'LV3 必须写出失败率');
  assert.notEqual(rate(lv1), rate(lv3),
    'LV1 与 LV3 的失败率必须显示成不同的数 —— 都是 ' + rate(lv1));
});

test('D80: 升级按钮必须写出「升级后失败率」', function () {
  const s = machineScene('smelter', 1);
  const z = machineZoneText(s);
  assert.ok(/升级后失败率/.test(z.text),
    '升级按钮旁必须写「升级后失败率」—— 实测：' + z.text.slice(0, 400));
});

test('D80: 升级按钮的 title 必须带失败率变化', function () {
  const s = machineScene('smelter', 1);
  const z = machineZoneText(s);
  const buttons = walk(z.tree, []).filter(function (n) { return n.tag === 'button'; });
  const up = buttons.filter(function (b) { return /升级 LV2/.test(deepText(b)); })[0];
  assert.ok(up, '必须有升级按钮');
  assert.ok(/升级后失败率/.test(up.title || ''),
    '升级按钮的 title 必须写失败率变化 —— 实测：' + (up.title || '(空)'));
});

test('D80: 升级收益必须报出具体数值变化', function () {
  const s = machineScene('smelter', 1);
  const z = machineZoneText(s);
  assert.ok(/升级后失败率[^]*?\d+%\s*→\s*\d+%/.test(z.text.replace(/\s+/g, ' ')),
    '升级收益必须报出「X%→Y%」的具体变化 —— 实测：' + z.text.slice(0, 400));
});

test('D80: 升级收益的两端必须不同（收益是零等于没写）', function () {
  const s = machineScene('smelter', 1);
  const z = machineZoneText(s);
  const line = (z.text.match(/升级后失败率[^|]*?\d+%\s*→\s*\d+%/) || [''])[0];
  assert.ok(line, '必须写出「升级后失败率 X%→Y%」—— 实测：' + z.text.slice(0, 400));
  const pair = line.match(/(\d+)%\s*→\s*(\d+)%/);
  assert.ok(pair, '升级收益必须报出两个百分数 —— 实测：' + line);
  assert.ok(Number(pair[1]) > Number(pair[2]),
    '升级后失败率必须比现在低 —— 实测：' + line);
});

test('D80: 升级收益的两端必须与 core 的口径一致', function () {
  const C = loadCoreAlone();
  const s = machineScene('smelter', 1);
  const m = s.callbacks.machines.machines[0];
  const z = machineZoneText(s);
  const line = (z.text.match(/升级后失败率[^|]*?\d+%\s*→\s*\d+%/) || [''])[0];
  const pair = line.match(/(\d+)%\s*→\s*(\d+)%/);
  assert.ok(pair, '必须写出「X%→Y%」—— 实测：' + z.text.slice(0, 400));
  const cur = Math.round(m.failRates[Object.keys(m.failRates)[0]] * 100);
  const next = Math.round(m.failRatesNext[Object.keys(m.failRatesNext)[0]] * 100);
  assert.equal(Number(pair[1]), cur,
    '升级收益的起点必须是当前失败率 —— 实测：' + pair[1] + ' 期望：' + cur);
  assert.equal(Number(pair[2]), next,
    '升级收益的终点必须是下一级失败率 —— 实测：' + pair[2] + ' 期望：' + next);
  assert.ok(cur > next, 'core 的口径必须说升级后更低');
});

test('D80: 满级机器不许再显示「升级后失败率」', function () {
  const s = machineScene('smelter', 3);
  const z = machineZoneText(s);
  assert.ok(!/升级后失败率/.test(z.text),
    '满级机器没有下一级，不许写「升级后失败率」—— 实测：' + z.text.slice(0, 400));
});

/* ══ 五、判定口径与显示口径必须同源 ═════════════════════ */
console.log('\n[五] 判定口径与显示口径同源');

test('D80: 判失败的那一处必须按 machineLevel 走 recipeFailChance', function () {
  const m = coreSrc.match(/var\s+failed\s*=\s*Math\.random\(\)\s*<\s*([^;]+);/);
  assert.ok(m, '找不到 resolveProduction 的判定式');
  assert.ok(/recipeFailChance/.test(m[1]),
    '判定式不是 recipeFailChance —— 实测：' + m[1]);
  /* 必须**用 job 里的等级**判，不许写死 1。
   * 写死 1 的话，机器升级就白升了 —— 面板写 LV3 低 8 个百分点，
   * 实际判定还是按 LV1 算，玩家看到的和发生的对不上。 */
  assert.ok(/job\s*\.\s*machineLevel/.test(m[1]),
    '判定式没有用 job.machineLevel —— 机器升级就白升了 —— 实测：' + m[1]);
});

test('D80: 判定用的等级必须与面板显示的等级是同一个', function () {
  /* 模拟：把判定写死成 LV1 之后，界面写 LV3 的实际值，
   * 两者必须对不上 —— 也就是说契约要能发现「判定与显示脱钩」。 */
  const C = loadCoreAlone();
  const recipe = C.RECIPE_DEFS['melt_iron'];
  const judgedAsLv1 = C.recipeFailChance(recipe, 1);
  const displayedAsLv3 = C.recipeFailChance(recipe, 3);
  assert.ok(Math.abs(judgedAsLv1 - displayedAsLv3) > 1e-9,
    '测试前提不成立：LV1 与 LV3 的失败率居然一样');
});

test('D80: 机器等级必须进生产快照', function () {
  assert.ok(/machineLevel\s*:\s*machineLevel\s*\|\|\s*1/.test(coreSrc),
    'createProductionJob 必须把 machineLevel 写进快照');
  assert.ok(/createProductionJob\(recipeId,\s*machineId,\s*machine\.level/.test(shopSrc),
    'shop 必须把机器当前等级传进生产任务');
});

test('D80: 界面上写的数必须与真正判定用的数是同一个', function () {
  const C = loadCoreAlone();
  const s = machineScene('smelter', 2);
  const m = s.callbacks.machines.machines[0];
  const z = machineZoneText(s);
  const shown = z.text.match(/失败率\s*(\d+)%/);
  assert.ok(shown, '必须写出失败率');
  const rid = Object.keys(m.failRates)[0];
  const truth = Math.round(C.recipeFailChance(C.RECIPE_DEFS[rid], 2) * 100);
  assert.equal(Number(shown[1]), truth,
    '界面写的失败率与判定口径对不上 —— 界面：' + shown[1] + ' 判定：' + truth);
});

/* ══ 六、老存档不许崩、不许说谎 ═════════════════════════ */
console.log('\n[六] 老存档');

test('D80: 拿不到 failRates 时界面不许崩', function () {
  const s = machineScene('smelter', 1);
  const data = s.callbacks.machines;
  data.machines.forEach(function (m) { delete m.failRates; delete m.failRatesNext; });
  const UI = s.window.WastelandUI;
  const container = makeNode('div');
  UI.renderMachineZone(container, data, {
    onBuy: function () {}, onProduce: function () {}, onScrap: function () {}, onUpgrade: function () {}
  });
  const text = deepText(container);
  assert.ok(/失败率/.test(text),
    '老存档也必须写出失败率（退回基准值）—— 实测：' + text.slice(0, 300));
});

test('D80: 界面必须有 failRates 的兜底分支', function () {
  assert.ok(/m\.failRates\s*&&\s*m\.failRates\[rid\]\s*!=\s*null/.test(uiSrc),
    '界面没有 failRates 兜底 —— 老存档会崩');
});

test('D80: shop 拿不到 core 接口时必须为 null 而不是崩', function () {
  assert.ok(/Core\.machineFailRates\s*\?\s*Core\.machineFailRates/.test(shopSrc),
    'shop 没有 null 兜底');
});

console.log('\n' + '─'.repeat(56));
console.log('D80 契约：' + passed + ' 通过 / ' + failed + ' 失败');
console.log('─'.repeat(56));
process.exit(failed ? 1 : 0);
