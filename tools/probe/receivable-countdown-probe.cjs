/* 探针 D74-C：欠条板的倒计时与真实结算日对不对得上
 *
 * 关注：玩家在 D+2 早上看到的倒计时是「1 天后到期」，
 * 但结算在 D+2 **结束前**就跑了 —— 于是玩家看到「1 天后到期」，
 * 当天这笔钱就进账了。
 *
 * 差一天 = 界面说的比实际多一天。
 * 用法：node tools/probe/receivable-countdown-probe.cjs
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
  realUI.renderGrid = function () {};
  realUI.renderItemDetail = function () {};
  realUI.renderCounter = function () {};
  realUI.renderLootClaim = function () {};
  realUI.renderBaseView = function () {};
  /* 抓欠条板渲染出来的文字 */
  realUI.renderReceivables = function (n, list, opts) {
    callbacks.recvText = (list || []).map(function (r) {
      const risk = r.risk || 0;
      const left = (opts && typeof opts.today === 'number' && typeof r.dueDay === 'number')
        ? (r.dueDay - opts.today) : null;
      return (r.npcName || '?') + ' ¤' + r.amount +
        ' · 倒计时=' + (left === null ? 'n/a' : left) +
        (left !== null ? (left <= 0 ? '（今天到期）' : '（' + left + ' 天后到期）') : '');
    }).join(' | ');
  };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    core: () => window.WastelandCore, shop: () => window.WastelandShop,
    state: () => window.WastelandShop.getState()};
}

console.log('══ 探针 D74-C：倒计时 vs 真实结算日 ══');
console.log('');

const s = createSession();
const live = s.state();
live.day = 10; live.week = 2; live.gold = 500;
live.receivables = [{
  id: 'rec_probe', npcId: 'npc_x', npcName: '测试商旅',
  faction: '中立', amount: 120, dueDay: 13, risk: 0, label: '测试商旅 的尾款'
}];
s.values.set(SAVE_KEY, JSON.stringify(live));

let session = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
console.log('日  | 界面倒计时               | 结算事件');
console.log('---- + ----------------------- + ---------');

for (let i = 0; i < 6; i++) {
  const st = session.state();
  const recs = st.receivables || [];
  const paid = (st.todayEvents || []).filter(e => e && e.type === 'receivable_paid');
  const def = (st.todayEvents || []).filter(e => e && e.type === 'receivable_default');
  /* 触发欠条板渲染 */
  const btn = session.nodes.get('wl-switch-base');
  const ev = paid.length ? '已回收' : (def.length ? '烂账' : '—');
  console.log('D+' + i + ' | ' + (session.callbacks.recvText || '(未渲染)').padEnd(24) + ' | ' + ev);
  if (!recs.length) { console.log('   → 结算发生在 D+' + i + ' 的**当天结束前**'); break; }
  const endBtn = session.nodes.get('wl-end-day-btn');
  if (endBtn && endBtn.onclick) endBtn.onclick();
  session = createSession({[SAVE_KEY]: session.values.get(SAVE_KEY)}, session.rnd);
}
