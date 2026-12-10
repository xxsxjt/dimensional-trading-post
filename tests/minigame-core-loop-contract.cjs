/* 小游戏核心循环契约 —— 没有真机也要能验
 * ─────────────────────────────────────────────────────────────
 *
 * 【这份测试在守什么】
 *   核心循环是「玩家能不能真的玩下去」的底线：
 *   开店 → 看仓库 → 接待商旅 → 议价 → 结算 → 第二天。
 *
 *   这些在浏览器上有 2047 项测试，但那些测的是**逻辑**。
 *   这里测的是**小游戏这一侧能不能把逻辑接起来**：
 *   屏幕搭得起来吗？点击能触发吗？切屏会刷新吗？
 *
 *   没有真机的时候，这是唯一能跑的验证。
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const shim = require(path.join(ROOT, 'minigame', 'domshim.js'));

let passed = 0;
function ok(cond, label) {
  if (!cond) { console.error('  X ' + label); process.exitCode = 1; return; }
  passed++;
}

/* ── 假 canvas ─────────────────────────────────────────────── */

function fakeCanvas() {
  const calls = { fillRect: 0, fillText: 0, drawImage: 0 };
  const ctx = {
    measureText(t) { return { width: String(t).length * 7 }; },
    save() {}, restore() {}, setTransform() {},
    clearRect() {},
    fillRect() { calls.fillRect++; },
    strokeRect() {},
    fillText(t) { calls.fillText++; calls.lastText = t; },
    drawImage() { calls.drawImage++; },
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textBaseline: 'top'
  };
  return { width: 375, height: 667, getContext: () => ctx, _calls: calls };
}

/* ── 造一个游戏实例（不启动帧循环） ───────────────────────── */

function makeGame(seed) {
  const canvas = fakeCanvas();
  const doc = new shim.ShimDocument();

  /* 存储：内存版 */
  const mem = new Map();
  const storage = {
    getItem(k) { return mem.has(k) ? mem.get(k) : null; },
    setItem(k, v) { mem.set(k, String(v)); },
    removeItem(k) { mem.delete(k); }
  };

  const fakeWx = {
    getSystemInfoSync: () => ({ windowWidth: 375, windowHeight: 667, pixelRatio: 2 }),
    createCanvas: () => canvas,
    onTouchStart() {}, onTouchMove() {}, onTouchEnd() {}, onTouchCancel() {},
    setStorageSync(k, v) { storage.setItem(k, v); },
    getStorageSync(k) { return storage.getItem(k) || ''; },
    removeStorageSync(k) { storage.removeItem(k); }
  };

  /* 用 vm 装载 game.js —— 它自己会建逻辑层和 UI 接口。
   * 我们不另造一套，因为那测的就不是真东西了。 */
  const MG_DIR = path.join(ROOT, 'minigame');
  const gameModulePath = path.join(MG_DIR, 'game.js');
  const gameSrc = fs.readFileSync(gameModulePath, 'utf8');

  /* require 要相对 game.js 自己解析 —— 不能用测试文件的 require，
   * 否则 './platform.js' 会去 tests/ 底下找。 */
  function mgRequire(id) {
    if (id.startsWith('.')) return require(path.join(MG_DIR, id));
    return require(id);
  }

  const gameCtx = vm.createContext({
    require: mgRequire, console, Math, Date, JSON, Object, Array, String, Number, Boolean,
    parseInt, parseFloat, isNaN, setTimeout, clearTimeout,
    wx: fakeWx, module: { exports: {} }, exports: {},
    process: { env: {} },
    /* 只装载不自动启动 —— 否则帧循环会一直跑，测试永远不退出 */
    __MINIGAME_NO_AUTOBOOT: true,
    /* 逻辑层装载器：真机用 logic-wx.js（普通 require），
     * 测试用 logic-node.js（vm 沙箱，每个实例独立不串档）。 */
    __MINIGAME_LOGIC_LOADER__: require(path.join(MG_DIR, 'logic-node.js')),
    /* game.js 用 __dirname 找仓库根 —— vm 里要补上 */
    __dirname: MG_DIR,
    __filename: gameModulePath
  });
  gameCtx.globalThis = gameCtx;
  vm.runInContext(gameSrc, gameCtx, { filename: 'game.js' });

  return { game: gameCtx.module.exports.Game, canvas, doc, storage, gameCtx };
}

/* ══ 1. Game 能起来 ═════════════════════════════════════════ */

console.log('\n[1] 启动');
{
  const env = makeGame(12345);
  const game = new env.game(env.canvas);
  ok(!game.fatal, '1.1 启动没有致命错误' + (game.fatal ? '：' + game.fatal : ''));
  ok(game.state && game.state.day === 1, '1.2 初始状态是第 1 天');
  ok(game.root && game.root.children.length > 0, '1.3 根节点有内容');
  ok(game.screen === 'menu', '1.4 起始在主菜单');
}

/* ══ 2. 五个屏幕都能搭起来 ═════════════════════════════════ */

console.log('\n[2] 五个屏幕');
{
  const env = makeGame(12345);
  const game = new env.game(env.canvas);
  ['menu', 'grid', 'queue', 'counter', 'dayend'].forEach(function (name) {
    let threw = null;
    try { game.goScreen(name); } catch (e) { threw = e; }
    ok(!threw, '2.1 ' + name + ' 屏搭得起来' + (threw ? '：' + threw.message : ''));
    ok(game.root && game.root.children.length > 0, '2.2 ' + name + ' 屏有内容');
  });
}

/* ══ 3. 切屏会刷新数据 ═════════════════════════════════════ */

console.log('\n[3] 数据流');
{
  const env = makeGame(12345);
  const game = new env.game(env.canvas);
  /* shop.js 会调 UI.renderGrid 等 —— 检查这些数据真的到了 */
  game.goScreen('grid');
  ok(game.uiData.renderGrid, '3.1 仓库数据送到了 UI');
  ok(game.uiData.renderGrid.data && Array.isArray(game.uiData.renderGrid.data.cells),
    '3.2 仓库数据带格子数组');
  ok(game.uiData.renderCounter, '3.3 柜台数据送到了 UI');
  ok(game.uiData.renderNpcQueue, '3.4 商旅队列数据送到了 UI');
}

/* ══ 4. 触摸能触发点击 ═════════════════════════════════════ */

console.log('\n[4] 触摸');
{
  const env = makeGame(12345);
  const game = new env.game(env.canvas);
  game.goScreen('grid');
  game.layout.layout(game.root, 0, 0, 375, 667);

  const clickables = require(path.join(ROOT, 'minigame', 'ui-canvas.js')).collectClickables(game.root);
  ok(clickables.length > 0, '4.1 仓库屏有可点元素（' + clickables.length + ' 个）');

  let fired = 0;
  const target = clickables[0];
  const orig = target.onClick;
  target.onClick = function (e) { fired++; return orig && orig.call(this, e); };
  const r = target.rect;
  game.onTouchStart({ x: r.x + r.width / 2, y: r.y + r.height / 2, id: 1 });
  game.onTouchEnd({ x: r.x + r.width / 2, y: r.y + r.height / 2, id: 1 });
  ok(fired === 1, '4.2 触摸抬起触发了一次点击回调');
}

/* ══ 5. 结算能推进到第二天 ═══════════════════════════════════ */

console.log('\n[5] 结算');
{
  const env = makeGame(12345);
  const game = new env.game(env.canvas);
  const before = game.state.day;
  /* 用 game.doc —— game.js 自己 new 了一份 ShimDocument，
   * env.doc 是另一份，拿它查按钮只会拿到一个空壳节点。 */
  const endBtn = game.doc.getElementById('wl-end-day-btn');
  ok(endBtn && typeof endBtn.onclick === 'function', '5.1 结算按钮存在');
  endBtn.onclick();
  const after = game.win.WastelandShop.getState().day;
  ok(after === before + 1, '5.2 结算后进入第 ' + (before + 1) + ' 天（实际 ' + after + '）');
}

/* ══ 6. 存档能存能取 ═══════════════════════════════════════ */

console.log('\n[6] 存档');
{
  const env = makeGame(12345);
  const game = new env.game(env.canvas);
  const endBtn = game.doc.getElementById('wl-end-day-btn');
  endBtn.onclick();
  const raw = env.storage.getItem('xxsxWastelandShopV1');
  ok(!!raw, '6.1 存档写进了存储');
  const parsed = JSON.parse(raw);
  ok(parsed && parsed.day >= 2, '6.2 存档里的天数是对的');
  ok(parsed && parsed.grid && parsed.grid.items, '6.3 存档里仓库结构完整');
}

/* ══ 7. 绘制不崩 ═══════════════════════════════════════════ */

console.log('\n[7] 绘制');
{
  const env = makeGame(12345);
  const game = new env.game(env.canvas);
  let threw = null;
  try {
    game.draw();
    game.goScreen('grid');
    game.draw();
    game.goScreen('counter');
    game.draw();
  } catch (e) { threw = e; }
  ok(!threw, '7.1 各屏绘制不崩' + (threw ? '：' + threw.message : ''));
  ok(env.canvas._calls.fillRect > 0, '7.2 确实画了东西（fillRect）');
  ok(env.canvas._calls.fillText > 0, '7.3 确实写了字（fillText）');
}

/* ══ 8. 触摸不能命中不存在的按钮 ═══════════════════════════ */

console.log('\n[8] 误触');
{
  const env = makeGame(12345);
  const game = new env.game(env.canvas);
  game.goScreen('menu');
  game.layout.layout(game.root, 0, 0, 375, 667);
  let threw = null;
  try {
    game.onTouchStart({ x: 5, y: 5, id: 1 });
    game.onTouchEnd({ x: 5, y: 5, id: 1 });
  } catch (e) { threw = e; }
  ok(!threw, '8.1 点空白处不崩');
}

/* ══ 9. 连玩三天不出错 ═════════════════════════════════════ */

console.log('\n[9] 连续结算');
{
  const env = makeGame(12345);
  const game = new env.game(env.canvas);
  let threw = null;
  try {
    for (let d = 0; d < 3; d++) {
      const endBtn = game.doc.getElementById('wl-end-day-btn');
      if (endBtn && typeof endBtn.onclick === 'function') endBtn.onclick();
      game.goScreen('dayend');
      game.draw();
    }
  } catch (e) { threw = e; }
  ok(!threw, '9.1 连结算三天不崩' + (threw ? '：' + threw.message : ''));
  const st = game.win.WastelandShop.getState();
  ok(st.day === 4, '9.2 三天后是第 4 天（实际 ' + st.day + '）');
  /* 结算屏的「回去」按钮不能再推一天 —— 只负责展示。 */
  let threw2 = null;
  try { game.screens.dayend.onNext(); } catch (e) { threw2 = e; }
  ok(!threw2 && game.screen === 'grid', '9.3 结算屏回去按钮进入仓库屏（实际 ' + game.screen + '）');
  ok(game.win.WastelandShop.getState().day === 4,
    '9.4 回去按钮没有多推一天（实际 ' + game.win.WastelandShop.getState().day + '）');}

/* ══ 10. 主菜单按钮真的接上了 ═══════════════════════════════ */

console.log('\n[10] 主菜单按钮');
{
  const env = makeGame(12345);
  const game = new env.game(env.canvas);
  ok(typeof game.screens.menu.onNewGame === 'function', '10.1 开新店有处理函数');
  ok(typeof game.screens.menu.onContinue === 'function', '10.2 继续营业有处理函数');

  /* 先造一个存档，再点「开新店」—— 存档必须被清掉，且进入仓库屏。 */
  const endBtn = game.doc.getElementById('wl-end-day-btn');
  ok(endBtn && typeof endBtn.onclick === 'function', '10.3 能先推进一天造出存档');
  endBtn.onclick();
  ok(!!env.storage.getItem('xxsxWastelandShopV1'), '10.4 存档已写入');

  let threw = null;
  try { game.screens.menu.onNewGame(); } catch (e) { threw = e; }
  ok(!threw && !game.fatal, '10.5 点开新店不报错' + (threw ? '：' + threw.message : (game.fatal ? '：' + game.fatal : '')));
  ok(game.screen === 'grid', '10.6 开新店后进入仓库屏（实际 ' + game.screen + '）');
  /* 进屏后 shop 会立刻再存一次档 —— 所以不能断言「键不存在」，
   * 要断言「存档已经回到第 1 天」，也就是旧进度确实被清掉了。 */
  const freshRaw = env.storage.getItem('xxsxWastelandShopV1');
  const fresh = freshRaw ? JSON.parse(freshRaw) : null;
  ok(fresh && fresh.day === 1, '10.7 开新店后存档回到第 1 天（实际 ' + (fresh && fresh.day) + '）');

  /* 继续营业：有存档时点继续，也应该进仓库屏。 */
  game.goScreen('menu');
  let threw2 = null;
  try { game.screens.menu.onContinue(); } catch (e) { threw2 = e; }
  ok(!threw2, '10.8 点继续营业不报错' + (threw2 ? '：' + threw2.message : ''));
  ok(game.screen === 'grid', '10.9 继续营业后进入仓库屏（实际 ' + game.screen + '）');
}

console.log('\n小游戏核心循环契约：' + passed + ' 项通过');
