require('./lib/test-read-gate.cjs');
/* 违禁品可见性契约回归（缺陷 D63）
 *
 * ── D63：违禁品是一个「隐形品类」 ─────────────────────────────
 *
 * 「违禁品」在这个游戏里不是一个装饰词 —— 它有真刀真枪的后果：
 *
 *   npc.js 的 _isContraband 决定：
 *     · 执法人员看到违禁品 → 出价直接归零（拒收）
 *     · 黑市商人看到违禁品 → 出价 ×1.1~1.4（抬价）
 *
 * 而目录里有 9 条 sku 明确标了 `contraband:true`
 * （伪造证件、手枪、炸药块、9mm 弹药、闪光弹……），
 * 另有 3 条标签里含 'illegal'（管制兴奋剂、管制吗啡、开锁工具）。
 *
 * 按理说，玩家在把一箱炸药摆上柜台之前就该知道：
 *   「这货执法人员不收，黑市商人肯加价。」
 *
 * 实际发生的事：
 *
 *   一、**createItem 从不把 `contraband:true` 拷到物品实例上**。
 *      于是 item.contraband 恒为 undefined，
 *      _isContraband 的第一条判据永远不命中 ——
 *      真正干活的是后两条（category / tags），纯属碰巧对。
 *
 *   二、**界面上违禁品跟普通货一模一样**。
 *      ITEM_TYPES.contraband 标了 `blink: true`，但全仓 `.blink` 读点数为 **0**。
 *      @keyframes wlContrabandBlink 定义了，但作为 animation 被引用 **0** 次。
 *      CSS 里只有 .wl-supply-tag--fake 一个变体 ——
 *      「违禁品」三个字跟「医药」一样灰。
 *
 *   三、于是玩家看到一箱炸药块，看不出它跟一箱废铁有什么区别 ——
 *      直到执法人员当场拒收、黑市商人抬价 1.4 倍，
 *      才知道自己手里的货「不太一样」。
 *
 * ── 修法：让违禁品在界面上真的看得见 ────────────────────────
 *
 *  1. createItem 下发 `item.contraband`：
 *     目录标的 → 标记；标签含 'illegal' → 也标记；category === 'illegal' → 也标记。
 *     这跟 npc.js 的 _isContraband 判据**完全一致** ——
 *     两边判得不一样，玩家就会撞上「看不出是违禁品却被拒收」。
 *
 *  2. 界面四处标出来：
 *     · 仓库格子 → 闪烁红边 + ⚡ 角标（⚠ 是仿品，⚡ 是违禁，两回事）
 *     · 商旅货架 → 红色「⚡ 违禁」标签
 *     · 详情面板 → 「⚡ 违禁品」徽标 + 「违禁后果」属性行
 *     · 待领区 → 「⚡ 违禁品」后缀
 *
 *  3. `ITEM_TYPES.contraband.blink` 从死字段变成**判据之一** ——
 *     类型配置说「这一类要闪」，界面就真的闪，不再各写各的。
 *
 *  4. prefers-reduced-motion 真的关掉闪烁。
 *     以前那条规则写的是 .wl-crt-blink —— 这个 class 从来没挂到任何元素上，
 *     「尊重减弱动效」是句空话。
 *
 * 这个套件守十二件事：
 *   一、目录里标了 contraband 的 sku，实例上必须有标记
 *   二、标签含 illegal / category 为 illegal 的货，也必须有标记
 *   三、普通货**不能**被误判成违禁品（别把整个游戏染红）
 *   四、npc 侧与 ui 侧判据一致（两边不能打架）
 *   五、违禁品类型配置上的 blink 标志不再是死字段
 *   六、仓库格子上有违禁警示（class + ⚡ 角标）
 *   七、普通货格子不会被误染
 *   八、商旅货架上有「⚡ 违禁」标签
 *   九、详情面板有违禁徽标和后果说明
 *   十、普通货详情面板不出现「违禁」字样
 *   十一、待领区标出违禁品
 *   十二、CSS 有对应样式 / keyframes 真的被用 / reduced-motion 能关掉
 *
 * 用法：node tests/contraband-visibility-contract.cjs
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
    if (e && e.stack) console.log('    ' + e.stack.split('\n').slice(1, 4).join('\n    '));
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
    setAttribute(key,value){this.attributes[key]=String(value);},
    getAttribute(key){return this.attributes[key]||null;},
    querySelectorAll(){return [];}, remove(){}, focus(){}
  };
  /* textContent 要能**聚合**子节点的文字。
   *
   * 真浏览器里 el('span', {}, '⚡') 的 textContent 就是 '⚡'，
   * 因为 el() 把字符串包成文本节点 appendChild 进去了。
   * 早先这个桩的 textContent 是个死字段，写进去是什么就是什么，
   * 于是断言 badge.textContent === '⚡' 永远失败 ——
   * 界面代码其实是对的，是沙箱骗了人。 */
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
    remove(v){ node.className=String(node.className||'').split(/\s+/).filter(function(c){return c && c!==v;}).join(' '); },
    contains(v){ return String(node.className||'').split(/\s+/).indexOf(v)!==-1; },
    toggle(v,force){ const has=String(node.className||'').split(/\s+/).indexOf(v)!==-1; const en=force==null?!has:!!force; if(en) this.add(v); else this.remove(v); return en; }
  };
  return node;
}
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

/* 注意：**不**把 window.WastelandUI 提前 mock 掉。
 * 这个套件要测的就是真界面画没画出违禁警示 ——
 * 早先那版测试把 window.WastelandUI mock 成空壳，
 * 结果拿到的 renderGrid 是假的，测了个寂寞。
 * 现在直接加载真 UI 模块。 */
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
  /* shop.js 会往 window.WastelandUI 上挂回调，好让它驱动界面。
   * 现在 window.WastelandUI 是**真的** UI 模块。
   *
   * 但这里有个坑：要把真实渲染函数**留一份**，
   * 因为待会儿要直接调它们来测界面画没画出违禁警示。
   * 一旦被桩盖掉，测的就是个空壳。 */
  const realUI = window.WastelandUI;
  window.__RealUI = {
    renderGrid: realUI.renderGrid,
    renderCounter: realUI.renderCounter,
    renderItemDetail: realUI.renderItemDetail,
    renderLootClaim: realUI.renderLootClaim
  };
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  realUI.renderCounter = function (n, d, cb) { callbacks.counter = cb; callbacks.counterData = d; };
  realUI.renderItemDetail = function (n, d) { callbacks.detail = d; };
  realUI.renderLootClaim = function (n, i) { callbacks.loot = i; };
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks, rnd: math.random,
    core(){ return window.WastelandCore; },
    npc(){ return window.WastelandNPC; },
    ui(){ return window.__RealUI; },
    state(){ return window.WastelandShop.getState(); }
  };
}

/* ══════════════════════════════════════════════════════════
 * 一、目录与实例
 * ══════════════════════════════════════════════════════════*/
const coreSrc = fs.readFileSync(path.join(root,'src','wasteland-core.js'),'utf8');
const uiSrc  = fs.readFileSync(path.join(root,'src','wasteland-ui.js'),'utf8');
const npcSrc = fs.readFileSync(path.join(root,'src','wasteland-npc.js'),'utf8');
const cssSrc = fs.readFileSync(path.join(root,'src','wasteland-shop.css'),'utf8');

test('D63 目录里标了 contraband 的 sku 至少 9 条', function () {
  const n = (coreSrc.match(/contraband\s*:\s*true/g) || []).length;
  assert.ok(n >= 9, '目录里标 contraband:true 的只有 ' + n + ' 条');
});

test('D63 createItem 会把 contraband 标记下发给实例', function () {
  const s = createSession();
  const item = s.core().createItem('pistol', {quality: 3});
  assert.equal(item.contraband, true, '手枪实例上应该有 contraband 标记');
});

test('D63 标签含 illegal 的货也算违禁（管制药品 / 开锁工具）', function () {
  const s = createSession();
  ['stimulant','morphine','lockpick_set'].forEach(function (id) {
    const item = s.core().createItem(id, {quality: 3});
    assert.equal(item.contraband, true, id + ' 应该有 contraband 标记');
  });
});

test('D63 普通货不会被误判成违禁品', function () {
  const s = createSession();
  ['water_purifier_tablet','iron_ingot_1kg','radio_station','herb_lingcao','junk_metal'].forEach(function (id) {
    const item = s.core().createItem(id, {quality: 3});
    assert.equal(item.contraband, false, id + ' 不该被标成违禁品');
  });
});

test('D63 npc 侧判据与 ui 侧判据一致', function () {
  /* npc.js 的 _isContraband 与 ui.js 的 isContraband 必须给出同样的答案。
   * 两边判得不一样，玩家就会撞上「看不出是违禁品却被拒收」。 */
  const npcBody = npcSrc.slice(npcSrc.indexOf('function _isContraband'),
    npcSrc.indexOf('function _isContraband') + 700);
  const uiBody = uiSrc.slice(uiSrc.indexOf('function isContraband'),
    uiSrc.indexOf('function isContraband') + 1000);
  ['contraband', 'illegal', 'tags'].forEach(function (k) {
    assert.ok(npcBody.indexOf(k) >= 0, 'npc 侧缺判据 ' + k);
    assert.ok(uiBody.indexOf(k) >= 0, 'ui 侧缺判据 ' + k);
  });
  /* ui 侧还多一条：类型配置的 blink 标志 */
  assert.ok(/conf\s*\.\s*blink/.test(uiBody), 'ui 侧没有读 ITEM_TYPES 的 blink 标志');
});

test('D63 违禁品类型配置上的 blink 标志不再是死字段', function () {
  const uiBody = uiSrc.slice(uiSrc.indexOf('function isContraband'),
    uiSrc.indexOf('function isContraband') + 1000);
  assert.ok(/conf\s*\.\s*blink/.test(uiBody), 'isContraband 没有读 conf.blink');
});

/* ══════════════════════════════════════════════════════════
 * 二、界面：仓库格子
 * ══════════════════════════════════════════════════════════*/
/* renderGrid 的 cells 是**扁平**的 item 描述（x/y/w/h 都在顶层），
 * 不是 {item: {...}} 的嵌套 —— 那是 shop 侧 adaptGrid 的内部结构。 */
function gridCell(item) {
  return {
    id: item.id, name: item.name, type: item.category, icon: item.icon,
    color: '#ff7e8e', w: 1, h: 1, x: 0, y: 0,
    appraised: false, appraisal: null, quality: 3,
    tags: item.tags, contraband: item.contraband
  };
}

test('D63 违禁品格子带警示 class 和 ⚡ 角标', function () {
  const s = createSession();
  const item = s.core().createItem('pistol', {quality: 3});
  const container = makeNode('div');
  s.ui().renderGrid(container, {cols:6, rows:4, cells:[gridCell(item)], selectedId:null}, {});
  const cell = container.children[0];
  assert.ok(cell.className.indexOf('wl-inventory-cell--contraband') >= 0,
    '违禁品格子上没有 wl-inventory-cell--contraband，实际 class=' + cell.className);
  const badge = cell.children.filter(function (c) {
    return c.attributes && c.attributes['aria-label'] === '违禁品';
  })[0];
  assert.ok(badge, '违禁品格子上没有「违禁品」角标');
  assert.equal(badge.textContent, '⚡');
});

test('D63 普通货格子不会被染上违禁 class', function () {
  const s = createSession();
  const item = s.core().createItem('water_purifier_tablet', {quality: 3});
  const container = makeNode('div');
  s.ui().renderGrid(container, {cols:6, rows:4, cells:[gridCell(item)], selectedId:null}, {});
  const cell = container.children[0];
  assert.equal(cell.className.indexOf('wl-inventory-cell--contraband'), -1,
    '普通货格子被误标成违禁品');
});

/* ══════════════════════════════════════════════════════════
 * 三、界面：商旅货架
 * ══════════════════════════════════════════════════════════*/
test('D63 商旅货架上的违禁品有「⚡ 违禁」标签', function () {
  const s = createSession();
  const container = makeNode('div');
  s.ui().renderCounter(container, {
    npcId: 'n1',
    npc: {id:'n1', role:'trader', name:'拾荒者', budget: 5000, wants:[], excludeCategories:[], tags:[]},
    slots: [], demands: [], excludedCount: 0, attitude: 1, wantRatio: 1,
    offers: [{
      id:'o1', name:'手枪', category:'illegal', icon:'🔫', quality:3, qty:1,
      listPrice: 800, unitCost: 700, appraised: false, appraisal: null,
      tags: ['illegal','weapon','firearm'], contraband: true
    }],
    phase:'negotiating', repFactor: 1.0
  }, {});
  const html = JSON.stringify(container.children);
  /* 同理：不能只断「出现『违禁品』」—— 违禁品自带类型标签就叫这仨字。
   * 要断**专门的 class**。 */
  assert.ok(html.indexOf('wl-supply-tag--contraband') >= 0, '货架上没有 wl-supply-tag--contraband');
  assert.ok(html.indexOf('违禁') >= 0, '货架上找不到「违禁」标签');
});

/* ══════════════════════════════════════════════════════════
 * 四、界面：详情面板
 * ══════════════════════════════════════════════════════════*/
test('D63 详情面板有违禁徽标和「违禁后果」说明', function () {
  const s = createSession();
  const container = makeNode('div');
  const item = s.core().createItem('explosive', {quality: 3});
  s.ui().renderItemDetail(container, {
    id: item.id, skuId: 'explosive', name: '炸药块', category: 'illegal',
    icon: '💣', quality: 3, tags: item.tags, contraband: true,
    appraised: false, appraisal: null
  }, [], null, 600, null, null, null, {});
  const html = JSON.stringify(container.children);
  /* 注意：不能只断言「出现『违禁品』三个字」——
   * category 为 illegal 时，类型标签本身就是「违禁品」，
   * 那一栏无论徽标在不在都会出现这三个字，断言等于没断。
   * 必须断**专属的 class 和专属的那一行属性**。 */
  assert.ok(html.indexOf('wl-detail-contraband-tag') >= 0,
    '详情面板没有挂「⚡ 违禁品」徽标（wl-detail-contraband-tag）');
  assert.ok(html.indexOf('违禁后果') >= 0, '详情面板没有「违禁后果」属性行');
  assert.ok(html.indexOf('执法人员') >= 0, '详情面板没说明违禁品会被执法人员拒收');
});

test('D63 普通货的详情面板不出现「违禁」字样', function () {
  const s = createSession();
  const container = makeNode('div');
  const item = s.core().createItem('water_purifier_tablet', {quality: 3});
  s.ui().renderItemDetail(container, {
    id: item.id, skuId: 'water_purifier_tablet', name: '净水片x20', category: 'medicine',
    icon: '💧', quality: 3, tags: item.tags, contraband: false,
    appraised: false, appraisal: null
  }, [], null, 30, null, null, null, {});
  const html = JSON.stringify(container.children);
  assert.equal(html.indexOf('违禁'), -1, '普通货详情面板出现了「违禁」');
});

/* ══════════════════════════════════════════════════════════
 * 五、界面：待领区
 * ══════════════════════════════════════════════════════════*/
test('D63 待领区标出违禁品', function () {
  const s = createSession();
  const container = makeNode('div');
  const item = s.core().createItem('stun_grenade', {quality: 3});
  s.ui().renderLootClaim(container, [{
    id: item.id, skuId: 'stun_grenade', name: '闪光弹', category: 'illegal',
    type: 'illegal', icon: '💥', quality: 3, qty: 1, tags: item.tags,
    contraband: true, origin: 'salvage'
  }], {});
  const html = JSON.stringify(container.children);
  /* 断「⚡」而不是断「违禁品」三个字 ——
   * category 为 illegal 时类型标签就叫「违禁品」，那三个字本来就有。 */
  assert.ok(html.indexOf('⚡') >= 0, '待领区没有标出违禁品（缺 ⚡ 标记）');
});

test('D63 UI 侧认 createItem 下发的 contraband 字段（哪怕品类看不出来）', function () {
  /* 这条守的是「标记字段真的被读了」。
   *
   * 目录里那 9 条 contraband:true 的货，category 和 tags 同时也是 illegal ——
   * 于是哪怕界面**完全不读** item.contraband，
   * 光靠 category/tags 也照样判得出来，测试完全看不出差别。
   *
   * 所以这里用一件「只有标记、没有 illegal 品类也没有 illegal 标签」的货：
   *   → 界面必须靠 item.contraband 认出它是违禁品。
   * 少了这一条读，判据就只剩两条，等于把 createItem 的修复架空了。 */
  const s = createSession();
  const container = makeNode('div');
  s.ui().renderGrid(container, {
    cols: 6, rows: 4, selectedId: null,
    cells: [{
      id: 'syn_1', name: '来路不明的箱子', type: 'misc', icon: '📦',
      color: '#7a8fa8', w: 1, h: 1, x: 0, y: 0,
      appraised: false, appraisal: null, quality: 3,
      tags: [], contraband: true
    }]
  }, {});
  const cell = container.children[0];
  assert.ok(cell.className.indexOf('wl-inventory-cell--contraband') >= 0,
    '只带 contraband 标记的货没有被界面认出来（cell class=' + cell.className + '）');
});

test('D63 NPC 侧对旧存档（没有 contraband 字段）也认 illegal 标签', function () {
  /* 旧存档里的物品实例没有 contraband 字段（那是 D63 才加的）。
   * 于是 npc 侧不能只认那个字段 —— 还得认标签。
   *
   * 少了标签那条，界面会闪红光说「这是违禁品」，
   * 执法人员却照收不误 —— 三边判据打架。 */
  const s = createSession();
  const price = s.npc().negotiatePrice(
    {tags:['执法人员'], budget: 100000, attitude: 1.0, premium: 1.0},
    {id: 'old_1', name: '旧存档里的管制兴奋剂', category: 'medicine',
     tags: ['medicine', 'controlled', 'illegal'], quality: 3},
    800);
  assert.equal(price, 0,
    'npc 侧对没有 contraband 字段的旧存档货不认 illegal 标签 —— 执法人员照收不误');
});

/* ══════════════════════════════════════════════════════════
 * 六、CSS
 * ══════════════════════════════════════════════════════════*/
test('D63 CSS 有违禁品格子样式与 keyframes', function () {
  assert.ok(cssSrc.indexOf('.wl-inventory-cell--contraband') >= 0, 'CSS 缺 .wl-inventory-cell--contraband');
  assert.ok(cssSrc.indexOf('@keyframes wlContrabandBlink') >= 0, 'CSS 缺 @keyframes wlContrabandBlink');
  assert.ok(cssSrc.indexOf('.wl-supply-tag--contraband') >= 0, 'CSS 缺 .wl-supply-tag--contraband');
  assert.ok(cssSrc.indexOf('.wl-detail-contraband-tag') >= 0, 'CSS 缺 .wl-detail-contraband-tag');
});

test('D63 CSS 的违禁品样式真的用了 animation', function () {
  /* 以前 @keyframes 定义了但从没被引用 —— 定义了不生效等于没有。 */
  const rules = cssSrc.match(/\.wl-(?:inventory-cell--contraband|supply-tag--contraband|inventory-warning--contraband)[^{]*\{[^}]*\}/g) || [];
  assert.ok(rules.length >= 3, '违禁品相关规则只有 ' + rules.length + ' 条');
  const withAnim = rules.filter(function (r) { return r.indexOf('animation') >= 0; });
  assert.ok(withAnim.length >= 2, '只有 ' + withAnim.length + ' 条违禁品规则带 animation');
  assert.ok(withAnim.some(function (r) { return r.indexOf('wlContrabandBlink') >= 0; }),
    '违禁品的 animation 没有指向 wlContrabandBlink');
});

test('D63 prefers-reduced-motion 真的能关掉违禁品闪烁', function () {
  /* 以前写的是 .wl-crt-blink —— 那个 class 从来没挂到任何元素上。 */
  const m = uiSrc.match(/'@media\(prefers-reduced-motion:reduce\)\{[^']*\}'/);
  assert.ok(m, 'ui.js 里没有 prefers-reduced-motion 规则');
  assert.ok(m[0].indexOf('wl-inventory-cell--contraband') >= 0,
    'reduced-motion 规则里没有 .wl-inventory-cell--contraband');
  assert.ok(m[0].indexOf('wl-supply-tag--contraband') >= 0,
    'reduced-motion 规则里没有 .wl-supply-tag--contraband');
  assert.equal(m[0].indexOf('wl-crt-blink'), -1,
    'reduced-motion 规则里还留着没人用的 .wl-crt-blink');
});

test('D63 ui.js 里不再有孤儿 keyframes 定义', function () {
  /* wlContrabandBlink 搬去 CSS 了，ui.js 里不该再定义一份。
   * 注意：注释里提到这个名字不算 —— 只看真正的 @keyframes 声明行。 */
  const decls = uiSrc.match(/^\s*'@keyframes\s+\w+/gm) || [];
  const names = decls.map(function (d) {
    return d.replace(/^\s*'@keyframes\s+/, '');
  });
  assert.equal(names.indexOf('wlContrabandBlink'), -1,
    'ui.js 里还定义着 wlContrabandBlink（应该在 CSS 里，且只有一处）');
  const cssCount = (cssSrc.match(/^\s*@keyframes wlContrabandBlink/gm) || []).length;
  assert.equal(cssCount, 1, 'CSS 里 wlContrabandBlink 定义了 ' + cssCount + ' 次');
});

test('D63 没有把「仿品」和「违禁品」混成一个标记', function () {
  /* ⚠ = 仿品（玩家查出来的）；⚡ = 违禁品（货本身就这样）。 */
  assert.ok(uiSrc.indexOf('仿品') >= 0, '仿品标记没了');
  assert.ok(uiSrc.indexOf('⚡') >= 0, '违禁标记没了');
  const fakeTag = uiSrc.slice(uiSrc.indexOf('wl-supply-tag--fake'), uiSrc.indexOf('wl-supply-tag--fake') + 80);
  assert.equal(fakeTag.indexOf('⚡'), -1, '仿品标签里混进了 ⚡');
});

/* ══════════════════════════════════════════════════════════
 * 七、三边一致性（走真实函数，不看源码文本）
 * ══════════════════════════════════════════════════════════
 * 上面那些断言有一半是在读源码文本 —— 那种断言容易被「注释还在、
 * 代码没了」骗过去。真正的守门断言必须**跑函数**：
 * 同一件货，交给 npc 侧和 ui 侧的判据，答案必须一样。
 *
 * 判据是「同一个东西两边都判违禁」：
 *   · createItem 造出来的实例带 contraband:true
 *   · npc 侧的 negotiatePrice 对执法人员给 0
 *   · 界面上画出 ⚡ 角标
 * 三条必须同时成立。
 */
test('D63 三边一致：同一件货，npc 侧和 ui 侧都判违禁', function () {
  const s = createSession();
  const item = s.core().createItem('pistol', {quality: 3});
  /* ui 侧：真的画出 ⚡ 角标 */
  const container = makeNode('div');
  s.ui().renderGrid(container, {cols:6, rows:4, cells:[gridCell(item)], selectedId:null}, {});
  const cell = container.children[0];
  const badge = cell.children.filter(function (c) {
    return c.attributes && c.attributes['aria-label'] === '违禁品';
  })[0];
  assert.ok(badge, 'ui 侧没把同一件货判成违禁品');

  /* npc 侧：执法人员对同一件货必须拒收（出价 0） */
  const price = s.npc().negotiatePrice(
    {tags:['执法人员'], budget: 100000, attitude: 1.0, premium: 1.0},
    {id: item.id, name: item.name, category: item.category, tags: item.tags,
     quality: item.quality, contraband: item.contraband},
    800);
  assert.equal(price, 0, 'npc 侧对执法人员没有拒收这件违禁品（ui 判违禁、npc 不判 → 两边打架）');
});

test('D63 三边一致：NPC 侧不认 illegal 标签就会跟 ui 侧打架', function () {
  /* 这条针对的是「管制兴奋剂」这种货：
   *   目录没标 contraband，但标签里有 'illegal'。
   * ui 侧判它违禁（会画 ⚡），npc 侧也必须判它违禁（执法人员拒收）。
   * 如果 npc 侧只认目录标，这件货界面上闪着红光、执法人员却照收不误。 */
  const s = createSession();
  const item = s.core().createItem('stimulant', {quality: 3});
  assert.equal(item.contraband, true, '管制兴奋剂应当被 createItem 标成违禁品');
  const price = s.npc().negotiatePrice(
    {tags:['执法人员'], budget: 100000, attitude: 1.0, premium: 1.0},
    {id: item.id, name: item.name, category: item.category, tags: item.tags,
     quality: item.quality, contraband: item.contraband},
    800);
  assert.equal(price, 0, 'npc 侧不认 illegal 标签 —— 执法人员收了 ui 侧标成违禁品的货');
});

test('D63 三边一致：黑市商人对违禁品抬价，对普通货不抬价', function () {
  /* 黑市商人这一条是「违禁品真的有好处」的另一半。
   * 少了它，违禁品就只剩风险没有收益 —— 玩家永远不该碰。 */
  const s = createSession();
  const npc = {tags:['黑市商人'], budget: 100000, attitude: 1.0, premium: 1.0};
  const illegal = s.core().createItem('pistol', {quality: 3});
  const normal  = s.core().createItem('iron_ingot_1kg', {quality: 3});
  const desc = function (it) {
    return {id: it.id, name: it.name, category: it.category, tags: it.tags,
            quality: it.quality, contraband: it.contraband};
  };
  const pIllegal = s.npc().negotiatePrice(npc, desc(illegal), 800);
  const pNormal  = s.npc().negotiatePrice(npc, desc(normal), 800);
  assert.ok(pIllegal > 800, '黑市商人对违禁品没有抬价（' + pIllegal + '）');
  assert.ok(pNormal <= 800, '黑市商人对普通货也抬价了（' + pNormal + '）');
});

test('D63 商店侧 adaptGrid 把违禁标记送到界面上', function () {
  /* 界面画不画得出警示，取决于 shop 侧有没有把 contraband 送过去。
   * 这一条必须走真实的 adaptGrid —— 也就是把货真放进仓库、
   * 让 shop 渲染一次，再看界面拿到的格子数据。 */
  const s = createSession();
  const st = s.state();
  const core = s.core();
  /* 清空仓库，塞一件违禁品进去 */
  Object.keys(st.grid.items || {}).forEach(function (id) { core.remove(st.grid, id); });
  const item = core.createItem('explosive', {quality: 3});
  let placed = false;
  for (let row = 0; row < st.grid.rows && !placed; row++) {
    for (let col = 0; col < st.grid.cols && !placed; col++) {
      if (core.canPlace(st.grid, item, col, row)) {
        core.place(st.grid, item, col, row);
        placed = true;
      }
    }
  }
  assert.ok(placed, '违禁品放不进仓库，后面的断言没法做');
  /* 重写存档 → 重载 → 渲染，界面拿到的就是 adaptGrid 的产物 */
  s.values.set(SAVE_KEY, JSON.stringify(st));
  const s2 = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
  const gridData = s2.callbacks.gridData;
  assert.ok(gridData, '界面没拿到网格数据');
  const cell = gridData.cells.filter(function (c) { return c.id === item.id; })[0];
  assert.ok(cell, '界面的网格里找不到这件货');
  assert.equal(cell.contraband, true,
    'adaptGrid 没把违禁标记送到界面上 —— 界面无从画警示');
});

test('D63 商店侧访客报价单带违禁标记', function () {
  /* 商旅上门带的货也要标违禁 —— 玩家按下「收下」之前就该知道。
   *
   * 「今天有没有违禁品」取决于随机种子，所以这里**扫一批种子**，
   * 一直找到报价单里出现违禁品为止。
   * 找到之后，每一件都必须带 contraband:true。
   *
   * 不能只用一个种子：那样今天刚好没违禁品，断言就空转了 ——
   * 变异测试会报 MISSED（测试抓不住），不是假绿。 */
  const found = [];
  for (let seed = 1; seed <= 40 && found.length === 0; seed++) {
    const s = createSession(null, makeRnd(seed * 7919));
    s.nodes.get('wl-switch-shop').onclick();
    const st = s.state();
    (st.todayNPCs || []).forEach(function (npc) {
      (npc.offers || []).forEach(function (o) {
        const illegal = o.category === 'illegal' ||
          (Array.isArray(o.tags) && o.tags.indexOf('illegal') !== -1);
        if (illegal) found.push(o);
      });
    });
  }
  assert.ok(found.length > 0,
    '扫了 40 个种子，报价单里一件违禁品都没有 —— 这条断言没法证明什么');
  found.forEach(function (o) {
    assert.equal(o.contraband, true,
      '报价单里的违禁品「' + (o.name || o.skuId) + '」没带 contraband 标记');
  });
});

test('D64 目录里不许有重复键（重复键会静默覆盖前面的条目）', function () {
  /* JS 对象字面量里同名 key **后者覆盖前者**，而且**不报错**。
   * 于是扩展包那条把本体那条的 'illegal' 标签整个吃掉了，
   * 管制兴奋剂就变成了合法药品 —— 执法人员照收不误。
   *
   * 这一条读源码：只认目录那一段的顶层 key。 */
  const src = fs.readFileSync(path.join(root, 'src', 'wasteland-core.js'), 'utf8');
  const start = src.indexOf('var ITEM_CATALOG');
  assert.ok(start > 0, '找不到 ITEM_CATALOG');
  /* 目录从 start 到「var ITEM_CATALOG=」之后的第一个闭合大括号 */
  const body = src.slice(start, src.indexOf('/* ─── 物品模型', start));
  const re = /^\s{4}([a-z0-9_]+)\s*:\s*\{/gm;
  const seen = Object.create(null);
  const dups = [];
  let m;
  while ((m = re.exec(body))) {
    if (seen[m[1]]) dups.push(m[1]);
    seen[m[1]] = true;
  }
  assert.equal(dups.length, 0,
    '目录里有重复键：' + dups.join(', ') + '（后者会静默覆盖前者）');
});

test('D64 SKU 总数没变（合并重复键不能靠改名绕过）', function () {
  /* 改名绕过的后果：SKU 变 229/230 →
   * 美术资源缺失 + README 数字自检两条 ERROR。
   * 合并的代价必须为零。 */
  const ids = Object.keys(createSession().core().ITEM_CATALOG);
  assert.equal(ids.length, 228, '目录里现在有 ' + ids.length + ' 个 id（应为 228）');
  assert.equal(ids.indexOf('strong_painkiller'), -1, '扩展包又冒出一个新 id');
  assert.equal(ids.indexOf('xianxia_stimulant'), -1, '扩展包又冒出一个新 id');
});

test('D64 合并后的定义必须留在本体段（键顺序也是契约）', function () {
  /* 目录的键顺序会决定物品在列表里的次序，
   * 而「指定规格」的按件计价要按目录次序遍历同品类货。
   *
   * 实测：把 painkiller / stimulant 挪到药品段末尾，
   * 「加一件低品质货不许拉低高品质货的价值」这条契约就破了
   * （304 → 296）。所以合并必须**留在原位**。 */
  const ids = Object.keys(createSession().core().ITEM_CATALOG);
  const iPain = ids.indexOf('painkiller');
  const iStim = ids.indexOf('stimulant');
  const iAntibiotic = ids.indexOf('antibiotic');
  const iMorphine = ids.indexOf('morphine');
  assert.ok(iPain >= 0 && iStim >= 0, '目录里找不到 painkiller / stimulant');
  assert.ok(iAntibiotic >= 0 && iMorphine >= 0, '目录里找不到相邻的对照项');
  assert.ok(iPain < iAntibiotic,
    'painkiller 被挪到 antibiotic 之后了 —— 键顺序变了（实测会弄坏 D58 的按件计价契约）');
  assert.ok(iStim < iMorphine,
    'stimulant 被挪到 morphine 之后了 —— 键顺序变了（实测会弄坏 D58 的按件计价契约）');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
