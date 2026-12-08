/* 微信小游戏 · 平台适配层
 * ─────────────────────────────────────────────────────────────
 *
 * 这一层是**唯一**知道「我们在微信小游戏里」的地方。
 * 它上面的一切（core / npc / shop / ui）都不知道小游戏的存在。
 *
 * 它提供四组能力：
 *   1. 存储    —— localStorage 语义 → wx.setStorageSync / getStorageSync
 *   2. 画布    —— 一个 canvas 2D 上下文 + 尺寸管理
 *   3. 触摸    —— wx.onTouchStart / Move / End → 统一的事件队列
 *   4. 图片    —— wx.createImage() 异步加载 → 同步可查的缓存
 *
 * 设计原则：**小游戏与浏览器共用同一套逻辑层**。
 * 所以这里不去「模拟 DOM」，而是提供一套**等价的窄接口**：
 * UI 层要画的东西，它就画；UI 层要点的按钮，它就登记成可点区域。
 */

/* ══ 1. 存储 ═════════════════════════════════════════════════ */

/* 存储工厂 —— 每个 Game 实例要**自己**一份。
 *
 * 【踩过的坑】
 *   早先这里写的是模块级单例 `var Storage = (function(){...})()`，
 *   而 require 有缓存 —— 于是同一进程里造出来的多个 Game
 *   （比如测试里一个个 makeGame）**共用同一份存储**。
 *   后果：第 9 个测试读档时读到的是第 5 个测试写下的存档，
 *   天数对不上，还会把「存档写进了存储」这种断言变成玄学。
 *
 *   现在改成工厂：谁要谁 new，互不干扰。 */
function makeStorage(api) {
  var mem = {};          // 小游戏不支持 localStorage 时的兜底
  var useWx = !!(api && api.setStorageSync);

  return {
    setItem: function (k, v) {
      if (useWx) { try { api.setStorageSync(k, v); return; } catch (e) {} }
      mem[k] = String(v);
    },
    getItem: function (k) {
      if (useWx) {
        try {
          var v = api.getStorageSync(k);
          return (v === '' || v === null || v === undefined) ? null : v;
        } catch (e) { return null; }
      }
      return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
    },
    removeItem: function (k) {
      if (useWx) { try { api.removeStorageSync(k); } catch (e) {} }
      delete mem[k];
    }
  };
}

/* 浏览器/小游戏全局里的 wx（模块被 require 时拿不到 vm 沙箱的 wx，
 * 所以游戏里要显式把 wx 传进 makeStorage）。 */
var Storage = makeStorage(typeof wx !== 'undefined' ? wx : null);

/* ══ 2. 画布 ═════════════════════════════════════════════════ */

function Platform(canvas) {
  this.canvas = canvas;
  this.ctx = canvas.getContext('2d');
  this.width = 0;
  this.height = 0;
  this.dpr = 1;

  /* 屏幕尺寸：小游戏给的是逻辑像素，画布要按 dpr 放大才清晰 */
  var sys = (typeof wx !== 'undefined' && wx.getSystemInfoSync) ? wx.getSystemInfoSync() : null;
  this.sysWidth = sys ? sys.windowWidth : 375;
  this.sysHeight = sys ? sys.windowHeight : 667;
  this.pixelRatio = sys ? (sys.pixelRatio || 1) : 1;

  this.touchQueue = [];
  this.images = {};       // path → {img, ready}
  this.pendingImages = 0;

  this.resize();
}

Platform.prototype.resize = function () {
  var w = this.sysWidth, h = this.sysHeight;
  var dpr = this.pixelRatio;
  this.width = w;
  this.height = h;
  this.dpr = dpr;
  this.canvas.width = Math.floor(w * dpr);
  this.canvas.height = Math.floor(h * dpr);
  this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
};

/* ══ 3. 触摸 ═════════════════════════════════════════════════
 *
 * 小游戏没有 click / dragstart / drop。
 * 只有 touchstart / touchmove / touchend，坐标以左上角为原点。
 *
 * 这里把触摸**保留**在队列里，由 UI 层在下一帧自己消费 ——
 * 而不是在这里直接派发成 click。
 * 原因：拖拽需要「按下 → 移动 → 抬起」这一整条序列，
 * 中途还要知道有没有跨过阈值，中间任何一步直接派发成 click 都会丢信息。
 */
Platform.prototype.bindTouch = function () {
  var self = this;
  if (typeof wx === 'undefined' || !wx.onTouchStart) return;

  function pack(e) {
    var t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    if (!t) return null;
    return {
      x: t.clientX,
      y: t.clientY,
      id: t.identifier,
      timeStamp: e.timeStamp || 0
    };
  }

  wx.onTouchStart(function (e) {
    var p = pack(e);
    if (p) self.touchQueue.push({ type: 'start', x: p.x, y: p.y, id: p.id });
  });
  wx.onTouchMove(function (e) {
    var p = pack(e);
    if (p) self.touchQueue.push({ type: 'move', x: p.x, y: p.y, id: p.id });
  });
  wx.onTouchEnd(function (e) {
    var p = pack(e);
    if (p) self.touchQueue.push({ type: 'end', x: p.x, y: p.y, id: p.id });
  });
  wx.onTouchCancel(function (e) {
    var p = pack(e);
    if (p) self.touchQueue.push({ type: 'cancel', x: p.x, y: p.y, id: p.id });
  });
};

/* 取走本帧的触摸事件（UI 层消费后即清空） */
Platform.prototype.drainTouches = function () {
  var q = this.touchQueue;
  this.touchQueue = [];
  return q;
};

/* ══ 4. 图片 ═════════════════════════════════════════════════
 *
 * 小游戏的图片是异步加载的，load() 之前 drawImage 会画不出来。
 * 这里包一层：没加载完就返回 null，调用方跳过。
 * 加载完成的回调会触发一次重绘。
 */

Platform.prototype.loadImage = function (path, onReady) {
  if (!path) return null;
  var self = this;
  if (typeof wx === 'undefined' || !wx.createImage) {
    /* 浏览器里（跑测试时）没有 wx —— 用 Image 兜底 */
    if (typeof Image !== 'undefined') {
      var im = new Image();
      im.onload = function () { self.images[path] = { img: im, ready: true }; if (onReady) onReady(); };
      im.onerror = function () { self.images[path] = { img: null, ready: false }; };
      im.src = path;
      return null;
    }
    return null;
  }
  var img = wx.createImage();
  this.pendingImages += 1;
  img.onload = function () {
    self.pendingImages -= 1;
    self.images[path] = { img: img, ready: true };
    if (onReady) onReady();
  };
  img.onerror = function () {
    self.pendingImages -= 1;
    self.images[path] = { img: null, ready: false };
  };
  img.src = path;
  return null;
};

/* 取一张已加载好的图；没加载完返回 null */
Platform.prototype.image = function (path) {
  var rec = this.images[path];
  return (rec && rec.ready) ? rec.img : null;
};

/* 批量预载索引表里的所有图 */
Platform.prototype.preload = function (index, onDone) {
  if (!index) { if (onDone) onDone(); return; }
  var paths = Object.keys(index).map(function (k) { return index[k]; });
  var self = this;
  var left = paths.length;
  if (!left) { if (onDone) onDone(); return; }
  paths.forEach(function (p) {
    if (!p) { left -= 1; if (!left && onDone) onDone(); return; }
    if (self.images[p]) { left -= 1; if (!left && onDone) onDone(); return; }
    self.loadImage(p, function () {
      left -= 1;
      if (!left && onDone) onDone();
    });
  });
};

module.exports = { Storage: Storage, makeStorage: makeStorage, Platform: Platform };
