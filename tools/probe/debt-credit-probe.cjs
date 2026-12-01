/* 探针 D74-A：欠债与信用 —— 承诺的话兑现了吗？
 *
 * 这一轮查**分期应收账 / 欠条 / 违约**这条线。
 * 理由：这条线上「说」和「做」最容易走散 ——
 *   · 界面写「违约扣声望」，扣的到底是哪个阵营？扣多少？
 *   · 欠条写着「到期日」，到期的判定用的是哪个时钟？
 *   · 风险等级标着「高」，真的会更严吗？
 *
 * 用法：node tools/probe/debt-credit-probe.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');

const SAVE_KEY = 'xxsxWastelandShopV1';

function makeNode() {
  const L = {};
  const n = {
    tag: 'div', className: '', style: {cssText: ''}, dataset: {}, children: [], attributes: {}, innerHTML: '',
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, cb) { (L[t] || (L[t] = [])).push(cb); },
    setAttribute(k, v) { n.attributes[k] = String(v); }, getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {}
  };
  Object.defineProperty(n, 'textContent', {
    get() { return n.children.map(c => c && c.textContent != null ? c.textContent : '').join(''); },
    set(v) { n.children = (v === '' ? [] : [{textContent: String(v), tag: '#text'}]); }
  });
  n.classList = {add() {}, remove() {}, contains() { return false; }, toggle() { return false; }};
  return n;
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
function createSession(seed, rnd) {
  const values = new Map(Object.entries(seed || {})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode(), createElement: makeNode,
    createTextNode: t => ({textContent: t, tag: '#text'}),
    body: makeNode(),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode()); return nodes.get(id); }
  };
  const window = {document, localStorage: {
    getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k)}};
  const math = Object.create(Math);
  math.random = rnd || makeRnd(0x5eed78);
  const context = vm.createContext({window, document, console, Math: math, Date, JSON, Object, Array, String,
    Number, Boolean, parseInt, parseFloat, isNaN});
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; callbacks.gridData = d; };
  realUI.renderItemDetail = function (n, d) { callbacks.detail = d; };
  realUI.renderCounter = function () {};
  realUI.renderLootClaim = function (n, d, cb) { callbacks.collectAll = cb && cb.onCollectAll; };
  realUI.renderBaseView = function (n, d, cb, opt) { callbacks.baseOpts = opt; };
  realUI.renderDispatchPanel = function (n, d, cb) { callbacks.dispatchData = d; };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    core: () => window.WastelandCore, npc: () => window.WastelandNPC, shop: () => window.WastelandShop,
    state: () => window.WastelandShop.getState()};
}

console.log('══ 探针 D74-A：欠债与信用 ══');
console.log('');

/* ──────────────────────────────────────────────
 * 【A】先把欠债相关的代码全部捞出来
 * ──────────────────────────────────────────────*/
console.log('【A】欠债相关的实现点');
for (const f of ['src/wasteland-shop.js', 'src/wasteland-ui.js', 'src/wasteland-npc.js', 'src/wasteland-core.js']) {
  const lines = fs.readFileSync(path.join(root, f), 'utf8').split(/\r?\n/);
  const hits = [];
  lines.forEach((l, i) => {
    if (/debt|receivab|credit|欠条|欠债|违约|到期|风险/i.test(l) && !/^\s*\*\s/.test(l) && !/^\s*\/\//.test(l))
      hits.push((i + 1) + ': ' + l.trim().slice(0, 110));
  });
  if (!hits.length) continue;
  console.log('--- ' + f + ' (' + hits.length + ') ---');
  hits.slice(0, 26).forEach(h => console.log('  ' + h));
  if (hits.length > 26) console.log('  ... 还有 ' + (hits.length - 26) + ' 行');
  console.log('');
}

/* ──────────────────────────────────────────────
 * 【B】公开 API 里有没有「还债」这件事
 * ──────────────────────────────────────────────*/
console.log('【B】公开 API：还债 / 应收账');
{
  const s = createSession();
  const shop = s.shop();
  const api = Object.keys(shop);
  const hit = api.filter(k => /debt|receivab|credit|repay|pay/i.test(k));
  console.log('  匹配到的 API: ' + (hit.length ? hit.join(', ') : '（一个都没有）'));
  console.log('  总 API 数: ' + api.length);
  console.log('');
}

/* ──────────────────────────────────────────────
 * 【C】界面上承诺了什么
 * ──────────────────────────────────────────────*/
console.log('【C】界面文案里的承诺');
for (const f of ['src/wasteland-ui.js', 'src/wasteland-shop.js']) {
  const lines = fs.readFileSync(path.join(root, f), 'utf8').split(/\r?\n/);
  const hits = [];
  lines.forEach((l, i) => {
    if (/['"][^'"]*(违约|欠条|风险|到期|催收|信用|声望)[^'"]*['"]/.test(l))
      hits.push((i + 1) + ': ' + l.trim().slice(0, 130));
  });
  if (!hits.length) continue;
  console.log('--- ' + f + ' ---');
  hits.forEach(h => console.log('  ' + h));
  console.log('');
}
