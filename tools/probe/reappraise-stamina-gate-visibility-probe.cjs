/* 探针 D89：体力是有限经营资源，但玩家在鉴定/复核这一路上，
 * 看不到「自己还剩多少体力」「差多少」「几天能回」。
 *
 * D75 已经在**派遣**面板上修过一次同样的洞：
 *   · 面板写「当前体力 X / 100 点」
 *   · 体力不够时按钮**直接禁掉**
 *   · 档次那一排写「体力 N 点（基准 M，省 K）」
 *
 * 但**鉴定 / 复核**这一路完全没跟上：
 *   · 详情面板的「🔁 再看一眼（14 体力）」按钮**不因体力不足而禁用**
 *     —— 玩家体力只有 10 点，按钮照样亮着、照样能点，
 *     点下去才被弹回一句「再看一眼要 14 点体力，当前只剩 10 点」；
 *   · 台面上那一行的复核按钮同样不禁用；
 *   · 界面上**从来没有**「每天恢复 N 点」这个数 ——
 *     派遣面板只写「每天恢复」，不写恢复多少；
 *     玩家差 4 点体力，不知道要等几天。
 *
 * 跑法：node tools/probe/reappraise-stamina-gate-visibility-probe.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..', '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

function makeNode(tag) {
  const listeners = {}, classes = new Set();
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
      (listeners[type] || (listeners[type] = [])).forEach(cb => cb(Object.assign(
        {preventDefault() {}, stopPropagation() {}, key: '', dataTransfer: {setData() {}, getData() { return ''; }}},
        ev || {})));
    }
  };
  node.classList = {
    add(v) { classes.add(v); node.className = [...classes].join(' '); },
    remove(v) { classes.delete(v); node.className = [...classes].join(' '); },
    contains(v) { return classes.has(v); },
    toggle(v, force) {
      const en = force == null ? !classes.has(v) : !!force;
      if (en) classes.add(v); else classes.delete(v);
      node.className = [...classes].join(' ');
      return en;
    }
  };
  Object.defineProperty(node, 'textContent', {
    get() { return node.children.map(c => (c && c.textContent != null ? c.textContent : '')).join(''); },
    set(v) { this.children = (v === '' ? [] : [{textContent: String(v), tag: '#text'}]); }
  });
  return node;
}
function deepText(node) {
  let t = node.textContent || '';
  (node.children || []).forEach(function (c) { t += deepText(c); });
  return t;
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
const SEED = 0xD89;

function loadShop(seed, rnd) {
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), body: makeNode('body'),
    createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage: {
    getItem: k => values.get(k) || null,
    setItem: (k, v) => values.set(k, String(v)),
    removeItem: k => values.delete(k)
  }};
  const math = Object.create(Math);
  math.random = rnd || makeRnd(SEED);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  const realRenderItemDetail = realUI.renderItemDetail;
  realUI.renderItemDetail = function (n, d, tools, sk, mkt, oR, oA, oRe, oOpts) {
    callbacks.detail = d;
    /* 缺陷 D89：把 shop **真的**传给详情面板的那一摞参数记下来 ——
     * 契约要验「shop 下发了体力姿态」，就不能自己在测试里编一个传进去。 */
    callbacks.detailArgs = {tools: tools, skill: sk, market: mkt, opts: oOpts};
  };
  realUI.renderMarketBoard = function (n, d, cb) { callbacks.market = cb; };
  realUI.renderMarketTicker = function () {};
  realUI.renderBaseView = function (n, d) { callbacks.base = d; };
  realUI.renderEventLog = function (n, d) { callbacks.events = d; };
  realUI.renderContacts = function (n, d, o, cb) { callbacks.contacts = {data: d, offers: o, cb: cb}; };
  realUI.renderNpcQueue = function (n, d, cb) { callbacks.queue = {data: d, cb: cb}; };
  realUI.renderMachineZone = function (n, d, cb) { callbacks.machines = {data: d, cb: cb}; };
  realUI.renderWorldPicker = function (n, d, cb) { callbacks.worlds = {data: d, cb: cb}; };
  realUI.renderLootClaim = function (n, i, cb) { callbacks.loot = {items: i, cb: cb}; };
  const realRenderCounter = realUI.renderCounter;
  realUI.renderCounter = function (n, d, cb) {
    callbacks.counter = cb;
    callbacks.counterData = d;
    realRenderCounter(n, d, cb);
  };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    core: () => window.WastelandCore,
    state: () => window.WastelandShop.getState(),
    realRenderItemDetail: realRenderItemDetail};
}

/* 一局：体力不足（不够起步价）、一件货、眼力拉满。
 *
 * withCounter=true  → 商旅上台、货摆上柜台（走台面那一路）
 * withCounter=false → 只有仓库（走详情面板那一路：
 *                     没上台时点格子就是出详情面板）
 *
 * 货在**两种情况**下都只有一件：详情面板那一路要求货还在仓库，
 * 台面那一路要求货已经上台 —— 所以分两局跑。 */
function scenario(stamina, withCounter) {
  const s = loadShop(undefined, makeRnd(SEED));
  const values = s.values;
  const live = s.state();
  const core = s.core();
  Object.keys(live.grid.items).forEach(function (id) { core.remove(live.grid, id); });
  const item = core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'});
  let placed = false;
  for (let row = 0; row < live.grid.rows && !placed; row++) {
    for (let col = 0; col < live.grid.cols && !placed; col++) {
      if (core.canPlace(live.grid, item, col, col)) { core.place(live.grid, item, col, col); placed = true; }
    }
  }
  assert.ok(placed, '货必须放得进仓库');
  live.playerSkill = live.playerSkill || {};
  live.playerSkill.identify = live.playerSkill.identify || {};
  ['material','misc','water','food','medicine','tech','equipment','tobacco','alcohol','chemical','illegal']
    .forEach(function (c) { live.playerSkill.identify[c] = 100; });
  live.playerSkill.health = stamina;
  live.todayNPCs = [{
    id: 'npc_x', name: '测试商旅', label: '测试商旅', role: 'trader',
    budget: 1000000, premium: 1.0, attitude: 1.0,
    wants: [{category: 'material', qty: 8}], excludeCategories: [],
    offers: [], activated: false, dispatched: false, tags: [], faction: '中立'
  }];
  live.gold = 1000000;
  values.set(SAVE_KEY, JSON.stringify(live));
  const s2 = loadShop({[SAVE_KEY]: values.get(SAVE_KEY)}, makeRnd(SEED));
  const id = Object.values(s2.state().grid.items)[0].item.id;
  if (withCounter) {
    s2.callbacks.queue.cb.onActivate('npc_x');
    s2.callbacks.grid.onSelect(id);
  } else {
    /* 详情面板那一路：点仓库里的格子 → 出详情。 */
    s2.callbacks.grid.onSelect(id);
  }
  return {s: s2, id: id};
}

function findButton(node, labelPart) {
  const out = [];
  (function walk(n) {
    if (!n) return;
    if (n.tag === 'button') {
      const t = deepText(n);
      if (t.indexOf(labelPart) >= 0) out.push({node: n, text: t});
    }
    (n.children || []).forEach(walk);
  })(node);
  return out;
}

console.log('=== D89 探针：复核的体力门槛与恢复量可见性 ===\n');

/* ── 一、详情面板的复核按钮 ─────────────────────────────── */
console.log('[一] 详情面板的「再看一眼」按钮（体力 10，起步价 8 —— 够付）');
{
  const r = scenario(10, false);
  const Shop = r.s.window.WastelandShop;
  Shop.appraiseItem(r.id);
  const el2 = makeNode('div');
  /* 用 shop **真的**传下来的那摞参数渲染 —— 不许自己编。 */
  const dargs = r.s.callbacks.detailArgs;
  r.s.realRenderItemDetail(el2, r.s.callbacks.detail, dargs.tools, dargs.skill, dargs.market, null,
    function (x) { return Shop.appraiseItem(x); },
    function (x) { return Shop.reappraiseItem(x); },
    dargs.opts);
  const txt = deepText(el2);
  const btns = findButton(el2, '再看一眼');
  console.log('  复核按钮数：', btns.length);
  if (btns.length) {
    console.log('  按钮 disabled =', btns[0].node.disabled);
    if (btns[0].node.disabled) {
      console.log('  ✗ 缺陷：体力 10 ≥ 起步价 8，按钮却被禁用了');
    } else {
      console.log('  （体力够，不禁用是对的）');
    }
  }
  console.log('  界面上写体力余额了吗？', /当前体力\s*\d/.test(txt) ? '写了' : '没写');
  console.log('  界面上写每天恢复多少了吗？', /恢复[^。]{0,8}\d+\s*点/.test(txt) ? '写了' : '没写');
}

/* ── 二、体力真的不够时 ─────────────────────────────────── */
console.log('\n[二] 详情面板：体力真的不够时（体力 3 < 起步价 8）');
{
  const r = scenario(3, false);
  const Shop = r.s.window.WastelandShop;
  Shop.appraiseItem(r.id);
  const el2 = makeNode('div');
  const dargs = r.s.callbacks.detailArgs;
  r.s.realRenderItemDetail(el2, r.s.callbacks.detail, dargs.tools, dargs.skill, dargs.market, null,
    function (x) { return Shop.appraiseItem(x); },
    function (x) { return Shop.reappraiseItem(x); },
    dargs.opts);
  const txt = deepText(el2);
  const btns = findButton(el2, '再看一眼');
  console.log('  体力 3，复核按钮数：', btns.length);
  if (btns.length) {
    console.log('  按钮 disabled =', btns[0].node.disabled);
    if (!btns[0].node.disabled) {
      console.log('  ✗ 缺陷：体力 3 点，点「再看一眼（8 体力）」照样能点');
      const before = r.s.state().playerSkill.health;
      Shop.reappraiseItem(r.id);
      const after = r.s.state().playerSkill.health;
      console.log('    点下去体力：' + before + ' → ' + after + '（没扣钱也没改结论）');
      console.log('    玩家白点一次，只得到一句弹回提示');
    }
  }
  console.log('  界面上写「还差几点体力」了吗？', /还差\s*\d+\s*点体力/.test(txt) ? '写了' : '没写');
  console.log('  界面上写「睡几天能回来」了吗？', /睡\s*\d+\s*天/.test(txt) ? '写了' : '没写');
}

/* ── 三、台面上的复核按钮 ───────────────────────────────── */
console.log('\n[三] 台面上的复核按钮（体力 3）');
{
  const r = scenario(3, true);
  const Shop = r.s.window.WastelandShop;
  Shop.appraiseItem(r.id);
  const el2 = makeNode('div');
  r.s.window.WastelandUI.renderCounter(el2, r.s.callbacks.counterData, {
    onReappraiseItem: function (x) { return Shop.reappraiseItem(x); }
  });
  const btns = findButton(el2, '再看一眼');
  console.log('  台面复核按钮数：', btns.length);
  if (btns.length) {
    console.log('  按钮 disabled =', btns[0].node.disabled);
    if (!btns[0].node.disabled) {
      console.log('  ✗ 缺陷：台面按钮也不因体力不足而禁用');
    }
  }
  const txt = deepText(el2);
  console.log('  台面上写「还差几点体力」了吗？', /还差\s*\d+\s*点体力/.test(txt) ? '写了' : '没写');
}

/* ── 四、「每天恢复多少」这条数在哪儿 ──────────────────── */
console.log('\n[四]「每天恢复多少」这条数');
{
  const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
  const m = shopSrc.match(/var\s+STAMINA_RECOVER\s*=\s*(\d+)/);
  console.log('  shop 的 STAMINA_RECOVER =', m ? m[1] : '??');
  console.log('  ui 读到这个常量名了吗？', /STAMINA_RECOVER/.test(uiSrc) ? '读了（不该）' : '没读（对的）');
  console.log('  ui 里有把恢复量写死成 30 的地方吗？',
    /恢复[^。'"'\n]{0,8}\b30\b\s*点/.test(uiSrc) ? '有（不该）' : '没有（对的）');
  console.log('  ui 里有「恢复 N 点」这种带数的说法吗？',
    /恢复[^。'"'\n]{0,8}\d+\s*点/.test(uiSrc) ? '有' : '没有');
  console.log('  shop 下发了 staminaRecover 吗？', /staminaRecover/.test(shopSrc) ? '下了' : '没下');
}

console.log('\n=== 收口 ===');
console.log('当前: 复核/鉴定的体力门槛与恢复量在界面上看不见');
console.log('结果: 按钮不禁用、余额不显示、每天恢复多少从来没写出来');
console.log('下一步: 口径单一来源地把这三件事摆到界面上');
