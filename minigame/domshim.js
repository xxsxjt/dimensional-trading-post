/* DOM 替身 —— 让 shop.js 一行不改地跑在微信小游戏上
 * ─────────────────────────────────────────────────────────────
 *
 * 【为什么需要它】
 *   shop.js 有 11900 行，其中只有 13 个函数碰 DOM（1662 行），
 *   而且全是**单向输出**：拿到数据 → 交给 UI.renderXxx()。
 *   它对 DOM 的**读取**只有一处（document.querySelector）。
 *
 *   所以不必改它 —— 只要给它一个「说得懂它那几句话」的替身。
 *   本文件就是这个替身。
 *
 * 【它不是什么】
 *   它不是浏览器 DOM 的复刻。它只实现 shop.js 真正用到的那 dozen 个方法，
 *   而且把它们翻译成**绘制意图**（面板树 + 可点区域），
 *   由 ui-canvas.js 负责把这棵树画到 canvas 上。
 *
 * 【节点模型】
 *   节点是一棵普通的对象树：
 *     · tag        标签名（只用来区分语义，不参与布局）
 *     · children   子节点
 *     · text       文本内容
 *     · style      解析出来的样式（color / bg / fontSize / display / ...）
 *     · onClick    点击回调
 *     · attrs      全部属性
 *   替身不做真正的排版 —— 布局在 ui-canvas.js 里手算。
 */

/* ══ 样式解析 ═══════════════════════════════════════════════
 *
 * shop.js 大量使用 `el.style.cssText = '...'` 这种写法，
 * 里面塞的是完整的 CSS 声明串。我们只需要挑出**画得出来**的那几条。
 */

var STYLE_KEYS = ['color', 'background', 'background-color', 'font-size', 'font-weight',
  'text-align', 'padding', 'margin', 'border', 'border-radius', 'border-color',
  'display', 'flex-direction', 'justify-content', 'align-items', 'gap',
  'width', 'max-width', 'height', 'min-height', 'line-height', 'flex', 'flex-grow',
  'overflow', 'position', 'inset', 'z-index', 'white-space', 'text-decoration'];

/* CSS 自定义属性（--wl-cols 之类）也要留着。
 * 仓库的仓库格子就是靠 `--wl-cols` 告诉布局「一共几列」的 ——
 * 过滤掉它，grid 就退化成单列。
 * 自定义属性的值是**原样**保留的（不解析单位），因为它们的含义由用的人定。 */
var CUSTOM_PROP = /^--/;

function parseCssText(text) {
  var out = {};
  if (!text) return out;
  var parts = String(text).split(';');
  for (var i = 0; i < parts.length; i++) {
    var chunk = parts[i];
    var idx = chunk.indexOf(':');
    if (idx < 0) continue;
    var key = chunk.slice(0, idx).trim().toLowerCase();
    var val = chunk.slice(idx + 1).trim();
    if (!key || !val) continue;
    if (CUSTOM_PROP.test(key)) { out[key] = val; continue; }
    if (STYLE_KEYS.indexOf(key) >= 0) out[key] = val;
  }
  return out;
}

/* ══ style ═══════════════════════════════════════════════════
 *
 * shop.js 大量用两种写法：
 *   el.style.cssText = 'color:#fff;font-size:12px;display:flex'
 *   el.style.flex = '1'
 * 所以 style 必须是个**能拦写入**的对象 ——
 * cssText 写入时要解析成一条条声明，单条属性写入时要并进去。
 */

function ShimStyle(node) {
  Object.defineProperty(this, '_node', { value: node, enumerable: false });
  Object.defineProperty(this, '_decl', { value: {}, enumerable: false, writable: true });
}

ShimStyle.prototype._set = function (key, value) {
  this._decl[key] = value;
  this._node._styleDecl = this._decl;
};

Object.defineProperty(ShimStyle.prototype, 'cssText', {
  get: function () {
    return Object.keys(this._decl).map(function (k) { return k + ':' + this._decl[k]; }, this).join(';');
  },
  set: function (text) {
    this._decl = parseCssText(text);
    this._node._styleDecl = this._decl;
  }
});

/* 代理任意属性名的写入 */
['color', 'background', 'backgroundColor', 'fontSize', 'fontWeight', 'display',
 'flexDirection', 'justifyContent', 'alignItems', 'gap', 'width', 'maxWidth',
 'height', 'minHeight', 'padding', 'margin', 'border', 'borderRadius', 'lineHeight',
 'flex', 'flexGrow', 'textAlign', 'position', 'zIndex', 'overflow', 'whiteSpace',
 'textDecoration', 'inset', 'top', 'left', 'right', 'bottom'].forEach(function (prop) {
  var cssName = prop.replace(/[A-Z]/g, function (c) { return '-' + c.toLowerCase(); });
  Object.defineProperty(ShimStyle.prototype, prop, {
    get: function () { return this._decl[cssName]; },
    set: function (v) { this._set(cssName, v); },
    enumerable: false,
    configurable: true
  });
});

/* ══ 节点 ═══════════════════════════════════════════════════ */

function ShimNode(tag, doc) {
  this.tag = (tag || 'div').toLowerCase();
  this.doc = doc;
  this.children = [];
  this.parentNode = null;
  this.text = '';
  this._styleDecl = {};
  this.style = new ShimStyle(this);
  this.attrs = {};
  this.onClick = null;
  this.onTouch = null;
  this.id = '';
  this.className = '';
  this.dataset = {};
  this.disabled = false;
  this.hidden = false;
  /* 布局期算出来的矩形（由 ui-canvas.js 填） */
  this.rect = null;
}

/* innerHTML 的极简解析：只认 <tag>、</tag>、文本、&amp; 等实体。 */
ShimNode.prototype.setInnerHTML = function (html) {
  this.children = [];
  this.text = '';
  var s = String(html == null ? '' : html);
  var re = /<\s*(\/)?\s*([a-zA-Z][\w-]*)([^>]*)>/g;
  var stack = [this];
  var last = 0;
  var m;
  while ((m = re.exec(s))) {
    /* m[0] 之前的纯文本 */
    var chunk = s.slice(last, m.index);
    if (chunk.trim()) stack[stack.length - 1].text += decodeEntities(chunk);
    last = re.lastIndex;
    if (m[1]) {
      /* 闭合标签：弹到匹配的父节点 */
      if (stack.length > 1) stack.pop();
    } else {
      var child = new ShimNode(m[2], this.doc);
      var attrRe = /([\w-]+)\s*=\s*"([^"]*)"|([\w-]+)\s*=\s*'([^']*)'/g;
      var am;
      while ((am = attrRe.exec(m[3]))) {
        var k = (am[1] || am[3]).toLowerCase();
        var v = (am[2] !== undefined ? am[2] : am[4]);
        child.attrs[k] = v;
        if (k === 'class') child.className = v;
        if (k === 'id') child.id = v;
      }
      stack[stack.length - 1].children.push(child);
      child.parentNode = stack[stack.length - 1];
      /* 自闭合标签不压栈 */
      if (!/\/\s*$/.test(m[3])) stack.push(child);
    }
  }
  var tail = s.slice(last);
  if (tail.trim()) stack[stack.length - 1].text += decodeEntities(tail);
};

function decodeEntities(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}

/* 追加子节点 */
ShimNode.prototype.appendChild = function (child) {
  if (!child) return child;
  if (child.parentNode) child.parentNode.removeChild(child);
  this.children.push(child);
  child.parentNode = this;
  this.doc._register(child);
  return child;
};

ShimNode.prototype.removeChild = function (child) {
  var i = this.children.indexOf(child);
  if (i >= 0) this.children.splice(i, 1);
  child.parentNode = null;
  return child;
};

ShimNode.prototype.insertBefore = function (child, ref) {
  if (!child) return child;
  if (child.parentNode) child.parentNode.removeChild(child);
  var i = ref ? this.children.indexOf(ref) : -1;
  if (i < 0) this.children.push(child);
  else this.children.splice(i, 0, child);
  child.parentNode = this;
  this.doc._register(child);
  return child;
};

ShimNode.prototype.replaceChild = function (newChild, oldChild) {
  var i = this.children.indexOf(oldChild);
  if (i < 0) return oldChild;
  if (newChild.parentNode) newChild.parentNode.removeChild(newChild);
  this.children[i] = newChild;
  newChild.parentNode = this;
  oldChild.parentNode = null;
  this.doc._register(newChild);
  return oldChild;
};

ShimNode.prototype.remove = function () {
  if (this.parentNode) this.parentNode.removeChild(this);
  this.doc._unregister(this);
};

ShimNode.prototype.setAttribute = function (k, v) {
  this.attrs[k] = String(v);
  if (k === 'class') this.className = String(v);
  if (k === 'id') this.id = String(v);
};

ShimNode.prototype.getAttribute = function (k) {
  if (k === 'class') return this.className || null;
  if (k === 'id') return this.id || null;
  return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
};

ShimNode.prototype.removeAttribute = function (k) { delete this.attrs[k]; };
ShimNode.prototype.hasAttribute = function (k) {
  return Object.prototype.hasOwnProperty.call(this.attrs, k);
};

/* 事件：小游戏没有 click，只有 touch。
 * 这里把 addEventListener('click') 记成**可点区域**，
 * 由 ui-canvas.js 在触摸抬起且命中时回调。 */
ShimNode.prototype.addEventListener = function (type, cb) {
  if (type === 'click') { this.onClick = cb; return; }
  if (type === 'touchend') { this.onTouch = cb; return; }
  this.doc._listeners.push({ node: this, type: type, cb: cb });
};

ShimNode.prototype.removeEventListener = function (type, cb) {
  if (type === 'click') { if (this.onClick === cb) this.onClick = null; return; }
  var l = this.doc._listeners;
  for (var i = l.length - 1; i >= 0; i--) {
    if (l[i].node === this && l[i].type === type && l[i].cb === cb) l.splice(i, 1);
  }
};

ShimNode.prototype.dispatchEvent = function (ev) {
  if (this.onClick && ev && ev.type === 'click') this.onClick(ev);
};

ShimNode.prototype.focus = function () {};
ShimNode.prototype.blur = function () {};
ShimNode.prototype.click = function () { if (this.onClick) this.onClick({ type: 'click', target: this }); };
ShimNode.prototype.getBoundingClientRect = function () {
  return this.rect || { x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
};

ShimNode.prototype.querySelector = function (sel) {
  return this.doc._query(this, sel, true);
};
ShimNode.prototype.querySelectorAll = function (sel) {
  var out = [];
  this.doc._queryAll(this, sel, out);
  return out;
};

/* textContent 的语义必须和真实 DOM 一致。
 *
 * 真实 DOM 里，元素的 textContent = **自身文本节点 + 所有后代的文本**。
 * 所以 `el.textContent='前'` 之后再 appendChild 一个 '后' 的子节点，
 * 读回来是 '前后'，不是 '后'。
 *
 * 【为什么这条重要】
 *   shop.js 到处用 `el.textContent = '...'`，
 *   而 ui.js 用 `el.textContent` 读回内容做断言。
 *   语义偏了，浏览器版和小游戏版就会给出不同的答案。
 */
Object.defineProperty(ShimNode.prototype, 'textContent', {
  get: function () {
    var own = this.text || '';
    if (!this.children.length) return own;
    var kids = '';
    for (var i = 0; i < this.children.length; i++) kids += this.children[i].textContent;
    return own + kids;
  },
  set: function (v) {
    /* 真实 DOM：写 textContent 会**删掉所有子节点** */
    for (var i = 0; i < this.children.length; i++) this.children[i].parentNode = null;
    this.children = [];
    this.text = (v == null ? '' : String(v));
  }
});

Object.defineProperty(ShimNode.prototype, 'innerHTML', {
  get: function () { return this.text; },
  set: function (v) { this.setInnerHTML(v); }
});

Object.defineProperty(ShimNode.prototype, 'classList', {
  get: function () {
    var self = this;
    var list = (this.className || '').split(/\s+/).filter(Boolean);
    return {
      add: function (v) { if (list.indexOf(v) < 0) list.push(v); self.className = list.join(' '); },
      remove: function (v) { var i = list.indexOf(v); if (i >= 0) list.splice(i, 1); self.className = list.join(' '); },
      contains: function (v) { return list.indexOf(v) >= 0; },
      toggle: function (v, force) {
        var on = force == null ? list.indexOf(v) < 0 : !!force;
        if (on) { if (list.indexOf(v) < 0) list.push(v); }
        else { var i = list.indexOf(v); if (i >= 0) list.splice(i, 1); }
        self.className = list.join(' ');
        return on;
      }
    };
  }
});

/* ══ document ════════════════════════════════════════════════ */

function ShimDocument() {
  this._nodes = {};          // id → node
  this._listeners = [];
  this.body = new ShimNode('body', this);
  this.head = new ShimNode('head', this);
  this._register(this.body);
}

ShimDocument.prototype.createElement = function (tag) {
  return new ShimNode(tag, this);
};

ShimDocument.prototype.createTextNode = function (text) {
  var n = new ShimNode('#text', this);
  n.text = String(text == null ? '' : text);
  return n;
};

ShimDocument.prototype.getElementById = function (id) {
  if (!this._nodes[id]) {
    var n = new ShimNode('div', this);
    n.id = id;
    this._nodes[id] = n;
    this._register(n);
  }
  return this._nodes[id];
};

ShimDocument.prototype.querySelector = function (sel) {
  return this._query(this.body, sel, true);
};
ShimDocument.prototype.querySelectorAll = function (sel) {
  var out = [];
  this._queryAll(this.body, sel, out);
  return out;
};

ShimDocument.prototype.addEventListener = function (type, cb) {
  this._listeners.push({ node: null, type: type, cb: cb });
};
ShimDocument.prototype.removeEventListener = function (type, cb) {
  var l = this._listeners;
  for (var i = l.length - 1; i >= 0; i--) {
    if (l[i].type === type && l[i].cb === cb) l.splice(i, 1);
  }
};

/* 把节点登记到 id 表（getElementById 能找到） */
ShimDocument.prototype._register = function (node) {
  if (node.id) this._nodes[node.id] = node;
  for (var i = 0; i < node.children.length; i++) this._register(node.children[i]);
};
ShimDocument.prototype._unregister = function (node) {
  if (node.id && this._nodes[node.id] === node) delete this._nodes[node.id];
  for (var i = 0; i < node.children.length; i++) this._unregister(node.children[i]);
};

/* 支持 '#id' 与 '[data-x="y"]' 两种选择器 —— shop.js 只用这两种。 */
ShimDocument.prototype._query = function (root, sel, first) {
  var out = [];
  this._queryAll(root, sel, out);
  return first ? (out[0] || null) : out;
};
ShimDocument.prototype._queryAll = function (root, sel, out) {
  var m = /^#([\w-]+)$/.exec(sel);
  if (m) {
    walk(root, function (n) { if (n.id === m[1]) out.push(n); });
    return;
  }
  m = /^\[data-([\w-]+)=["']?([^"'\]]*)["']?\]$/.exec(sel);
  if (m) {
    var key = m[1], val = m[2];
    walk(root, function (n) {
      if (n.dataset && n.dataset[key] === val) out.push(n);
      if (n.getAttribute('data-' + key) === val) out.push(n);
    });
  }
};
function walk(node, fn) {
  for (var i = 0; i < node.children.length; i++) {
    fn(node.children[i]);
    walk(node.children[i], fn);
  }
}

/* ══ 导出 ═══════════════════════════════════════════════════ */

module.exports = {
  ShimNode: ShimNode,
  ShimDocument: ShimDocument,
  parseCssText: parseCssText,
  decodeEntities: decodeEntities
};
