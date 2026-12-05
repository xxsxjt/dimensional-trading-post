/* 探针 D86：按件的标签调整（品质门槛七折 / 偏好品类六加成）在界面上完全看不见。
 *
 * 缺陷假设：
 *
 *   柜台出价里有两条**按件**生效的标签规则：
 *
 *     // ①「指定规格」：品质低于门槛的货按次品价收（七折）
 *     if (tagBonus.qualityFloor > 0) {
 *       var q = (typeof item.quality === 'number') ? item.quality : 3;
 *       if (q < tagBonus.qualityFloor) itemValue *= 0.7;
 *     }
 *     // ② 身份标签的偏好品类：偏好品类里的货按件加成 6%
 *     if (tagBonus.prefer && tagBonus.prefer.indexOf(item.category) !== -1) {
 *       itemValue *= 1.06;
 *     }
 *
 *   这两条都是**真机制**（D58 立的，D52 的「按件不连坐」也守着它），
 *   但界面上：
 *     · 「只收品质 3 以上的货」—— 说了门槛，**没说这货被打七折**；
 *     · 偏好品类（农场主要食物/水/药、工程师要机械/电子）——
 *       **一个字都没写**，玩家既不知道他偏好什么，也不知道偏好值钱 6%。
 *
 *   后果（具体到钱）：
 *     · 一件品质 1 的铁锭（¤20）在「指定规格」买家眼里只值 ¤14，
 *       而另一件品质 5 的同款值 ¤100 —— 差 7 倍，
 *       而界面上两件只写着「只收品质 3 以上的货」，玩家只知道一件不合格。
 *     · 「农场主」买一罐豆子比无标签买家多给 6%，
 *       玩家永远不知道「卖给谁」这件事值 6%。
 *
 *   口径分叉：
 *     · 0.7 与 1.06 这两个数字**写死在 shop.js 的算价循环里**，
 *       界面拿不到它们 —— 界面只能写「只收品质 3 以上的货」，
 *       玩家按界面的理解算出来的价跟结算**永远对不上**。
 *
 * 本探针要量出来的东西：
 *   1. 这两条按件规则在源码里长什么样；
 *   2. 界面上有没有任何一处提到七折 / 偏好品类 / 6%；
 *   3. 真机上这两条规则各自值多少钱；
 *   4. 界面能不能说出「哪一件被打折了」。
 */
'use strict';
require('../../tests/lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const npcSrc = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

console.log('══ 一、按件的两条标签规则在源码里长什么样 ══');
const qIdx = shopSrc.indexOf('tagBonus.qualityFloor > 0');
console.log('  ① 品质门槛（指定规格）：');
if (qIdx >= 0) {
  console.log(shopSrc.slice(qIdx - 120, qIdx + 320).split(/\r?\n/)
    .map(function (l) { return '        ' + l.trim(); }).join('\n'));
} else {
  console.log('        （没找到）');
}
const pIdx = shopSrc.indexOf('tagBonus.prefer');
console.log('');
console.log('  ② 偏好品类（农场主/工程师/酿酒师/工地采购）：');
if (pIdx >= 0) {
  console.log(shopSrc.slice(pIdx - 120, pIdx + 320).split(/\r?\n/)
    .map(function (l) { return '        ' + l.trim(); }).join('\n'));
} else {
  console.log('        （没找到）');
}

console.log('');
console.log('══ 二、这两个系数是写死的还是提出来的 ══');
const qLiteral = (shopSrc.match(/itemValue\s*\*=\s*0\.7/g) || []).length;
const pLiteral = (shopSrc.match(/itemValue\s*\*=\s*1\.06/g) || []).length;
console.log('  shop 里内联写死的 0.7 ：' + qLiteral + ' 处');
console.log('  shop 里内联写死的 1.06：' + pLiteral + ' 处');
console.log('  （内联 = 界面拿不到这个数 = 玩家算不出自己被折了多少。）');

console.log('');
console.log('══ 三、界面上有没有解释这两条按件规则 ══');
/* 剥掉注释 —— 注释里可以提这件事，代码里没写就是没写。 */
const uiCode = uiSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
const TELLS = [
  /* 注意：不能只搜「压价」—— 那两个字在 D62 的声誉说明里就有，
   * 跟门槛折价是两回事。这里只认门槛自己的说法。 */
  { key: '门槛折价（七折 / ×0.70）', re: /七折|0\.70|×0\.7/ },
  { key: '偏好品类（偏好 / 喜欢什么 / 想要什么）', re: /偏好|喜欢|对.{0,4}上心|爱吃|想要/ },
  { key: '偏好加成（6% / 1.06）', re: /6\s*%|1\.06/ },
  { key: '按件标记（哪一件被打折）', re: /被压价|不合格|不合规格|按件/ }
];
TELLS.forEach(function (t) {
  console.log('  ' + (t.re.test(uiCode) ? '有' : '没有') + '：' + t.key);
});

console.log('');
console.log('══ 四、界面上「标签」相关的每一句 ══');
uiCode.split(/\r?\n/).forEach(function (l, i) {
  if (/标签|tagQualityFloor|tagNotes|tagBreakdown/.test(l) && l.trim()) {
    console.log('  ui:' + (i + 1) + ': ' + l.trim().slice(0, 130));
  }
});

console.log('');
console.log('══ 五、这两条规则各值多少钱（真机实算） ══');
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
const NPC = win.WastelandNPC;

/* 直接问 npc.js 的规则表：偏好品类是哪几个 */
console.log('  带偏好品类的标签：');
Object.keys(NPC.TAG_EFFECTS).forEach(function (tag) {
  const eff = NPC.TAG_EFFECTS[tag];
  if (Array.isArray(eff.prefer) && eff.prefer.length) {
    console.log('      ' + tag + ' → 偏好 ' + eff.prefer.join('、'));
  }
});
console.log('  带品质门槛的标签：');
Object.keys(NPC.TAG_EFFECTS).forEach(function (tag) {
  const eff = NPC.TAG_EFFECTS[tag];
  if (typeof eff.qualityFloor === 'number' && eff.qualityFloor > 0) {
    console.log('      ' + tag + ' → 门槛品质 ' + eff.qualityFloor);
  }
});

console.log('');
console.log('  按件规则的实际幅度（源码里的字面量）：');
console.log('      低于门槛的货 → ×' + 0.7 + '（七折）');
console.log('      偏好品类的货 → ×' + 1.06 + '（+6%）');
console.log('      两者叠加：×' + (0.7 * 1.06).toFixed(3) + '（又低又不对味的最坏情况）');

console.log('');
console.log('══ 六、玩家按界面能算出来的价 vs 真实结算 ══');
console.log('  界面上「指定规格」只写「只收品质 3 以上的货」。');
console.log('  玩家据此的推断是「品质 1 的货他**不收**」。');
console.log('  真实结算：那件货**照收**，只是按 ×0.7 计价。');
console.log('  差别：');
const market = Core.createMarketState();
function priceOf(skuId, quality) {
  const it = Core.createItem(skuId, {quality: quality, genuine: true, origin: 'salvage'});
  return Core.computePrice(market, it);
}
const low = priceOf('iron_ingot_1kg', 1);
const high = priceOf('iron_ingot_5kg', 5);
console.log('      品质 1 铁锭真货市价 ¤' + low + ' → 他按七折给 ¤' + Math.round(low * 0.7));
console.log('      品质 5 铁锭真货市价 ¤' + high + ' → 他照价给');
console.log('      （界面完全没提这七折，玩家无从知道少拿的那 ' +
  Math.round(low * 0.3) + ' 是被门槛吃掉的。）');

console.log('');
console.log('══ 七、偏好品类这条完全隐形 ══');
console.log('  「农场主」对 food/water/medicine 上心，偏好品类里的货 +6%。');
console.log('  界面上没有任何一个字写「他偏好什么」——');
console.log('  玩家连「卖给谁更划算」这道题的**候选集合**都列不出来。');
console.log('  而标签本身在柜台上是显示的（wl-counter-traits），');
console.log('  也就是说玩家看得见「农场主」三个字，却不知道那意味着什么。');

console.log('');
console.log('══ 八、结论 ══');
console.log('  这两条规则：机制真实（D58 立的，D52 守着「按件不连坐」），');
console.log('  但界面上只解释了门槛的**准入条件**，没解释它的**价格后果**，');
console.log('  偏好品类那条则连准入条件都没有。');
console.log('  修法方向：把两条按件规则提成命名常量 + 单一真值源，');
console.log('  逐件算出每个台面货的调整并落进柜台状态，界面照单显示。');
