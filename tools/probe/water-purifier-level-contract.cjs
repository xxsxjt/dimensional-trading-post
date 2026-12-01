/* 探针：净水器（water_purifier）的等级到底买到了什么？
 *
 * 契约（FACILITY_DEFS.water_purifier）：
 *   installCost: 160, upgradeCost: [300, 560]
 *   desc: '回收战利品时，仅对水与化学品类的打捞物给小幅度提价。'
 *
 * 【缺陷 D72】_purifyLootItem 以前只加 1 级品质/纯度，跟净水器的 level 无关。
 * 于是 LV1 和 LV3 效果完全一样 —— 玩家掏 ¤860（160 + 300 + 560）
 * 买到的东西跟掏 ¤160 一样。
 *
 * 修法（单���真值源 _purifierPosture）：
 *   LV1 → 提 1 级（水 + 化学品）
 *   LV2 → 提 2 级（水 + 化学品）
 *   LV3 → 提 2 级，但**多处理食物与药品**
 *
 * 为什么 LV3 不再加一级：品质/纯度到 5 封顶，
 * 一件纯度 3 的货 LV2 提到 5、LV3 提到 5 —— 两档一样，
 * 于是又造出一个「升了级但没变化」的等级。第三档花在**覆盖面**上。
 *
 * 手法：临时把 _purifyLootItem 导出到公开 API 上，跑完还原源码。
 * （只改源码副本，不动仓库里的真文件。）
 *
 * 用法：node tools/probe/water-purifier-level-contract.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');

/* ── 最小 DOM ───────────────────────────────────────────── */
function makeNode(tag) {
  const L = {};
  const n = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'',
    appendChild(c){this.children.push(c);return c;},
    addEventListener(t,cb){(L[t]||(L[t]=[])).push(cb);},
    setAttribute(k,v){n.attributes[k]=String(v);}, getAttribute(k){return n.attributes[k]||null;},
    querySelectorAll(){return[];}, remove(){}, focus(){}
  };
  Object.defineProperty(n,'textContent',{
    get(){return n.children.map(c=>c&&c.textContent!=null?c.textContent:'').join('')},
    set(v){n.children=(v===''?[]:[{textContent:String(v),tag:'#text'}])}
  });
  n.classList={add(){},remove(){},contains(){return false;},toggle(){return false}};
  return n;
}

/* 把 _purifyLootItem 暴露到公开 API 上（只在内存里的源码副本上做） */
const SHOP_SRC = path.join(root, 'src', 'wasteland-shop.js');
let shopSrc = fs.readFileSync(SHOP_SRC, 'utf8');
const ANCHOR = '    VERSION: \'3\'';
if (!shopSrc.includes(ANCHOR)) { console.log('ANCHOR MISS'); process.exit(1); }
shopSrc = shopSrc.replace(ANCHOR,
  '    __probePurify: function (it) { return _purifyLootItem(it); },\n' + ANCHOR);

function makeContext(seed) {
  const values = new Map();
  const nodes = new Map();
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    body: makeNode('body'),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage:{
    getItem:k=>values.get(k)||null, setItem:(k,v)=>values.set(k,String(v)), removeItem:k=>values.delete(k)}};
  let s = seed >>> 0;
  const math = Object.create(Math);
  math.random = function () {
    /* LCG：确定性、可复现，而且**每次都不同** ——
     * core 的 _uid() 用 Math.random().toString(36)，random 恒定的话
     * 多件货会拿到相同 id，grid.items 互相覆盖，仓库里只剩 1 件。 */
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array,
    String, Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core','wasteland-npc','wasteland-ui']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  vm.runInContext(shopSrc, context, {filename:'wasteland-shop.js'});
  return {window, context, values};
}

/* ── 跑一档 ─────────────────────────────────────────────── */
function measure(lv) {
  const {window, context, values} = makeContext(20261130 + lv);
  const Shop = window.WastelandShop;
  const Core  = window.WastelandCore;

  Shop.enter();

  /* getState() 返回深拷贝，直接改它没用。
   * 要改内部状态，只能改 localStorage 里的存档再重新 enter()。
   *
   * 【顺序陷阱】Shop.leave() 里有一句 Core.saveGame(state) ——
   * 它会把**当前**状态存回去。所以改存档必须在 leave() **之后**，
   * 否则刚改好的存档会被 leave() 用旧状态覆盖掉。 */
  const SAVE_KEY = 'xxsxWastelandShopV1';
  Shop.leave();

  const rawSaved = values.get(SAVE_KEY);
  if (!rawSaved) { console.log('  !! 存档没写进 localStorage：' + SAVE_KEY); return []; }
  const st = JSON.parse(rawSaved);
  st.baseState.fixedSlots.power = {installed:true, level:1, fuel:99};
  st.baseState.fixedSlots.water_purifier = {installed:true, level:lv};
  st.baseState.timers = st.baseState.timers || {filter:12, theft:0};
  st.baseState.timers.filter = 99;
  values.set(SAVE_KEY, JSON.stringify(st));

  Shop.enter();

  /* 自检：读档后内部状态对不对 */
  const chk = Shop.getState();
  const slot = chk.baseState.fixedSlots.water_purifier;
  const pfuel = chk.baseState.fixedSlots.power;
  const filt = chk.baseState.timers.filter;
  console.log('   [自检] 净水器=' + JSON.stringify(slot) + ' 电力=' + JSON.stringify(pfuel) +
    ' 滤芯=' + filt);

  /* 姿态（单一真值源） */
  const posture = Shop.purifierPosture ? Shop.purifierPosture() : null;
  console.log('   [姿态] ' + JSON.stringify(posture));

  /* 六件打捞物：覆盖四类品类（水 / 化学品 / 食物 / 药品）+ 两件对照 */
  const specs = [
    {sku:'water_cup',        label:'水杯（水·纯度货）'},
    {sku:'fuel_jerrycan_5l', label:'燃油桶（化学品·纯度货）'},
    {sku:'canned_meat',      label:'午餐肉（食物·品质货）'},
    {sku:'bandage_roll',     label:'绷带（药品·品质货）'},
    {sku:'circuit_board',    label:'电路板（电子·品质货·对照）'},
    {sku:'junk_metal',       label:'废铁（杂项·品质货·对照）'}
  ];
  const rows = [];
  for (const sp of specs) {
    const it = Core.createItem(sp.sku, {quality:3, origin:'salvage'});
    it.id = 'probe_' + sp.sku;
    const before = it.puritySystem ? ('纯度' + it.purity) : ('品质' + it.quality);
    const changed = Shop.__probePurify(it);
    const after = it.puritySystem ? ('纯度' + it.purity) : ('品质' + it.quality);
    rows.push({label:sp.label, sku:sp.sku, before, after, changed: !!changed});
  }
  return rows;
}

/* ── 主流程 ─────────────────────────────────────────────── */
console.log('══ 探针：净水器等级买到了什么？══');
console.log('');

const results = {};
for (const lv of [1, 2, 3]) {
  results[lv] = measure(lv);
  console.log('── 净水器 LV' + lv + ' ──');
  for (const r of results[lv]) {
    console.log('   ' + r.label.padEnd(26) + r.before + ' → ' + r.after +
      (r.changed ? '' : '   （不提价）'));
  }
  console.log('');
}

console.log('══ 结论 ══');
const sig = lv => JSON.stringify(results[lv].map(r => r.after));
console.log('LV1:', sig(1));
console.log('LV2:', sig(2));
console.log('LV3:', sig(3));
console.log('');
if (sig(1) === sig(2) && sig(2) === sig(3)) {
  console.log('→ LV1 / LV2 / LV3 的提价结果**完全相同**。');
  console.log('→ 升级净水器（¤300 + ¤560，合计 ¤860）**没有任何效果**。');
  console.log('→ 玩家为了 LV3 掏的 ¤860 是**白花**的。');
  process.exitCode = 1;
} else {
  const s1 = sig(1), s2 = sig(2), s3 = sig(3);
  console.log('→ 各等级结果不同，升级有效果。');
  if (s1 === s2) console.log('   ⚠ LV1 与 LV2 仍相同（提价梯度无效）。');
  if (s2 === s3) console.log('   ⚠ LV2 与 LV3 仍相同（覆盖面扩展无效）。');
  if (s1 !== s2 && s2 !== s3 && s1 !== s3) console.log('   ✓ 三档两两不同，且越高越好。');
}
