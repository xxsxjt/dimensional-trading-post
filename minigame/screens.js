/* canvas 版核心循环 UI —— 五个屏幕
 * ─────────────────────────────────────────────────────────────
 *
 * 【范围】
 *   主菜单 → 仓库 → 商旅接待 → 议价 → 结算 → 第二天。
 *   拍卖、派遣、黑市、搜查、藏匿点、生存面板、基地视图 —— 这些
 *   在 shop.js 里逻辑都是通的，这一版只是还没给它们画界面。
 *   后续批次按同样的「补一个 render 接口」方式逐个加。
 *
 * 【与浏览器版的差别】
 *   浏览器版是 DOM + CSS 布局；这里全是 canvas 绘制 + 手算布局。
 *   但**数据来源完全一样** —— 都从 shop.js 的公开 API 拿。
 */

var shim = require('./domshim.js');
var canvasMod = require('./ui-canvas.js');

/* ══ 主题 ═══════════════════════════════════════════════════ */

var THEME = {
  bg: '#0b1420',
  panel: '#0d1a26',
  panelBorder: '#1e3a4a',
  text: '#e6eef5',
  muted: '#9bb0c1',
  accent: '#79e7ee',
  gold: '#ffc867',
  danger: '#ff7e8e',
  ok: '#8ce99a',
  gridBg: '#0c1925',
  gridLine: '#1a2f3d'
};

/* ══ 小工具 ═════════════════════════════════════════════════ */

function px(v) { return Math.round(v); }

/* ══ 主菜单 ═════════════════════════════════════════════════ */

function MenuScreen(game) {
  this.game = game;
  this.doc = game.doc;
  this.buttons = [];
  this.hasSave = false;
}

MenuScreen.prototype.build = function () {
  var doc = this.doc;
  var self = this;
  var root = doc.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:column;padding:48px 24px;gap:14px';

  var title = doc.createElement('div');
  title.textContent = '界门交易';
  title.style.cssText = 'font-size:30px;font-weight:bold;color:#79e7ee;text-align:center';
  root.appendChild(title);

  var sub = doc.createElement('div');
  sub.textContent = 'DIMENSIONAL TRADING POST';
  sub.style.cssText = 'font-size:11px;color:#557383;text-align:center';
  root.appendChild(sub);

  var gap = doc.createElement('div');
  gap.style.cssText = 'height:24px';
  root.appendChild(gap);

  /* 开一家新店 */
  var newBtn = doc.createElement('button');
  newBtn.textContent = '开一家新店';
  newBtn.style.cssText = 'display:block;width:100%;height:52px;font-size:16px;font-weight:bold;' +
    'color:#0b1420;background:#79e7ee;border-radius:12px;text-align:center';
  newBtn.addEventListener('click', function () { self.onNewGame(); });
  root.appendChild(newBtn);
  this.buttons.push({ node: newBtn, label: '开一家新店' });

  /* 继续营业（只有有存档才显示） */
  var contBtn = doc.createElement('button');
  contBtn.textContent = '继续营业';
  contBtn.style.cssText = 'display:block;width:100%;height:48px;font-size:15px;color:#79e7ee;' +
    'background:#0d1a26;border:1px solid #1e3a4a;border-radius:12px;text-align:center';
  contBtn.addEventListener('click', function () { self.onContinue(); });
  root.appendChild(contBtn);
  this.buttons.push({ node: contBtn, label: '继续营业' });
  this.continueBtn = contBtn;

  var note = doc.createElement('div');
  note.textContent = '单人经营 · 本机存档';
  note.style.cssText = 'font-size:12px;color:#557383;text-align:center';
  root.appendChild(note);

  return root;
};

MenuScreen.prototype.refresh = function () {
  /* 有存档才显示「继续」 */
  var raw = this.game.storage.getItem('xxsxWastelandShopV1');
  this.hasSave = !!raw;
  if (this.continueBtn) {
    this.continueBtn.style.display = this.hasSave ? 'block' : 'none';
  }
};

/* 开新店：清掉存档、重新进游戏拿到初始状态，再进仓库屏。
 * 和浏览器版 startGame(true) 同义：先 removeItem，再 enter。 */
MenuScreen.prototype.onNewGame = function () {
  var shop = this.game.win.WastelandShop;
  try { shop.restart(); } catch (e) {}
  this.game._mount();
  if (this.game.fatal) return;
  this.game.goScreen('grid');
};

/* 继续营业：存档已在 enter() 时载入，直接进仓库屏。 */
MenuScreen.prototype.onContinue = function () {
  this.game.goScreen('grid');
};

/* ══ 仓库 ═══════════════════════════════════════════════════ */

function GridScreen(game) {
  this.game = game;
  this.doc = game.doc;
  this.selectedId = null;
}

GridScreen.prototype.build = function () {
  var doc = this.doc;
  var self = this;
  var root = doc.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:column;padding:8px;gap:8px';

  /* 格子容器 */
  var grid = doc.createElement('div');
  grid.id = 'mg-grid';
  grid.style.cssText = 'display:grid;--wl-cols:5;padding:0';
  root.appendChild(grid);
  this.grid = grid;

  /* 详情容器 */
  var detail = doc.createElement('div');
  detail.id = 'mg-detail';
  detail.style.cssText = 'display:block;padding:8px';
  root.appendChild(detail);
  this.detail = detail;

  return root;
};

GridScreen.prototype.refresh = function () {
  var st = this.game.state;
  if (!st) return;
  var doc = this.doc;

  /* 数据从 game.uiData 拿 —— 那是 shop.js 交给 UI 接口的原样数据。
   * 和浏览器版同一条路：shop.js 调 UI.renderGrid(gridEl, data, cb)，
   * 这里只是把 data 截下来自己画。 */
  var entry = this.game.uiData.renderGrid;
  if (!entry) return;
  var data = entry.data;
  if (!data) return;
  var self = this;

  var grid = this.grid;
  grid.innerHTML = '';
  var cols = data.cols || 10;
  var rows = data.rows || 8;
  grid.style.cssText = 'display:grid;--wl-cols:' + cols + ';padding:0';

  /* 占用表：一件 w×h 的货占多格，只有左上角那格画内容。 */
  var occupied = {};
  (data.cells || []).forEach(function (item) {
    for (var y = 0; y < (item.h || 1); y++) {
      for (var x = 0; x < (item.w || 1); x++) {
        occupied[(item.x + x) + ',' + (item.y + y)] = item;
      }
    }
  });

  for (var r = 0; r < rows; r++) {
    for (var c = 0; c < cols; c++) {
      var item = occupied[c + ',' + r];
      var cell = doc.createElement('div');
      cell.style.cssText = 'min-height:34px;border:1px solid #1a2f3d;padding:1px;overflow:hidden';
      /* 每个格位都要是真节点 —— 以前多格货在非原点直接 continue，
       * grid 的子节点数就和 rows×cols 对不上，后面所有格子整体错位。 */
      if (item) {
        var isOrigin = item.x === c && item.y === r;
        cell.style.border = '1px solid ' + (item.contraband ? '#ff7e8e' : '#79e7ee');
        cell.style.background = item.contraband ? '#2a1620' : '#12293a';
        if (isOrigin) {
          var nm = doc.createElement('div');
          nm.textContent = (item.icon || '📦') + (item.contraband ? ' ⚠' : '');
          nm.style.cssText = 'font-size:11px;color:#e6eef5;text-align:center';
          cell.appendChild(nm);
        }
        (function (captured, target) {
          target.addEventListener('click', function () { self.onSelect(captured.id); });
        })(item, cell);
      }
      grid.appendChild(cell);
    }
  }

  /* 详情 */
  var d = this.detail;
  d.innerHTML = '';
  var sel = (data.cells || []).filter(function (x) { return x.id === self.selectedId; })[0];
  if (!sel) {
    var hint = doc.createElement('div');
    hint.textContent = '点击仓库中的物品查看详情';
    hint.style.cssText = 'font-size:12px;color:#557383';
    d.appendChild(hint);
    return;
  }
  var title = doc.createElement('div');
  title.textContent = (sel.icon || '📦') + ' ' + (sel.name || '货物');
  title.style.cssText = 'font-size:15px;font-weight:bold;color:#79e7ee';
  d.appendChild(title);

  var info = doc.createElement('div');
  info.textContent = '品质 ' + (sel.quality || '?') + ' · ' + (sel.type || '');
  info.style.cssText = 'font-size:12px;color:#9bb0c1';
  d.appendChild(info);
};

GridScreen.prototype.onSelect = function (id) {
  this.selectedId = id;
  var entry = this.game.uiData.renderGrid;
  if (entry && entry.cb && entry.cb.onSelect) entry.cb.onSelect(id);
  this.refresh();
};

/* ══ 商旅队列 ═══════════════════════════════════════════════ */

function QueueScreen(game) {
  this.game = game;
  this.doc = game.doc;
}

QueueScreen.prototype.build = function () {
  var doc = this.doc;
  var self = this;
  var root = doc.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:column;padding:8px;gap:8px';

  var list = doc.createElement('div');
  list.id = 'mg-queue';
  list.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:0';
  root.appendChild(list);
  this.list = list;

  return root;
};

QueueScreen.prototype.refresh = function () {
  var entry = this.game.uiData.renderNpcQueue;
  if (!entry) return;
  var data = entry.data;
  if (!data) return;
  var doc = this.doc;
  var self = this;
  var list = this.list;
  list.innerHTML = '';

  var npcs = data.npcs || [];
  if (!npcs.length) {
    var empty = doc.createElement('div');
    empty.textContent = '今天还没有商旅到来。';
    empty.style.cssText = 'font-size:12px;color:#557383';
    list.appendChild(empty);
    return;
  }

  npcs.forEach(function (npc) {
    var row = doc.createElement('div');
    row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;' +
      'padding:10px;border:1px solid #1e3a4a;border-radius:10px;background:#0d1a26';
    var left = doc.createElement('div');
    left.textContent = (npc.icon || '🧭') + ' ' + (npc.name || '商旅');
    left.style.cssText = 'font-size:14px;color:#e6eef5';
    var right = doc.createElement('div');
    right.textContent = npc.worldName || '';
    right.style.cssText = 'font-size:11px;color:#9bb0c1';
    row.appendChild(left);
    row.appendChild(right);
    (function (captured, target) {
      target.addEventListener('click', function () { self.onServe(captured.id); });
    })(npc, row);
    list.appendChild(row);
  });
};

QueueScreen.prototype.onServe = function (id) {
  var entry = this.game.uiData.renderNpcQueue;
  if (entry && entry.cb && entry.cb.onSelect) entry.cb.onSelect(id);
};

/* ══ 议价（柜台） ═══════════════════════════════════════════ */

function CounterScreen(game) {
  this.game = game;
  this.doc = game.doc;
}

CounterScreen.prototype.build = function () {
  var doc = this.doc;
  var root = doc.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:column;padding:10px;gap:10px';
  root.id = 'mg-counter';
  this.root = root;
  return root;
};

CounterScreen.prototype.refresh = function () {
  var entry = this.game.uiData.renderCounter;
  if (!entry) return;
  var data = entry.data;
  if (!data) return;
  var doc = this.doc;
  var root = this.root;
  var self = this;
  root.innerHTML = '';

  if (!data.npc) {
    var empty = doc.createElement('div');
    empty.textContent = '柜台前没有人。';
    empty.style.cssText = 'font-size:13px;color:#557383';
    root.appendChild(empty);
    return;
  }

  var head = doc.createElement('div');
  head.textContent = (data.npc.icon || '🧭') + ' ' + (data.npc.name || '商旅');
  head.style.cssText = 'font-size:16px;font-weight:bold;color:#79e7ee';
  root.appendChild(head);

  /* 对方的开价 */
  (data.offers || []).forEach(function (offer) {
    var row = doc.createElement('div');
    row.style.cssText = 'display:flex;justify-content:space-between;padding:10px;' +
      'border:1px solid #1e3a4a;border-radius:10px;background:#0d1a26';
    var l = doc.createElement('div');
    l.textContent = (offer.icon || '📦') + ' ' + (offer.name || '货物');
    l.style.cssText = 'font-size:13px;color:#e6eef5';
    var r = doc.createElement('div');
    r.textContent = '¤ ' + (offer.price || 0);
    r.style.cssText = 'font-size:14px;font-weight:bold;color:#ffc867';
    row.appendChild(l);
    row.appendChild(r);
    (function (captured, target) {
      target.addEventListener('click', function () { self.onOffer(captured); });
    })(offer, row);
    root.appendChild(row);
  });

  /* 玩家的操作 */
  var acts = doc.createElement('div');
  acts.style.cssText = 'display:flex;flex-direction:column;gap:8px;padding:0';
  root.appendChild(acts);

  var accept = doc.createElement('button');
  accept.textContent = '成交';
  accept.style.cssText = 'display:block;width:100%;height:46px;font-size:15px;font-weight:bold;' +
    'color:#0b1420;background:#79e7ee;border-radius:10px;text-align:center';
  accept.addEventListener('click', function () { self.onAction('accept'); });
  acts.appendChild(accept);

  var decline = doc.createElement('button');
  decline.textContent = '拒绝';
  decline.style.cssText = 'display:block;width:100%;height:42px;font-size:14px;color:#9bb0c1;' +
    'background:#0d1a26;border:1px solid #1e3a4a;border-radius:10px;text-align:center';
  decline.addEventListener('click', function () { self.onAction('decline'); });
  acts.appendChild(decline);

  if (data.canInspect) {
    var inspect = doc.createElement('button');
    inspect.textContent = '鉴定一下';
    inspect.style.cssText = 'display:block;width:100%;height:42px;font-size:14px;color:#ffc867;' +
      'background:#0d1a26;border:1px solid #ffc867;border-radius:10px;text-align:center';
    inspect.addEventListener('click', function () { self.onAction('inspect'); });
    acts.appendChild(inspect);
  }
};

CounterScreen.prototype.onOffer = function (offer) {
  var entry = this.game.uiData.renderCounter;
  if (entry && entry.cb && entry.cb.onPick) entry.cb.onPick(offer);
};

CounterScreen.prototype.onAction = function (action) {
  var entry = this.game.uiData.renderCounter;
  if (entry && entry.cb && entry.cb[action]) entry.cb[action]();
};

/* ══ 顶栏 ═══════════════════════════════════════════════════ */

function TopBar(game) {
  this.game = game;
  this.doc = game.doc;
}

TopBar.prototype.build = function () {
  var doc = this.doc;
  var root = doc.createElement('div');
  root.style.cssText = 'display:flex;justify-content:space-between;align-items:center;' +
    'padding:10px 12px;background:#0d1a26;border-bottom:1px solid #1e3a4a';

  var left = doc.createElement('div');
  left.id = 'mg-stat-day';
  left.style.cssText = 'font-size:13px;color:#e6eef5';
  root.appendChild(left);

  var right = doc.createElement('div');
  right.id = 'mg-stat-cash';
  right.style.cssText = 'font-size:13px;font-weight:bold;color:#ffc867';
  root.appendChild(right);

  this.left = left;
  this.right = right;
  return root;
};

TopBar.prototype.refresh = function () {
  var st = this.game.state;
  if (!st) return;
  this.left.textContent = '第 ' + st.day + ' 天' +
    (st.week ? ' · 第 ' + st.week + ' 周' : '');
  /* 余额标出冻结款（对齐浏览器版）：出价领先期间那笔钱不能再花，
   * 只显示全额会让玩家高估可用资金。
   * 冻结额的口径和 shop 内部一致：只有玩家领先且拍卖未结束时才算。 */
  var auc = st.auction;
  var escrow = (auc && !auc.done && auc.currentLeader === 'player')
    ? Math.max(0, Number(auc.currentBid) || 0) : 0;
  var gold = st.gold || 0;
  this.right.textContent = escrow > 0
    ? '¤ ' + (gold - escrow).toLocaleString() + '（¤' + escrow.toLocaleString() + ' 冻结）'
    : '¤ ' + gold.toLocaleString();
};

/* ══ 结算 ═══════════════════════════════════════════════════ */

function DayEndScreen(game) {
  this.game = game;
  this.doc = game.doc;
}

DayEndScreen.prototype.build = function () {
  var doc = this.doc;
  var self = this;
  var root = doc.createElement('div');
  root.style.cssText = 'display:flex;flex-direction:column;padding:12px;gap:10px';

  var title = doc.createElement('div');
  title.textContent = '今天收工';
  title.style.cssText = 'font-size:20px;font-weight:bold;color:#79e7ee;text-align:center';
  root.appendChild(title);

  var log = doc.createElement('div');
  log.id = 'mg-daylog';
  log.style.cssText = 'display:flex;flex-direction:column;gap:4px;padding:0';
  root.appendChild(log);
  this.log = log;

  var next = doc.createElement('button');
  next.textContent = '回到仓库';
  next.style.cssText = 'display:block;width:100%;height:50px;font-size:16px;font-weight:bold;' +
    'color:#0b1420;background:#79e7ee;border-radius:12px;text-align:center';
  next.addEventListener('click', function () { self.onNext(); });
  root.appendChild(next);
  this.nextBtn = next;

  return root;
};

DayEndScreen.prototype.refresh = function () {
  var doc = this.doc;
  var log = this.log;
  log.innerHTML = '';
  /* 第几天要在这里写：build 时 endDay 已经推进过，按 build 时的值拼
   * 「开始第 N+1 天」会多算一天。 */
  var st = this.game.state;
  if (this.nextBtn && st) this.nextBtn.textContent = '回到仓库（现在是第 ' + st.day + ' 天）';
  var entry = this.game.uiData.renderEventLog;
  var events = (entry && entry.data && entry.data.events) || [];
  if (!events.length) {
    var e = doc.createElement('div');
    e.textContent = '今天没有发生什么特别的事。';
    e.style.cssText = 'font-size:12px;color:#557383';
    log.appendChild(e);
    return;
  }
  events.slice(-20).forEach(function (ev) {
    var row = doc.createElement('div');
    row.textContent = '· ' + (ev.text || ev.label || '');
    row.style.cssText = 'font-size:12px;color:#9bb0c1';
    log.appendChild(row);
  });
};

DayEndScreen.prototype.onNext = function () {
  /* 对齐浏览器版：结算屏只是「看今天」，确认后回到主界面，
   * 而不是再触发一次 endDay（那会凭空多推一天）。 */
  this.game.goScreen('grid');
};

module.exports = {
  THEME: THEME,
  MenuScreen: MenuScreen,
  GridScreen: GridScreen,
  QueueScreen: QueueScreen,
  CounterScreen: CounterScreen,
  TopBar: TopBar,
  DayEndScreen: DayEndScreen
};
