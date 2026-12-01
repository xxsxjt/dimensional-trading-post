/* 探针 D74-B：分期付款的到期日 —— 说 3 天，几天真的到期？
 *
 * 疑点：
 *   成交日 D → dueDay = D + 3
 *   结算在 Core.advanceDay **之前**跑（day++ 在之后）
 *   判据：state.day + 1 < rec.dueDay → 否则到期
 *
 * 于是：
 *   D   : D+1 < D+3 → 真 → 未到期
 *   D+1 : D+2 < D+3 → 真 → 未到期
 *   D+2 : D+3 < D+3 → 假 → **到期**
 *
 * 也就是「3 天后到期」的话，实际**第 2 天**就到期了。
 *
 * 用法：node tools/probe/receivable-due-date-probe.cjs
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
  realUI.renderGrid = function (n, d, cb) { callbacks.grid = cb; };
  realUI.renderItemDetail = function (n, d) {};
  realUI.renderCounter = function () {};
  realUI.renderLootClaim = function () {};
  realUI.renderBaseView = function (n, d, cb, opt) { callbacks.baseOpts = opt; };
  window.WastelandShop.enter();
  return {window, values, nodes, callbacks,
    core: () => window.WastelandCore, npc: () => window.WastelandNPC, shop: () => window.WastelandShop,
    state: () => window.WastelandShop.getState()};
}

console.log('══ 探针 D74-B：分期付款到期日 ══');
console.log('');

/* 直接用真实结算路径：
 * 造一条欠条（dueDay = day + 3），然后一天一天推进，
 * 看它到底在哪一天被结算掉。 */
const s = createSession();
const live = s.state();
live.day = 10;
live.week = 2;
live.gold = 500;
live.receivables = [{
  id: 'rec_probe', npcId: 'npc_x', npcName: '测试商旅',
  faction: '中立', amount: 120, dueDay: 10 + 3, risk: 0, label: '测试商旅 的尾款'
}];
s.values.set(SAVE_KEY, JSON.stringify(live));

const events = [];
let session = createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)}, s.rnd);
let day = session.state().day;
console.log('起始日 D=' + day + '，dueDay=' + session.state().receivables[0].dueDay);
console.log('');
console.log('日 | 剩余欠条 | 结算事件');
console.log('--- + --- + ---');

for (let i = 0; i < 6; i++) {
  const st = session.state();
  const recs = st.receivables || [];
  const paid = (st.todayEvents || []).filter(e => e && e.type === 'receivable_paid');
  const def = (st.todayEvents || []).filter(e => e && e.type === 'receivable_default');
  const ev = paid.length ? ('已回收 ¤' + (paid[0].desc || '')) :
             (def.length ? ('烂账 ' + (def[0].desc || '')) : '—');
  console.log('D+' + i + ' | ' + recs.length + ' 条 | ' + ev);
  if (!recs.length) { console.log('   → 在 D+' + i + ' 就结清了'); break; }
  /* 推进一天：endDay 通过 UI 的按钮触发 */
  const btn = session.nodes.get('wl-end-day-btn');
  if (btn && btn.onclick) btn.onclick();
  session = createSession({[SAVE_KEY]: session.values.get(SAVE_KEY)}, session.rnd);
}

console.log('');
console.log('=== 界面文案怎么说 ===');
{
  const ui = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
  const m = /left = days <= 0 \? '今天到期' : \(days \+ ' 天后到期'\)/.exec(ui);
  console.log('  欠条板倒计时: ' + (m ? m[0] : '没找到'));
  const shop = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
  const m2 = /\(state\.day \+ 3\) \+ ' 天到期'/.exec(shop);
  console.log('  成交事件文案: ' + (m2 ? m2[0] : '没找到'));
  const m3 = /dueDay:\s*state\.day \+ 3/.exec(shop);
  console.log('  dueDay 赋值: ' + (m3 ? m3[0] : '没找到'));
  const m4 = /state\.day \+ 1 < rec\.dueDay/.exec(shop);
  console.log('  到期判据: ' + (m4 ? m4[0] : '没找到'));
}
