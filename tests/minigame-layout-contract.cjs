/* canvas 布局契约 —— 手算布局必须算对
 * ─────────────────────────────────────────────────────────────
 *
 * 【这份测试在守什么】
 *   布局引擎是手写的，所以它**可能算错**。
 *   算错的后果不是崩溃，是「界面歪了」「按钮点不到」——
 *   这类问题在小游戏真机上才看得出来，测不出来。
 *
 *   所以这里断言三件最要紧的事：
 *     1. 元素**不重叠**（否则后画的盖住先画的，玩家点不到）
 *     2. 元素**不出屏**（否则按钮在屏幕外，永远点不到）
 *     3. 命中测试**和视觉位置一致**（画在哪，点哪）
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const shim = require(path.join(ROOT, 'minigame', 'domshim.js'));
const canvas = require(path.join(ROOT, 'minigame', 'ui-canvas.js'));

let passed = 0;
function ok(cond, label) {
  if (!cond) { console.error('  ✗ ' + label); process.exitCode = 1; return; }
  passed++;
}

/* ── 假 canvas ctx：够布局用就行 ─────────────────────────── */

function fakeCtx() {
  return {
    measureText(t) { return { width: t.length * 7 }; },   /* 每字 7px */
    save() {}, restore() {}, fillRect() {}, strokeRect() {},
    fillText() {}, drawImage() {}, clearRect() {},
    setTransform() {},
    font: '', fillStyle: ''
  };
}

/* ── 1. 纵向流式：子节点从上往下排，不重叠 ─────────────────── */

console.log('\n【1】流式布局');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  root.style.cssText = 'display:block;padding:0';
  const a = doc.createElement('div'); a.textContent = 'AAAA';
  const b = doc.createElement('div'); b.textContent = 'BBBB';
  const c = doc.createElement('div'); c.textContent = 'CCCC';
  root.appendChild(a); root.appendChild(b); root.appendChild(c);

  const eng = new canvas.LayoutEngine(fakeCtx(), { width: 375, height: 667 });
  eng.layout(root, 0, 0, 375, 667);

  ok(a.rect.y < b.rect.y, '1.1 第一个在上面');
  ok(b.rect.y < c.rect.y, '1.2 第二个在第三个上面');
  ok(a.rect.y + a.rect.height <= b.rect.y, '1.3 相邻两个不重叠');
  ok(b.rect.y + b.rect.height <= c.rect.y, '1.4 相邻两个不重叠');
  ok(c.rect.y + c.rect.height <= 667, '1.5 不超出屏幕高度');
  ok(a.rect.width > 0, '1.6 有宽度');
}

/* ── 2. 横向 flex：子节点从左往右排 ───────────────────────── */

console.log('\n【2】flex row');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:row;gap:10px;padding:0';
  const a = doc.createElement('div'); a.textContent = 'A';
  const b = doc.createElement('div'); b.textContent = 'B';
  a.style.cssText = 'width:100px';
  b.style.cssText = 'width:100px';
  root.appendChild(a); root.appendChild(b);

  const eng = new canvas.LayoutEngine(fakeCtx(), { width: 375, height: 667 });
  eng.layout(root, 0, 0, 375, 667);

  ok(a.rect.x === 0, '2.1 第一个从左边缘开始');
  ok(a.rect.x + a.rect.width === 100, '2.2 第一个宽度是 100');
  ok(b.rect.x === 110, '2.3 第二个被 gap 推开 10px');
  ok(b.rect.x + b.rect.width === 210, '2.4 第二个宽度是 100');
  ok(a.rect.x + a.rect.width <= b.rect.x, '2.5 两个不重叠');
}

/* ── 3. 纵向 flex ──────────────────────────────────────────── */

console.log('\n【3】flex column');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:0';
  const a = doc.createElement('div'); a.textContent = 'A';
  const b = doc.createElement('div'); b.textContent = 'B';
  root.appendChild(a); root.appendChild(b);

  const eng = new canvas.LayoutEngine(fakeCtx(), { width: 375, height: 667 });
  eng.layout(root, 0, 0, 375, 667);

  ok(b.rect.y > a.rect.y, '3.1 第二个在第一个下面');
  ok(b.rect.y - (a.rect.y + a.rect.height) === 6, '3.2 间距正好是 gap');
}

/* ── 4. padding 内缩 ───────────────────────────────────────── */

console.log('\n【4】padding');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  root.style.cssText = 'display:block;padding:12px 16px';
  const a = doc.createElement('div'); a.textContent = 'A';
  root.appendChild(a);

  const eng = new canvas.LayoutEngine(fakeCtx(), { width: 375, height: 667 });
  eng.layout(root, 0, 0, 375, 667);

  ok(a.rect.x === 16, '4.1 左内边距 16');
  ok(a.rect.y === 12, '4.2 上内边距 12');
}

/* ── 5. grid：等分列 ───────────────────────────────────────── */

console.log('\n【5】grid');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  root.style.cssText = 'display:grid;--wl-cols:4;padding:0';
  for (let i = 0; i < 8; i++) {
    const cell = doc.createElement('div');
    cell.textContent = String(i);
    root.appendChild(cell);
  }
  const eng = new canvas.LayoutEngine(fakeCtx(), { width: 400, height: 667 });
  eng.layout(root, 0, 0, 400, 667);

  const cells = root.children;
  ok(Math.abs(cells[0].rect.width - 100) < 0.01, '5.1 四等分，每格 100 宽');
  ok(cells[1].rect.x === 100, '5.2 第二个在第一格右边');
  ok(cells[4].rect.y > cells[0].rect.y, '5.3 第五格换行');
  ok(Math.abs(cells[4].rect.x - 0) < 0.01, '5.4 第五格回到左边');
  for (let i = 0; i < cells.length; i++) {
    ok(cells[i].rect.width > 0 && cells[i].rect.height > 0, '5.5 第 ' + i + ' 格有尺寸');
  }
}

/* ── 6. 命中测试与视觉位置一致 ─────────────────────────────── */

console.log('\n【6】命中测试');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  root.style.cssText = 'display:block;padding:0';
  const btn = doc.createElement('button');
  btn.textContent = '按钮';
  btn.style.cssText = 'width:200px;height:50px';
  let clicked = 0;
  btn.addEventListener('click', () => { clicked++; });
  root.appendChild(btn);

  const eng = new canvas.LayoutEngine(fakeCtx(), { width: 375, height: 667 });
  eng.layout(root, 0, 0, 375, 667);

  const hit = canvas.hitTest(root, 100, 25);
  ok(hit === btn, '6.1 点在按钮上能命中');
  hit.onClick({ type: 'click' });
  ok(clicked === 1, '6.2 命中后回调被触发');

  ok(canvas.hitTest(root, 300, 25) === null, '6.3 点在按钮外不命中');
  ok(canvas.hitTest(root, 100, 500) === null, '6.4 点在按钮下方不命中');
}

/* ── 7. 按钮列表能被收集（用于调试层） ─────────────────────── */

console.log('\n【7】可点区域收集');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  for (let i = 0; i < 3; i++) {
    const b = doc.createElement('button');
    b.addEventListener('click', () => {});
    root.appendChild(b);
  }
  const list = canvas.collectClickables(root);
  ok(list.length === 3, '7.1 三个按钮都被收集到');
}

/* ── 8. 不认识的样式不能导致崩溃 ───────────────────────────── */

console.log('\n【8】容错');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  root.style.cssText = 'display:whatever;transform:rotate(45deg);filter:blur(2px);unknown-prop:1';
  const a = doc.createElement('div'); a.textContent = 'A';
  root.appendChild(a);
  const eng = new canvas.LayoutEngine(fakeCtx(), { width: 375, height: 667 });
  let threw = false;
  try { eng.layout(root, 0, 0, 375, 667); } catch (e) { threw = true; }
  ok(!threw, '8.1 不认识的 display 不崩');
  ok(a.rect && a.rect.width > 0, '8.2 还是算出了矩形');
}

/* ── 9. 颜色解析 ───────────────────────────────────────────── */

console.log('\n【9】颜色解析');
{
  ok(canvas.parseColor('#fff').r === 255, '9.1 三位 hex');
  ok(canvas.parseColor('#79e7ee').g === 231, '9.2 六位 hex');
  ok(canvas.parseColor('rgba(1,2,3,0.5)').a === 0.5, '9.3 rgba 的 alpha');
  ok(canvas.parseColor('transparent') === null, '9.4 transparent 返回 null');
  ok(canvas.parseColor('') === null, '9.5 空串返回 null');
}

/* ── 10. 真实场景：仓库格子不能重叠 ───────────────────────── */

console.log('\n【10】真实场景');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  root.style.cssText = 'display:grid;--wl-cols:10;padding:0';
  for (let i = 0; i < 80; i++) {
    const cell = doc.createElement('div');
    cell.style.cssText = 'grid-column:' + (i % 10 + 1) + '/span 1;grid-row:' + (Math.floor(i / 10) + 1) + '/span 1';
    root.appendChild(cell);
  }
  const eng = new canvas.LayoutEngine(fakeCtx(), { width: 375, height: 667 });
  eng.layout(root, 0, 0, 375, 667);

  /* 逐格检查：和别的格子不重叠 */
  let overlap = 0;
  const cells = root.children;
  for (let i = 0; i < cells.length; i++) {
    for (let j = i + 1; j < cells.length; j++) {
      const a = cells[i].rect, b = cells[j].rect;
      const xOverlap = a.x < b.x + b.width && b.x < a.x + a.width;
      const yOverlap = a.y < b.y + b.height && b.y < a.y + a.height;
      if (xOverlap && yOverlap) overlap++;
    }
  }
  ok(overlap === 0, '10.1 80 个格子两两不重叠');
  ok(Math.abs(cells[0].rect.width - 37.5) < 0.01, '10.2 十等分每格 37.5 宽');
  ok(cells[10].rect.y > cells[0].rect.y, '10.3 第十一格在下一行');
}

/* ── 11. text-align 要真的生效（按钮上的居中） ─────────────── */

console.log('\n【11】文字对齐');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  root.style.cssText = 'display:block;padding:0;width:200px';
  const label = doc.createElement('div');
  label.textContent = '成交';
  label.style.cssText = 'text-align:center;font-size:13px';
  root.appendChild(label);

  const ctx = fakeCtx();
  const drawn = [];
  ctx.fillText = (t, x) => drawn.push({ t: t, x: x });
  const eng = new canvas.LayoutEngine(ctx, { width: 375, height: 667 });
  eng.layout(root, 0, 0, 375, 667);
  const painter = new canvas.Painter(ctx, null);
  painter.paint(root, 0, 0);

  ok(drawn.length === 1, '11.1 画了一行字');
  ok(drawn[0].x > 0, '11.2 居中时不是从左边开始（x=' + drawn[0].x + '）');
}

/* ── 12. grid 列数和声明一致（不许被压成 5 列） ───────────── */

console.log('\n【12】grid 列数');
{
  const doc = new shim.ShimDocument();
  const root = doc.createElement('div');
  root.style.cssText = 'display:grid;--wl-cols:10;padding:0';
  for (let i = 0; i < 100; i++) root.appendChild(doc.createElement('div'));
  const eng = new canvas.LayoutEngine(fakeCtx(), { width: 375, height: 667 });
  eng.layout(root, 0, 0, 375, 667);
  ok(Math.abs(root.children[0].rect.width - 37.5) < 0.01, '12.1 十列每格 37.5 宽');
  ok(root.children[9].rect.y === root.children[0].rect.y, '12.2 第一行十格同一行');  ok(root.children[10].rect.y > root.children[0].rect.y, '12.3 第十一格换行');
}

console.log(`\ncanvas 布局契约：${passed} 项通过`);
