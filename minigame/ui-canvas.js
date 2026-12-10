/* canvas UI 层 —— 把 DOM 替身的节点树画到 canvas 上
 * ─────────────────────────────────────────────────────────────
 *
 * 【职责】
 *   1. 布局：对节点树做一次手算布局，给每个节点填 rect
 *   2. 绘制：把 rect + 样式画出来（填充、边框、文字、图片）
 *   3. 命中：触摸落在哪个可点节点上
 *
 * 【支持到什么程度】
 *   只支持这个游戏实际用到的布局：
 *     · display:flex   —— row / column，gap，justify-content，align-items
 *     · display:grid   —— 等分列（grid-column / grid-row 的 span）
 *     · 默认（block）  —— 纵向流式
 *     · position:fixed —— 相对视口定位（弹窗用）
 *   不做通用排版引擎 —— 遇到不认识的声明，**忽略**而不是报错。
 *   因为「画不出来」和「崩溃」之间，忽略永远是对的选择。
 */

/* ══ 颜色 ═══════════════════════════════════════════════════ */

function parseColor(c) {
  if (!c) return null;
  c = String(c).trim();
  if (c === 'transparent' || c === 'none') return null;
  var m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c);
  if (m) {
    var h = m[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var r = parseInt(h.slice(0, 2), 16);
    var g = parseInt(h.slice(2, 4), 16);
    var b = parseInt(h.slice(4, 6), 16);
    var a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r: r, g: g, b: b, a: a };
  }
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(c);
  if (m) {
    return {
      r: Math.round(Number(m[1])), g: Math.round(Number(m[2])), b: Math.round(Number(m[3])),
      a: m[4] != null ? Number(m[4]) : 1
    };
  }
  /* 命名色 —— 只列游戏里真的用到的 */
  var named = {
    white: [255, 255, 255], black: [0, 0, 0], red: [255, 0, 0],
    green: [0, 128, 0], blue: [0, 0, 255], gray: [128, 128, 128],
    grey: [128, 128, 128], orange: [255, 165, 0], yellow: [255, 255, 0],
    purple: [128, 0, 128], silver: [192, 192, 192], gold: [255, 215, 0]
  };
  var n = named[c.toLowerCase()];
  return n ? { r: n[0], g: n[1], b: n[2], a: 1 } : null;
}

function rgba(col, alpha) {
  return 'rgba(' + col.r + ',' + col.g + ',' + col.b + ',' + (alpha == null ? col.a : alpha) + ')';
}

/* ══ 尺寸 ═══════════════════════════════════════════════════ */

function parseLength(v, basis) {
  if (v == null || v === '') return null;
  v = String(v).trim();
  var m = /^(-?[\d.]+)px$/.exec(v);
  if (m) return Number(m[1]);
  m = /^(-?[\d.]+)%$/.exec(v);
  if (m) return basis * Number(m[1]) / 100;
  m = /^(-?[\d.]+)$/.exec(v);
  if (m) return Number(m[1]);
  return null;
}

/* 把四条边拆成 {top,right,bottom,left}。
 * 注意：返回的必须是**对象** —— 布局引擎到处用 .top / .left 访问，
 * 返回数组的话每次访问都是 undefined，所有坐标会变成 NaN。 */
function pad4(v) {
  if (!v) return { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    top: parseLength(v.top, 0) || 0,
    right: parseLength(v.right, 0) || 0,
    bottom: parseLength(v.bottom, 0) || 0,
    left: parseLength(v.left, 0) || 0
  };
}

/* 把 'padding:4px 8px' / 'margin:2px' 拆成四边 */
function parseBox(v) {
  if (!v) return null;
  var parts = String(v).trim().split(/\s+/);
  if (!parts.length) return null;
  var n = parts.map(function (p) { return parseLength(p, 0) || 0; });
  if (n.length === 1) return { top: n[0], right: n[0], bottom: n[0], left: n[0] };
  if (n.length === 2) return { top: n[0], right: n[1], bottom: n[0], left: n[1] };
  if (n.length === 3) return { top: n[0], right: n[1], bottom: n[2], left: n[1] };
  return { top: n[0], right: n[1], bottom: n[2], left: n[3] };
}

/* ══ 布局引擎 ═══════════════════════════════════════════════ */

function LayoutEngine(ctx, opts) {
  this.ctx = ctx;
  this.opts = opts || {};
  this.defaultFontSize = this.opts.defaultFontSize || 13;
  this.lineHeightRatio = this.opts.lineHeightRatio || 1.45;
  /* grid 行的最小高度 —— 没有它，空格子会让整行塌掉 */
  this.minRowHeight = this.opts.minRowHeight != null ? this.opts.minRowHeight : 32;
}

LayoutEngine.prototype.styleOf = function (node) {
  return node._styleDecl || {};
};

/* 节点的 display */
LayoutEngine.prototype.displayOf = function (node) {
  var s = this.styleOf(node);
  return (s.display || 'block').toLowerCase();
};

/* 量一段文字的高度 */
LayoutEngine.prototype.measureText = function (text, fontSize, maxWidth) {
  var ctx = this.ctx;
  ctx.save();
  ctx.font = fontSize + 'px sans-serif';
  var w = ctx.measureText(text).width;
  ctx.restore();
  return { width: w, height: fontSize * this.lineHeightRatio };
};

/* 节点的固有宽度（内容撑开时） */
LayoutEngine.prototype.intrinsicWidth = function (node) {
  var s = this.styleOf(node);
  var w = parseLength(s.width, this.opts.width || 375);
  if (w != null) return w;
  if (s.maxWidth) {
    var mw = parseLength(s.maxWidth, this.opts.width || 375);
    if (mw != null) return mw;
  }
  /* 内容宽度：文字 + 内边距 */
  var pad = pad4(parseBox(s.padding));
  var text = node.text || '';
  if (text) {
    var fs = parseLength(s['font-size'], this.defaultFontSize) || this.defaultFontSize;
    var t = this.measureText(text, fs);
    return Math.min(t.width + pad.left + pad.right, this.opts.width || 375);
  }
  /* 有子节点就取子节点最大宽 */
  var max = 0;
  for (var i = 0; i < node.children.length; i++) {
    var cw = this.intrinsicWidth(node.children[i]);
    if (cw > max) max = cw;
  }
  return max + pad.left + pad.right;
};

LayoutEngine.prototype.intrinsicHeight = function (node, width) {
  var s = this.styleOf(node);
  var pad = pad4(parseBox(s.padding));
  var disp = this.displayOf(node);
  var inner = Math.max(0, width - pad.left - pad.right);

  var h = 0;
  if (node.text) {
    var fs = parseLength(s['font-size'], this.defaultFontSize) || this.defaultFontSize;
    h += this.measureText(node.text, fs).height;
  }
  if (node.children.length) {
    if (disp === 'flex') {
      var dir = (s['flex-direction'] || 'row').toLowerCase();
      if (dir === 'row') {
        /* 横向：高度取最高的那个子节点 */
        var maxH = 0;
        for (var i = 0; i < node.children.length; i++) {
          var ch = this.intrinsicHeight(node.children[i], inner);
          if (ch > maxH) maxH = ch;
        }
        h += maxH;
      } else {
        for (var j = 0; j < node.children.length; j++) {
          h += this.intrinsicHeight(node.children[j], inner);
        }
      }
    } else if (disp === 'grid') {
      /* grid：等分列 —— 高度按行数算 */
      var cols = this.gridCols(node);
      var rows = Math.ceil(node.children.length / Math.max(1, cols));
      var rowH = 0;
      for (var k = 0; k < node.children.length; k++) {
        var hh = this.intrinsicHeight(node.children[k], inner / Math.max(1, cols));
        if (hh > rowH) rowH = hh;
      }
      h += rowH * rows;
    } else {
      for (var m = 0; m < node.children.length; m++) {
        h += this.intrinsicHeight(node.children[m], inner);
      }
    }
  }
  return h + pad.top + pad.bottom;
};

/* grid 的列数。
 *
 * 优先读容器上的 --wl-cols（仓库的仓库格子就是这么声明列数的）。
 * 注意：自定义属性在替身里存的是**裸值**（'10'），
 * 不是 '--wl-cols:10' —— 因为 parseCssText 已经把键拆开了。
 * 所以这里要两种写法都试。
 */
LayoutEngine.prototype.gridCols = function (node) {
  var s = this.styleOf(node);
  var raw = s['--wl-cols'];
  if (raw == null) {
    /* 兼容 '--wl-cols:10' 混在别的声明里的情况 */
    var m0 = /--wl-cols:\s*(\d+)/.exec(s['--wl-cols'] || '');
    raw = m0 ? m0[1] : null;
  }
  if (raw != null) {
    var n = parseInt(String(raw), 10);
    if (n > 0) return n;
  }
  /* 从子节点的 grid-column 推断。
   * 裸数字（grid-column: 3）和区间写法（grid-column: 3 / span 2）都认，
   * 取起始列的最大值。 */
  var cols = 1;
  for (var i = 0; i < node.children.length; i++) {
    var cm = /grid-column:\s*(\d+)/.exec(this.styleOf(node.children[i])['grid-column'] || '');
    if (cm) {
      var c = Number(cm[1]);
      if (c > cols) cols = c;
    }
  }
  return cols;
};

/* 主入口：给节点分配矩形 */
LayoutEngine.prototype.layout = function (node, x, y, width, height) {
  var s = this.styleOf(node);
  var disp = this.displayOf(node);
  var pad = pad4(parseBox(s.padding));
  var mar = pad4(parseBox(s.margin));

  var x0 = x + mar.left + pad.left;
  var y0 = y + mar.top + pad.top;
  var w = Math.max(0, width - mar.left - mar.right);
  var innerW = Math.max(0, w - pad.left - pad.right);

  /* 显式高度优先于内容高度。
   * 不然的话按钮会被内容撑成一行文字高 —— 玩家看到的就不是设计的那张卡片。 */
  var explicitH = parseLength(s.height, height);
  var explicitHGiven = explicitH != null && !isNaN(explicitH);

  var contentH;
  if (explicitHGiven) {
    contentH = Math.max(0, explicitH - pad.top - pad.bottom);
  } else if (disp === 'flex' && (s['flex-direction'] || 'row').toLowerCase() === 'row') {
    contentH = height != null ? Math.max(0, height - pad.top - pad.bottom) : null;
  } else {
    contentH = this.intrinsicHeight(node, w);
  }
  if (height != null && disp !== 'flex' && !explicitHGiven) {
    contentH = Math.max(contentH, Math.max(0, height - pad.top - pad.bottom));
  }

  node.rect = { x: x0, y: y0, width: innerW, height: contentH == null ? 0 : contentH };

  if (!node.children.length) return node.rect;

  var childY = y0;
  var childX = x0;

  if (disp === 'flex') {
    var dir = (s['flex-direction'] || 'row').toLowerCase();
    var gap = parseLength(s.gap, 0) || 0;
    var justify = (s['justify-content'] || 'flex-start').toLowerCase();
    var align = (s['align-items'] || 'stretch').toLowerCase();

    if (dir === 'row') {
      /* 横向：先量每个子节点想要多宽 */
      var widths = [], total = 0, flexGrowSum = 0;
      for (var i = 0; i < node.children.length; i++) {
        var c = node.children[i];
        var cs = this.styleOf(c);
        var cw = parseLength(cs.width, innerW);
        if (cw == null) cw = this.intrinsicWidth(c);
        var grow = parseLength(cs['flex-grow'], 0) || 0;
        if (!cs.width && grow > 0) cw = 0;    /* 弹性子节点先不算自然宽 */
        widths.push(cw);
        total += cw;
        flexGrowSum += grow;
      }
      var free = innerW - total - gap * (node.children.length - 1);
      if (flexGrowSum > 0 && free > 0) {
        for (var g = 0; g < node.children.length; g++) {
          var gcs = this.styleOf(node.children[g]);
          var ggrow = parseLength(gcs['flex-grow'], 0) || 0;
          if (!gcs.width && ggrow > 0) widths[g] = free * (ggrow / flexGrowSum);
        }
      }
      /* 分配起点 */
      var offset = 0;
      if (justify === 'center') offset = (innerW - (total + gap * (node.children.length - 1))) / 2;
      else if (justify === 'flex-end' || justify === 'end') offset = innerW - (total + gap * (node.children.length - 1));
      else if (justify === 'space-between' && node.children.length > 1) offset = free / (node.children.length - 1);
      else if (justify === 'space-around' && node.children.length > 1) offset = free / (node.children.length * 2);

      childX = x0 + Math.max(0, offset);
      for (var k = 0; k < node.children.length; k++) {
        var ch2 = node.children[k];
        var chH = contentH != null ? contentH : this.intrinsicHeight(ch2, widths[k]);
        var cy = y0;
        if (align === 'center') cy = y0 + (contentH - chH) / 2;
        else if (align === 'flex-end' || align === 'end') cy = y0 + (contentH - chH);
        this.layout(ch2, childX, cy, widths[k], chH);
        childX += widths[k] + gap;
      }
    } else {
      /* 纵向 */
      for (var m = 0; m < node.children.length; m++) {
        var ch3 = node.children[m];
        var ch3s = this.styleOf(ch3);
        var ch3mar = pad4(parseBox(ch3s.margin));
        var ch3w = parseLength(ch3s.width, innerW);
        if (ch3w == null) ch3w = innerW;
        var ch3h = this.intrinsicHeight(ch3, ch3w);
        this.layout(ch3, childX, childY, ch3w, ch3h);
        /* 子节点的 margin-top 由它自己的 layout 内部处理（x0/y0 已经加过），
         * 这里只推进「margin-bottom + gap」，不能再加一遍 margin-top ——
         * 加两遍间距会大一倍。 */
        childY += ch3h + ch3mar.bottom + (parseLength(s.gap, 0) || 0);
      }
    }
  } else if (disp === 'grid') {
    /* 列数由 gridCols 定（--wl-cols 或 grid-column 推断）。
     * 仓库格子是 10 列，屏幕只有 5 列宽时它照样是 10 列 ——
     * 每一格窄一点，但不能把 10 列挤成 5 列，
     * 不然格位坐标（x,y）和画出来的位置就对不上了。 */
    var cols = Math.max(1, this.gridCols(node));
    var cw2 = innerW / cols;
    /* 行高：同一行里最高的那个格子决定。
     * 不这样做的话，每行的高度会各自算自己的 —— 下一行的 y 会飘。 */
    var rowCount = Math.ceil(node.children.length / cols);
      var rowHeights = [];
      for (var r = 0; r < rowCount; r++) {
        var maxH = 0;
        for (var ci = 0; ci < cols; ci++) {
          var idx = r * cols + ci;
          if (idx >= node.children.length) break;
          var chH = this.intrinsicHeight(node.children[idx], cw2);
          if (chH > maxH) maxH = chH;
        }
        /* 空格子（没有文字）的高度是 0 —— 那整行就没有高度，
         * 下一行会贴在上一行上面，格子全叠在一起。
         * 所以给一个下限。 */
        rowHeights.push(Math.max(maxH, this.minRowHeight || 0));
      }
    for (var n = 0; n < node.children.length; n++) {
      var row = Math.floor(n / cols);
      var col = n % cols;
      var gx = x0 + col * cw2;
      var gy = y0;
      for (var rr = 0; rr < row; rr++) gy += rowHeights[rr];
      var cellH = rowHeights[row] || 0;
      this.layout(node.children[n], gx, gy, cw2, cellH);
    }
  } else {
    for (var p = 0; p < node.children.length; p++) {
      var cb2 = node.children[p];
      var cbw = parseLength(this.styleOf(cb2).width, innerW);
      if (cbw == null) cbw = innerW;
      var cbh = this.intrinsicHeight(cb2, cbw);
      this.layout(cb2, childX, childY, cbw, cbh);
      childY += cbh;
    }
  }
  return node.rect;
};

/* ══ 绘制 ═══════════════════════════════════════════════════ */

function Painter(ctx, platform) {
  this.ctx = ctx;
  this.platform = platform;
  this.font = 'sans-serif';
}

Painter.prototype.paint = function (node, offsetX, offsetY) {
  if (!node || node.hidden) return;
  var s = node._styleDecl || {};
  var rect = node.rect;
  if (!rect) return;

  var x = rect.x + (offsetX || 0);
  var y = rect.y + (offsetY || 0);
  var w = rect.width;
  var h = rect.height;
  var ctx = this.ctx;

  var bg = parseColor(s.background || s['background-color']);
  if (bg) {
    ctx.fillStyle = rgba(bg);
    ctx.fillRect(x, y, w, h);
  }

  var border = parseColor(s.border);
  if (border && s.border && /px/.test(s.border)) {
    ctx.strokeStyle = rgba(border);
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  var color = parseColor(s.color) || { r: 230, g: 238, b: 245, a: 1 };
  var fs = parseLength(s['font-size'], 13) || 13;
  var fw = s['font-weight'] === 'bold' || Number(s['font-weight']) >= 700 ? 'bold' : 'normal';

  /* 文字 */
  if (node.text) {
    ctx.save();
    ctx.font = fw + ' ' + fs + 'px sans-serif';
    ctx.fillStyle = rgba(color);
    ctx.textBaseline = 'top';
    var lh = fs * 1.45;
    var maxW = w;
    var lines = [];
    var cur = '';
    for (var i = 0; i < node.text.length; i++) {
      var ch = node.text[i];
      var test = cur + ch;
      if (ctx.measureText(test).width > maxW && cur) {
        lines.push(cur);
        cur = ch;
        if (lines.length >= 6) break;
      } else cur = test;
    }
    if (cur && lines.length < 7) lines.push(cur);
    /* text-align：按钮上写着 text-align:center，不认就永远靠左。 */
    var align = (s['text-align'] || 'left').toLowerCase();
    for (var li = 0; li < lines.length; li++) {
      var lx = x;
      if (align === 'center' || align === 'right' || align === 'end') {
        var lw = ctx.measureText(lines[li]).width;
        lx = align === 'center' ? x + (maxW - lw) / 2 : x + maxW - lw;
      }
      ctx.fillText(lines[li], lx, y + li * lh);
    }
    ctx.restore();
    node.textHeight = lines.length * lh;
  }

  /* 图片：<img> 节点带 src */
  var src = node.attrs && node.attrs.src;
  if (src && this.platform) {
    var img = this.platform.image(src);
    if (img) {
      try {
        ctx.drawImage(img, x, y, w, h > 0 ? h : fs * 1.4);
      } catch (e) { /* 图片没准备好 —— 画不出来就算了 */ }
    }
  }

  /* 子节点 */
  for (var c = 0; c < node.children.length; c++) {
    this.paint(node.children[c], offsetX, offsetY);
  }
};

/* ══ 命中 ═══════════════════════════════════════════════════ */

/* 找到落在 (x,y) 的最深可点节点 */
function hitTest(node, x, y) {
  if (!node || node.hidden || !node.rect) return null;
  var r = node.rect;
  if (x < r.x || x > r.x + r.width || y < r.y || y > r.y + r.height) return null;
  /* 后画的在上层 —— 从后往前找 */
  for (var i = node.children.length - 1; i >= 0; i--) {
    var hit = hitTest(node.children[i], x, y);
    if (hit) return hit;
  }
  return node.onClick ? node : null;
}

/* 收集所有可点节点（画一层半透明提示用） */
function collectClickables(node, out) {
  out = out || [];
  if (!node) return out;
  if (node.onClick) out.push(node);
  for (var i = 0; i < node.children.length; i++) collectClickables(node.children[i], out);
  return out;
}

module.exports = {
  LayoutEngine: LayoutEngine,
  Painter: Painter,
  hitTest: hitTest,
  collectClickables: collectClickables,
  parseColor: parseColor,
  parseLength: parseLength
};
