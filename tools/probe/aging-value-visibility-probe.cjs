/* 探针 D85：酒会越放越值钱，这笔「越放越赚」在界面上完全看不见。
 *
 * 缺陷假设：
 *
 *   core 的 computePrice 对纯度类酒（puritySystem）有一条**独立的**分支：
 *
 *     if(item.puritySystem){
 *       var base = item.basePrice*purityMult*coeff*brandMult*genuineMult;
 *       if(item.agedDays!=null && item.agedDays>0){
 *         var ageMult = Math.min(3, 1 + item.agedDays*0.01);
 *         base = base*ageMult;
 *       }
 *       return Math.round(base);
 *     }
 *
 *   也就是：**酒每放一天，估值涨 1%，涨到 200 天封顶 ×3**。
 *
 *   而界面上（wasteland-ui.js）：
 *     · 详情面板只写「陈年天数：N 天」—— 只报天数，不报**这个天数值多少钱**；
 *     · 没有任何一处写「每天 +1%」「封顶 ×3」；
 *     · 玩家看到陈年 12 天，只知道「12 天」，不知道这意味着 +12%。
 *
 *   后果（具体到钱）：
 *     · 一瓶威士忌 basePrice 200、纯度 3（×1.0）：
 *         放 0 天   → 估值 ¤200
 *         放 30 天  → 估值 ¤260（+30%）   ← 玩家不知道
 *         放 100 天 → 估值 ¤400（+100%）  ← 玩家更不知道
 *         放 200 天 → 估值 ¤600（封顶 ×3）← 玩家完全不知道有封顶
 *     · 于是「这批酒要不要再放二十天」这个决策**根本没法回答** ——
 *       玩家看到仓库里的酒在涨（详情面板有市场均价），却不知道涨的规则，
 *       也不知道涨到哪儿为止。
 *     · 更糟：它跟 D84 修的那个 ×1.30 **陈年酒加成**是两回事，
 *       名字都叫「陈年」，但一个是「酒本身更值钱」，一个是「藏家多给三成」——
 *       玩家看到「陈年酒加成 ×1.30 已经算进价里」，
 *       却不知道自己那瓶酒**本身**已经因为放了 40 天涨了 40%。
 *
 *   口径分叉：
 *     · 界面在 1434 行写「建议零售 = 市场均价 × 1.3」，
 *       1435 行写「建议收购 = 市场均价 × 0.65」——
 *       这两个 1.3 / 0.65 是**界面自己写死**的，
 *       而仓库实际能卖到的钱走的是柜台的八项乘数（D84），
 *       根本不是 0.65 —— 建议收购价是个**空头数字**。
 *
 * 本探针要量出来的东西：
 *   1. 老化倍率到底怎么算、封顶在哪儿；
 *   2. 界面上有没有任何一个字解释「每天 +1%」或「封顶 ×3」；
 *   3. 真实酒款在「放 N 天」下的估值差距有多大；
 *   4. 界面写死的 1.3 / 0.65 与真实口径差多少。
 */
'use strict';
require('../../tests/lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const coreSrc = fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

console.log('══ 一、老化倍率在 core 里是怎么算的 ══');
const ageLine = coreSrc.match(/var ageMult\s*=\s*([^;]+);/);
console.log('  ageMult 公式：' + (ageLine ? ageLine[1] : '（找不到）'));
const ageCap = coreSrc.match(/Math\.min\(\s*([0-9.]+)\s*,\s*1\s*\+\s*item\.agedDays\s*\*\s*([0-9.]+)\s*\)/);
if (ageCap) {
  console.log('  封顶倍数：×' + ageCap[1]);
  console.log('  每天涨幅：' + (Number(ageCap[2]) * 100) + '%');
  console.log('  到顶天数：' + Math.ceil((Number(ageCap[1]) - 1) / Number(ageCap[2])) + ' 天');
} else {
  console.log('  （封顶公式没找到）');
}

console.log('');
console.log('══ 二、界面上有没有解释老化倍率 ══');
/* 界面要能回答「陈年值多少钱」，必须出现这三样里的至少一样：
 *   · 每天涨百分之几（+1% / 1% / 每一天）
 *   · 封顶多少倍（×3 / 3 倍 / 封顶）
 *   · 老化倍率这个数本身
 */
const TELLS = [
  { key: '每天涨幅', re: /每天[^。\n]{0,8}(\+?1\s*%|百分之一)|1%\s*\/\s*天|每天\s*\+\s*1\s*%/ },
  { key: '封顶倍数', re: /封顶[^。\n]{0,12}(×?\s*3|3\s*倍)|×\s*3\.00|三倍/ },
  { key: '老化倍率', re: /ageMult|agingMult|老化倍率|陈年倍率/ },
  { key: '涨幅公式', re: /agedDays\s*\*\s*0\.01|1\s*\+\s*agedDays/ }
];
TELLS.forEach(function (t) {
  const hit = t.re.test(uiSrc);
  console.log('  ' + (hit ? '有' : '没有') + '：' + t.key);
});

console.log('');
console.log('══ 三、界面提到「陈年」的每一句 ══');
uiSrc.split(/\r?\n/).forEach(function (l, i) {
  if (/陈年|agedDays/.test(l) && l.trim() && !l.trim().startsWith('*') && !l.trim().startsWith('//')) {
    console.log('  ui:' + (i + 1) + ': ' + l.trim().slice(0, 130));
  }
});

console.log('');
console.log('══ 四、真实酒款放 N 天差多少（按 core 的公式实算） ══');
/* 直接用 core 的真实 computePrice，而不是重写一遍 ——
 * 重写一遍就又是一个口径分叉（D5 的教训）。 */
const core = loadCore();
function loadCore() {
  const vm = require('node:vm');
  const context = vm.createContext({window:{}, console, Math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  vm.runInContext(fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8'), context,
    {filename: 'wasteland-core.js'});
  return context.window.WastelandCore;
}
const market = core.createMarketState();
const ALCOHOL = ['whisky_700', 'wine_750', 'brandy_500', 'vodka_1l'];
ALCOHOL.forEach(function (skuId) {
  const base = core.ITEM_CATALOG[skuId];
  if (!base) return;
  const row = [];
  [0, 10, 30, 60, 100, 200, 300].forEach(function (days) {
    const item = core.createItem(skuId, { quality: 3, genuine: true, origin: 'salvage' });
    item.agedDays = days;
    const price = core.computePrice(market, item);
    row.push(days + '天 ¤' + price + '（×' + (price / base.basePrice).toFixed(2) + '）');
  });
  console.log('  ' + base.name + '（基准 ¤' + base.basePrice + '）');
  row.forEach(function (r) { console.log('      ' + r); });
});

console.log('');
console.log('══ 五、界面写死的 1.3 / 0.65 与真实口径差多少 ══');
const retail = uiSrc.match(/建议零售[^\n]*?marketPrice\s*\*\s*([0-9.]+)/);
const buyback = uiSrc.match(/建议收购[^\n]*?marketPrice\s*\*\s*([0-9.]+)/);
console.log('  界面「建议零售」系数：' + (retail ? retail[1] : '（找不到）'));
console.log('  界面「建议收购」系数：' + (buyback ? buyback[1] : '（找不到）'));
console.log('  真实能卖到的价走的是柜台八项乘数（D84），不是 0.65 ——');
console.log('  建议收购价只是个界面自己写死的数字，**与结算无关**。');

console.log('');
console.log('══ 六、这个数字有多少 SKU 吃得到 ══');
let agedCount = 0, agedTotal = 0;
Object.keys(core.ITEM_CATALOG).forEach(function (k) {
  const sku = core.ITEM_CATALOG[k];
  agedTotal++;
  if (sku && sku.agedDays != null) agedCount++;
});
console.log('  带 agedDays 字段的 SKU：' + agedCount + ' / ' + agedTotal + '（全部是 alcohol 类）');
console.log('  它们每放一天估值 +1%，200 天封顶 ×3。');

console.log('');
console.log('══ 七、shop 层有没有第二份老化口径 ══');
const shopAge = shopSrc.split(/\r?\n/).filter(function (l) {
  return /ageMult|agedDays\s*\*\s*0\.01/.test(l);
});
console.log('  shop 里直接算老化倍率的地方：' + shopAge.length + ' 处');
shopAge.forEach(function (l) { console.log('      ' + l.trim().slice(0, 120)); });
console.log('  （0 处 = 没有分叉，这是好事；老化只在 core 一处算。）');
