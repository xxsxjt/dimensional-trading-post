/* 界门交易 · 微信小游戏版 · 入口
 * ─────────────────────────────────────────────────────────────
 *
 * 装载顺序：
 *   1. 平台层（storage / canvas / 触摸 / 图片）
 *   2. DOM 替身（让 shop.js 一行不改）
 *   3. 逻辑层（core / npc / shop —— 与浏览器版**同一份源码**）
 *   4. canvas UI 层（把替身的节点树画出来）
 *
 * 核心循环：主菜单 → 仓库 → 商旅 → 议价 → 结算 → 第二天
 */

/* eslint-disable no-undef */
var wxApi = (typeof wx !== 'undefined') ? wx : null;

/* ══ 1. 平台层 ═══════════════════════════════════════════════ */

var Storage = require('./platform.js').Storage;
var makeStorage = require('./platform.js').makeStorage;
var Platform = require('./platform.js').Platform;

/* ══ 2. DOM 替身 ═════════════════════════════════════════════ */

var ShimDocument = require('./domshim.js').ShimDocument;

/* ══ 3. 逻辑层 ═══════════════════════════════════════════════ */

/* 逻辑层是**脚本**（IIFE，挂到 window 上），不是模块。
 *
 * 【双装载器】
 *   真机：logic-wx.js —— 普通 require，无 Node 依赖。
 *   测试：logic-node.js —— vm 沙箱，每个实例独立不串档。
 *
 * 【为什么不能在这里直接 require src/ 下的三个文件】
 *   1. shop.js 结尾是 `}(window));` —— 小游戏运行时没有 window，
 *      必须先在全局上造一个（logic-wx.js 负责）。
 *   2. 测试要多个干净实例 —— 沙箱隔离（logic-node.js 负责）。
 *
 * 装载器通过全局 __MINIGAME_LOGIC_LOADER__ 注入，
 * 缺省就是 logic-wx.js（真机路径）。 */
var defaultLoader = require('./logic-wx.js');
var logicLoader = (typeof __MINIGAME_LOGIC_LOADER__ !== 'undefined' && __MINIGAME_LOGIC_LOADER__)
  ? __MINIGAME_LOGIC_LOADER__
  : defaultLoader;

/* ══ 4. canvas UI 层 ════════════════════════════════════════ */

var LayoutEngine = require('./ui-canvas.js').LayoutEngine;
var Painter = require('./ui-canvas.js').Painter;
var hitTest = require('./ui-canvas.js').hitTest;
var screens = require('./screens.js');

/* 逻辑层需要的 UI 接口。
 *
 * 【关键】
 *   这一层不是「桩」—— 它是**真接口**：
 *   shop.js 会把数据交给 UI.renderXxx()，UI 再把画好的东西交给 canvas。
 *   但这一版的核心循环界面是**我们自己搭的**（screens.js），
 *   所以这里把 shop.js 要的数据**截下来**，供 screens.js 用。
 *
 *   没实现的接口（拍卖、派遣、黑市……）先给占位，
 *   后续批次逐个补 —— 但**签名不能变**，因为 shop.js 是按签名调的。
 */
function makeUi(doc, game) {
  var ui = {};

  function grab(name) {
    return function (container, data, cb) {
      game.uiData[name] = { container: container, data: data, cb: cb };
      if (game.screens && game.screens[name]) game.screens[name].refresh();
    };
  }

  /* 核心循环用到的。
   *
   * 【这里踩过坑】
   *   写成 `['renderGrid', ...].forEach(grab)` 是**错的** ——
   *   forEach 会把返回值丢掉，结果 ui.renderGrid 从来没被赋值，
   *   shop.js 一调就是 'UI.renderGrid is not a function'。
   *   必须显式赋值。 */
  ['renderGrid', 'renderCounter', 'renderNpcQueue', 'renderEventLog'].forEach(function (name) {
    ui[name] = grab(name);
  });

  /* 还没做界面的：占位，但不能报错 */
  ['renderMarketTicker', 'renderIntelBoard', 'renderReceivables', 'renderReputation',
   'renderSurvival', 'renderConcealedStorage', 'renderSearchPressure',
   'renderBlackMarket', 'renderMachineZone', 'renderWorldPicker', 'renderLootPanel',
   'renderAuction', 'renderDispatchPanel', 'renderShopFloor', 'renderBaseView',
   'renderMarketBoard', 'renderItemDetail', 'renderLootClaim',
   'renderContacts'].forEach(function (name) {
    ui[name] = function (container) {
      var n = doc.createElement('div');
      n.className = 'wl-placeholder';
      n.textContent = '[' + name + ' · 下一批次]';
      container.appendChild(n);
    };
  });

  return ui;
}

/* ══ 5. 游戏主体 ════════════════════════════════════════════ */

function Game(canvas) {
  this.canvas = canvas;
  this.platform = new Platform(canvas);
  this.doc = new ShimDocument();
  /* 每个实例一份存储 —— 不能用模块级单例（require 缓存会让所有实例串档）。 */
  this.storage = makeStorage(wxApi) || Storage;

  this.win = logicLoader.load(this.doc, this.storage);
  this.uiData = {};
  this.win.WastelandUI = makeUi(this.doc, this);

  this.layout = new LayoutEngine(this.platform.ctx, {
    width: this.platform.width,
    height: this.platform.height,
    defaultFontSize: 13
  });
  this.painter = new Painter(this.platform.ctx, this.platform);

  this.screen = 'menu';
  this.running = false;
  this.frame = 0;
  this.dragging = null;
  this.toast = null;
  this.toastUntil = 0;

  /* 五个屏幕 */
  this.screens = {
    menu: new screens.MenuScreen(this),
    grid: new screens.GridScreen(this),
    queue: new screens.QueueScreen(this),
    counter: new screens.CounterScreen(this),
    dayend: new screens.DayEndScreen(this)
  };
  this.topBar = new screens.TopBar(this);

  this.platform.bindTouch();
  this._mount();
  this.goScreen('menu');
}

Game.prototype._mount = function () {
  try {
    var r = this.win.WastelandShop.enter();
    if (!r) {
      this._fatal('模块装载失败');
      return;
    }
  } catch (e) {
    this._fatal('进游戏失败：' + (e && e.message));
    return;
  }
  this.state = this.win.WastelandShop.getState();
};

/* 切屏幕 */
Game.prototype.goScreen = function (name) {
  this.screen = name;
  var screen = this.screens[name];
  if (!screen) { this._fatal('没有屏幕：' + name); return; }

  /* 重新搭一棵节点树 —— 每次切屏都重建，避免上一屏的残留 */
  var doc = this.doc;
  var host = doc.getElementById('wastelandShopMount');
  host.innerHTML = '';

  var shell = doc.createElement('div');
  shell.style.cssText = 'display:flex;flex-direction:column;height:100%';

  if (name !== 'menu') {
    /* 顶栏要先 build 出节点，再 refresh —— refresh 往节点里写数字，
     * 没节点就会踩到 undefined。 */
    shell.appendChild(this.topBar.build());
  }

  var body = doc.createElement('div');
  body.style.cssText = 'display:flex;flex-direction:column;flex-grow:1;overflow:hidden';
  body.appendChild(screen.build());
  shell.appendChild(body);

  host.appendChild(shell);
  this.root = shell;

  this.state = this.win.WastelandShop.getState();
  if (name !== 'menu') this.topBar.refresh();
  screen.refresh();
};

Game.prototype._fatal = function (msg) {
  this.fatal = msg;
  console.error('[minigame] ' + msg);
};

/* ══ 帧循环 ═════════════════════════════════════════════════ */

Game.prototype.start = function () {
  if (this.running) return;
  this.running = true;
  var self = this;
  function loop() {
    if (!self.running) return;
    self.tick();
    if (wxApi && wxApi.requestAnimationFrame) wxApi.requestAnimationFrame(loop);
    else if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(loop);
    else setTimeout(loop, 16);
  }
  if (wxApi && wxApi.requestAnimationFrame) wxApi.requestAnimationFrame(loop);
  else if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(loop);
  else loop();
};

Game.prototype.tick = function () {
  this.frame++;
  this.handleTouch();
  this.draw();
};

/* 切回前台时重画一帧。
 *
 * 小游戏切后台再回来时 canvas 会被重建、内容可能丢失，
 * 所以这里补画一帧 —— 不用重启整个游戏（那会丢存档状态）。 */
Game.prototype.redraw = function () {
  try { this.draw(); } catch (e) { console.error('[minigame] 重画失败：' + e.message); }
};

/* ══ 触摸 ═══════════════════════════════════════════════════ */

Game.prototype.handleTouch = function () {
  var events = this.platform.drainTouches();
  for (var i = 0; i < events.length; i++) {
    var e = events[i];
    if (e.type === 'start') this.onTouchStart(e);
    else if (e.type === 'move') this.onTouchMove(e);
    else if (e.type === 'end') this.onTouchEnd(e);
    else if (e.type === 'cancel') this.onTouchCancel(e);
  }
};

Game.prototype.onTouchStart = function (e) {
  var hit = hitTest(this.root, e.x, e.y);
  this.dragging = {
    startX: e.x, startY: e.y,
    lastX: e.x, lastY: e.y,
    node: hit,
    moved: false
  };
};

Game.prototype.onTouchMove = function (e) {
  if (!this.dragging) return;
  this.dragging.lastX = e.x;
  this.dragging.lastY = e.y;
  var dx = e.x - this.dragging.startX;
  var dy = e.y - this.dragging.startY;
  /* 跨过阈值才算拖拽 —— 小游戏没有 click/drag 的区分 */
  if (!this.dragging.moved && (dx * dx + dy * dy) > 64) this.dragging.moved = true;
};

Game.prototype.onTouchEnd = function (e) {
  if (!this.dragging) return;
  var d = this.dragging;
  this.dragging = null;
  if (d.moved) {
    this.handleDrop(d);
    return;
  }
  var hit = hitTest(this.root, e.x, e.y);
  if (hit && hit.onClick) {
    try {
      hit.onClick({ type: 'click', target: hit, preventDefault: function () {}, stopPropagation: function () {} });
    } catch (err) {
      console.error('[minigame] 点击回调出错：', err && err.message);
    }
  }
};

Game.prototype.onTouchCancel = function () {
  this.dragging = null;
};

Game.prototype.handleDrop = function (d) {
  /* 这一版只做「点选」，拖拽挪货是下一批次 */
  if (d.node) this.say('拖拽挪货下一批次');
};

/* ══ 绘制 ═══════════════════════════════════════════════════ */

Game.prototype.draw = function () {
  var ctx = this.platform.ctx;
  var W = this.platform.width;
  var H = this.platform.height;

  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#0b1420';
  ctx.fillRect(0, 0, W, H);

  if (this.fatal) {
    ctx.fillStyle = '#ff7e8e';
    ctx.font = 'bold 14px sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(this.fatal, 16, 40);
    return;
  }
  if (!this.root) return;

  this.layout.layout(this.root, 0, 0, W, H);
  this.painter.paint(this.root, 0, 0);

  if (this.showHitboxes) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255,120,120,.35)';
    ctx.lineWidth = 1;
    var list = require('./ui-canvas.js').collectClickables(this.root);
    list.forEach(function (n) {
      if (!n.rect) return;
      ctx.strokeRect(n.rect.x + 0.5, n.rect.y + 0.5, n.rect.width, n.rect.height);
    });
    ctx.restore();
  }

  if (this.toast && Date.now() < this.toastUntil) {
    ctx.fillStyle = 'rgba(11,20,32,.92)';
    ctx.fillRect(0, H - 56, W, 56);
    ctx.fillStyle = '#79e7ee';
    ctx.font = '13px sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(this.toast, 16, H - 40);
  }
};

Game.prototype.say = function (msg, ms) {
  this.toast = msg;
  this.toastUntil = Date.now() + (ms || 2200);
};

/* ══ 启动 ═══════════════════════════════════════════════════ */

function boot() {
  var canvas = wxApi && wxApi.createCanvas ? wxApi.createCanvas() : null;
  if (!canvas) {
    console.error('[minigame] 没有 canvas，无法启动');
    return;
  }
  var game = new Game(canvas);
  game.start();
  if (typeof globalThis !== 'undefined') globalThis.__minigame = game;
}

/* 自动启动 —— 但测试要能只「装载」不「跑」。
 *
 * 测试用 vm 装载本文件时，会设 __MINIGAME_NO_AUTOBOOT = true，
 * 这样它就能自己造实例、自己控制帧循环。
 * 真机和小游戏运行时没有这个标记，照常自动启动。
 *
 * 【踩过的坑: 不能只靠 wx.onShow 来启动】
 *   早先这里只注册 `wx.onShow(boot)` —— 在开发者工具里**永远不启动**。
 *
 *   原因: 小游戏运行时的 onShow 是「**从后台切回前台**」时触发的。
 *   而模块加载时游戏**已经可见**了 —— 那一刻没有 onShow 事件。
 *   于是 boot 永远不跑, 画面停在欢迎页, 一片空白。
 *   （实测: GameGlobal.__minigame 是 undefined，但 wx.createCanvas() 正常。）
 *
 *   修法: 两路都上。
 *     · 立刻 boot()  —— 保证「打开就能看」。
 *     · 再挂 wx.onShow —— 处理「切后台再回来」，那时 canvas 要重建。
 *   两条路都要幂等: 已经启动过就不重复启动。 */
var booted = false;

function boot() {
  if (booted) return;
  booted = true;
  var canvas = wxApi && wxApi.createCanvas ? wxApi.createCanvas() : null;
  if (!canvas) {
    console.error('[minigame] 没有 canvas，无法启动');
    booted = false;
    return;
  }
  var game = new Game(canvas);
  game.start();
  if (typeof globalThis !== 'undefined') globalThis.__minigame = game;
  if (typeof console !== 'undefined' && console.log) {
    console.log('[minigame] 已启动 · 第 ' + (game.state ? game.state.day : '?') + ' 天');
  }
}

if (typeof __MINIGAME_NO_AUTOBOOT === 'undefined') {
  /* 立刻启动 —— 见上面的说明。 */
  boot();
  /* 再挂 onShow：切后台回来时 canvas 会重建，要重新画。 */
  if (typeof wx !== 'undefined' && wx.onShow) {
    wx.onShow(function () {
      var g = typeof globalThis !== 'undefined' ? globalThis.__minigame : null;
      if (g && typeof g.redraw === 'function') g.redraw();
    });
  }
}

/* 临时探针钩子：让外部能把探针模块塞进来跑。 */
if (typeof __MINIGAME_PROBE__ !== 'undefined' && __MINIGAME_PROBE__) {
  try { require(__MINIGAME_PROBE__); } catch (e) { console.error('[probe-hook] ' + e.message); }
}

module.exports = { Game: Game, boot: boot };