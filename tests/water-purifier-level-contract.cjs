require('./lib/test-read-gate.cjs');
/* 净水器（water_purifier）等级契约回归（缺陷 D72）
 *
 * ── D72：净水器的等级是个**死维度** ─────────────────────────────
 *
 * FACILITY_DEFS.water_purifier 一直写着：
 *
 *   installCost: 160, upgradeCost: [300, 560]
 *   desc: '回收战利品时，仅对水与化学品类的打捞物给小幅度提价。'
 *
 * 「小幅度」这个词暗示等级是有梯度的 —— 但实现里：
 *
 *   function _purifyLootItem(item) {
 *     ...
 *     item.purity = p + 1;      ← 固定 +1
 *     item.quality += 1;        ← 固定 +1
 *   }
 *
 * **从头到尾没看过 slot.level。**
 *
 * 于是 LV1 / LV2 / LV3 的效果**完全一样**（探针实测：三个等级都是「纯度 3 → 4」）。
 * 玩家为了 LV3 掏的 ¤860（160 + 300 + 560）买到的是空气。
 *
 * ── 修法：分档表 + 单一真值源 ─────────────────────────────────
 *
 *   LV1 → 提 1 级（水 + 化学品）
 *   LV2 → 提 2 级（水 + 化学品）
 *   LV3 → 提 2 级，但**多处理食物与药品**
 *
 * 为什么 LV3 不再加一级（提 3 级）：
 *   品质/纯度到 5 封顶。打捞物常见起点是 1–3，
 *   起点 3 的货 LV2 提到 5、LV3 提到 5 —— 两档一样。
 *   「提 3 级」在绝大多数情况下仍然是死维度。
 *   第三档必须花在**覆盖面**上，三档才真的两两不同。
 *
 * 判据只有一处：_purifierPosture()（单一真值源）。
 * 结算读它，界面也读它 —— 显示的和发生的不会走散。
 *
 * 这个套件守十件事：
 *   一、LV1/LV2/LV3 的提价幅度分别是 1/2/2 级
 *   二、三档的输出**两两不同**（这就是「不是死维度」）
 *   三、LV3 比 LV2 多处理食物与药品
 *   四、提价受 5 级天花板约束，绝不越界
 *   五、没装 / 断电 / 缺滤芯 → 一律不提价
 *   六、非打捞来源的货、其它品类的货 → 不提价
 *   七、界面上必须写出当前档位的真实效果
 *   八、设施说明文案必须与实现对得上
 *   九、姿态只有一个来源，结算必须读它
 *   十、源码里不许再出现「固定 +1」的旧写法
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

/* 固定种子的随机源。 */
function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const DEFAULT_SEED = 0x5eed72;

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
  realUI.renderLootClaim = function (n, d, cb) { callbacks.collectAll = cb && cb.onCollectAll; callbacks.claimData = d; };
  /* 缺陷 D72：净化事件的文案检查要真的走一遍「领货」路径。 */
  realUI.renderLootPanel = function (n, d, cb) { callbacks.collectAll = cb; };
  /* 基地面板的 options 要**抓下来** —— 净水器口径就是从这里传给界面的。
   * 需要**真身**渲染的用例（设施卡文案）必须走 _realRenderBaseView。 */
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

/* 剥掉注释再查「旧写法已经不在了」。 */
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

/* 造一局：净水器等级 lv，电力/滤芯按需配置。
 *
 * opts:
 *   lv            净水器等级（0 = 没装）
 *   installed     是否安装（默认按 lv > 0 推断）
 *   fuel          电力燃料天数
 *   filter        滤芯余量天数
 *   powerInstalled 是否装了电力
 */
function scene(opts) {
  const o = opts || {};
  const s = createSession(undefined, makeRnd(o.seed || DEFAULT_SEED));
  const lv = o.lv != null ? o.lv : 0;
  const installed = o.installed != null ? o.installed : lv > 0;
  return rewrite(s, function (st) {
    st.baseState.fixedSlots.power = {
      installed: o.powerInstalled !== false, level: 1,
      fuel: o.fuel != null ? o.fuel : 999
    };
    st.baseState.fixedSlots.water_purifier = {
      installed: installed, level: installed ? lv : 0
    };
    st.baseState.timers = st.baseState.timers || {filter:12, theft:0};
    st.baseState.timers.filter = o.filter != null ? o.filter : 99;
    st.gold = 100000;
  });
}

/* 造一件打捞物（origin:'salvage'），品质/纯度可指定。 */
function loot(core, sku, grade) {
  const opts = { quality: grade != null ? grade : 3, origin: 'salvage' };
  const it = core.createItem(sku, opts);
  it.id = 'loot_' + sku + '_' + (grade != null ? grade : 3);
  if (it.puritySystem) it.purity = grade != null ? grade : 3;
  return it;
}

function gradeOf(it) {
  return it.puritySystem ? it.purity : it.quality;
}
function setGrade(it, g) {
  if (it.puritySystem) it.purity = g; else it.quality = g;
}

/* 六件对照货：四类被处理的品类 + 两类对照品类。 */
const PROBE_SKUS = [
  { sku:'water_cup',        cat:'water',    label:'水杯' },
  { sku:'fuel_jerrycan_5l', cat:'chemical', label:'燃油桶' },
  { sku:'canned_meat',      cat:'food',     label:'午餐肉' },
  { sku:'bandage_roll',     cat:'medicine', label:'绷带' },
  { sku:'circuit_board',    cat:'tech',     label:'电路板（对照）' },
  { sku:'junk_metal',       cat:'misc',     label:'废铁（对照）' }
];

/* 走真实的「领战利品」路径：净化发生在 _purifyLootItem 里，
 * 那是私有函数 —— 通过公开的 lootClaim 流程来触发太绕，
 * 这里改用**注入探针**：把 _purifyLootItem 挂到公开 API 上。
 *
 * 【做法】在**内存里的源码副本**上追加一行导出，
 * 真文件一行都不动 —— 跟 tools/probe 里的手法一致。 */
function makeShopWithProbe() {
  const src = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
  const anchor = "    VERSION: '3'";
  assert.ok(src.includes(anchor), 'the export anchor must exist');
  return src.replace(anchor,
    '    __probePurify: function (it) { return _purifyLootItem(it); },\n' + anchor);
}

/* 在沙箱里注入探针并造一局。 */
function sceneWithProbe(opts) {
  const src = makeShopWithProbe();
  const o = opts || {};
  const values = new Map(), nodes = new Map();
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    body: makeNode('body'),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage:{
    getItem:k=>values.get(k)||null, setItem:(k,v)=>values.set(k,String(v)), removeItem:k=>values.delete(k)}};
  const math = Object.create(Math);
  math.random = makeRnd(o.seed || DEFAULT_SEED);
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of ['wasteland-core','wasteland-npc','wasteland-ui']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  vm.runInContext(src, context, {filename:'wasteland-shop.js'});
  const Shop = window.WastelandShop;
  Shop.enter();
  /* 【顺序陷阱】Shop.leave() 里有一句 Core.saveGame(state) ——
   * 它会把**当前**状态存回去。所以改存档必须在 leave() **之后**。 */
  Shop.leave();
  const raw = values.get(SAVE_KEY);
  assert.ok(raw, 'the save must be written to localStorage');
  const st = JSON.parse(raw);
  const lv = o.lv != null ? o.lv : 0;
  const installed = o.installed != null ? o.installed : lv > 0;
  st.baseState.fixedSlots.power = {
    installed: o.powerInstalled !== false, level: 1,
    fuel: o.fuel != null ? o.fuel : 999
  };
  st.baseState.fixedSlots.water_purifier = {
    installed: installed, level: installed ? lv : 0
  };
  st.baseState.timers = st.baseState.timers || {filter:12, theft:0};
  st.baseState.timers.filter = o.filter != null ? o.filter : 99;
  values.set(SAVE_KEY, JSON.stringify(st));
  /* 重新 enter() —— 读回改动后的存档。 */
  Shop.enter();
  return {
    window, values, nodes,
    core: () => window.WastelandCore,
    shop: () => window.WastelandShop,
    state: () => window.WastelandShop.getState(),
    purify(it) { return window.WastelandShop.__probePurify(it); },
    posture() { return window.WastelandShop.purifierPosture(); }
  };
}

/* 跑一档，返回「每件对照货的提价结果」。 */
function measure(lv, opts) {
  const s = sceneWithProbe(Object.assign({lv: lv}, opts || {}));
  const core = s.core();
  const rows = PROBE_SKUS.map(function (sp) {
    const it = loot(core, sp.sku, 3);
    const before = gradeOf(it);
    const changed = s.purify(it);
    const after = gradeOf(it);
    return {
      sku: sp.sku, cat: sp.cat, label: sp.label,
      before: before, after: after, changed: !!changed
    };
  });
  return {rows: rows, posture: s.posture()};
}

/* 一档的输出签名 —— 用它比「两档是否完全等价」。 */
function signature(rows) {
  return JSON.stringify(rows.map(function (r) { return r.after; }));
}

/* ══════════════════════════════════════════════════════════
 * 一、提价幅度分档
 * ══════════════════════════════════════════════════════════*/
console.log('\n[一] 提价幅度按等级分档');

test('D72 姿态的提价幅度是 LV1=1 / LV2=2 / LV3=2 级', function () {
  const expect = {1: 1, 2: 2, 3: 2};
  for (const lv of [1, 2, 3]) {
    const s = sceneWithProbe({lv: lv});
    const p = s.posture();
    assert.equal(p.level, lv, 'LV' + lv + ' must report its own level');
    assert.equal(p.grades, expect[lv],
      'LV' + lv + ' must lift ' + expect[lv] + ' grade(s) — got ' + p.grades);
  }
});

test('D72 提价幅度真的作用在品质/纯度上（不是只有姿态在说）', function () {
  const m1 = measure(1), m2 = measure(2);
  const water1 = m1.rows.filter(function (r) { return r.sku === 'water_cup'; })[0];
  const water2 = m2.rows.filter(function (r) { return r.sku === 'water_cup'; })[0];
  assert.equal(water1.after - water1.before, 1,
    'LV1 must lift the water cup by exactly 1 — ' + water1.after);
  assert.equal(water2.after - water2.before, 2,
    'LV2 must lift the water cup by exactly 2 — ' + water2.after);
});

/* ══════════════════════════════════════════════════════════
 * 二、三档两两不同（这就是「不是死维度」）
 * ══════════════════════════════════════════════════════════*/
console.log('\n[二] 三档两两不同 —— 升级必须买得到东西');

test('D72 LV1 / LV2 / LV3 的提价结果两两不同', function () {
  const m1 = measure(1), m2 = measure(2), m3 = measure(3);
  const s1 = signature(m1.rows), s2 = signature(m2.rows), s3 = signature(m3.rows);
  assert.ok(s1 !== s2,
    'LV1 and LV2 must differ — ' + s1 + ' vs ' + s2);
  assert.ok(s2 !== s3,
    'LV2 and LV3 must differ — ' + s2 + ' vs ' + s3);
  assert.ok(s1 !== s3,
    'LV1 and LV3 must differ — ' + s1 + ' vs ' + s3);
});

test('D72 修复前那个「三档完全相同」的形状不许复活', function () {
  /* 这条是 D72 的核心断言。
   * 修复前：LV1/2/3 的输出签名**完全一致**。 */
  const sigs = [1, 2, 3].map(function (lv) { return signature(measure(lv).rows); });
  assert.equal(new Set(sigs).size, 3,
    'the three levels must produce three different results — ' + JSON.stringify(sigs));
});

test('D72 等级越高，提价后的价值不许变低（单调不劣）', function () {
  /* 每一件对照货，LV3 的结果不许比 LV1 差。 */
  const m1 = measure(1), m3 = measure(3);
  m1.rows.forEach(function (r1, i) {
    const r3 = m3.rows[i];
    assert.ok(r3.after >= r1.after,
      r1.label + ': LV3 must not be worse than LV1 — LV1=' + r1.after + ' LV3=' + r3.after);
  });
});

/* ══════════════════════════════════════════════════════════
 * 三、LV3 的覆盖面扩展
 * ══════════════════════════════════════════════════════════*/
console.log('\n[三] LV3 多处理食物与药品');

test('D72 LV1 / LV2 只处理水与化学品', function () {
  [1, 2].forEach(function (lv) {
    const cats = sceneWithProbe({lv: lv}).posture().categories;
    /* 【跨 realm 注意】沙箱里的数组来自 vm context，
     * 它的原型链跟宿主不同 —— assert.deepStrictEqual 会因为原型不同而失败。
     * 所以这里统一用 JSON 字符串比。 */
    assert.equal(JSON.stringify(cats.slice().sort()), JSON.stringify(['chemical', 'water']),
      'LV' + lv + ' must cover exactly water + chemical — ' + JSON.stringify(cats));
  });
});

test('D72 LV3 额外处理食物与药品', function () {
  const cats = sceneWithProbe({lv: 3}).posture().categories.slice().sort();
  assert.equal(JSON.stringify(cats),
    JSON.stringify(['chemical', 'food', 'medicine', 'water']),
    'LV3 must cover water + chemical + food + medicine — ' + JSON.stringify(cats));
});

test('D72 LV1/LV2 不动食物与药品，LV3 才动', function () {
  const m1 = measure(1), m2 = measure(2), m3 = measure(3);
  ['canned_meat', 'bandage_roll'].forEach(function (sku) {
    const r1 = m1.rows.filter(function (r) { return r.sku === sku; })[0];
    const r2 = m2.rows.filter(function (r) { return r.sku === sku; })[0];
    const r3 = m3.rows.filter(function (r) { return r.sku === sku; })[0];
    assert.equal(r1.after, r1.before, 'LV1 must not touch ' + sku);
    assert.equal(r2.after, r2.before, 'LV2 must not touch ' + sku);
    assert.ok(r3.after > r3.before, 'LV3 must lift ' + sku +
      ' — ' + r3.before + ' → ' + r3.after);
  });
});

test('D72 其它品类（三档都不许动）', function () {
  const m3 = measure(3);
  ['circuit_board', 'junk_metal'].forEach(function (sku) {
    const r = m3.rows.filter(function (x) { return x.sku === sku; })[0];
    assert.equal(r.after, r.before, 'LV3 must not touch ' + sku +
      ' — ' + r.before + ' → ' + r.after);
  });
});

/* ══════════════════════════════════════════════════════════
 * 四、天花板
 * ══════════════════════════════════════════════════════════*/
console.log('\n[四] 提价受 5 级天花板约束');

test('D72 提价后绝不超过 5 级', function () {
  /* 两条分支都要测：
   *   · 纯度分支（puritySystem）—— water_cup
   *   · 品质分支（quality）    —— canned_meat（LV3 才会被处理）
   * 只测一条的话，另一条的天花板撤掉了也抓不住（M5 漏网过一次）。 */
  for (const lv of [1, 2, 3]) {
    for (let start = 1; start <= 5; start++) {
      const s = sceneWithProbe({lv: lv});
      const core = s.core();
      /* 纯度货 */
      const pw = loot(core, 'water_cup', start);
      s.purify(pw);
      assert.ok(gradeOf(pw) <= 5,
        'LV' + lv + ' must not exceed the 5-grade purity ceiling — start=' + start +
        ' got ' + gradeOf(pw));
      /* 品质货（LV1/LV2 不处理它，但天花板照样要成立） */
      const q = loot(core, 'canned_meat', start);
      s.purify(q);
      assert.ok(gradeOf(q) <= 5,
        'LV' + lv + ' must not exceed the 5-grade quality ceiling — start=' + start +
        ' got ' + gradeOf(q));
    }
  }
});

test('D72 品质分支的天花板必须真的生效（LV3 提 2 级也不许越界）', function () {
  /* LV3 是唯一会碰品质货的档位 —— 起点 4 提 2 级，
   * 没有天花板的话会变成 6 级（纯度表里根本没有 6）。 */
  const s = sceneWithProbe({lv: 3});
  const core = s.core();
  const it = loot(core, 'canned_meat', 4);
  s.purify(it);
  assert.equal(gradeOf(it), 5,
    'LV3 must cap the quality at 5 — got ' + gradeOf(it));
});

test('D72 纯度分支的天花板必须真的生效', function () {
  const s = sceneWithProbe({lv: 3});
  const core = s.core();
  const it = loot(core, 'water_cup', 4);
  s.purify(it);
  assert.equal(gradeOf(it), 5,
    'LV3 must cap the purity at 5 — got ' + gradeOf(it));
});

test('D72 已经到顶的货不再提价（也不许报错）', function () {
  const s = sceneWithProbe({lv: 3});
  const core = s.core();
  const it = loot(core, 'water_cup', 5);
  const changed = s.purify(it);
  assert.equal(gradeOf(it), 5, 'a maxed item must stay at 5');
  assert.equal(changed, false, 'a maxed item must report no change');
});

test('D72 起点越低、提价越多（价值单调）', function () {
  /* 品质 1 的货提价空间比品质 4 大 —— 这是「阶梯」的意义。 */
  const s = sceneWithProbe({lv: 2});
  const core = s.core();
  const gains = [];
  [1, 2, 3, 4].forEach(function (start) {
    const it = loot(core, 'water_cup', start);
    s.purify(it);
    gains.push(gradeOf(it) - start);
  });
  assert.ok(gains[0] >= gains[1], 'lower grades must gain at least as much — ' + JSON.stringify(gains));
  assert.ok(gains[1] >= gains[2], 'lower grades must gain at least as much — ' + JSON.stringify(gains));
  assert.ok(gains[2] >= gains[3], 'lower grades must gain at least as much — ' + JSON.stringify(gains));
});

/* ══════════════════════════════════════════════════════════
 * 五、没装 / 断电 / 缺滤芯
 * ══════════════════════════════════════════════════════════*/
console.log('\n[五] 没装 / 断电 / 缺滤芯 → 一律不提价');

test('D72 没装净水器时一律不提价', function () {
  const s = sceneWithProbe({lv: 0, installed: false});
  const p = s.posture();
  assert.equal(p.installed, false, 'the purifier must not be installed');
  assert.equal(p.active, false, 'an uninstalled purifier must not be active');
  assert.equal(p.grades, 0, 'an uninstalled purifier must lift nothing');
  const it = loot(s.core(), 'water_cup', 3);
  s.purify(it);
  assert.equal(gradeOf(it), 3, 'an uninstalled purifier must not touch the goods');
});

test('D72 断电时净水器停摆，不提价', function () {
  const s = sceneWithProbe({lv: 3, fuel: 0});
  const p = s.posture();
  assert.equal(p.active, false, 'a powered-down purifier must not be active');
  assert.equal(p.grades, 0, 'a powered-down purifier must lift nothing');
  const it = loot(s.core(), 'water_cup', 3);
  s.purify(it);
  assert.equal(gradeOf(it), 3, 'a powered-down purifier must not touch the goods');
});

test('D72 缺滤芯时净水器停摆，不提价', function () {
  const s = sceneWithProbe({lv: 3, filter: 0});
  const p = s.posture();
  assert.equal(p.active, false, 'a purifier without a filter must not be active');
  assert.equal(p.grades, 0, 'a purifier without a filter must lift nothing');
  const it = loot(s.core(), 'water_cup', 3);
  s.purify(it);
  assert.equal(gradeOf(it), 3, 'a purifier without a filter must not touch the goods');
});

test('D72 LV0（装了但没等级）不提价', function () {
  const s = sceneWithProbe({lv: 0, installed: true});
  assert.equal(s.posture().grades, 0, 'LV0 must lift nothing');
  const it = loot(s.core(), 'water_cup', 3);
  s.purify(it);
  assert.equal(gradeOf(it), 3, 'LV0 must not touch the goods');
});

/* ══════════════════════════════════════════════════════════
 * 六、只处理打捞物
 * ══════════════════════════════════════════════════════════*/
console.log('\n[六] 只处理打捞物');

test('D72 不是打捞来源的货一律不提价', function () {
  const s = sceneWithProbe({lv: 3});
  const core = s.core();
  ['trade', 'craft', 'unknown'].forEach(function (origin) {
    const it = core.createItem('water_cup', {quality: 3, origin: origin});
    it.id = 'x_' + origin;
    s.purify(it);
    assert.equal(gradeOf(it), 3,
      'a ' + origin + ' item must not be purified — got ' + gradeOf(it));
  });
});

/* ══════════════════════════════════════════════════════════
 * 七、界面必须写出当前档位的真实效果
 * ══════════════════════════════════════════════════════════*/
console.log('\n[七] 界面必须说清净水器当前的效果');

test('D72 基地面板必须把净水器口径传给界面', function () {
  const s = scene({lv: 2});
  s.nodes.get('wl-switch-base').onclick();
  const pur = s.callbacks.baseOpts && s.callbacks.baseOpts.purifier;
  assert.ok(pur, 'the base view must receive the purifier posture');
  assert.equal(pur.level, 2, 'the posture must carry the real level');
  assert.equal(pur.grades, 2, 'LV2 must lift 2 grades');
  assert.equal(JSON.stringify(pur.categories.slice().sort()),
    JSON.stringify(['chemical', 'water']),
    'LV2 must cover water + chemical');
});

test('D72 净水器设施卡上必须写出「当前效果」', function () {
  const s = scene({lv: 3});
  s.nodes.get('wl-switch-base').onclick();
  const opt = s.callbacks.baseOpts;
  assert.ok(opt && opt.purifier, 'the purifier posture must reach the UI');

  /* 用**真身** UI 渲染一次基地面板 —— 桩件只收 options，不画东西。 */
  const UI = s.ui();
  const container = makeNode('div');
  const st = s.state();
  UI._realRenderBaseView(container, st.baseState, {}, {
    defs: {water_purifier: {
      key:'water_purifier', label:'净水器', icon:'💧', installCost:160, upgradeCost:[300,560],
      desc:'x', upkeep:'y'
    }},
    active: {water_purifier:true}, status: {water_purifier:'running'}, gold: 1000,
    theftCount: 0, purifier: opt.purifier
  });
  const text = deepText(container);
  assert.ok(/当前效果/.test(text),
    'the facility card must state what the purifier currently buys — ' + text);
  assert.ok(/提\s*2\s*级/.test(text),
    'the card must state the lift amount — ' + text);
  assert.ok(/最高 5 级/.test(text),
    'the card must state the ceiling — ' + text);
});

test('D72 没装时设施卡必须说「不会提价」', function () {
  const s = scene({lv: 0});
  s.nodes.get('wl-switch-base').onclick();
  const opt = s.callbacks.baseOpts;
  const UI = s.ui();
  const container = makeNode('div');
  const st = s.state();
  UI._realRenderBaseView(container, st.baseState, {}, {
    defs: {water_purifier: {
      key:'water_purifier', label:'净水器', icon:'💧', installCost:160, upgradeCost:[300,560],
      desc:'x', upkeep:'y'
    }},
    active: {water_purifier:false}, status: {water_purifier:'absent'}, gold: 1000,
    theftCount: 0, purifier: opt.purifier
  });
  const text = deepText(container);
  assert.ok(/不会提价/.test(text),
    'the card must say the goods are not lifted — ' + text);
});

test('D72 界面上「当前效果」里的数字必须来自姿态，不许写死', function () {
  const s = scene({lv: 1});
  s.nodes.get('wl-switch-base').onclick();
  const opt = s.callbacks.baseOpts;
  const UI = s.ui();
  const container = makeNode('div');
  const st = s.state();
  UI._realRenderBaseView(container, st.baseState, {}, {
    defs: {water_purifier: {
      key:'water_purifier', label:'净水器', icon:'💧', installCost:160, upgradeCost:[300,560],
      desc:'x', upkeep:'y'
    }},
    active: {water_purifier:true}, status: {water_purifier:'running'}, gold: 1000,
    theftCount: 0, purifier: opt.purifier
  });
  const text = deepText(container);
  assert.ok(/提\s*1\s*级/.test(text),
    'LV1 must show a 1-grade lift — ' + text);
});

/* ══════════════════════════════════════════════════════════
 * 八、设施说明文案必须与实现对得上
 * ══════════════════════════════════════════════════════════*/
console.log('\n[八] 设施说明文案必须与实现对得上');

test('D72 设施说明必须写明每一级提几级', function () {
  const block = shopSrc.slice(shopSrc.indexOf("key: 'water_purifier'"),
                             shopSrc.indexOf("key: 'storage'"));
  assert.ok(/LV1/.test(block) && /LV2/.test(block) && /LV3/.test(block),
    'the contract must spell out every level — ' + block);
  assert.ok(/提\s*1\s*级/.test(block),
    'the contract must state the LV1 lift — ' + block);
  assert.ok(/提\s*2\s*级/.test(block),
    'the contract must state the LV2 lift — ' + block);
});

test('D72 设施说明必须写明覆盖品类与封顶', function () {
  const block = shopSrc.slice(shopSrc.indexOf("key: 'water_purifier'"),
                             shopSrc.indexOf("key: 'storage'"));
  assert.ok(/水/.test(block) && /化学品/.test(block),
    'the contract must state the base categories — ' + block);
  assert.ok(/食物/.test(block) && /药品/.test(block),
    'the contract must state the LV3 extra categories — ' + block);
  assert.ok(/5\s*级/.test(block),
    'the contract must state the ceiling — ' + block);
});

test('D72 「小幅度」这种含糊说法不许再留着', function () {
  /* 只查 desc 本身 —— 源码的注释里**故意**留着旧说法做对照，
   * 查整块会把说明文字当成真实文案。
   *
   * desc 是多行拼接（'…' + '…'），所以正则要跨行。 */
  const m = shopSrc.match(/key: 'water_purifier'[\s\S]*?desc:\s*([\s\S]*?),?\n\s*upkeep:/);
  assert.ok(m, 'the purifier contract must exist');
  assert.ok(!/小幅度/.test(m[1]),
    'the vague wording must be replaced by numbers — ' + m[1]);
});

/* ══════════════════════════════════════════════════════════
 * 九、单一真值源
 * ══════════════════════════════════════════════════════════*/
console.log('\n[九] 姿态只有一个来源');

test('D72 净水器姿态必须只有一个来源（_purifierPosture）', function () {
  assert.ok(/function\s+_purifierPosture\s*\(/.test(shopCode),
    'there must be a single source of truth for the purifier posture');
});

test('D72 净化结算必须读姿态，而不是自己算', function () {
  const i = shopCode.indexOf('function _purifyLootItem');
  assert.ok(i > 0, '_purifyLootItem must exist');
  const body = shopCode.slice(i, i + 1200);
  assert.ok(/posture\.grades/.test(body),
    'the purification must read the posture grades');
  assert.ok(/posture\.categories/.test(body),
    'the purification must read the posture categories');
});

test('D72 提价幅度不许再写死 +1', function () {
  const i = shopCode.indexOf('function _purifyLootItem');
  const body = shopCode.slice(i, i + 1200);
  assert.ok(!/item\.purity\s*=\s*p\s*\+\s*1/.test(body),
    'the old fixed +1 purity lift must be gone');
  assert.ok(!/item\.quality\s*\+=\s*1/.test(body),
    'the old fixed +1 quality lift must be gone');
});

test('D72 品类判据不许再写死 water/chemical 两个', function () {
  const i = shopCode.indexOf('function _purifyLootItem');
  const body = shopCode.slice(i, i + 1200);
  assert.ok(!/category\s*!==\s*'water'\s*&&\s*item\.category\s*!==\s*'chemical'/.test(body),
    'the old hardcoded two-category check must be gone');
});

test('D72 公开 API 必须导出姿态', function () {
  assert.ok(/purifierPosture/.test(shopCode),
    'the posture must be exported for the UI and the audit tools');
});

test('D72 界面必须读姿态（不许自己算等级）', function () {
  assert.ok(/opt\.purifier/.test(uiCode),
    'the UI must read the posture from the shop layer');
});

/* ══════════════════════════════════════════════════════════
 * 十、事件文案必须说真话
 *
 * 这一组是 D72 修完之后**回头补**的 ——
 * D72 把机制改了（幅度分档 + 覆盖面扩展），
 * 但有两句事件文案是**写死的旧口径**，于是变成了假话：
 *
 *   ① 净化事件：「水与化学品纯度提升一档」
 *      → LV2 提 2 级、LV3 还多动食物与药品，「一档」「水与化学品」都不对。
 *   ② 恢复事件：「净水器重新开始给水与化学品提价」
 *      → LV3 还处理食物与药品，写死两类就是**不全**，
 *        玩家补了滤芯发现有两类货没被提价，会以为净水器坏了。
 *
 * 跟 D71/D72 同一个形状：**实现变了，文案没跟上**。
 * ══════════════════════════════════════════════════════════*/
console.log('\n[十] 事件文案必须跟着实际口径走');

/* 领货（走真实的待领区入库路径），返回净化事件
 *
 * 用 scene() 而不是 sceneWithProbe() ——
 * 净化事件是在 collectLoot 里记的（不是私有 _purifyLootItem），
 * 所以不需要注探针，直接走真实的 UI 回调就行。 */
function claimAndGetPurifiedEvent(lv) {
  const s = scene({lv: lv});
  const core = s.core();
  /* 造三件待领的打捞物：水 / 化学品 / 食物 */
  const live = s.state();
  live.returnedLoot = [];
  ['water_cup', 'fuel_jerrycan_5l', 'canned_meat'].forEach(function (sku) {
    const it = core.createItem(sku, {quality: 3, origin: 'salvage'});
    it.id = 'claim_' + sku;
    if (it.puritySystem) it.purity = 3;
    live.returnedLoot.push(it);
  });
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
  /* 触发渲染 → 拿到 onCollectAll 回调 */
  s2.nodes.get('wl-switch-base').onclick();
  const cb = s2.callbacks.collectAll;
  assert.ok(cb, 'the loot panel must expose a collect callback');
  cb();
  const events = s2.state().todayEvents || [];
  const purified = events.filter(function (e) { return e && e.type === 'purified'; });
  return {events: purified, state: s2.state()};
}

test('D72 净化事件必须报出实际提价档数', function () {
  const r1 = claimAndGetPurifiedEvent(1);
  assert.equal(r1.events.length, 1,
    'claiming the loot must produce exactly one purification event — ' + r1.events.length);
  const text = String(r1.events[0].desc || '') + String(r1.events[0].title || '');
  assert.ok(/1\s*档/.test(text),
    'LV1 must report a 1-grade lift — got "' + text + '"');
  assert.ok(!/2\s*档/.test(text),
    'LV1 must not claim a 2-grade lift — got "' + text + '"');
});

test('D72 LV2 的净化事件不许还说「一档」', function () {
  const r2 = claimAndGetPurifiedEvent(2);
  assert.equal(r2.events.length, 1,
    'claiming the loot must produce exactly one purification event');
  const text = String(r2.events[0].desc || '') + String(r2.events[0].title || '');
  assert.ok(/2\s*档/.test(text),
    'LV2 must report a 2-grade lift — got "' + text + '"');
  assert.ok(!/一档/.test(text),
    'LV2 must not still claim a single grade — got "' + text + '"');
});

test('D72 LV3 的净化事件必须说得出多处理的那两类', function () {
  const r3 = claimAndGetPurifiedEvent(3);
  assert.equal(r3.events.length, 1,
    'claiming the loot must produce exactly one purification event');
  const text = String(r3.events[0].desc || '') + String(r3.events[0].title || '');
  assert.ok(/食物/.test(text),
    'LV3 must mention food — got "' + text + '"');
  assert.ok(/药品/.test(text),
    'LV3 must mention medicine — got "' + text + '"');
});

test('D72 净化事件里不许再写死「水与化学品」当成全部', function () {
  /* LV3 的事件必须包含四类，不能只写两类。 */
  const r3 = claimAndGetPurifiedEvent(3);
  const text = String(r3.events[0].desc || '');
  assert.ok(!/^水与化学品/.test(text) || /食物/.test(text),
    'the event must not list only water and chemical at LV3 — got "' + text + '"');
});

test('D72 净化事件必须说清封顶在哪', function () {
  const r1 = claimAndGetPurifiedEvent(1);
  const text = String(r1.events[0].desc || '');
  assert.ok(/最高\s*5\s*级/.test(text),
    'the event must state the 5-grade ceiling — got "' + text + '"');
});

test('D72 恢复运转的事件文案必须覆盖 LV3 的全部品类', function () {
  /* 「净水器恢复运转」那条以前写死「给水与化学品提价」。
   * LV3 还处理食物与药品 —— 写死两类会让玩家以为有两类货坏了。
   *
   * 这条必须**真的触发一次**恢复事件来验，
   * 光查源码里的字符串会被「拼接表达式」骗过去：
   * 写死的时候字符串是完整的，
   * 改对之后字符串变成 `'...给' + resumeCats + '类...'`，
   * 源码里反而**看不到**「水与化学品」了 ——
   * 所以两条路都得查。 */
  const s = scene({lv: 3});
  /* 造出「滤芯用尽 → 记停摆 → 补上滤芯 → 记恢复」这一串 */
  const live = s.state();
  live.baseState.timers.filter = 1;
  live.baseState._purifierStalledNotified = false;
  s.values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);

  /* 第一天：滤芯烧光 → 停摆 */
  s2.endDay();
  let events = s2.state().todayEvents || [];
  const stalled = events.filter(function (e) { return e && e.type === 'purifier_stalled'; });
  assert.equal(stalled.length, 1,
    'running the filter out must produce exactly one stall event — ' + stalled.length);

  /* 第二天：滤芯补上 → 恢复 */
  const live2 = s2.state();
  live2.baseState.timers.filter = 99;
  s2.values.set(SAVE_KEY, JSON.stringify(live2));
  const s3 = createSession({[SAVE_KEY]: s2.values.get(SAVE_KEY)}, s2.rnd);
  s3.endDay();
  events = s3.state().todayEvents || [];
  const resumed = events.filter(function (e) { return e && e.type === 'purifier_resumed'; });
  assert.equal(resumed.length, 1,
    'refilling the filter must produce exactly one resumed event — ' + resumed.length);
  const text = String(resumed[0].desc || '') + String(resumed[0].title || '');
  assert.ok(/食物/.test(text),
    'the resumed event must mention food at LV3 — got "' + text + '"');
  assert.ok(/药品/.test(text),
    'the resumed event must mention medicine at LV3 — got "' + text + '"');
});

test('D72 恢复事件文案不许写死「水与化学品」', function () {
  /* 源码层面：写死的那版字符串里直接有「水与化学品提价」；
   * 改对之后是拼接表达式，源码里**没有**这几个字连在一起。
   * 两条都查 —— 只查一条会被另一种写法骗过去。 */
  const m = /purifier_resumed'[\s\S]*?'([^']*)'/.exec(shopSrc);
  assert.ok(m, 'the purifier_resumed event must exist');
  assert.ok(!/水与化学品提价/.test(m[1]),
    'the resumed event must not hardcode water+chemical — ' + m[1]);
  /* 而且它必须由口径拼出来 */
  const i = shopCode.indexOf("_makeEvent('purifier_resumed'");
  assert.ok(i > 0, 'the purifier_resumed event must exist in code');
  const body = shopCode.slice(Math.max(0, i - 900), i + 200);
  assert.ok(/resumeCats/.test(body),
    'the resumed event categories must come from the posture');
});

test('D72 净化事件的品类必须来自口径，不许写死', function () {
  const i = shopCode.indexOf("_makeEvent('purified'");
  assert.ok(i > 0, 'the purified event must exist');
  const body = shopCode.slice(Math.max(0, i - 1400), i + 200);
  assert.ok(/purPosture\.categories/.test(body),
    'the event categories must come from the posture');
  assert.ok(/purPosture\.grades/.test(body),
    'the event grade count must come from the posture');
  assert.ok(!/水与化学品纯度提升一档/.test(body),
    'the old hardcoded one-grade wording must be gone');
});

/* ══════════════════════════════════════════════════════════
 * 汇总
 * ══════════════════════════════════════════════════════════*/
console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) { console.log('RESULT: FAIL'); process.exit(1); }
console.log('RESULT: PASS');
