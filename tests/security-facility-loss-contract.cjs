require('./lib/test-read-gate.cjs');
/* 安保设施「降低失窃概率与损失」契约回归（缺陷 D71）
 *
 * ── D71：安保说「降低失窃概率与损失」，可「与损失」是空的 ──────────
 *
 * FACILITY_DEFS.security.desc 一直写着：
 *
 *   「降低每日失窃概率与损失。每级使失窃概率下降 3 个百分点。」
 *
 * 前半句「降低失窃概率」是活的：
 *
 *   theftChance = max(0.01, 0.10 - 0.03 * secLevel)
 *
 * 后半句「与**损失**」呢？失窃时发生了什么：
 *
 *   Core.remove(state.grid, victimId);   ← 无条件整件搬走
 *
 * 目标挑选规则跟安保等级**完全无关**：
 *   挑 w*h <= 2 的 → 按 computePrice 升序排 → 取最便宜的那件
 *
 * 于是 LV0 和 LV3 被偷走的都是仓库里最便宜的那件，
 * 一次失窃亏的市值**一模一样**。
 *
 * 升到 LV3 要掏 ¤1380（安装 ¤220 + 升级 ¤400 + ¤760）外加每天的燃料，
 * 换来的只是每天少 9 个百分点的**概率** ——
 * 一次真被偷，亏多少一分都不会少。
 *
 * ── 修法：损失按安保等级递减（可量化） ────────────────────────
 *
 *   LV0（没装 / 断电）→ 整件被搬走，损失 100%
 *   LV1 → 货还在，品质/纯度掉 2 级
 *   LV2 → 货还在，品质/纯度掉 1 级
 *   LV3 → 货完好无损，损失 0%
 *
 * 判据只有一处：_securityPosture()（单一真值源）。
 * 结算读它，界面也读它 —— 显示的和发生的不会走散。
 *
 * 这个套件守十件事：
 *   一、失窃概率按 3 个百分点递减（LV0/1/2/3）
 *   二、LV0 整件被搬走，仓库真的少一件
 *   三、LV1/LV2 货**还在**仓库里，只是被打坏
 *   四、LV3 货完好无损，一件不少
 *   五、损失金额随安保等级**单调递减**
 *   六、打坏的那件货必须留下**看得见**的痕迹（备注）
 *   七、事件文本必须**如实**说明这次损失了多少
 *   八、界面必须显示当前安保到底挡下了什么
 *   九、断电时安保不生效（回到 LV0 的后果）
 *   十、源码里不许再出现「无条件整件搬走」的写法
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
    console.log('     ' + (e && e.message ? e.message : e));
  }
}

/* ══════════════════════════════════════════════════════════
 * 沙箱
 * ══════════════════════════════════════════════════════════*/
function makeNode(tag) {
  const listeners = {};
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'',
    appendChild(child){this.children.push(child);return child;},
    addEventListener(type,cb){(listeners[type]||(listeners[type]=[])).push(cb);},
    setAttribute(key,value){node.attributes[key]=String(value);},
    getAttribute(key){return node.attributes[key]||null;},
    querySelectorAll(){return [];}, remove(){}, focus(){}
  };
  Object.defineProperty(node, 'textContent', {
    get: function () {
      return node.children.map(function (c) {
        return c && c.textContent != null ? c.textContent : '';
      }).join('');
    },
    set: function (v) {
      node.children = (v === '' ? [] : [{textContent: String(v), tag:'#text'}]);
    }
  });
  node.classList = {
    add(v){ if(!v) return; const l=String(node.className||'').split(/\s+/).filter(Boolean); if(l.indexOf(v)===-1) l.push(v); node.className=l.join(' '); },
    remove(v){ node.className=String(node.className||'').split(/\s+/).filter(function(c){return c&&c!==v;}).join(' '); },
    contains(v){ return String(node.className||'').split(/\s+/).indexOf(v)!==-1; },
    toggle(v,force){ const has=String(node.className||'').split(/\s+/).indexOf(v)!==-1; const en=force==null?!has:!!force; if(en) this.add(v); else this.remove(v); return en; }
  };
  return node;
}

/* 固定种子的随机源。
 * 概率断言必须配确定性随机源，否则它就是运气游戏。 */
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
  const math = Object.create(Math);
  math.random = rnd || makeRnd(DEFAULT_SEED);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of ['wasteland-core','wasteland-npc','wasteland-ui','wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  realUI.renderItemDetail = function (n, d) { callbacks.detail = d; };
  realUI.renderCounter = function () {};
  realUI.renderLootClaim = function () {};
  /* 基地面板的 options 要**抓下来** ——
   * 缺陷 D71 的安保口径就是通过这里传给界面的。
   *
   * 【注意】这里替换的是 window.WastelandUI 上的**同一个对象**，
   * 所以 s.ui().renderBaseView 拿到的也是桩件。
   * 需要**真身**渲染的用例（设施卡文案）必须走
   * _realRenderBaseView —— 它在替换前把真身存了下来。 */
  realUI._realRenderBaseView = realUI.renderBaseView;
  realUI.renderBaseView = function (n, d, cb, opt) { callbacks.baseOpts = opt; };
  assert.ok(window.WastelandShop.enter(), 'the shop must start');
  return {
    window, document, callbacks, context, values, nodes, rnd: math.random,
    core: () => window.WastelandCore,
    npc: () => window.WastelandNPC,
    ui: () => window.WastelandUI,
    shop: () => window.WastelandShop,
    state: () => window.WastelandShop.getState(),
    endDay(){ const b = nodes.get('wl-end-day-btn'); if (b && b.onclick) b.onclick(); }
  };
}

function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
}

const shopSrc = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
const uiSrc = fs.readFileSync(path.join(root,'src','wasteland-ui.js'),'utf8');

/* 剥掉注释再查「旧写法已经不在了」。
 * 源码的注释里**故意**留着旧写法做对照，
 * 不剥注释的话断言会把说明文字当成真实代码。 */
function stripComments(text) {
  let out = '', i = 0;
  const n = text.length;
  let quote = null;
  while (i < n) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\') { out += text[i + 1] || ''; i += 2; continue; }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i++; continue; }
    if (ch === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
const shopCode = stripComments(shopSrc);
const uiCode = stripComments(uiSrc);

function deepText(node) {
  if (!node) return '';
  return [node.textContent || '', ...(node.children || []).map(deepText)].filter(Boolean).join(' ');
}

/* ══════════════════════════════════════════════════════════
 * 场景构造
 * ══════════════════════════════════════════════════════════*/

/* 摆货 —— 必须**逐格找位**，摆不进去要报错。
 *
 * id 必须显式改写：core 的 _uid() 是
 * `Math.random().toString(36).slice(2,10) + Date.now().toString(36)`，
 * 随机源一旦被接管，多件货可能拿到同一个 id 而互相覆盖 ——
 * 仓库里只剩 1 件，失窃判定（要求 ≥2 件）就永远不触发。 */
function stock(st, core, specs) {
  const placed = [];
  specs.forEach(function (spec, idx) {
    const it = core.createItem(spec.sku, {quality: spec.quality || 3});
    it.id = 't_' + idx + '_' + spec.sku;
    let ok = false;
    for (let r = 0; r < st.grid.rows && !ok; r++) {
      for (let c = 0; c < st.grid.cols && !ok; c++) {
        if (core.canPlace(st.grid, it, c, r)) { core.place(st.grid, it, c, r); ok = true; }
      }
    }
    assert.ok(ok, 'the probe must be able to place ' + spec.sku);
    placed.push(it);
  });
  assert.equal(Object.keys(st.grid.items).length, placed.length,
    'every probe item must land in the warehouse');
  return placed;
}

/* 仓库摆的货。
 *
 * 【为什么这里没有食物与水】
 *   生存层（v0.1 缺口 V1）每天结算会从仓库里**取用**一件 food 与一件 water
 *   —— 粮食本来就是拿来吃的，不是拿来卖的。
 *   这个套件守的是「安保失窃的损失幅度」，
 *   如果摆的是食物/水，它们会被生存层吃掉，
 *   于是「仓库少了几件」这个断言就分不清是**失窃**还是**吃饭**了。
 *   所以这里只用不会被取用的品类，
 *   让「少一件」这个数只可能来自失窃。
 *
 * 【第一件是「受害者」】
 *   失窃挑的是**最便宜的那件**（见 src/wasteland-shop.js 的 _settleFacilities），
 *   而下面几条断言按「第一件」定位受害者。
 *   所以第一件必须同时满足三条：
 *     1. 最便宜（价格 ¤3，其余几件都更贵）；
 *     2. 起点是 3 级 —— LV1 要打掉 2 级，
 *        从 3 掉到 1 才有差别；从 1 起就夹住了，看不出等级差异；
 *     3. 不属于会被生存层取用的品类。
 *   废塑料（杂项、品质货、¤3）三条全中。
 *   （原���这里摆的是水杯 —— 它属于 water 品类，会被生存层吃掉，
 *     所以换成了同样形状的杂项货。） */
const WAREHOUSE = [
  { sku: 'junk_plastic',    quality: 3 },
  { sku: 'iron_ingot_1kg',  quality: 3 },
  { sku: 'rivets_bag',      quality: 3 },
  { sku: 'fuel_jerrycan_5l',quality: 5 },
  { sku: 'circuit_board',   quality: 5 }
];

/* 造一局：安保等级 lv、仓库摆好货。
 * secInstalled=false → 模拟「没装安保」。 */
function scene(opts) {
  const o = opts || {};
  const s = createSession(undefined, makeRnd(o.seed || DEFAULT_SEED));
  return rewrite(s, function (st) {
    const core = s.core();
    st.baseState.fixedSlots.power = {installed:true, level:1, fuel: o.fuel != null ? o.fuel : 999};
    st.baseState.fixedSlots.security = o.secInstalled === false
      ? {installed:false, level:0}
      : {installed:true, level: o.lv != null ? o.lv : 0};
    Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
    stock(st, core, o.specs || WAREHOUSE);
    st.todayNPCs = [];
    st.orders = [];
    st.dispatches = [];
    st.counterState = {slots:new Array(32).fill(null), npcId:null, phase:'idle',
      npc:null, offer:null, attitude:1.0};
    st._counterItems = {};
    st.gameOver = null;
    st.gold = 100000;
  });
}

/* 强制触发一次失窃。
 *
 * 失窃判定在 endDay 里的位置：先扣电、再判失窃。
 * 所以随机序列 [0.9, 0.9, 0.0] —— 第三个数 0.0 一定小于
 * 任何等级的 theftChance（最小 0.01），必然触发。
 *
 * 【PRNG 契约】损失档位完全由安保等级决定，**不含随机成分**，
 * 所以修法没有多抽一次 Math.random()。
 * 这里也只给三个数 —— 多了会把自己的测试变成飘的测试。 */
function endDayWithTheft(s) {
  const live = s.state();
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, (function () {
    const seq = [0.9, 0.9, 0.0];
    let i = 0;
    return function () { return seq[Math.min(i++, seq.length - 1)]; };
  })());
  s2.endDay();
  return s2;
}

function marketSum(st, core) {
  let sum = 0;
  Object.keys(st.grid.items || {}).forEach(function (id) {
    sum += core.computePrice(st.market, st.grid.items[id].item);
  });
  return sum;
}

/* 【重要】失窃损失不能靠「endDay 前市值」与「endDay 后市值」相减来量。
 *
 * endDay 不只结算失窃，它还会**推进一天的市场**：
 * 水的行情系数在第 1 天是 1.0，第 2 天是 1.5 ——
 * 于是同样一批货在 endDay 之后凭空涨了 ¤2。
 * 那个涨幅跟失窃没关系，却会被「市值差」算进失窃损失里，
 * 表现为「失窃一次，仓库反而涨了 ¤2」。
 *
 * 正确的量法是**把行情钉死**：把 market.day 之前的行情复制一份，
 * 结算前后都用同一份行情算市值，差值才是失窃造成的。
 * 或者更简单：直接读事件文本里报出来的损失金额 —— 那���是
 * 代码自己算的 valueBefore - valueAfter。
 */
function withFrozenMarket(st) {
  const frozen = JSON.parse(JSON.stringify(st.market));
  frozen.day = st.market.day;
  return frozen;
}

function theftLoss(st, core) {
  /* 事件文本里报的损失金额 —— 代码自己算的，权威口径。 */
  const ev = theftEvents(st);
  if (!ev.length) return null;
  const m = ev[0].desc.match(/损失 ¤(\d+)/);
  return m ? Number(m[1]) : null;
}

/* 用**同一份行情**量市值差 —— 把行情冻住，排除市场漂移。 */
function marketSumAt(st, core, market) {
  let sum = 0;
  Object.keys(st.grid.items || {}).forEach(function (id) {
    sum += core.computePrice(market, st.grid.items[id].item);
  });
  return sum;
}

function theftEvents(st) {
  return (st.todayEvents || []).filter(function (e) { return e.type === 'theft'; });
}

/* ══════════════════════════════════════════════════════════
 * 一、失窃概率按 3 个百分点递减
 * ══════════════════════════════════════════════════════════*/
console.log('\n[一] 失窃概率按 3 个百分点递减');

test('D71 安保 LV0/1/2/3 的每日失窃概率是 10%/7%/4%/1%', function () {
  const expect = [10, 7, 4, 1];
  for (let lv = 0; lv <= 3; lv++) {
    const s2 = scene({lv: lv});
    /* 切到基地视图 → shop 层会把安保口径传给界面。 */
    s2.nodes.get('wl-switch-base').onclick();
    const opts = s2.callbacks.baseOpts;
    assert.ok(opts, 'the base view must receive the security posture — LV' + lv);
    assert.ok(opts.security, 'the base view must receive the security posture — LV' + lv);
    const got = opts.security.chance;
    assert.equal(Math.round(got * 1000) / 10, expect[lv],
      'LV' + lv + ' must be ' + expect[lv] + '% — got ' + got);
  }
});

test('D71 失窃概率实测符合契约（统计 400 次/档）', function () {
  /* 用「每个 trial 一个定值」把概率量出来：
   * 第 t 个 trial 让失窃判定抽到 (t+0.5)/TRIALS，
   * 触发次数就是 chance × TRIALS。 */
  const TRIALS = 400;
  const expect = [0.10, 0.07, 0.04, 0.01];
  for (let lv = 0; lv <= 3; lv++) {
    let hits = 0;
    for (let t = 0; t < TRIALS; t++) {
      const live = scene({lv: lv}).state();
      const s = createSession({[SAVE_KEY]: JSON.stringify(live)},
        (function (v) {
          const seq = [0.9, 0.9, v];
          let i = 0;
          return function () { return seq[Math.min(i++, seq.length - 1)]; };
        })((t + 0.5) / TRIALS));
      s.endDay();
      if (theftEvents(s.state()).length) hits++;
    }
    const got = hits / TRIALS;
    assert.ok(Math.abs(got - expect[lv]) < 0.03,
      'LV' + lv + ' measured ' + (got * 100).toFixed(1) +
      '% but the contract says ' + (expect[lv] * 100).toFixed(1) + '%');
  }
});

/* ══════════════════════════════════════════════════════════
 * 二、LV0：整件被搬走
 * ══════════════════════════════════════════════════════════*/
console.log('\n[二] LV0（没装 / 断电）：整件被搬走');

test('D71 LV0 失窃后仓库真的少一件', function () {
  const s = scene({lv: 0});
  const before = Object.keys(s.state().grid.items).length;
  const s2 = endDayWithTheft(s);
  const after = Object.keys(s2.state().grid.items).length;
  assert.equal(after, before - 1,
    'LV0 must lose the whole item — before=' + before + ' after=' + after);
});

test('D71 LV0 的事件文本必须说「整件被搬走」并报出损失金额', function () {
  const s = scene({lv: 0});
  const s2 = endDayWithTheft(s);
  const ev = theftEvents(s2.state());
  assert.equal(ev.length, 1, 'exactly one theft event');
  assert.ok(/整件搬走/.test(ev[0].desc),
    'LV0 must say the item was carried off — ' + ev[0].desc);
  const m = ev[0].desc.match(/损失 ¤(\d+)/);
  assert.ok(m, 'the event must report the loss amount — ' + ev[0].desc);
  assert.ok(Number(m[1]) > 0,
    'LV0 must report a real loss — got ¤' + m[1]);
});

test('D71 没装安保时后果与 LV0 相同', function () {
  const s = scene({lv: 0, secInstalled: false});
  const before = Object.keys(s.state().grid.items).length;
  const s2 = endDayWithTheft(s);
  assert.equal(Object.keys(s2.state().grid.items).length, before - 1,
    'an uninstalled security must not mitigate the loss');
});

test('D71 断电时安保不生效（后果回到 LV0）', function () {
  const s = scene({lv: 3, fuel: 0});
  const before = Object.keys(s.state().grid.items).length;
  const s2 = endDayWithTheft(s);
  assert.equal(Object.keys(s2.state().grid.items).length, before - 1,
    'a powered-down security must not mitigate the loss');
});

/* ══════════════════════════════════════════════════════════
 * 三、LV1 / LV2：货还在，只是被打坏
 * ══════════════════════════════════════════════════════════*/
console.log('\n[三] LV1 / LV2：货还在，只是被打坏');

test('D71 LV1 失窃后货一件不少', function () {
  const s = scene({lv: 1});
  const before = Object.keys(s.state().grid.items).length;
  const s2 = endDayWithTheft(s);
  assert.equal(Object.keys(s2.state().grid.items).length, before,
    'LV1 must keep the item — only damage it');
});

test('D71 LV2 失窃后货一件不少', function () {
  const s = scene({lv: 2});
  const before = Object.keys(s.state().grid.items).length;
  const s2 = endDayWithTheft(s);
  assert.equal(Object.keys(s2.state().grid.items).length, before,
    'LV2 must keep the item — only damage it');
});

test('D71 LV1 把品质/纯度打坏 2 级', function () {
  const s = scene({lv: 1});
  const before = s.state();
  const beforeItems = Object.keys(before.grid.items).map(function (id) {
    return {id:id, item:before.grid.items[id].item};
  });
  const s2 = endDayWithTheft(s);
  const after = s2.state();
  /* 被偷的是最便宜的那件：废塑料（品质货，quality）。 */
  const victimId = beforeItems.map(function (e) { return e.id; })
    .filter(function (id) { return after.grid.items[id]; })[0];
  assert.ok(victimId, 'the victim must still be in the warehouse at LV1');
  const it = after.grid.items[victimId].item;
  const beforeIt = before.grid.items[victimId].item;
  const beforeLevel = beforeIt.puritySystem ? beforeIt.purity : beforeIt.quality;
  const afterLevel = it.puritySystem ? it.purity : it.quality;
  assert.equal(afterLevel, Math.max(1, beforeLevel - 2),
    'LV1 must knock 2 grades off — before=' + beforeLevel + ' after=' + afterLevel);
});

test('D71 LV2 把品质/纯度打坏 1 级', function () {
  const s = scene({lv: 2});
  const before = s.state();
  const ids = Object.keys(before.grid.items);
  const s2 = endDayWithTheft(s);
  const after = s2.state();
  const victimId = ids.filter(function (id) { return after.grid.items[id]; })[0];
  assert.ok(victimId, 'the victim must still be in the warehouse at LV2');
  const it = after.grid.items[victimId].item;
  const beforeIt = before.grid.items[victimId].item;
  const beforeLevel = beforeIt.puritySystem ? beforeIt.purity : beforeIt.quality;
  const afterLevel = it.puritySystem ? it.purity : it.quality;
  assert.equal(afterLevel, Math.max(1, beforeLevel - 1),
    'LV2 must knock 1 grade off — before=' + beforeLevel + ' after=' + afterLevel);
});

test('D71 LV1 / LV2 的事件文本必须说「货还在、被打坏」', function () {
  [1, 2].forEach(function (lv) {
    const s = scene({lv: lv});
    const s2 = endDayWithTheft(s);
    const ev = theftEvents(s2.state());
    assert.equal(ev.length, 1, 'LV' + lv + ' must raise exactly one theft event');
    assert.ok(/还在/.test(ev[0].desc),
      'LV' + lv + ' must say the item survived — ' + ev[0].desc);
    assert.ok(/被打坏/.test(ev[0].desc),
      'LV' + lv + ' must say the item was damaged — ' + ev[0].desc);
    assert.ok(!/不见了/.test(ev[0].desc),
      'LV' + lv + ' must NOT say the item vanished — ' + ev[0].desc);
  });
});

/* ══════════════════════════════════════════════════════════
 * 四、LV3：货完好无损
 * ══════════════════════════════════════════════════════════*/
console.log('\n[四] LV3：货完好无损');

test('D71 LV3 失窃后一件货不少、市值不变', function () {
  const s = scene({lv: 3});
  const core = s.core();
  const before = s.state();
  const beforeCount = Object.keys(before.grid.items).length;
  /* 行情必须钉死 —— endDay 会推进市场，水的系数 1.0 → 1.5，
   * 不冻住就会把行情涨幅算成失窃损失。 */
  const frozen = withFrozenMarket(before);
  const beforeSum = marketSumAt(before, core, frozen);
  const s2 = endDayWithTheft(s);
  const after = s2.state();
  assert.equal(Object.keys(after.grid.items).length, beforeCount,
    'LV3 must lose nothing');
  assert.equal(marketSumAt(after, core, frozen), beforeSum,
    'LV3 must not reduce the warehouse value');
});

test('D71 LV3 的事件文本必须说「完好无损」', function () {
  const s = scene({lv: 3});
  const s2 = endDayWithTheft(s);
  const ev = theftEvents(s2.state());
  assert.equal(ev.length, 1, 'LV3 must still report the intrusion');
  assert.ok(/完好无损/.test(ev[0].desc),
    'LV3 must say the goods survived — ' + ev[0].desc);
});

/* ══════════════════════════════════════════════════════════
 * 五、损失金额随等级单调递减（这就是「与损失」那一半）
 * ══════════════════════════════════════════════════════════*/
console.log('\n[五] 损失随安保等级单调递减');

test('D71 同一批货、同一颗随机数下，损失随等级递减', function () {
  const losses = [];
  for (let lv = 0; lv <= 3; lv++) {
    const s = scene({lv: lv});
    const core = s.core();
    const before = s.state();
    /* 冻住行情，排除 endDay 推进市场带来的涨幅。 */
    const frozen = withFrozenMarket(before);
    const beforeSum = marketSumAt(before, core, frozen);
    const s2 = endDayWithTheft(s);
    const after = s2.state();
    losses.push(beforeSum - marketSumAt(after, core, frozen));
  }
  assert.ok(losses[0] > losses[1],
    'LV0 must lose more than LV1 — ' + JSON.stringify(losses));
  assert.ok(losses[1] > losses[2],
    'LV1 must lose more than LV2 — ' + JSON.stringify(losses));
  assert.ok(losses[2] > losses[3],
    'LV2 must lose more than LV3 — ' + JSON.stringify(losses));
  assert.equal(losses[3], 0,
    'LV3 must lose nothing — ' + JSON.stringify(losses));
});

test('D71 事件文本报出的损失金额也必须随等级递减', function () {
  /* 事件里的金额是代码自己算的 valueBefore - valueAfter，
   * 它是玩家真正看到的那句话 —— 必须跟等级走。 */
  const losses = [];
  for (let lv = 0; lv <= 3; lv++) {
    const s = scene({lv: lv});
    const s2 = endDayWithTheft(s);
    const loss = theftLoss(s2.state(), s2.core());
    assert.ok(loss !== null, 'LV' + lv + ' must report a loss amount');
    losses.push(loss);
  }
  assert.ok(losses[0] > losses[1],
    'LV0 must lose more than LV1 — ' + JSON.stringify(losses));
  assert.ok(losses[1] > losses[2],
    'LV1 must lose more than LV2 — ' + JSON.stringify(losses));
  assert.ok(losses[2] > losses[3],
    'LV2 must lose more than LV3 — ' + JSON.stringify(losses));
  assert.equal(losses[3], 0,
    'LV3 must report a zero loss — ' + JSON.stringify(losses));
});

test('D71 四个等级的损失不再完全相同', function () {
  /* 这一条是 D71 的核心断言。
   * 修复前：LV0/1/2/3 的损失一模一样（永远偷走最便宜的那件）。 */
  const losses = [];
  for (let lv = 0; lv <= 3; lv++) {
    const s = scene({lv: lv});
    const core = s.core();
    const before = s.state();
    const frozen = withFrozenMarket(before);
    const beforeSum = marketSumAt(before, core, frozen);
    const s2 = endDayWithTheft(s);
    const after = s2.state();
    losses.push(beforeSum - marketSumAt(after, core, frozen));
  }
  const distinct = new Set(losses).size;
  assert.ok(distinct >= 3,
    'the loss must actually depend on the security level — ' + JSON.stringify(losses));
});

/* ══════════════════════════════════════════════════════════
 * 六、打坏的货必须留下看得见的痕迹
 * ══════════════════════════════════════════════════════════*/
console.log('\n[六] 受损痕迹必须看得见');

test('D71 被打坏的货必须在备注里记下受损', function () {
  [1, 2].forEach(function (lv) {
    const s = scene({lv: lv});
    const before = s.state();
    const ids = Object.keys(before.grid.items);
    const s2 = endDayWithTheft(s);
    const after = s2.state();
    const victimId = ids.filter(function (id) { return after.grid.items[id]; })[0];
    const notes = after.grid.items[victimId].item.notes || '';
    assert.ok(/失窃/.test(notes),
      'LV' + lv + ' must leave a visible note on the damaged item — ' + notes);
  });
});

test('D71 LV3 被拦下也要留痕迹（玩家得知道自己被闯入过）', function () {
  const s = scene({lv: 3});
  const before = s.state();
  const ids = Object.keys(before.grid.items);
  const s2 = endDayWithTheft(s);
  const after = s2.state();
  let sawNote = false;
  ids.forEach(function (id) {
    if (after.grid.items[id] && /失窃|拦下/.test(after.grid.items[id].item.notes || '')) {
      sawNote = true;
    }
  });
  assert.ok(sawNote, 'LV3 must leave a trace of the intrusion');
});

/* ══════════════════════════════════════════════════════════
 * 七、界面必须显示当前安保挡下了什么
 * ══════════════════════════════════════════════════════════*/
console.log('\n[七] 界面必须说清安保当前的效果');

test('D71 基地面板必须把安保口径传给界面', function () {
  const s = scene({lv: 2});
  s.nodes.get('wl-switch-base').onclick();
  const sec = s.callbacks.baseOpts && s.callbacks.baseOpts.security;
  assert.ok(sec, 'the base view must receive the security posture');
  assert.equal(sec.level, 2, 'the posture must carry the real level');
  assert.ok(Math.abs(sec.chance - 0.04) < 1e-9, 'LV2 must be 4%');
  assert.equal(sec.damage, 1, 'LV2 must knock 1 grade off');
  assert.equal(sec.wholeLoss, false, 'LV2 must not lose the whole item');
});

test('D71 安保设施卡上必须写出「当前效果」', function () {
  const s = scene({lv: 3});
  s.nodes.get('wl-switch-base').onclick();
  const opt = s.callbacks.baseOpts;
  assert.ok(opt && opt.security, 'the security posture must reach the UI');

  /* 用**真身** UI 渲染一次基地面板 —— 桩件只收 options，不画东西。 */
  const UI = s.ui();
  const container = makeNode('div');
  const st = s.state();
  UI._realRenderBaseView(container, st.baseState, {}, {
    defs: {security: {
      key:'security', label:'安保', icon:'🛡', installCost:220, upgradeCost:[400,760],
      desc:'每级使失窃概率下降 3 个百分点。', upkeep:'无额外维护。'
    }},
    active: {security:true}, status: {security:'running'}, gold: 1000,
    theftCount: 0, security: opt.security
  });
  const text = deepText(container);
  assert.ok(/当前效果/.test(text),
    'the facility card must state what the security currently buys — ' + text);
  assert.ok(/失窃\s*1%/.test(text),
    'the card must state the theft chance — ' + text);
  assert.ok(/完好无损/.test(text),
    'the card must state the consequence at LV3 — ' + text);
});

test('D71 LV0 的设施卡必须说「整件被搬走」', function () {
  const s = scene({lv: 0});
  s.nodes.get('wl-switch-base').onclick();
  const opt = s.callbacks.baseOpts;
  const UI = s.ui();
  const container = makeNode('div');
  const st = s.state();
  UI._realRenderBaseView(container, st.baseState, {}, {
    defs: {security: {
      key:'security', label:'安保', icon:'🛡', installCost:220, upgradeCost:[400,760],
      desc:'x', upkeep:'y'
    }},
    active: {security:true}, status: {security:'running'}, gold: 1000,
    theftCount: 0, security: opt.security
  });
  const text = deepText(container);
  assert.ok(/整件被搬走/.test(text),
    'the card must warn that an unguarded loss takes the whole item — ' + text);
});

/* ══════════════════════════════════════════════════════════
 * 八、源码层：旧写法不许复活
 * ══════════════════════════════════════════════════════════*/
console.log('\n[八] 源码层：旧写法不许复活');

test('D71 失窃结算里不许再无条件整件搬走', function () {
  /* 修复前是 `Core.remove(state.grid, victimId);` 无条件执行。
   * 现在它必须被 `if (damage >= 3)` 这样的条件包住。 */
  const i = shopCode.indexOf("var damage = posture.damage;");
  assert.ok(i > 0, 'the loss must be scaled by the security level');
  const window = shopCode.slice(i, i + 900);
  const removeAt = window.indexOf('Core.remove(state.grid, victimId)');
  assert.ok(removeAt > 0, 'the whole-item removal must still exist for LV0');
  /* 移除之前必须有一个 damage 判据。 */
  const before = window.slice(0, removeAt);
  assert.ok(/if\s*\(\s*damage\s*>=\s*3\s*\)/.test(before),
    'the whole-item removal must be gated on the damage level — ' + before);
});

test('D71 安保口径必须只有一个来源（_securityPosture）', function () {
  assert.ok(/function\s+_securityPosture\s*\(/.test(shopCode),
    'there must be a single source of truth for the security posture');
  /* 结算必须读它，而不是自己再算一遍 chance。 */
  const i = shopCode.indexOf('function _settleFacilities');
  const body = shopCode.slice(i, i + 4000);
  assert.ok(/posture\.chance/.test(body),
    'the settlement must read the posture chance');
  assert.ok(/posture\.damage/.test(body),
    'the settlement must read the posture damage');
  /* 不许再出现就地算 chance 的旧写法。 */
  assert.ok(!/theftChance\s*=\s*Math\.max\(0\.01/.test(body),
    'the settlement must not recompute the chance on its own');
});

test('D71 安保文案必须与公式对得上', function () {
  const m = shopSrc.match(/desc:\s*'每级使失窃概率下降 3 个百分点[^']*'/);
  assert.ok(m, 'the security contract must spell out the numbers');
  assert.ok(/10%/.test(m[0]) && /7%/.test(m[0]) && /4%/.test(m[0]) && /1%/.test(m[0]),
    'the contract must state every probability level — ' + m[0]);
  /* 「与损失」那一半现在必须被兑现，所以文案里要写清楚后果。 */
  const block = shopSrc.slice(shopSrc.indexOf("key: 'security'"), shopSrc.indexOf("key: 'water_purifier'"));
  assert.ok(/整件被搬走|被打坏|完好无损/.test(block),
    'the contract must state what happens to the goods');
});

test('D71 界面不许把安保的效果写成「未安装」以外的空话', function () {
  assert.ok(/当前效果/.test(uiCode),
    'the UI must render the security posture');
  assert.ok(/opt\.security/.test(uiCode),
    'the UI must read the posture from the shop layer');
});

/* ══════════════════════════════════════════════════════════
 * 汇总
 * ══════════════════════════════════════════════════════════*/
console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) { console.log('RESULT: FAIL'); process.exit(1); }
console.log('RESULT: PASS');
