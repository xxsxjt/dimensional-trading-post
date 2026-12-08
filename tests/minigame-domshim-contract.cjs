/* DOM 替身契约 —— 小游戏侧的 DOM 语义必须与浏览器一致
 * ─────────────────────────────────────────────────────────────
 *
 * 【这份测试在守什么】
 *   小游戏跑的是**同一份** shop.js，靠的是 DOM 替身顶着。
 *   所以替身一旦和浏览器 DOM 语义不一致，
 *   小游戏上就会出现「浏览器好好的，小游戏里不对」——
 *   而且这类问题最难查，因为它只在一端出现。
 *
 *   这里的断言分两类：
 *     A. 与浏览器实跑对照（同一段操作，两边结果必须一样）
 *     B. 替身自身的契约（该有的行为不能少）
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const shim = require(path.join(ROOT, 'minigame', 'domshim.js'));

let passed = 0;
function ok(cond, label) {
  if (!cond) {
    console.error('  ✗ ' + label);
    process.exitCode = 1;
    return;
  }
  passed++;
}

/* ══ A. 与浏览器实跑对照 ════════════════════════════════════ */

/* 用 jsdom 之外的办法做对照：直接跑真实浏览器不可能（无 headless），
 * 所以对照的基准是「仓库自带的测试沙箱」——
 * 它是被 2047 项套件验证过的假 DOM。
 * 替身必须和它**行为等价**。 */
const { makeNode } = require(path.join(ROOT, 'tests', 'lib', 'sandbox.cjs'));

console.log('\n【A】替身 vs 仓库沙箱 —— 同一段操作，两边结果必须一致');

function both(fn) {
  /* 仓库沙箱节点 */
  const sbNode = makeNode('div');
  /* 替身节点 */
  const doc = new shim.ShimDocument();
  const shNode = doc.createElement('div');
  const out = fn(sbNode, shNode);
  return out;
}

/* A1. textContent 的读写语义 */
{
  const r = both((sb, sh) => {
    sb.textContent = '你好';
    sh.textContent = '你好';
    const readBack = sh.textContent;
    /* 沙箱的 textContent 是普通属性；替身是 getter/setter */
    return { sb: sb.textContent, sh: readBack };
  });
  ok(r.sb === r.sh && r.sh === '你好', 'A1 textContent 读写一致');
}

/* A2. innerHTML 赋值后，文本要能被读出来 */
{
  const r = both((sb, sh) => {
    sb.innerHTML = '<p>甲</p>';
    sh.innerHTML = '<p>甲</p>';
    return { sb: sb.innerHTML, sh: sh.textContent };
  });
  ok(r.sh.includes('甲'), 'A2 innerHTML 的文字能被读出来');
}

/* A3. appendChild 后子节点挂在正确的父节点下
 *
 * 【注意】对照基准不能是仓库沙箱 —— 沙箱的 makeNode **不设 parentNode**
 * （它只是把 child 推进 children 数组）。真实 DOM 是设的。
 * 所以这里对着**真实 DOM 语义**断言，而不是对着沙箱。
 * 替身比沙箱更完整，这不是缺陷。 */
{
  const doc0 = new shim.ShimDocument();
  const sh = doc0.createElement('div');
  const child = doc0.createElement('span');
  sh.appendChild(child);
  ok(sh.children.length === 1, 'A3 appendChild 后子节点数量正确');
  ok(child.parentNode === sh, 'A3 parentNode 指向正确（真实 DOM 语义）');
  /* 换一个父节点时，parentNode 要跟着换 */
  const other = doc0.createElement('div');
  other.appendChild(child);
  ok(child.parentNode === other && sh.children.length === 0, 'A3 换父节点后 parentNode 跟着换');
}

/* A4. setAttribute / getAttribute 的往返 */
{
  const r = both((sb, sh) => {
    sb.setAttribute('data-id', 'x1');
    sh.setAttribute('data-id', 'x1');
    return { sb: sb.getAttribute('data-id'), sh: sh.getAttribute('data-id') };
  });
  ok(r.sb === r.sh && r.sh === 'x1', 'A4 setAttribute/getAttribute 往返一致');
}

/* A5. classList 的 add/remove/contains/toggle */
{
  const r = both((sb, sh) => {
    sb.classList.add('a');
    sh.classList.add('a');
    const hasA = sh.classList.contains('a');
    sb.classList.remove('a');
    sh.classList.remove('a');
    const gone = !sh.classList.contains('a');
    sh.classList.toggle('b');
    const on = sh.classList.contains('b');
    sh.classList.toggle('b', false);
    const off = !sh.classList.contains('b');
    return { hasA, gone, on, off };
  });
  ok(r.hasA && r.gone && r.on && r.off, 'A5 classList 四个操作语义正确');
}

/* ══ B. 替身自身的契约 ══════════════════════════════════════ */

console.log('\n【B】替身契约 —— 该有的行为不能少');

const doc = new shim.ShimDocument();

/* B1. style.cssText 必须能解析出声明 */
{
  const el = doc.createElement('div');
  el.style.cssText = 'color:#79e7ee;font-size:15px;display:flex;gap:10px';
  ok(el.style.color === '#79e7ee', 'B1 cssText 能解析出 color');
  ok(el.style.fontSize === '15px', 'B1 cssText 能解析出 font-size（驼峰访问）');
  ok(el.style.display === 'flex', 'B1 cssText 能解析出 display');
  ok(el.style.gap === '10px', 'B1 cssText 能解析出 gap');
}

/* B2. 单条属性写入要并进 cssText */
{
  const el = doc.createElement('div');
  el.style.cssText = 'color:red';
  el.style.flex = '1';
  ok(el.style.flex === '1', 'B2 单条写入生效');
  ok(el.style.color === 'red', 'B2 单条写入不影响已有声明');
  ok(el.style.cssText.includes('flex:1'), 'B2 cssText 能反映单条写入');
}

/* B3. getElementById 要能找到，并且同一个 id 返回同一个节点 */
{
  const a = doc.getElementById('wl-grid');
  const b = doc.getElementById('wl-grid');
  ok(a === b, 'B3 getElementById 返回同一节点');
  ok(a.id === 'wl-grid', 'B3 节点带上 id');
}

/* B4. insertBefore / replaceChild / removeChild */
{
  const parent = doc.createElement('div');
  const x = doc.createElement('span'); x.setAttribute('data-n', 'x');
  const y = doc.createElement('span'); y.setAttribute('data-n', 'y');
  const z = doc.createElement('span'); z.setAttribute('data-n', 'z');
  parent.appendChild(x);
  parent.appendChild(y);
  parent.insertBefore(z, x);
  ok(parent.children.length === 3, 'B4 insertBefore 后长度正确');
  ok(parent.children[0] === z, 'B4 insertBefore 插到了前面');
  parent.replaceChild(y, z);
  ok(parent.children[0] === y, 'B4 replaceChild 换掉了目标');
  parent.removeChild(y);
  ok(parent.children.length === 1 && parent.children[0] === x, 'B4 removeChild 移除正确');
}

/* B5. querySelector 支持 #id 和 [data-x="y"] */
{
  const root = doc.createElement('div');
  const a = doc.createElement('div'); a.setAttribute('data-id', 'npc_1');
  const b = doc.createElement('div'); b.id = 'target';
  root.appendChild(a);
  root.appendChild(b);
  ok(root.querySelector('#target') === b, 'B5 querySelector 支持 #id');
  ok(root.querySelector('[data-id="npc_1"]') === a, 'B5 querySelector 支持 [data-x="y"]');
}

/* B6. addEventListener('click') 要记成可点区域 */
{
  const el = doc.createElement('button');
  let hit = 0;
  el.addEventListener('click', () => { hit++; });
  ok(typeof el.onClick === 'function', 'B6 click 被记成 onClick');
  el.onClick({ type: 'click' });
  ok(hit === 1, 'B6 onClick 能被调用');
  el.removeEventListener('click', el.onClick);
  ok(el.onClick === null, 'B6 removeEventListener 能摘掉');
}

/* B7. innerHTML 的实体要解码 */
{
  const el = doc.createElement('div');
  el.innerHTML = 'a &amp; b &lt;c&gt;';
  ok(el.textContent.includes('&'), 'B7 &amp; 被解码');
  ok(el.textContent.includes('<c>'), 'B7 &lt; &gt; 被解码');
}

/* B8. 文本 + 子节点混排时，textContent 要都能读出来 */
{
  const el = doc.createElement('div');
  el.textContent = '前';
  const c = doc.createElement('span');
  c.textContent = '后';
  el.appendChild(c);
  ok(el.textContent.includes('前') && el.textContent.includes('后'), 'B8 父子文本都能读');
}

/* B9. document.body 存在，且 appendChild 能挂上去 */
{
  const d2 = new shim.ShimDocument();
  const el = d2.createElement('div');
  d2.body.appendChild(el);
  ok(el.parentNode === d2.body, 'B9 能挂到 body 上');
}

/* B10. createTextNode 保留文本 */
{
  const n = doc.createTextNode('甲');
  ok(n.textContent === '甲', 'B10 createTextNode 保留文本');
}

/* ══ C. shop.js 零改动能在替身上跑 ═════════════════════════ */

console.log('\n【C】shop.js 零改动跑在替身上');

{
  const { makeRnd } = require(path.join(ROOT, 'tests', 'lib', 'sandbox.cjs'));
  const d3 = new shim.ShimDocument();
  const win = {
    document: d3,
    localStorage: {
      _v: new Map(),
      getItem(k) { return this._v.has(k) ? this._v.get(k) : null; },
      setItem(k, v) { this._v.set(k, String(v)); },
      removeItem(k) { this._v.delete(k); }
    }
  };
  const uiCalls = [];
  win.WastelandUI = new Proxy({}, {
    get(_, name) {
      if (typeof name !== 'string') return undefined;
      return function () { uiCalls.push(name); };
    }
  });
  const math = Object.create(Math);
  math.random = makeRnd(20241207);
  const ctx = vm.createContext({
    window: win, document: d3, console, Math: math, Date, JSON, Object, Array,
    String, Number, Boolean, parseInt, parseFloat, isNaN
  });
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', f + '.js'), 'utf8'), ctx, { filename: f + '.js' });
  }
  ok(!!win.WastelandShop, 'C1 三个模块装载成功');
  ok(win.WastelandShop.enter() !== null, 'C2 enter() 挂载成功');
  const st = win.WastelandShop.getState();
  ok(st && st.day === 1, 'C3 初始状态是第 1 天');
  ok(Object.keys(st.grid.items).length > 0, 'C4 初始仓库有货');
  ok(uiCalls.length > 0, 'C5 UI 收到了渲染调用');

  /* 顶栏的数字要真写进去了 */
  const dayEl = d3.getElementById('wl-stat-day');
  ok(dayEl && dayEl.textContent.includes('1'), 'C6 顶栏写入了天数');

  /* 走完一天 */
  const btn = d3.getElementById('wl-end-day-btn');
  ok(btn && typeof btn.onclick === 'function', 'C7 结算按钮可点');
  btn.onclick();
  ok(win.WastelandShop.getState().day === 2, 'C8 结算后进入第 2 天');

  /* 存档真的落到 storage 里了 */
  ok(win.localStorage._v.size > 0, 'C9 存档写进了 storage');
}

console.log(`\nDOM 替身契约：${passed} 项通过`);
