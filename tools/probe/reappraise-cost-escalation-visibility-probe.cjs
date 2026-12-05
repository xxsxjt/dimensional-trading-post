'use strict';
/* 探针 D88：「再看一眼」的体力代价会一次比一次贵，但界面上**永远写 8**。
 *
 * 机制（D48 立的）：
 *
 *   var APPRAISE_RETRY_COST = 8;   // 起步代价
 *   var APPRAISE_RETRY_STEP = 6;   // 每多看一眼再涨这么多
 *   var APPRAISE_MAX_ATTEMPTS = 4; // 最多看几眼
 *
 *   function _appraisalRetryCost(item) {
 *     var attempts = (item && item.appraisalAttempts) || 0;
 *     return APPRAISE_RETRY_COST + APPRAISE_RETRY_STEP * Math.max(0, attempts - 1);
 *   }
 *
 * 于是真实的代价是：第 1 次复核 8 / 第 2 次 14 / 第 3 次 20。
 *
 * 而界面上写的永远是 `APPRAISE_RETRY_COST`（8）：
 *   shop 把 `{retryCost: APPRAISE_RETRY_COST, ...}` 传给 renderItemDetail，
 *   renderItemDetail 直接写 '🔁 再看一眼（' + retryCost + ' 体力）'。
 *
 * 于是玩家看着「8 体力」点下去，真扣的是 14 —— **界面在骗人**，
 * 而且骗的是「一次比一次贵」这条**他自己看不见的涨价**：
 * 他甚至不知道第二次要花 14 体力，因为界面上从 8 之后永远是 8。
 *
 * 这个缺陷的形状跟 D87 同源：**结算用的数与界面写的数不是同一个数**。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..', '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

function makeNode(tag) {
  const L = {}, C = new Set();
  const n = {
    tag, className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '', textContent: '',
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { const k = this.children.indexOf(c); if (k >= 0) this.children.splice(k, 1); return c; },
    addEventListener(t, c) { (L[t] || (L[t] = [])).push(c); },
    setAttribute(k, v) { n.attributes[k] = String(v); },
    getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {},
    fire(t, e) { (L[t] || (L[t] = [])).forEach(c => c(Object.assign({preventDefault(){},stopPropagation(){},key:''}, e||{}))); }
  };
  n.classList = {add(v){C.add(v);n.className=[...C].join(' ');},remove(v){C.delete(v);n.className=[...C].join(' ');},contains(v){return C.has(v);},toggle(v,f){const en=f==null?!C.has(v):!!f;if(en)C.add(v);else C.delete(v);n.className=[...C].join(' ');return en;}};
  Object.defineProperty(n, 'textContent', {
    get() { return n.children.map(c => (c && c.textContent != null ? c.textContent : '')).join(''); },
    set(v) { this.children = (v === '' ? [] : [{textContent: String(v), tag: '#text'}]); }
  });
  return n;
}
function deepText(node) {
  let t = node.textContent || '';
  (node.children || []).forEach(c => { t += deepText(c); });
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
function loadShop(seed) {
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), body: makeNode('body'),
    createElement: makeNode, createTextNode: t => ({textContent: t, tag: '#text'}),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage: {
    getItem: k => values.get(k) || null,
    setItem: (k, v) => values.set(k, String(v)),
    removeItem: k => values.delete(k)
  }};
  const math = Object.create(Math);
  math.random = makeRnd(0xD88);
  const ctx = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), ctx, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = () => {}; realUI.renderItemDetail = () => {};
  realUI.renderMarketBoard = () => {}; realUI.renderMarketTicker = () => {};
  realUI.renderBaseView = () => {}; realUI.renderEventLog = () => {};
  realUI.renderContacts = () => {}; realUI.renderNpcQueue = () => {}; realUI.renderMachineZone = () => {};
  realUI.renderWorldPicker = () => {}; realUI.renderLootClaim = () => {};
  realUI.renderCounter = () => {};
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks, state: () => window.WastelandShop.getState()};
}

/* ── 造一局：一件货、眼力拉满、体力满 ───────────────────────── */
const s = loadShop();
const live = s.state();
const core = s.window.WastelandCore;
Object.keys(live.grid.items).forEach(id => core.remove(live.grid, id));
const item = core.createItem('iron_ingot_1kg', {quality: 3, genuine: true, origin: 'trade'});
core.place(live.grid, item, 0, 0);
if (!live.playerSkill) live.playerSkill = {identify: {}};
['material','misc','water','food','medicine','tech','equipment','tobacco','alcohol','chemical','illegal']
  .forEach(c => { live.playerSkill.identify[c] = 100; });
live.playerSkill.health = 100;
s.values.set(SAVE_KEY, JSON.stringify(live));

const s2 = loadShop({[SAVE_KEY]: s.values.get(SAVE_KEY)});
const Shop = s2.window.WastelandShop;
const realUI = s2.window.WastelandUI;
const id = Object.values(s2.state().grid.items)[0].item.id;

console.log('=== 真实代价 vs 界面写的代价 ===');
Shop.appraiseItem(id);
for (let k = 1; k <= 5; k++) {
  const before = s2.state().playerSkill.health;
  const r = Shop.reappraiseItem(id);
  const after = s2.state().playerSkill.health;
  const spent = before - after;
  const cur = s2.state().grid.items[id].item;
  /* 界面上写的是什么？ —— shop 下发的就是 APPRAISE_RETRY_COST */
  const el2 = makeNode('div');
  realUI.renderItemDetail(el2, cur, [], 100, 20, null,
    function (x) { return Shop.appraiseItem(x); },
    function (x) { return Shop.reappraiseItem(x); },
    {retryCost: 8, bindingSkill: 1});
  const txt = deepText(el2);
  const m = txt.match(/再看一眼（(\d+) 体力）/);
  const shown = m ? m[1] : '(没显示)'; if (k===1) console.log('  [调试] 详情面板文字：' + JSON.stringify(txt.slice(0,600)));
  console.log('第 ' + k + ' 次复核（已看 ' + (cur.appraisalAttempts || 0) + ' 眼）：' +
              '真扣体力 = ' + spent + ' ／ 界面上写的 = ' + shown +
              (m && Number(shown) !== spent ? '   ← 界面在骗人！' : ''));
}
console.log('');
console.log('=== 结算口径 ===');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const i = shopSrc.indexOf('function _appraisalRetryCost');
console.log(shopSrc.slice(i, i + 200));
