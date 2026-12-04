/* 契约测试 D82：商旅带来的货里有 10% 是仿品，界面上必须看得见。
 *
 * 这条缺陷的形状：
 *
 *   shop 的 `_generateVisitorOffers` 里：
 *     var genuine = Math.random() > VISITOR_FAKE_CHANCE;   // VISITOR_FAKE_CHANCE = 0.10
 *
 *   也就是说 —— **上门商旅带来的每一件货，都有 10% 的概率是仿品**。
 *   而这是**前期唯一的进货来源**。
 *
 *   界面上：
 *     · 货架只写：品类 / 品质 / 剩 N 件 / 他要价 / 市场价 / 转手%
 *     · 详情面板只写：真伪要买回去、查过才知道（D41 刻意如此）
 *     · **没有任何一处写着「他带来的货里有 10% 是仿品」**
 *
 *   D41 刻意封掉了「看价格就知道真假」那条漏底 —— 那是对的，
 *   但它把**唯一剩下的那条信息通路**（明说仿品率）一起封了：
 *   玩家现在既看不出、也猜不到，**只能赌**。
 *
 *   而这条赌注的规模玩家算不出来：
 *     买 4 件 → 期望 0.4 件是假的 → 期望损失约 26% 的货值
 *     （一件假货按 35% 卖，亏 65%）
 *
 * 本套件守五件事：
 *   ① 仿品率口径只有一处（shop 的 VISITOR_FAKE_CHANCE），界面不许硬编码；
 *   ② 折价口径也不许硬编码（FAKE_PENALTY_FAKE）；
 *   ③ 面板数据必须下发；
 *   ④ 界面上必须写出：仿品率、假货折价、买满的期望损失；
 *   ⑤ 期望损失必须算得对（不能是零，也不能算错）。
 */
'use strict';
require('./lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');

/* ══ 沙箱 ═══════════════════════════════════════════════════ */
function makeNode(tag) {
  const listeners = {};
  const node = {
    tag, className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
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
function deepText(node) {
  let t = node.textContent || '';
  (node.children || []).forEach(function (c) { t += deepText(c); });
  return t;
}

const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n      ' + e.message); }
}

/* ══ 一、口径只有一处 ═════════════════════════════════════ */
console.log('\n[一] 仿品率与折价口径只有一处');

test('D82: VISITOR_FAKE_CHANCE 必须定义在 shop', function () {
  assert.ok(/var\s+VISITOR_FAKE_CHANCE\s*=\s*0?\.\d+/.test(shopSrc),
    'shop 必须有 VISITOR_FAKE_CHANCE');
});

test('D82: 判定必须用 VISITOR_FAKE_CHANCE（不许硬编码别的数）', function () {
  /* 这一处必须**就是**判真伪的那一行 ——
   * 只查「文件里出现过 VISITOR_FAKE_CHANCE」会被
   * 「定义在别处、判定处写死另一个数」骗过去。 */
  const m = shopSrc.match(/var\s+genuine\s*=\s*([^;]+);/);
  assert.ok(m, '找不到判真伪的那一行');
  assert.ok(/VISITOR_FAKE_CHANCE/.test(m[1]),
    '判真伪的那一行必须走 VISITOR_FAKE_CHANCE —— 实测：' + m[1]);
});

test('D82: 货架上不许标出哪一件是假的（D41 的封堵不能被破）', function () {
  /* D41：仿品要买回去、查过才知道。
   * D82 只允许说「有多少概率」，不许说「这一件是假的」。
   * 判据：**货架那一处**（offer.*）标仿品必须以「已鉴定」为前提。 */
  const code = uiSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const lines = code.split('\n');
  let found = false;
  lines.forEach(function (l, i) {
    if (!/offer\.appraisal\.verdict\s*===\s*'fake'/.test(l)) return;
    found = true;
    let cond = '';
    for (let j = i; j >= 0 && j >= i - 3; j--) {
      if (/if\s*\(/.test(lines[j])) { cond = lines[j]; break; }
    }
    assert.ok(/offer\.appraised/.test(cond),
      '货架上标仿品必须以「已鉴定」为前提 —— 判据：' + cond.trim());
  });
  assert.ok(found, '找不到货架上标仿品的那一处');
  /* 界面上不许有任何「这一件有 X% 概率是假的」这种逐件概率 */
  assert.ok(!/offer\.[a-zA-Z]*chance/.test(code),
    '不许给单件货标概率 —— 概率是整批的');
  /* 货架那一段里，往 meta 上挂的标签**只有两处**是合法的：
   *   ① 违禁品（货本身那样，标 ⚡）；
   *   ② 已鉴定出来的仿品（玩家查出来的，标「是仿品」）。
   * 多挂第三处 = 把概率泄露到了单件上（D41 的封堵破了）。 */
  const shelfStart = code.indexOf('他带来的货');
  const shelfEnd = code.indexOf('renderSlots', shelfStart);
  const shelfCode = code.slice(Math.max(0, shelfStart), shelfEnd > 0 ? shelfEnd : shelfStart + 4000);
  const metaTags = shelfCode.match(/meta\.appendChild/g) || [];
  /* 违禁品 1 + 品类 1 + 品质 1 + 剩余 1 + 仿品 1 = 5 */
  assert.ok(metaTags.length <= 5,
    '货架上多挂了标签 —— 单件概率泄露了 D41 的封堵（当前 ' + metaTags.length + ' 处）');
  /* 「概率是仿品」只许出现在**整批**的那一行（fakeLine），
   * 不许出现在逐件循环体里。
   * 判据：整批那一行在 carried.forEach 之前。 */
  const forEachIdx = shelfCode.indexOf('carried.forEach');
  const batchLineIdx = shelfCode.indexOf('概率是仿品');
  assert.ok(batchLineIdx >= 0, '找不到整批的仿品率那一行');
  assert.ok(batchLineIdx < forEachIdx,
    '「概率是仿品」必须写在整批那一行，不许写进逐件循环');
});

test('D82: 界面不许硬编码 0.35 的折价', function () {
  /* 界面里出现 0.35 可能是别的用途，但**不许**拿它当折价算期望损失。
   * 这里盯的是「期望损失那一段不许出现字面量 0.35」。
   * 注释里的字面量不是口径分叉 —— 先剥掉注释再看。 */
  const code = uiSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const idx = code.indexOf('expectedLoss');
  assert.ok(idx > 0, '界面必须有期望损失那一段');
  const seg = code.slice(Math.max(0, idx - 600), idx + 400);
  assert.ok(!/0\.35/.test(seg),
    '期望损失不许硬编码 0.35 —— 口径会跟结算走散（D52 的教训）');
});

test('D82: 界面必须从下发数据取折价', function () {
  assert.ok(/s\.fakeSellFactor/.test(uiSrc),
    '折价必须来自商店下发（fakeSellFactor）');
});

test('D82: 界面必须从下发数据取仿品率', function () {
  assert.ok(/s\.visitorFakeChance/.test(uiSrc),
    '仿品率必须来自商店下发（visitorFakeChance）');
});

/* ══ 二、面板数据必须下发 ═════════════════════════════════ */
console.log('\n[二] 面板数据必须下发');

test('D82: shop 必须下发 visitorFakeChance 与折价', function () {
  assert.ok(/visitorFakeChance\s*:\s*VISITOR_FAKE_CHANCE/.test(shopSrc),
    '必须下发 visitorFakeChance');
  assert.ok(/fakeSellFactor\s*:\s*FAKE_PENALTY_FAKE/.test(shopSrc),
    '必须下发 fakeSellFactor');
  assert.ok(/unsureSellFactor\s*:\s*FAKE_PENALTY_UNSURE/.test(shopSrc),
    '必须下发 unsureSellFactor');
});

test('D82: 仿品率必须在 0 与 1 之间且不是 0', function () {
  const m = shopSrc.match(/var\s+VISITOR_FAKE_CHANCE\s*=\s*([0-9.]+)/);
  assert.ok(m, '找不到 VISITOR_FAKE_CHANCE');
  const v = Number(m[1]);
  assert.ok(v > 0 && v < 1, '仿品率必须在 (0,1) 之间 —— 实测：' + v);
});

/* ══ 三、界面上必须写出来 ═════════════════════════════════ */
console.log('\n[三] 界面上必须写出来');

function renderShelf(data) {
  const context = vm.createContext({window: {}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  context.window = context;
  context.document = {
    head: makeNode('head'), body: makeNode('body'),
    createElement: makeNode, createTextNode: t => ({textContent: t}),
    getElementById: function () { return null; }
  };
  context.window.document = context.document;
  vm.runInContext(fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8'), context,
    {filename: 'wasteland-ui.js'});
  const UI = context.window.WastelandUI;
  const container = makeNode('div');
  UI.renderCounter(container, data, {
    onTakeOffer: function () {}, onSlotDrop: function () {}, onConfirm: function () {}
  });
  return deepText(container);
}
function shelfData(over) {
  return Object.assign({
    npcId: 'npc_1', phase: 'trade',
    npc: {name: '陈铁', label: '工地采购', tags: [], budget: 300, wants: []},
    slots: [],
    offers: [
      {id: 'o1', name: '铁锭1kg', category: 'material', quality: 3, qty: 2,
       unitCost: 18, listPrice: 20, icon: '🔩'},
      {id: 'o2', name: '废铜', category: 'material', quality: 2, qty: 1,
       unitCost: 9, listPrice: 12, icon: '🔧'}
    ],
    visitorFakeChance: 0.10,
    fakeSellFactor: 0.35,
    unsureSellFactor: 0.75
  }, over || {});
}

test('D82: 货架上必须写出仿品率', function () {
  const text = renderShelf(shelfData());
  assert.ok(/10\s*%\s*的概率是仿品/.test(text),
    '必须写出「10% 的概率是仿品」—— 实测：' + text.slice(0, 600));
});

test('D82: 货架上必须写出假货能卖多少', function () {
  const text = renderShelf(shelfData());
  assert.ok(/35\s*%\s*的价出手/.test(text),
    '必须写出「假货只能按 35% 的价出手」—— 实测：' + text.slice(0, 600));
});

test('D82: 货架上必须写出假货亏多少', function () {
  const text = renderShelf(shelfData());
  assert.ok(/每件假货亏\s*65\s*%/.test(text),
    '必须写出「每件假货亏 65%」—— 实测：' + text.slice(0, 600));
});

test('D82: 货架上必须写出期望损失', function () {
  const text = renderShelf(shelfData());
  assert.ok(/期望损失约\s*\d+\s*%/.test(text),
    '必须写出「期望损失约 N%」—— 实测：' + text.slice(0, 600));
});

test('D82: 期望损失必须算得对（3 件 × 10% × 65% = 19.5% ≈ 20%）', function () {
  const text = renderShelf(shelfData());
  assert.ok(/期望损失约\s*19\s*%/.test(text) || /期望损失约\s*20\s*%/.test(text),
    '期望损失算错了 —— 实测：' + text.slice(0, 600));
});

test('D82: 期望假货件数必须写出来', function () {
  const text = renderShelf(shelfData());
  assert.ok(/期望\s*0\.3\s*件是假的/.test(text),
    '必须写出「期望 0.3 件是假的」—— 实测：' + text.slice(0, 600));
});

test('D82: 必须告诉玩家可以自己查', function () {
  const text = renderShelf(shelfData());
  assert.ok(/自己查/.test(text) && /免费/.test(text),
    '必须说明「买回来自己查，第一次免费」—— 实测：' + text.slice(0, 600));
});

test('D82: 货架上写仿品率时不得标出哪一件是假的（D41 不能被破）', function () {
  const text = renderShelf(shelfData());
  /* D41 的契约：货架上不标真伪。
   * D82 只允许说「有多少概率」，不许说「这一件是假的」。 */
  assert.ok(!/铁锭1kg\s*是仿品/.test(text),
    '不许在货架上标出具体哪一件是假的 —— 那会把 D41 的封堵破掉');
  assert.ok(!/铁锭1kg[^|]{0,20}仿品/.test(text),
    '不许在货架上标出具体哪一件是假的');
});

/* ══ 四、边界 ═════════════════════════════════════════════ */
console.log('\n[四] 边界');

test('D82: 没有仿品率时那行不许出现（不谎报）', function () {
  const text = renderShelf(shelfData({visitorFakeChance: null}));
  assert.ok(!/概率是仿品/.test(text),
    '拿不到仿品率就不许编一个 —— 实测：' + text.slice(0, 600));
});

test('D82: 仿品率为 0 时那行不出现', function () {
  const text = renderShelf(shelfData({visitorFakeChance: 0}));
  assert.ok(!/概率是仿品/.test(text),
    '仿品率是 0 时不用提醒');
});

test('D82: 没有货架货时那行不出现', function () {
  const text = renderShelf(shelfData({offers: []}));
  assert.ok(!/概率是仿品/.test(text),
    '没货就不用说');
});

test('D82: 拿不到折价时不能谎报损失（退回 1.0）', function () {
  const text = renderShelf(shelfData({fakeSellFactor: null}));
  assert.ok(!/期望损失约\s*\d+/.test(text) || /期望损失约 0%/.test(text),
    '拿不到折价就不许算损失 —— 实测：' + text.slice(0, 600));
});

test('D82: 界面必须在没有 visitorFakeChance 的老存档下不崩', function () {
  const text = renderShelf(shelfData({visitorFakeChance: undefined}));
  assert.ok(/陈铁 带来的货/.test(text),
    '老存档也必须渲染出货架 —— 实测：' + text.slice(0, 400));
});

console.log('\n' + '-'.repeat(56));
console.log('D82 contract: ' + passed + ' pass / ' + failed + ' fail');
console.log('-'.repeat(56));
process.exit(failed ? 1 : 0);
