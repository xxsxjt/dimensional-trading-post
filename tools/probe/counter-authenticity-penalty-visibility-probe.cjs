/* 探针 D87：柜台上的仿品折价与「看不准」折价，在界面上完全看不见。
 *
 * 缺陷假设：
 *
 *   柜台出价里有一条**按件**的真伪折价（D52 立的机制，D41 封住了真伪白送）：
 *
 *     var FAKE_PENALTY_FAKE   = 0.35;  // 鉴出是假：对方只肯给仿品价
 *     var FAKE_PENALTY_UNSURE = 0.75;  // 看不准：对方也不确定，只肯给七成五
 *
 *     function _counterItemPenalty(item) {
 *       var verdict = _playerVerdict(item);
 *       if (verdict === 'fake') return FAKE_PENALTY_FAKE;
 *       if (verdict === 'uncertain') return FAKE_PENALTY_UNSURE;
 *       return 1.0;
 *     }
 *
 *   而 D86 那条「品质门槛七折」现在是**逐件标出来**的（台面上挂 ×0.70），
 *   但真伪折价这条**一条都没标** —— 界面上：
 *
 *     · 台面槽位没有真伪折价标记（玩家不知道哪一件被压成 ×0.35）；
 *     · 面板的标签说明区只讲门槛与偏好，**不讲真伪**；
 *     · 面板的八项分解（D84）里也**没有真伪折价这一项** ——
 *       玩家看到出价从 ¤60 掉到 ¤21，完全不知道为什么；
 *     · 内嵌 fallback 更是什么都没写。
 *
 *   后果（具体到钱）：
 *     · 一件真货 ¤20，查出是仿品 → 柜台只给 ¤7（×0.35）；
 *       玩家在台面上看到「是仿品」四个字，但**看不到这一件被折了 65%**；
 *     · 更要紧的是「看不准」那条 ×0.75 ——
 *       玩家查了一眼得到「看不准」，出价悄悄掉到七成五，
 *       而界面**一个字都不说**他到底被扣了多少。
 *
 *   口径分叉：
 *     · 这两个系数（0.35 / 0.75）目前只出现在 shop.js 的
 *       FAKE_PENALTY_FAKE / FAKE_PENALTY_UNSURE 里，
 *       柜台**出价分解**里没有它 —— 界面就算想显示也拿不到逐件的口径；
 *     · shop 下发了 fakeSellFactor / unsureSellFactor（D82 给货架用的），
 *       但那是**货架**那条路，柜台这条路的逐件折价**没有下发**。
 *
 * 本探针要量出来的东西：
 *   1. 真伪折价的两条系数在源码里长什么样；
 *   2. 台面槽位 / 面板说明 / 八项分解 / fallback 里有没有提到它；
 *   3. 真机上真货与仿品、看不准三态各值多少钱；
 *   4. 界面能不能说出「哪一件被折成多少」。
 */
'use strict';
require('../../tests/lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

/* 剥掉注释 —— 注释里可以提这件事，代码里没写就是没写。 */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
}
const shopCode = stripComments(shopSrc);
const uiCode = stripComments(uiSrc);

console.log('══ 一、真伪折价的两条系数在源码里长什么样 ══');
const fIdx = shopSrc.indexOf('FAKE_PENALTY_FAKE =');
if (fIdx >= 0) {
  console.log(shopSrc.slice(fIdx - 200, fIdx + 300).split(/\r?\n/)
    .map(function (l) { return '        ' + l.trim(); }).join('\n'));
} else {
  console.log('        （没找到）');
}

console.log('');
console.log('══ 二、柜台这条路的逐件折价有没有下发到界面 ══');
console.log('  shop 下发 fakeSellFactor  ：' + (/fakeSellFactor\s*:\s*FAKE_PENALTY_FAKE/.test(shopCode) ? '有' : '没有'));
console.log('  shop 下发 unsureSellFactor：' + (/unsureSellFactor\s*:\s*FAKE_PENALTY_UNSURE/.test(shopCode) ? '有' : '没有'));
console.log('  柜台状态下发逐件真伪折价  ：' + (/itemAdjustments/.test(shopCode) && /fakePenalty|fakeFactor|verdictFactor/.test(shopCode) ? '有' : '没有（只有 D86 那两条标签调整）'));
console.log('  （fakeSellFactor 是给**货架**用的；柜台这条路的逐件折价没有独立口径。）');

console.log('');
console.log('══ 三、界面上有没有解释真伪折价 ══');
const TELLS = [
  { key: '仿品折价系数（×0.35 / 三成五）', re: /0\.35|×0\.35|35%|三成五/ },
  { key: '看不准折价系数（×0.75 / 七成五）', re: /0\.75|×0\.75|75%|七成五/ },
  { key: '「因为是仿品所以压价」这句话', re: /因为.*仿品|仿品.*压价|只肯给.*仿品价|仿品价/ },
  { key: '「看不准所以打折」这句话', re: /看不准.*折|看不准.*压|看不准.*只给/ },
  { key: '台面上的真伪折价标记', re: /wl-counter-(fake|verdict|adjust)/ }
];
TELLS.forEach(function (t) {
  console.log('  ' + (t.re.test(uiCode) ? '有' : '没有') + '：' + t.key);
});

console.log('');
console.log('══ 四、界面上「真伪」相关的每一句 ══');
uiCode.split(/\r?\n/).forEach(function (l, i) {
  if (/仿品|verdict|appraisal|看不准|真货/.test(l) && l.trim()) {
    console.log('  ui:' + (i + 1) + ': ' + l.trim().slice(0, 140));
  }
});

console.log('');
console.log('══ 五、柜台八项分解里有没有真伪折价这一项 ══');
const bdIdx = shopSrc.indexOf('function _priceBreakdown');
if (bdIdx >= 0) {
  const body = shopSrc.slice(bdIdx, bdIdx + 4000);
  const labels = [];
  const re = /label\s*:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(body)) !== null) labels.push(m[1]);
  console.log('  分解项（' + labels.length + ' 项）：' + labels.join(' / '));
  console.log('  含真伪折价：' + (labels.some(function (l) { return /仿品|真伪|看不准/.test(l); }) ? '有' : '没有'));
} else {
  console.log('        （找不到 _priceBreakdown）');
}

console.log('');
console.log('══ 六、真机上三态各值多少钱 ══');
function loadAll() {
  const context = vm.createContext({window: {document: {
    createElement: function () { return {style: {}, children: [], appendChild: function () {},
      addEventListener: function () {}, setAttribute: function () {}, classList: {add: function () {}}}; },
    getElementById: function () { return null; },
    head: {appendChild: function () {}}, body: {appendChild: function () {}}
  }, localStorage: {getItem: function () { return null; }, setItem: function () {},
    removeItem: function () {}}}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop'].forEach(function (f) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context,
      {filename: f + '.js'});
  });
  return context.window;
}
const win = loadAll();
const Core = win.WastelandCore;

const market = Core.createMarketState();
function truthPrice(skuId, quality) {
  const it = Core.createItem(skuId, {quality: quality, genuine: true, origin: 'salvage'});
  return Core.computePrice(market, it);
}
const base = truthPrice('iron_ingot_1kg', 3);
console.log('  铁锭1kg 品质 3 真货市价 ¤' + base);
console.log('  鉴出是假  → 柜台按 ×0.35 给 ¤' + Math.round(base * 0.35) +
  '（少拿 ¤' + (base - Math.round(base * 0.35)) + '）');
console.log('  看不准    → 柜台按 ×0.75 给 ¤' + Math.round(base * 0.75) +
  '（少拿 ¤' + (base - Math.round(base * 0.75)) + '）');
console.log('  看着是真  → 照价 ¤' + base);
console.log('');
console.log('  台面上「是仿品」四个字是有的（鉴定面板），');
console.log('  但它**不跟价格连起来** —— 玩家看到的是「是仿品」，');
console.log('  不是「是仿品，所以这一件只值 ×0.35」。');
console.log('  「看不准」更糟：它连一个字都不说钱的事，');
console.log('  玩家根本不知道出价里已经扣掉了 25%。');

console.log('');
console.log('══ 七、结论 ══');
console.log('  真伪折价机制是真的（D52 立的按件不连坐），');
console.log('  界面却只显示鉴定**结论**（是仿品 / 看不准 / 看着是真货），');
console.log('  不显示这个结论**换来了多少钱上的代价**。');
console.log('  D86 把品质门槛七折逐件标出来了，真伪折价这条却没跟上 ——');
console.log('  两类折价在同一张柜台上，一类看得见、一类看不见。');
console.log('  修法方向：把逐件真伪折价也收进单一真值源，');
console.log('  随 cs.itemAdjustments 一起下发，界面照单标出，');
console.log('  八项分解里补上这一项，fallback 显示同样的内容。');
