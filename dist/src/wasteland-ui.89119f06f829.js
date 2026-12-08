/* dimensional-trading-post UI layer · cross-world market console
 * 纯原生 JS IIFE，暴露 window.WastelandUI
 */
(function () {
  'use strict';

  // ── 颜色常量 ────────────────────────────────────────────────
  var PHOSPHOR     = '#79e7ee';
  var PHOSPHOR_DIM = '#557383';
  var AMBER        = '#ffc867';
  var PANEL_BG     = '#0b1420';
  var GRID_BG      = '#0c1925';
  var MUTED        = '#9bb0c1';
  // 商旅立绘：assets/portraits/<role>.png，由 tools/art/index.mjs 汇总到 WL_ART
  function npcArt(npc) {
    var art = window.WL_ART;
    if (!npc || !art) return null;
    return art['npc_' + npc.role] || null;
  }

  function worldForNpc(npc) {
    return window.WastelandNPC&&window.WastelandNPC.worldForNpc
      ? window.WastelandNPC.worldForNpc(npc)
      : (function(){var known=WORLD_VISITORS[npc&&npc.role]||{name:'维度中转站',mark:'◇',color:'#79e7ee'};return{id:npc&&npc.worldId||'',name:npc&&npc.worldName||known.name,mark:npc&&npc.worldMark||known.mark,color:npc&&npc.worldColor||known.color};}());
  }

  /* 缺陷 D58：阵营标签不算「个性」。
   *
   * 阵营（执法派/黑市派/拾荒者群体/势力派系/中立）已经由世界标记
   * 和声望面板体现了，混在个性标签里只会把真正有后果的标签淹掉。
   * 这张表以 NPC.FACTIONS 为准 —— 拿不到就退回一份硬编码的（一样）。 */
  var FACTION_LABEL_SET = (function () {
    var set = {};
    var list = (window.WastelandNPC && window.WastelandNPC.FACTIONS) ||
      ['执法派','黑市派','拾荒者群体','势力派系','中立'];
    for (var i = 0; i < list.length; i++) set[list[i]] = true;
    return set;
  })();
  var WORLD_VISITORS = {
    scavenger: {name:'核爆废土',mark:'☢',color:'#ffc867'},
    trader: {name:'蒸汽帝国',mark:'⚙',color:'#79e7ee'},
    medic: {name:'瘟疫荒原',mark:'✚',color:'#85edbc'},
    informant: {name:'赛博魔法城',mark:'⌘',color:'#bb9bff'},
    collector: {name:'古代帝国集市',mark:'◇',color:'#ffc867'},
    contractor: {name:'凡界集市',mark:'▦',color:'#a7b8ce'}
  };

  // ── 物品类型配置 ──────────────────────────────────────────
  var ITEM_TYPES = {
    weapon:     { icon: '🔫', color: '#ff7e8e', label: '武器'   },
    ammo:       { icon: '💣', color: '#ffb75c', label: '弹药'   },
    food:       { icon: '🥫', color: '#85cda8', label: '食物'   },
    water:      { icon: '💧', color: '#79c7ee', label: '水'     },
    medicine:   { icon: '💊', color: '#bb9bff', label: '药品'   },
    chemical:   { icon: '⚗️', color: '#ff66c4', label: '化学品' },
    metal:      { icon: '⚙️', color: '#d9bd85', label: '金属'   },
    elec:       { icon: '🔋', color: '#79e7ee', label: '电子'   },
    electronic: { icon: '🔋', color: '#79e7ee', label: '电子'   },
    cloth:      { icon: '🧥', color: '#bb9bff', label: '布料'   },
    alcohol:    { icon: '🍶', color: '#ffc867', label: '酒'     },
    tobacco:    { icon: '🚬', color: '#c9a97a', label: '烟草'   },
    drug:       { icon: '💉', color: '#ff718e', label: '针剂'   },
    tool:       { icon: '🔧', color: '#a7b8ce', label: '工具'   },
    junk:       { icon: '📦', color: '#7a8a9a', label: '废品'   },
    contraband: { icon: '⚡', color: '#ff7e8e', label: '违禁品', blink: true },
    fake:       { icon: '🎭', color: '#ff718e', label: '假货'   },
    misc:       { icon: '📋', color: '#7a8fa8', label: '杂项'   },
  };

  // ── 辅助函数 ─────────────────────────────────────────────
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // Display names (purity grades, origins) live in WastelandCore
  function coreName(table, key) {
    var core = window.WastelandCore;
    return core && core[table] ? core[table][key] : null;
  }

  function typeConf(type) {
    var aliases = {material:'metal',tech:'electronic',equipment:'tool',illegal:'contraband'};
    return ITEM_TYPES[aliases[type] || type] || ITEM_TYPES.misc;
  }

  /* ── 违禁品判定（缺陷 D63）──────────────────────────────
   *
   * 判据跟 npc.js 的 _isContraband **必须一致** ——
   * 两边判得不一样，玩家就会遇到「界面上看不出是违禁品，
   * 但执法人员当场拒收」这种没法解释的事。
   *
   * 顺序从便宜到贵：
   *   1. item.contraband —— createItem 现在会下发它（目录标了 / 标签含 illegal）
   *   2. category === 'illegal'
   *   3. tags 含 'illegal'
   *   4. ITEM_TYPES.contraband.blink —— 这个标志以前标了从没被读过，
   *      现在它是判据之一：类型配置说「这一类要闪」，
   *      界面就真的闪，不再是各写各的。
   *
   * 界面上用它做两件事：
   *   · 格子上加违禁警示（闪烁边框 + ⚡ 角标）
   *   · 货架/柜台/详情面板上打「违禁」标签
   */
  function isContraband(item) {
    if (!item) return false;
    /* 缺陷 D66：判据只有一份 —— Core.isContraband。
     *
     * 以前这里自己抄了一份三判据，跟 core / npc / shop 各写各的，
     * 而拍卖箱子的那份（D65）更窄 —— 于是 low 档的开锁工具套装
     * 在仓库里闪红边挂 ⚡，拍卖那会儿却说是「干净箱」。
     *
     * 第 4 条（类型配置说「这一类要闪」）保留在下面：
     * 它不是「是不是违禁品」的判据，而是「要不要闪」的判据。 */
    var core = window.WastelandCore;
    if (core && typeof core.isContraband === 'function') {
      if (core.isContraband(item)) return true;
    } else {
      if (item.contraband === true) return true;
      if (item.category === 'illegal') return true;
      var tags = item.tags || [];
      if (tags.indexOf('illegal') !== -1) return true;
    }
    var conf = typeConf(item.type || item.category);
    return !!(conf && conf.blink);
  }

  /* 违禁警示角标。返回一个 span，调用方决定挂哪儿。 */
  function contrabandBadge(extraClass) {
    return el('span', {
      class: 'wl-inventory-warning wl-inventory-warning--contraband' + (extraClass ? ' ' + extraClass : ''),
      'aria-label': '违禁品', title: '违禁品：执法人员拒收，黑市商人抬价'
    }, '⚡');
  }

  // ── 图标：支持 "img:路径" 与 emoji 两种写法 ──────────────────
  // 美术资源是分批生成的，可能随时缺文件。所以这里一律带兜底：
  // 图片加载失败就换回 emoji，绝不让格子里出现破图。
  function iconNode(icon, fallback, className) {
    var spec = icon || '';
    if (spec.indexOf('img:') === 0) {
      var img = el('img', {
        class: (className ? className + ' ' : '') + 'wl-icon-img',
        src: spec.slice(4),
        alt: '',
        'aria-hidden': 'true',
        loading: 'lazy',
        decoding: 'async',
      });
      // 兜底必须在同一位置替换，不能只藏起来——藏起来格子里就空了
      img.addEventListener('error', function () {
        var span = el('span', {class: className || '', 'aria-hidden': 'true'}, fallback || '📦');
        if (img.parentNode) img.parentNode.replaceChild(span, img);
      });
      return img;
    }
    return el('span', {class: className || '', 'aria-hidden': 'true'}, spec || fallback || '📦');
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'style') node.style.cssText = attrs[k];
        else if (k.startsWith('data-')) node.dataset[k.slice(5)] = attrs[k];
        else node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null) continue;
      if (typeof c === 'string') node.appendChild(document.createTextNode(c));
      else node.appendChild(c);
    }
    return node;
  }

  function on(node, event, fn) { node.addEventListener(event, fn); return node; }

  function ensureStyles() {
    if (document.getElementById('wl-crt-styles')) return;
    var s = document.createElement('style');
    s.id = 'wl-crt-styles';
    s.textContent = [
      '@keyframes wlPhosphorGlow{0%,100%{box-shadow:0 0 6px ' + PHOSPHOR + '88,inset 0 0 4px ' + PHOSPHOR + '22}50%{box-shadow:0 0 12px ' + PHOSPHOR + 'bb,inset 0 0 8px ' + PHOSPHOR + '44}}',
      '@keyframes wlAmberPulse{0%,100%{box-shadow:0 0 6px ' + AMBER + '88}50%{box-shadow:0 0 14px ' + AMBER + 'cc}}',
      '@keyframes wlRedBlink{0%,100%{background:rgba(150,42,62,.22)}50%{background:rgba(255,78,104,.35)}}',
      /* 缺陷 D63：wlContrabandBlink 从这里**搬走**了。
       *
       * 它以前定义在这里，但从来没被任何一条规则引用过 ——
       * 定义了不生效，等于没有。
       * 现在它住在 wasteland-shop.css 里，跟
       * .wl-inventory-cell--contraband / .wl-supply-tag--contraband
       * 是一套的，分开放必然对不上。 */
      '@keyframes wlTickerScroll{0%{transform:translateX(0)}100%{transform:translateX(-50%)}}',
      '.wl-ticker{overflow:hidden;background:' + PANEL_BG + ';border:1px solid ' + PHOSPHOR_DIM + ';border-radius:3px;padding:5px 0;}',
      '.wl-ticker__track{display:inline-block;white-space:nowrap;will-change:transform;}',
      '.wl-ticker__text{padding:0 20px;font:700 12px ui-monospace,monospace;color:' + PHOSPHOR + ';letter-spacing:.05em;}',
      /* 缺陷 D63：prefers-reduced-motion 现在**真的**关掉了违禁品的闪烁。
       * 以前这里写的是 .wl-crt-blink —— 这个 class 从来没挂到任何元素上，
       * 所以「尊重减弱动效」这条承诺是空的。 */
      '@media(prefers-reduced-motion:reduce){.wl-ticker__track{animation:none!important;}.wl-inventory-cell--contraband,.wl-inventory-warning--contraband,.wl-supply-tag--contraband{animation:none!important;}}',
    ].join('');
    document.head.appendChild(s);
  }

  // ── CRT panel base style helper ──────────────────────────
  function crtPanel(style) {
    return 'background:' + PANEL_BG + ';border:1px solid ' + PHOSPHOR_DIM + ';font-family:system-ui,sans-serif;color:#eaf6ff' + ';' + (style || '');
  }

  // Quality dots helper
  function qualityDots(qLvl, size) {
    var s = size || 5;
    var wrap = el('span', {
      style: 'position:absolute;bottom:2px;right:2px;display:flex;gap:2px;',
      'aria-label': '品质 ' + qLvl + '/5',
    });
    for (var i = 1; i <= 5; i++) {
      wrap.appendChild(el('i', {
        style: 'display:inline-block;width:' + s + 'px;height:' + s + 'px;border-radius:50%;' +
          'background:' + (i <= qLvl ? PHOSPHOR : '#263b4a') + ';font-style:normal;',
      }));
    }
    return wrap;
  }

  // ── 1. renderGrid ─────────────────────────────────────────
  function renderGrid(container, gridData, callbacks) {
    var data = gridData || {};
    var cells = data.cells || [];
    var cols = data.cols || 10, rows = data.rows || 8;
    var cb = callbacks || {}, occupied = {};
    cells.forEach(function (item) {
      for (var y = 0; y < (item.h || 1); y++) {
        for (var x = 0; x < (item.w || 1); x++) occupied[(item.x + x) + ',' + (item.y + y)] = item;
      }
    });
    // Every selection rebuilds the whole grid, so note where the keyboard user was standing
    // and which cell currently holds the single tab stop, then restore both afterwards.
    var resumeEl = document.activeElement, resumeId = null, hadFocus = false;
    if (resumeEl && resumeEl.getAttribute && container.contains && container.contains(resumeEl)) {
      hadFocus = true;
      resumeId = resumeEl.getAttribute('data-id') || resumeEl.getAttribute('data-resume');
    }
    var lastTab = container.getAttribute('data-last-tab');
    container.innerHTML = '';
    container.className = 'wl-inventory-grid';
    container.style.cssText = '--wl-cols:' + cols + ';--wl-rows:' + rows + ';';
    var liveIds = {};
    cells.forEach(function (c) { liveIds[c.id] = true; });
    var firstItemId = null, cellMap = {};
    var tabOwner = (data.selectedId && liveIds[data.selectedId] && data.selectedId)
      || (lastTab && liveIds[lastTab] && lastTab)
      || null;
    for (var row = 0; row < rows; row++) {
      for (var col = 0; col < cols; col++) {
        var item = occupied[col + ',' + row];
        if (item && (item.x !== col || item.y !== row)) continue;
        if (item) {
          if (!firstItemId) firstItemId = item.id;
          var color = item.color || typeConf(item.type).color;
          var cell = el('div', {
            class: 'wl-inventory-cell wl-inventory-cell--item' + (data.selectedId === item.id ? ' wl-inventory-cell--selected' : ''),
            draggable: 'true', tabindex: item.id === (tabOwner || firstItemId) ? '0' : '-1', role: 'button', 'data-id': item.id,
            'aria-label': item.name || '货物', 'aria-pressed': String(data.selectedId === item.id),
            style: '--wl-item-color:' + color + ';grid-column:' + (col + 1) + '/span ' + (item.w || 1) + ';grid-row:' + (row + 1) + '/span ' + (item.h || 1) + ';'
          });
          cell.appendChild(iconNode(item.icon, typeConf(item.type).icon, 'wl-inventory-icon'));
          cell.appendChild(el('span', {class:'wl-inventory-name'}, item.name || typeConf(item.type).label));
          /* 缺陷 D41：格子上的 ⚠ 只在**玩家鉴出是假货**时才画。
           * 以前判的是 item.genuine —— 真相白送，玩家长眼睛就能看出真假，
           * 「鉴定」这件事整个不存在。 */
          if (item.appraised && item.appraisal && item.appraisal.verdict === 'fake') {
            cell.appendChild(el('span', {class:'wl-inventory-warning','aria-label':'仿品'}, '⚠'));
          }
          /* 缺陷 D63：违禁品必须在格子上**看得出来**。
           *
           * 以前违禁品跟普通货长得一模一样：同样的图标、同样的颜色、
           * 同样的格子。ITEM_TYPES.contraband.blink 标了却从没被读过，
           * @keyframes wlContrabandBlink 定义了却从没被引用。
           *
           * 于是玩家看到一箱炸药块，看不出它跟一箱废铁有什么区别 ——
           * 直到执法人员当场拒收、黑市商人抬价 1.4 倍，
           * 才知道自己手里的货「不太一样」。
           *
           * 现在违禁品格子上有闪烁的红色边框和 ⚡ 角标，
           * 而且徽标用 ⚡ 而不是 ⚠ —— ⚠ 是「仿品」（玩家查出来的），
           * ⚡ 是「违禁品」（货本身就那样，不是查出来的）。
           * 这两件事不能混。
           */
          if (isContraband(item)) {
            cell.classList.add('wl-inventory-cell--contraband');
            cell.appendChild(contrabandBadge());
          }
          if (item.quality) {
            var q = Math.max(1, Math.min(5, Math.round(item.quality)));
            var dots = el('span', {class:'wl-inventory-quality','aria-label':'品质 ' + q + '/5'});
            for (var qi = 1; qi <= 5; qi++) dots.appendChild(el('i', {class:qi <= q ? 'filled' : ''}));
            cell.appendChild(dots);
          }
          (function (captured, target) {
            on(target, 'click', function () { if (cb.onSelect) cb.onSelect(captured.id); });
            on(target, 'keydown', function (e) {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (cb.onSelect) cb.onSelect(captured.id); return; }
              if (e.key === 'r' || e.key === 'R') { e.preventDefault(); if (cb.onRotate) cb.onRotate(captured.id); return; }
              var step = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
              if (!step) return;
              e.preventDefault();
              // Step one cell at a time in the pressed direction until a real cell is reached.
              var nx = captured.x, ny = captured.y, landing = null;
              while (nx + step[0] >= 0 && ny + step[1] >= 0 && nx + step[0] < cols && ny + step[1] < rows) {
                nx += step[0]; ny += step[1];
                var candidate = cellMap[nx + ',' + ny];
                if (candidate && candidate !== target) { landing = candidate; break; }
              }
              if (!landing) return;
              if (landing.getAttribute('tabindex') === '-1') landing.setAttribute('tabindex', '0');
              container.setAttribute('data-last-tab', landing.getAttribute('data-id') || landing.getAttribute('data-resume') || '');
              landing.focus();
            });
            on(target, 'dragstart', function (e) { e.dataTransfer.setData('text/plain', captured.id); e.dataTransfer.effectAllowed = 'move'; target.style.opacity = '.45'; });
            on(target, 'dragend', function () { target.style.opacity = ''; });
            on(target, 'dragover', function (e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
            on(target, 'drop', function (e) {
              e.preventDefault();
              var moved = e.dataTransfer.getData('text/plain');
              if (!moved || moved === captured.id || !cb.onDrop) return;
              // Occupied target: hand the move to the shop, which finds the nearest free space.
              cb.onDrop({itemId: moved, toX: captured.x, toY: captured.y});
            });
          }(item, cell));
          for (var cy = 0; cy < (item.h || 1); cy++) {
            for (var cx2 = 0; cx2 < (item.w || 1); cx2++) cellMap[(item.x + cx2) + ',' + (item.y + cy)] = cell;
          }
          container.appendChild(cell);
        } else {
          var empty = el('div', {class:'wl-inventory-cell wl-inventory-cell--empty',tabindex:'-1','data-x':col,'data-y':row,'data-resume':'cell-' + col + '-' + row,style:'grid-column:' + (col + 1) + ';grid-row:' + (row + 1) + ';'});
          (function (cx, cy, target) {
            on(target, 'dragover', function (e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; target.classList.add('wl-inventory-cell--dragover'); });
            on(target, 'dragleave', function () { target.classList.remove('wl-inventory-cell--dragover'); });
            on(target, 'drop', function (e) { e.preventDefault(); target.classList.remove('wl-inventory-cell--dragover'); if (cb.onDrop) cb.onDrop({itemId:e.dataTransfer.getData('text/plain'),toX:cx,toY:cy}); });
          }(col, row, empty));
          cellMap[col + ',' + row] = empty;
          container.appendChild(empty);
        }
      }
    }
    // If nothing holds the tab stop yet, hand it to the first free cell.
    var restoreTarget = null;
    for (var ci = 0; ci < (container.children.length || 0); ci++) {
      var child = container.children[ci];
      var key = child.getAttribute('data-id') || child.getAttribute('data-resume') || '';
      if (!tabOwner && !firstItemId && child.getAttribute('data-resume')) child.setAttribute('tabindex', '0');
      if (hadFocus && resumeId && key === resumeId && !restoreTarget) restoreTarget = child;
    }
    if (restoreTarget && restoreTarget.focus) restoreTarget.focus();
  }

  /* 缺陷 D86：把柜台下发的乘数格式化。
   *
   * 这里**不许兜底写死**任何数字 —— 兜底值改了不会跟着 core/npc 变，
   * 于是界面写的 ×0.70 与真实结算的 ×0.65 对不上，
   * 玩家按界面算出来的价是错的（D61 的教训）。
   * 值不可用时就不显示这一句，而不是编一个数字出来。 */
  function _adjustMult(v) {
    var n = Number(v);
    if (!isFinite(n)) return '';
    return '×' + n.toFixed(2);
  }

  /* 缺陷 D86：柜台上**每一件货**受到的按件调整，必须标在这一件上。
   *
   * 以前界面上只有一句笼统的「只收品质 3 以上的货」，
   * 玩家看不出**台面上哪一件**被压了价、压了多少；
   * 而偏好品类那条（+6%）连笼统的那句都没有。
   *
   * 现在逐件标出来：被压价的那一件挂「×0.70」，
   * 对味的那一件挂「×1.06」。
   *
   * 口径来源：柜台状态里的 itemAdjustments（shop 下发），
   * 界面只负责显示，不许自己算 —— 抄一份就会走散（D61 的教训）。 */
  function _counterAdjustBadge(adj) {
    if (!adj || !Array.isArray(adj.notes) || !adj.notes.length) return null;
    var badge = el('div', {class:'wl-counter-adjust'});
    adj.notes.forEach(function (note) {
      var v = Number(note && note.value);
      if (!isFinite(v)) return;
      var tone = (note && note.tone === 'good') ? ' wl-counter-adjust__item--good'
               : (note && note.tone === 'bad') ? ' wl-counter-adjust__item--bad'
               : (note && note.tone === 'warn') ? ' wl-counter-adjust__item--warn' : '';
      badge.appendChild(el('span', {class:'wl-counter-adjust__item' + tone},
        (note.label || '') + ' ×' + v.toFixed(2)));
    });
    return badge;
  }

  /* 柜台槽位的渲染。抽成模块级函数有两个原因：
   *   1. 「没有商旅但柜台上压着货」那一条分支也要渲染槽位 ——
   *      以前它被 early-return 挡在门外，那批货玩家根本看不见。
   *   2. 避免同一份槽位渲染逻辑写两遍，两边迟早会走偏。
   *
   * offset：这一段在完整 slots 数组里的起始下标。
   * 必须传 —— data-slot 和 onSlotDrop 用的都是**全局**下标，
   * 切片之后如果忘了补回来，拖放就会把货放进错误的槽位。
   *
   * adjustments：逐件的按件调整（缺陷 D86），
   * 按 item.id 索引 —— 界面不许自己判断哪一件被压价。 */
  function _counterSlots(slots, cb, offset, adjustments) {
    var base = offset || 0;
    var adjMap = {};
    (Array.isArray(adjustments) ? adjustments : []).forEach(function (a) {
      if (a && a.id) adjMap[a.id] = a;
    });
    var grid = el('div', {class:'wl-counter-slots'});
    for (var index = 0; index < slots.length; index++) {
      (function (slotIdx) {
        var item = slots[slotIdx];
        var globalIdx = base + slotIdx;
        var slot = el('button', {type:'button',class:'wl-counter-slot' + (item ? ' wl-counter-slot--filled' : ''),'data-slot':globalIdx,'aria-label':item ? '取回 ' + item.name : '空柜台位 ' + (globalIdx + 1)});
        slot.appendChild(iconNode(item ? item.icon : '', item ? typeConf(item.type).icon : '+', 'wl-counter-icon'));
        if (item) slot.appendChild(el('small', {}, item.name || '货物'));
        /* 缺陷 D86：按件调整挂在这一件上。 */
        if (item) {
          var badge = _counterAdjustBadge(adjMap[item.id]);
          if (badge) slot.appendChild(badge);
        }
        on(slot, 'click', function () { if (item && cb.onRemoveFromSlot) cb.onRemoveFromSlot(globalIdx); });
        on(slot, 'dragover', function (e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; slot.classList.add('wl-counter-slot--dragover'); });
        on(slot, 'dragleave', function () { slot.classList.remove('wl-counter-slot--dragover'); });
        on(slot, 'drop', function (e) { e.preventDefault(); slot.classList.remove('wl-counter-slot--dragover'); if (cb.onSlotDrop) cb.onSlotDrop({itemId:e.dataTransfer.getData('text/plain'),slotIdx:globalIdx}); });
        grid.appendChild(slot);
      }(index));
    }
    return grid;
  }

  function renderCounter(container, counterState, callbacks) {
    var s = counterState || {}, npc = s.npc || {}, slots = s.slots || [], cb = callbacks || {};
    container.innerHTML = '';
    container.style.cssText = '';
    container.className = 'wl-counter-panel';
    container.appendChild(el('h2', {class:'wl-trade-title'}, '交易柜台'));
    /* 柜台上还压着货，但没有商旅 —— 这批货必须看得见、点得回。
     * 以前这里只要 npcId 是空或者 phase 是 idle 就直接 return，
     * 于是「换界时仓库放不下、货留在柜台上」那批货
     * 既看不见也点不到 —— 玩家完全不知道它们的存在。
     * 现在先把它们渲染出来（附取回按钮），再显示「先接待商旅」的提示。 */
    var heldSlots = slots.filter(Boolean);
    var noNpc = !s.npcId || s.phase === 'idle';
    if (noNpc) {
      if (heldSlots.length) {
        container.appendChild(el('p', {class:'wl-counter-hint'},
          '柜台上还压着 ' + heldSlots.length + ' 件货（暂无商旅）。点击货物可取回仓库。'));
        container.appendChild(_counterSlots(slots, cb, 0, s.itemAdjustments));
      }
      var idle = el('div', {class:'wl-counter-empty'});
      idle.appendChild(el('span', {'aria-hidden':'true'}, '◇'));
      idle.appendChild(el('p', {}, heldSlots.length
        ? '先取回柜台上压着的货，或者接待一位商旅继续谈。'
        : '先接待一位商旅，再点击仓库货物上柜台。'));
      container.appendChild(idle);
      return;
    }
    var visitor = worldForNpc(npc);
    var info = el('div', {class:'wl-counter-person'});
    info.appendChild(el('b', {}, npc.name || '商旅'));
    info.appendChild(el('span', {}, visitor.name + ' · 预算 ¤' + (npc.budget || 0)));
    /* 需求进度（缺陷 D13）。
     * 以前这里只画「想收：材料 ×3」，但出价根本不看数量 ——
     * 玩家看到 ×3，摆 1 件和摆 3 件拿一样的钱。
     * 现在把柜台上的实际件数标出来：材料 2/4。
     * 凑齐整单会拿到批发加成，界面也把这件事说出来。 */
    var demandRows = s.demands || [];
    if (demandRows.length) {
      var wantText = demandRows.map(function (row) {
        var label = typeConf(row.category).label;
        return label + ' ' + row.filled + '/' + row.need;
      }).join(' / ');
      info.appendChild(el('p', {}, '想收：' + wantText));
      /* 达成率（缺陷 D29）：wantRatio 是「按数量加权的达成率」，
       * 界面一直想画一条进度条却没有这个值 —— 那一行注释写着
       * 「界面拿它画进度条」，可这里从来没读过它。
       * 现在把它读出来：玩家能一眼看出自己离凑齐整单还差多少，
       * 而不是只能逐条数「材料 2/4、食品 0/1」。 */
      if (Number.isFinite(s.wantRatio)) {
        var pct = Math.round(Math.max(0, Math.min(1, s.wantRatio)) * 100);
        var meter = el('div', {class:'wl-counter-meter'});
        meter.setAttribute('role', 'progressbar');
        meter.setAttribute('aria-valuemin', '0');
        meter.setAttribute('aria-valuemax', '100');
        meter.setAttribute('aria-valuenow', String(pct));
        var fill = el('i', {class:'wl-counter-meter__fill'});
        fill.style.width = pct + '%';
        meter.appendChild(fill);
        info.appendChild(meter);
        info.appendChild(el('p', {class:'wl-counter-hint'},
          '清单达成率 ' + pct + '%' + (s.bulkMet ? '（已凑齐，含批发加成）' : '')));
      }
      if (s.bulkMet) {
        info.appendChild(el('p', {class:'wl-counter-hint'}, '整单凑齐，出价含批发加成。'));
      }
    } else {
      var wants = (npc.wants || []).map(function (w) { return typeConf(w.category || w).label + (w.qty > 1 ? ' ×' + w.qty : ''); }).join(' / ');
      info.appendChild(el('p', {}, wants ? '想收：' + wants : '没有特别的需求'));
    }
    container.appendChild(info);
    /* 缺陷 D58：柜台面板上也要看得见他的**特征**。
     *
     * 访客列表里已经能看到标签了，但真正谈生意的地方是柜台 ——
     * 这里必须把「他只买套装」「他指定规格」「他今天急着买」
     * 这些**直接决定出价**的事摆出来。
     *
     * 而且要摆成**玩家能据此行动**的话：
     *   · 只买套装 → 「只收整单，没凑齐只按零散价收」
     *   · 指定规格 → 「只收品质 3 以上的货」
     *   · 分期付款 → 「当场只付六成，余款三天后到账」
     * 不然标签就只是装饰性地列几个词。 */
    var counterTags = (npc.tags || []).filter(function (t) {
      return typeof t === 'string' && t.indexOf('鉴定专家:') !== 0 && !FACTION_LABEL_SET[t];
    });
    if (counterTags.length) {
      var tagRow = el('div', {class:'wl-counter-traits'});
      counterTags.slice(0, 8).forEach(function (t) {
        tagRow.appendChild(el('i', {class:'wl-trait-tag'}, t));
      });
      info.appendChild(tagRow);
    }
    /* 标签带来的**具体规则**也要说出来。
     *
     * 缺陷 D86：以前这两句只说了**准入条件**，没说**价格后果**：
     *   · 「只收品质 3 以上的货」—— 玩家会以为不合格的货他**不收**，
     *     实际他照收，只按 ×0.70 计价。少了这句，玩家不知道自己
     *     台面上哪一件被压了价、压了多少。
     *   · 偏好品类那条**一个字都没写** —— 玩家看得见「农场主」，
     *     却不知道他偏好 food/water/medicine，更不知道对味能多拿 6%。
     *
     * 现在两条都说清楚，而且数字来自柜台状态（shop 下发），
     * 界面不许自己写死 —— 抄一份就会走散（D61 的教训）。 */
    var tagNotes = [];
    if (s.tagRequiresSet) tagNotes.push('只收整单：没凑齐整单时只按零散价收');
    if (s.tagQualityFloor > 0) {
      tagNotes.push('只收品质 ' + s.tagQualityFloor + ' 以上的货；不够格的照收，但只按 ' +
        _adjustMult(s.qualityFloorPenalty) + ' 计价');
    }
    if (s.tagInstallment) tagNotes.push('分期付款：当场付六成，余款三天后到账');
    /* 偏好品类：他看上什么品类 —— 那是「这批货该卖给谁」的答案。 */
    var preferList = Array.isArray(s.tagPrefer) ? s.tagPrefer : [];
    if (preferList.length) {
      tagNotes.push('他偏好 ' + preferList.map(function (c) {
        return typeConf(c).label;
      }).join('、') + '；对味的货多拿 ' + _adjustMult(s.preferBonus));
    }
    tagNotes.forEach(function (text) {
      container.appendChild(el('p', {class:'wl-counter-hint'}, text));
    });
    /* 缺陷 D87：真伪折价的价格后果也要说出来。
     *
     * 以前界面上只有鉴定**结论**（「是仿品」「看不准」），
     * 却没写这个结论换来了多少钱上的代价 ——
     * 玩家看着出价从 ¤60 掉到 ¤21，完全不知道为什么。
     * 而「看不准」那条（×0.75）连一个字都不说钱的事，
     * 玩家根本不知道出价里已经扣掉了 25%。
     *
     * 现在把两条折价口径写出来（数字来自柜台状态，界面不写死）：
     *   · 鉴出是仿品 → 对方只肯给 ×0.35；
     *   · 看不准     → 对方也拿不准，只给 ×0.75。
     */
    if (Number.isFinite(s.fakeVerdictFactor) && s.fakeVerdictFactor < 1) {
      container.appendChild(el('p', {class:'wl-counter-hint wl-counter-hint--bad'},
        '鉴出是仿品的货，对方只肯给 ' + _adjustMult(s.fakeVerdictFactor) + ' 计价。'));
    }
    if (Number.isFinite(s.unsureVerdictFactor) && s.unsureVerdictFactor < 1) {
      container.appendChild(el('p', {class:'wl-counter-hint wl-counter-hint--bad'},
        '看不准的货，对方也拿不准，只给 ' + _adjustMult(s.unsureVerdictFactor) + ' 计价。'));
    }
    /* 缺陷 D74：标签对出价的**具体影响**必须写出来。
     *
     * 以前这里只摆标签的**名字**（「批发买家」「急于购买」），
     * 而它们的**价格后果**（乘数）算出来了、写进 cs.tagMultiplier 了，
     * 却**一次都没被读过** ——
     * 玩家看得见他是谁，却看不见「他这个标签把我的出价抬/压了多少」。
     *
     * 结果是「标签影响出价」这件事只做了一半：
     * 机制是真的（tagBonus.multiplier 真的进了出价公式），
     * 但玩家没法据此决策 —— 「这批货该卖给谁」答不出来。
     *
     * 跟 D62（声誉系数）是同一族：D62 修了声誉那一半，
     * 标签这一半当时被落下了。
     *
     * 现在把**每一个标签各自的贡献**逐条列出来：
     *   「批发买家：出价 ×0.90」「急于购买：出价 ×1.10」
     * 数字来自 TAG_EFFECTS 自己（NPC.counterTagBonus 的 breakdown），
     * 不在这里另抄一份 —— 抄一份就会走散（D61 的教训）。 */
    var tagBreakdown = Array.isArray(s.tagBreakdown) ? s.tagBreakdown : [];
    if (tagBreakdown.length) {
      var tagEff = el('p', {class:'wl-counter-hint'});
      var parts = tagBreakdown.map(function (b) {
        var c = Number(b && b.counter);
        if (!isFinite(c)) return null;
        /* 口径统一：每一行的 counter 都是偏移量，乘数 = 1 + counter。
         * 与 NPC 侧同一套算法 —— 界面不许自己另算一套。 */
        var mult = 1 + c;
        return (b.tag || '标签') + '：出价 ×' + mult.toFixed(2);
      }).filter(Boolean);
      if (parts.length) {
        tagEff.textContent = '他给你的价受这些标签影响 —— ' + parts.join('，') + '。';
        container.appendChild(tagEff);
      }
    }
    /* 缺陷 D62：名声不好，对方压价 —— 界面必须说清楚。
     *
     * 以前总体声誉被四处扣分，却对出价毫无影响（缺陷 D62）。
     * 现在它压价了，但玩家必须**看得见因果**：
     * 顶栏那个「声誉 -35」离柜台很远，而「出价为什么低」是
     * 决定他要不要继续谈的关键信息。
     *
     * 所以把系数写出来，并且说明是**谁的名声**在压价 ——
     * 玩家才知道该去哪个阵营挽回。 */
    if (Number.isFinite(s.repFactor) && s.repFactor < 1) {
      container.appendChild(el('p', {class:'wl-counter-hint wl-counter-hint--bad'},
        '你的名声不好（总体声誉为负），对方压价 ×' +
        s.repFactor.toFixed(2) + '。'));
    }
    /* 缺陷 D84：出价的**八项分解**必须摆出来。
     *
     * 柜台出价 = 总估值 × 身份定价 × 今日态度 × 清单达成率
     *           × 整单加成 × 陈年加成 × 议价本事 × 标签 × 名声
     *
     * 以前这八项里只有**两项**在界面上露过面：
     *   标签（D74 修的）和名声（D62 修的）。
     * 其余六项 —— 身份定价、当日态度、清单达成率、整单加成、
     * 陈年酒加成、议价本事 —— 一个字都没提。
     *
     * 后果是具体的：
     *   · 技能面板写着「嘴皮子越利，出价越高」，柜台上从不说它加了多少；
     *   · 陈年酒 +30% 完全隐形，玩家把酒放十天再卖给藏家，多拿三成却不知道；
     *   · 「整单凑齐，出价含批发加成」说了加成的**存在**，不说它是 ×1.25；
     *   · 同一批货，藏家给你 ×1.40 的身份定价、拾荒者只给 ×1.00 ——
     *     而这件事玩家**看不到**，于是「这批货该卖给谁」根本没法回答。
     *
     * 口径统一：数字全部来自商店下发的 priceBreakdown，
     * 界面**只负责显示**，不许自己另算一套 —— 抄一份就会走散（D61 的教训）。 */
    var priceParts = Array.isArray(s.priceBreakdown) ? s.priceBreakdown : [];
    if (priceParts.length) {
      var priceBox = el('div', {class:'wl-counter-price'});
      priceBox.appendChild(el('h4', {class:'wl-counter-price__title'}, '这个价是怎么算出来的'));
      var priceList = el('ul', {class:'wl-counter-price__list'});
      priceParts.forEach(function (part) {
        var v = Number(part && part.value);
        if (!isFinite(v)) return;
        var row = el('li', {class:'wl-counter-price__row'});
        row.appendChild(el('span', {class:'wl-counter-price__name'}, part.label || ''));
        row.appendChild(el('b', {class:'wl-counter-price__value'}, '×' + v.toFixed(2)));
        priceList.appendChild(row);
      });
      priceBox.appendChild(priceList);
      /* 总乘数：八项相乘的结果 —— 玩家一眼看出「他一共给我多少倍」。 */
      var total = priceParts.reduce(function (acc, part) {
        var v = Number(part && part.value);
        return isFinite(v) ? acc * v : acc;
      }, 1);
      if (isFinite(total) && total > 0) {
        priceBox.appendChild(el('p', {class:'wl-counter-price__total'},
          '这些乘起来，你的货一共值原来的 ×' + total.toFixed(2) + '。'));
      }
      container.appendChild(priceBox);
    }
    /* 缺陷 D84：陈年酒的门槛也要说清楚 ——
     * 玩家得知道「再放几天就能沾上这个加成」，否则他只会把酒
     * 一次性全卖出去，永远吃不到三成溢价。
     *
     * 倍数与天数都从柜台状态下发（agedBonusPotential / agedBonusDays），
     * 界面不写死 —— 写死就有一处跟公式走散的地方。 */
    if (s.agedBonusActive) {
      container.appendChild(el('p', {class:'wl-counter-hint wl-counter-hint--good'},
        '他看出了这批酒陈了十几天 —— 陈年酒加成 ×' +
        (Number.isFinite(s.agedBonusPotential) ? s.agedBonusPotential.toFixed(2) : '') +
        ' 已经算进价里。'));
    } else if (s.agedBonusReady && Number.isFinite(s.agedBonusPotential)) {
      container.appendChild(el('p', {class:'wl-counter-hint'},
        '他对陈年酒出得起价：酒放满 ' +
        (Number.isFinite(s.agedBonusDays) ? s.agedBonusDays : '') +
        ' 天再拿来卖，能多拿三成（×' + s.agedBonusPotential.toFixed(2) + '）。'));
    }
    container.appendChild(el('p', {class:'wl-counter-hint'}, '点击仓库货物上柜台，再次点击台面货物可取回。'));
    /* 他不收的货要看得见。
     * 缺陷 D13 的另一半：evaluateCounterOffer 一直把「他不收的货有几件」
     * 记在 cs.excludedCount 上，但**从来没被任何地方读过** ——
     * 玩家把一箱药放上工地采购的柜台，只看到出价变低，
     * 却不知道「他不收药」这件事本身。
     * 现在把它显示出来。 */
    if (s.excludedCount > 0) {
      container.appendChild(el('p', {class:'wl-counter-hint'},
        '有 ' + s.excludedCount + ' 件货他不肯收（' +
        (npc.excludeCategories || []).map(function (cat) {
          return typeConf(cat).label;
        }).join('、') + '），只按两成价清走。'));
    }

    // 他上门时自己也带货：这是前期唯一的进货来源
    var carried = s.offers || [];
    if (carried.length) {
      var shelf = el('section', {class:'wl-offer-shelf'});
      shelf.appendChild(el('h3', {class:'wl-offer-shelf__title'}, npc.name + ' 带来的货'));
      /* 缺陷 D82：仿品率必须写在货架上。
       *
       * 商旅带来的货**每一件都有 10% 的概率是仿品** ——
       * 而这是前期**唯一的进货来源**。
       * 界面上从来没写过这件事，于是玩家既不知道有假货，
       * 也不知道一柜子货里大概有几件是假的、买满会亏多少。
       *
       * D41 刻意封掉了「看价格就知道真假」那条漏底（那是对的），
       * 但它把**唯一剩下的那条信息通路**（明说仿品率）一起封了 ——
       * 玩家现在只能赌。
       *
       * 所以明说三件事：
       *   ① 他带来的货里有仿品（概率）；
       *   ② 一件假货卖出去只值 35%（亏 65%）；
       *   ③ 买满这一柜的期望损失是多少。
       *
       * 数据来自商店下发的 visitorFakeChance（与真正判真伪的那一处同源）。 */
      if (Number.isFinite(s.visitorFakeChance) && s.visitorFakeChance > 0) {
        var fc = s.visitorFakeChance;
        /* 折价口径也来自商店（界面不许硬编码 0.35），
         * 拿不到就退回 1.0（不谎报损失）。 */
        var fp = Number.isFinite(s.fakeSellFactor) ? s.fakeSellFactor : 1;
        var totalPieces = carried.reduce(function (a, o) { return a + (o.qty || 1); }, 0);
        var expectedFake = totalPieces * fc;
        var expectedLoss = expectedFake * (1 - fp);
        var fakeLine = el('p', {class:'wl-offer-shelf__risk'});
        fakeLine.textContent = '他带来的货里有 ' + Math.round(fc * 100) + '% 的概率是仿品' +
          '（' + totalPieces + ' 件里期望 ' + expectedFake.toFixed(1) + ' 件是假的）' +
          '。假货只能按 ' + Math.round(fp * 100) + '% 的价出手，等于每件假货亏 ' +
          Math.round((1 - fp) * 100) + '%' +
          '，买齐这一柜期望损失约 ' + Math.round(expectedLoss * 100) + '% 的货值。' +
          '买回来自己查，第一次免费。';
        shelf.appendChild(fakeLine);
      }
      carried.forEach(function (offer) {
        var conf = typeConf(offer.category);
        var margin = offer.listPrice > 0
          ? Math.round((offer.listPrice - offer.unitCost) / offer.listPrice * 100)
          : 0;
        var row = el('article', {class:'wl-offer-row','data-offer':offer.id});
        row.appendChild(iconNode(offer.icon, conf.icon, 'wl-offer-icon'));
        var info = el('div', {class:'wl-offer-info'});
        info.appendChild(el('b', {}, esc(offer.name)));
        var meta = el('span', {class:'wl-offer-meta'});
        meta.appendChild(el('i', {class:'wl-supply-tag wl-supply-tag--' + offer.category}, conf.label));
        meta.appendChild(el('i', {}, '品质 ' + offer.quality + '/5'));
        meta.appendChild(el('i', {}, '剩 ' + offer.qty + ' 件'));
        /* 缺陷 D63：违禁品在货架上要**自带标签**。
         *
         * 以前货架只打品类标签（违禁品 / 医药 / 食品……），
         * 而 CSS 里只有 .wl-supply-tag--fake 一个变体 ——
         * 违禁品那个变体根本不存在，于是「违禁品」三个字跟「医药」一样灰。
         *
         * 现在违禁品的标签是红的、带闪烁标记，
         * 玩家一眼就能看出「这一箱不能摆在明面上」。
         *
         * 注意：这里判的是货本身（category/tags/contraband 标记），
         * 不是玩家的鉴定结论 —— 违禁品不需要鉴，仿品才需要。 */
        if (isContraband(offer)) {
          meta.appendChild(el('i', {class:'wl-supply-tag wl-supply-tag--contraband'}, '⚡ 违禁'));
        }
        /* 缺陷 D41：货架上**不标真伪**。
         * 以前这里写「来路可疑」，玩家在货架上就认出哪件是假的，
         * 买回来再鉴定也就没意义了。真伪要买回去、查过才知道。 */
        if (offer.appraised && offer.appraisal && offer.appraisal.verdict === 'fake') {
          meta.appendChild(el('i', {class:'wl-supply-tag wl-supply-tag--fake'}, '是仿品'));
        }
        info.appendChild(meta);
        row.appendChild(info);

        var prices = el('div', {class:'wl-offer-prices'});
        var ask = el('div', {});
        ask.appendChild(el('small', {}, '他要价'));
        ask.appendChild(el('b', {}, '¤ ' + offer.unitCost));
        prices.appendChild(ask);
        var worth = el('div', {});
        worth.appendChild(el('small', {}, '市场价'));
        worth.appendChild(el('b', {}, '¤ ' + offer.listPrice));
        prices.appendChild(worth);
        var gain = el('div', {});
        gain.appendChild(el('small', {}, '转手'));
        gain.appendChild(el('b', {class: margin >= 15 ? 'wl-supply-good' : margin >= 0 ? 'wl-supply-mid' : 'wl-supply-bad'},
          (margin > 0 ? '+' : '') + margin + '%'));
        prices.appendChild(gain);
        row.appendChild(prices);

        var btn = el('button', {type:'button',class:'wl-btn wl-btn--sm wl-btn--primary',
          'aria-label':'收下 ' + offer.name + ' 一件，花费 ¤' + offer.unitCost}, '收下');
        on(btn, 'click', function () { if (cb.onTakeOffer) cb.onTakeOffer(offer.id, 1); });
        row.appendChild(btn);
        shelf.appendChild(row);
      });
      container.appendChild(shelf);
    }
    function renderSlots(start, end) {
      return _counterSlots(slots.slice(start, end), cb, start, s.itemAdjustments);
    }
    container.appendChild(renderSlots(0, Math.min(8, slots.length)));
    if (slots.length > 8) {
      var extra = el('details', {class:'wl-overflow-slots'});
      extra.open = slots.slice(8).some(Boolean);
      extra.appendChild(el('summary', {}, '更多台面位置 · ' + (slots.length - 8) + ' 格'));
      extra.appendChild(renderSlots(8, slots.length));
      container.appendChild(extra);
    }
    /* 缺陷 D49：台面上的货，鉴定状态必须看得见，而且能就地查。
     *
     * 以前台面只画图标和名字 —— 玩家把货摆上去之后，
     * 既看不出这件查没查过，也没法在成交前补查一眼。
     * 而「成交前才查」恰恰是最容易晚的一步：
     * 查出来是仿品，出价已经按原价报过一次了。 */
    var heldItems = slots.filter(Boolean);
    if (heldItems.length) {
      var authPanel = el('div', {class:'wl-counter-auth'});
      authPanel.appendChild(el('h3', {class:'wl-counter-auth__title'}, '台面上的货 · 鉴定'));
      heldItems.forEach(function (item) {
        var a = item.appraisal || null;
        var isBinding = !!(a && a.binding !== false);
        var stateText = !item.appraised ? '未鉴定'
          : (a.verdict === 'fake' ? '是仿品'
            : (a.verdict === 'uncertain' ? '看不准' : '看着是真货'));
        var row = el('div', {class:'wl-counter-auth__row'});
        row.appendChild(el('span', {class:'wl-counter-auth__name'}, item.name || '货物'));
        row.appendChild(el('span', {class:'wl-counter-auth__state' +
          (item.appraised ? (isBinding ? '' : ' wl-counter-auth__state--guess') : '')},
          stateText + (item.appraised && !isBinding ? '（不算数）' : '')));
        var eyeNow = Math.floor(item.identifySkill || 0);
        var trained = eyeNow >= (s.bindingSkill == null ? 1 : s.bindingSkill);
        if (!item.appraised && cb.onAppraiseItem) {
          var b1 = el('button', {type:'button',class:'wl-btn wl-btn--sm','aria-label':'鉴定 ' + (item.name || '货物')}, '🔍 查一下');
          on(b1, 'click', function () { cb.onAppraiseItem(item.id); });
          row.appendChild(b1);
        } else if (item.appraised && !isBinding && trained && cb.onAppraiseItem) {
          var b2 = el('button', {type:'button',class:'wl-btn wl-btn--sm','aria-label':'重新鉴定 ' + (item.name || '货物')}, '🔍 重新查');
          on(b2, 'click', function () { cb.onAppraiseItem(item.id); });
          row.appendChild(b2);
        } else if (isBinding && trained && cb.onReappraiseItem) {
          /* 缺陷 D88：复核代价是**逐件**的（8 / 14 / 20 …），
           * 而且看满了就没有下一次了。
           *
           * 以前这里写的是 `s.reappraiseCost`（全局起步价 8）——
           * 于是玩家看着「8 体力」点下去，真扣的是 14，
           * 而且**永远看不到涨价**（界面从 8 之后永远是 8）。
           * 形状跟 D87 同源：结算用的数与界面写的数不是同一个数。
           *
           * 现在优先读**这一件自己的**代价与剩余次数
           * （shop 侧从结算用的同一个公式算出来的），
           * 拿不到才退回全局兜底值。 */
          var rowCost = (item.appraisalRetryCost != null)
            ? item.appraisalRetryCost
            : s.reappraiseCost;
          var rowLeft = (item.appraisalAttemptsLeft != null)
            ? item.appraisalAttemptsLeft
            : null;
          var rowExhausted = (item.appraisalExhausted === true) ||
            (rowLeft != null && rowLeft <= 0);
          /* 缺陷 D89：体力姿态（余额 / 上限 / 每天恢复多少）——
           * 由 shop 下发，界面不自己读 state、不自己算。 */
          var cStam = s.stamina || null;
          var cStamNow = (cStam && typeof cStam.current === 'number') ? cStam.current : null;
          var cStamMax = (cStam && typeof cStam.max === 'number') ? cStam.max : null;
          var cStamRecover = (cStam && typeof cStam.recover === 'number') ? cStam.recover : null;
          var cAffordable = (cStamNow == null || !Number.isFinite(rowCost))
            ? true
            : (cStamNow >= rowCost);
          var cShortfall = (cStamNow != null && Number.isFinite(rowCost))
            ? Math.max(0, rowCost - cStamNow)
            : null;
          if (rowExhausted) {
            /* 看满了 —— 按钮换成一个说明，玩家不用点了才知道。 */
            row.appendChild(el('span', {class:'wl-counter-auth__state wl-counter-auth__state--guess'},
              '看满了，再看也不给新结论'));
          } else if (Number.isFinite(rowCost)) {
            var btnText = '🔁 再看一眼（' + rowCost + ' 体力）';
            if (rowLeft != null) btnText += ' · 还能看 ' + rowLeft + ' 眼';
            if (!cAffordable) btnText += ' · 体力不够';
            var b3 = el('button', {type:'button',class:'wl-btn wl-btn--sm','aria-label':'再看一眼 ' + (item.name || '货物')},
              btnText);
            /* 缺陷 D89：体力不够就把按钮禁掉（与详情面板同一口径）。 */
            b3.disabled = !cAffordable;
            on(b3, 'click', function () { cb.onReappraiseItem(item.id); });
            row.appendChild(b3);
            /* 缺陷 D89：差多少点体力、要等几天。 */
            if (!cAffordable && cShortfall != null && cShortfall > 0) {
              var cShort = '还差 ' + cShortfall + ' 点体力';
              if (cStamRecover > 0) {
                cShort += '，睡 ' + Math.ceil(cShortfall / cStamRecover) + ' 天能回来';
              }
              cShort += '（每天恢复 ' + cStamRecover + ' 点' +
                (cStamMax != null ? '，上限 ' + cStamMax + ' 点' : '') + '）。';
              row.appendChild(el('span', {class:'wl-counter-auth__state wl-counter-auth__state--guess'},
                cShort));
            }
          }
        }
        authPanel.appendChild(row);
      });
      container.appendChild(authPanel);
    }
    var footer = el('div', {class:'wl-counter-footer'});
    var offer = el('div', {class:'wl-counter-offer'});
    offer.appendChild(el('small', {}, '商旅出价'));
    offer.appendChild(el('span', {}, s.offer != null ? '¤ ' + s.offer.toLocaleString() : '等待货物'));
    footer.appendChild(offer);
    var confirmBtn = el('button', {type:'button',class:'wl-btn wl-btn--primary'}, '确认成交');
    confirmBtn.disabled = s.offer == null;
    on(confirmBtn, 'click', function () { if (s.offer != null && cb.onConfirm) cb.onConfirm(); });
    var cancelBtn = el('button', {type:'button',class:'wl-btn wl-btn--ghost'}, '收回货物');
    on(cancelBtn, 'click', function () { if (cb.onCancel) cb.onCancel(); });
    footer.appendChild(confirmBtn);
    footer.appendChild(cancelBtn);
    container.appendChild(footer);  }

  function renderNpcQueue(container, npcs, callbacks) {
    var list = npcs || [], cb = callbacks || {};
    // Activation rebuilds the queue and removes the button that was pressed, so remember which
    // visitor the keyboard user came from and put focus back on that card afterwards.
    var resumeId = container.getAttribute ? container.getAttribute('data-focus-npc') : null;
    container.innerHTML = '';
    container.style.cssText = '';
    var header = el('h2', {class:'wl-trade-title wl-visitor-heading'}, '今日商旅');
    header.appendChild(el('span', {}, list.filter(function (npc) { return !npc.activated && !npc.dispatched; }).length + ' 位待接待'));
    container.appendChild(header);
    if (!list.length) container.appendChild(el('p', {class:'wl-empty'}, '今天还没有商旅抵达。'));
    list.forEach(function (npc) {
      var visitor = worldForNpc(npc), done = !!npc.activated, current = cb.activeNpcId === npc.id;
      // 「在途」是第三种状态：出远门的人不在店里，不能接待，但也不能算已接待。
      var away = !!npc.dispatched;
      var card = el('div', {class:'wl-visitor' + (done ? ' wl-visitor--done' : '') + (away ? ' wl-visitor--away' : '') + (current ? ' wl-visitor--current' : ''),'data-id':npc.id,tabindex:'-1',style:'--wl-world-color:' + visitor.color + ';'});
      // 立绘优先，没有就退回世界标记（☢ / ☯）。立绘是 512 方图，
      // 列表里裁成圆形头像，失败时同样退回标记，不会留空。
      var portrait = npcArt(npc);
      if (portrait) {
        var portraitImg = el('img', {class:'wl-visitor-portrait', src:portrait, alt:'', 'aria-hidden':'true', loading:'lazy'});
        portraitImg.addEventListener('error', function () {
          if (portraitImg.parentNode) portraitImg.parentNode.replaceChild(
            el('span', {class:'wl-visitor-mark','aria-hidden':'true'}, visitor.mark), portraitImg);
        });
        card.appendChild(portraitImg);
      } else {
        card.appendChild(el('span', {class:'wl-visitor-mark','aria-hidden':'true'}, visitor.mark));
      }
      var info = el('div', {class:'wl-visitor-info'});
      info.appendChild(el('b', {}, npc.name || '商旅'));
      info.appendChild(el('span', {class:'wl-visitor-world'}, visitor.name));
      var wants = (npc.wants || []).map(function (w) { return typeConf(w.category || w).label; }).join('、');
      info.appendChild(el('span', {class:'wl-visitor-budget'}, '预算 ¤' + (npc.budget || 0) + (wants ? ' · 收 ' + wants : '')));
      /* 缺陷 D58：商旅的**特征**必须看得见。
       *
       * 以前 npc.tags 在界面上完全没有位置 ——
       * 于是「他今天急着买」「他只买套装」「他指定规格」
       * 这些**真实影响出价**的事，玩家一个字都看不到。
       *
       * 而标签现在是有后果的（柜台出价会被折/加）：
       * 玩家必须能看出「我该把货卖给谁」。
       * 标签面板也正好回答了 D58 的第三个问题：
       * 「标签在游戏里到底有没有用」—— 有用，而且写在脸上。 */
      var traitTags = (npc.tags || []).filter(function (t) {
        /* 鉴定专家是**内部**标签（它决定买家能不能用工具验货），
         * 跟玩家理解自己的对手无关，不往面板上摆。
         * 阵营标签也单独处理 —— 那是阵营，不是个性。 */
        return typeof t === 'string' && t.indexOf('鉴定专家:') !== 0 && !FACTION_LABEL_SET[t];
      });
      if (traitTags.length) {
        var traitRow = el('span', {class:'wl-visitor-traits'});
        traitTags.slice(0, 6).forEach(function (t) {
          traitRow.appendChild(el('i', {class:'wl-trait-tag'}, t));
        });
        info.appendChild(traitRow);
      }
      card.appendChild(info);
      if (done || current || away) card.appendChild(el('span', {class:'wl-visitor-status' + (away && !done ? ' wl-visitor-status--away' : '')}, done ? '已接待' : (away ? '出远门' : '洽谈中')));
      else {
        var btn = el('button', {type:'button',class:'wl-btn wl-btn--sm wl-btn--ghost','aria-label':(npc.intel ? '向 ' : '接待 ') + (npc.name || '商旅') + (npc.intel ? ' 问情报' : '')}, npc.intel ? '问情报' : '接待');
        on(btn, 'click', function () {
          if (container.setAttribute) container.setAttribute('data-focus-npc', npc.id);
          if (cb.onActivate) cb.onActivate(npc.id);
        });
        card.appendChild(btn);
      }
      container.appendChild(card);
    });
    if (resumeId) {
      var back = null;
      for (var qi = 0; qi < (container.children.length || 0); qi++) {
        if (container.children[qi].getAttribute && container.children[qi].getAttribute('data-id') === resumeId) back = container.children[qi];
      }
      if (back && back.focus) back.focus();
    }
    if (container.removeAttribute) container.removeAttribute('data-focus-npc');
  }

  // ── 人脉订购：后期解锁的稳定供货渠道 ─────────────────
  function renderContacts(container, contacts, offers, callbacks) {
    var list = contacts || [], byContact = offers || {}, cb = callbacks || {};
    /* 缺陷 D38：合作天数要算出来，界面得知道「今天是哪天」。
     *
     * contact.since 是人脉被打通那天的天数，一直记着但没人读。
     * 现在要把它显示成「合作 N 天」，就得有今天的天数 ——
     * contacts 列表的每一条都带上 currentDay。 */
    var currentDay = null;
    list.forEach(function (c) {
      if (c && c.currentDay != null) currentDay = c.currentDay;
    });
    container.innerHTML = '';
    container.className = 'wl-contacts';
    if (!list.length) {
      container.appendChild(el('p', {class:'wl-empty'}, '还没有可以联系的人脉。'));
      return;
    }
    list.forEach(function (contact) {
      var def = byContact[contact.id];
      var card = el('article', {class:'wl-contact' + (contact.unlocked ? '' : ' wl-contact--locked')});
      var head = el('div', {class:'wl-contact__head'});
      head.appendChild(el('span', {class:'wl-contact__icon','aria-hidden':'true'}, contact.icon || '\u{1F3ED}'));
      var title = el('div', {});
      title.appendChild(el('b', {}, esc(contact.name)));
      /* 缺陷 D38：contact.since 是**死字段** —— 写了从没读过。
       *
       * 人脉打通的时候商店会记下 `contact.since = state.day`，
       * 但界面上从来没显示过它。于是玩家看不出：
       *   · 这条人脉是什么时候打通的
       *   · 合作了多久
       * 一个「越久越熟」的渠道没有时间维度，就只是「解锁了」。
       *
       * 现在把合作时长摆出来。这里用的是 currentDay —— 界面拿到的
       * contacts 列表要带上今天是哪天，否则只能显示 0 天。 */
      var sub = contact.unlocked
        ? '可订购 · 约 ' + contact.leadDays + ' 天到货'
        : '尚未打通';
      /* 缺陷 D92：解锁进度必须看得见。
       *
       * 以前这里只写「尚未打通」后面跟一句**不给数**的话——
       * 于是玩家不知道要多少声誉、多少笔成交，
       * 一条锁着的渠道变成了**没有尽头的墙**：
       * 不知道自己是差 1 声誉还是差 40。
       *
       * 现在写清「需要声誉 20（你现在 17，还差 3）· 成交 6 笔（现在 4，还差 2 笔）」——
       * 一句能行动的话。
       * 数据由 shop 下发（contact.progress），
       * 界面不许自己找门槛表、也不许自己算还差多少（D92 的口径单一来源）。 */
      var prog = contact.progress || null;
      if (!contact.unlocked && prog) {
        var needBits = [];
        if (isFinite(prog.repNeed)) {
          needBits.push('声誉 ' + prog.repNeed +
            '（现在 ' + prog.rep + (prog.repLeft > 0 ? '，还差 ' + prog.repLeft : '，已达标') + '）');
        }
        if (isFinite(prog.tradesNeed)) {
          needBits.push('成交 ' + prog.tradesNeed + ' 笔' +
            '（现在 ' + prog.trades + (prog.tradesLeft > 0 ? '，还差 ' + prog.tradesLeft + ' 笔' : '，已达标') + '）');
        }
        if (needBits.length) {
          sub = '尚未打通 · 需要 ' + needBits.join(' · ');
        }
      }
      if (contact.unlocked && contact.since != null) {
        var days = Math.max(0, (currentDay || 0) - contact.since);
        sub += ' · 合作 ' + days + ' 天';
      }
      /* 缺陷 D92：折扣带也要摆在**卡片抬头**上 ——
       * 锁着的那张卡不显示折扣带的话，
       * 玩家没法比较「值得先打通哪一家」——
       * 而这恰恰是解锁门槛可见之后**立刻**会问的问题。
       * （下方逐行那条是给已打通的渠道看的。） */
      var headTerms = contact.terms || null;
      if (headTerms && isFinite(headTerms.discountLow) && isFinite(headTerms.discountHigh)) {
        sub += ' · 折扣带 ×' + Math.round(headTerms.discountLow * 100) +
          '~×' + Math.round(headTerms.discountHigh * 100) +
          '（按中点 ×' + Math.round(headTerms.discountMid * 100) + ' 结算）';
      }
      title.appendChild(el('small', {}, sub));
      head.appendChild(title);
      card.appendChild(head);

      if (contact.unlocked && def && def.items && def.items.length) {
        def.items.forEach(function (entry) {
          var row = el('div', {class:'wl-contact-order'});
          var label = el('div', {class:'wl-contact-order__label'});
          /* 缺陷 D19：品牌要摆在货名旁边，并标出溢价。
           * 品牌货比同款普通货值钱，玩家得能一眼认出、也能算清差价。 */
          label.appendChild(el('b', {}, esc((entry.brand ? entry.brand + ' ' : '') + entry.name)));
          var sub = '预付 \u00A4' + entry.unitCost + ' / 件 · 市价 \u00A4' + entry.listPrice;
          if (entry.brand && entry.brandPremium > 1) {
            sub += ' · 品牌 +' + Math.round((entry.brandPremium - 1) * 100) + '%';
          }
          /* 缺陷 D92：这条合约的**折扣带**必须写出来。
           *
           * 人脉的折扣是**一条带**（CONTACT_DEFS 里的 discount: [lo, hi]），
           * 而 _contactUnitCost 取的是**中点**。
           * 以前界面上只写「预付 ¤X · 市价 ¤Y」，
           * 玩家于是不知道：
           *   · 这是一条**带区间的合约**（不是固定百分比）；
           *   · 自己付的永远是中点（不是下界）；
           *   · 哪家最划算 —— 五条人脉的中点分别是
           *     0.80 / 0.765 / 0.78 / 0.725 / 0.825，
           *     「灰炉五金最便宜」这件事恰恰是**唯一值得比较的数**，
           *     而它一个字都没写。
           *
           * 数据由 shop 下发（contact.terms），
           * 界面不许自己算中点（那又是一份口径）。 */
          var terms = contact.terms || null;
          if (terms && isFinite(terms.discountLow) && isFinite(terms.discountHigh)) {
            sub += ' · 折扣带 ×' + Math.round(terms.discountLow * 100) +
              '~×' + Math.round(terms.discountHigh * 100) +
              '（按中点 ×' + Math.round(terms.discountMid * 100) + ' 结算）';
          }
          label.appendChild(el('small', {}, sub));
          row.appendChild(label);
          // 注意：不能写成 disabled: true/false —— el() 走 setAttribute，
          // 传入 null 会落成字符串 "null"，而只要该属性存在按钮就是禁用的。
          var btn = el('button', {type:'button',class:'wl-btn wl-btn--sm',
            'aria-label':'向 ' + contact.name + ' 订购 ' + entry.name}, '订购 1');
          btn.disabled = entry.unitCost > def.gold;
          on(btn, 'click', function () { if (cb.onOrder) cb.onOrder(contact.id, entry.skuId, 1); });
          row.appendChild(btn);
          card.appendChild(row);
        });
      }
      /* 缺陷 D20：在途订单要看得见。
       *
       * 订购是预付：钱当场扣掉了，货还在路上。
       * 以前这条记录只在存档里，界面上一无所见 ——
       * 玩家看余额少了，却不知道少了多少、订的是什么、还有几天到。
       * 现在在对应的人脉卡片下列出在途单。 */
      if (contact.unlocked && def && def.pending && def.pending.length) {
        var pendBox = el('div', {class:'wl-contact-pending'});
        pendBox.appendChild(el('small', {class:'wl-contact-pending__title'},
          '在途 ' + def.pending.length + ' 笔 · 已预付 \u00A4' +
          def.pending.reduce(function (sum, o) { return sum + (o.paid || 0); }, 0)));
        def.pending.forEach(function (o) {
          var prow = el('div', {class:'wl-contact-pending__row'});
          prow.appendChild(el('span', {},
            esc((o.brand ? o.brand + ' ' : '') + o.name + ' ×' + o.qty)));
          prow.appendChild(el('small', {},
            '预付 \u00A4' + o.paid + ' · 还有 ' + o.daysLeft + ' 天到货'));
          pendBox.appendChild(prow);
        });
        card.appendChild(pendBox);
      }

      container.appendChild(card);
    });
  }

  /* 缺陷 D29：state.log 是**近 30 天的记事档案**。
   *
   * 以前这个档案谁都没初始化过 —— core 里那句 `if(state.log){...}`
   * 于是永远不进，整个功能是关闭的。现在商店在「结束今天」时归档，
   * 这里把它显示出来。
   *
   * 档案条目形如 {day, events:[...], warnings:[...]}。
   * 界面按天分组，每天一行摘要（当天记了几件事、有没有告警），
   * 展开后列出当天的事件。
   */
  function renderEventLog(container, events, archive) {
    var list = (events || []).slice().reverse().slice(0, 12);
    container.innerHTML = '';
    container.className = 'wl-event-log';
    if (!list.length) {
      container.appendChild(el('p', {class:'wl-empty'}, '今天还没有记事。'));
    } else {
      list.forEach(function (ev) {
        var row = el('article', {class:'wl-event wl-event--' + (ev.type || 'note')});
        var head = el('div', {class:'wl-event__head'});
        head.appendChild(el('b', {}, ev.label || '记事'));
        if (ev.hour != null) head.appendChild(el('span', {}, ev.hour + ':00'));
        row.appendChild(head);
        if (ev.desc) row.appendChild(el('p', {class:'wl-event__desc'}, ev.desc));
        container.appendChild(row);
      });
    }

    /* 历史档案：只列最近 6 天，每天一行摘要。
     * 全部 30 天全展开会把记事面板撑爆 —— 面板是给「今天」用的，
     * 历史档案是给「回看」用的，摘要足够。 */
    var arch = (archive || []).slice().reverse().slice(0, 6);
    if (!arch.length) return;
    var box = el('div', {class:'wl-event-archive'});
    box.appendChild(el('span', {class:'wl-event-archive__label'}, '近 ' + (archive || []).length + ' 天档案'));
    arch.forEach(function (day) {
      var evs = day.events || [];
      var warns = day.warnings || [];
      var line = el('div', {class:'wl-event-archive__day'});
      line.appendChild(el('b', {}, '第 ' + day.day + ' 天'));
      line.appendChild(el('small', {},
        evs.length + ' 件事' + (warns.length ? ' · ' + warns.length + ' 条告警' : '')));
      box.appendChild(line);
    });
    container.appendChild(box);
  }

  // ── 声誉面板：整体 + 分阵营 ─────────────────────────────
  // reputation.factions 之前建了却没人读写，是纯死维度。
  // 现在它会被改动，也必须被看见 —— 否则玩家还是不知道自己在哪一派眼里是什么名声。
  function renderReputation(container, reputation) {
    var rep = reputation || {};
    var factions = rep.factions || {};
    container.innerHTML = '';
    container.style.cssText = '';
    container.className = 'wl-reputation-board';
    var overall = Number(rep.overall) || 0;
    var head = el('div', {class:'wl-reputation-head'});
    head.appendChild(el('span', {}, '总体声誉'));
    head.appendChild(el('b', {}, overall > 0 ? '+' + overall : String(overall)));
    container.appendChild(head);
    var names = Object.keys(factions);
    if (!names.length) {
      container.appendChild(el('p', {class:'wl-empty'}, '还没有阵营声望记录。'));
      return;
    }
    var list = el('div', {class:'wl-reputation-factions'});
    names.forEach(function (name) {
      var value = Number(factions[name]) || 0;
      var row = el('div', {class:'wl-reputation-row'});
      row.appendChild(el('span', {}, name));
      row.appendChild(el('b', {class: value > 0 ? 'wl-supply-good' : value < 0 ? 'wl-supply-bad' : ''},
        value > 0 ? '+' + value : String(value)));
      list.appendChild(row);
    });
    container.appendChild(list);
    /* 缺陷 D62：总体声誉为负时，说清楚它**会怎么压价**。
     *
     * 以前这里只显示一个数字，玩家看着它掉，却不知道掉了会怎样 ——
     * 而它其实什么都不会发生（那一版是缺陷 D62）。
     * 现在它真的压价了，就必须把这条因果写在声望板上，
     * 否则玩家还是只能看到一个孤零零的负数。 */
    if (overall < 0) {
      var factor = 1.0;
      if (window.WastelandNPC && window.WastelandNPC.reputationFactor) {
        factor = window.WastelandNPC.reputationFactor(overall);
      }
      container.appendChild(el('p', {class:'wl-reputation-note'},
        '声誉为负：对方压价 ×' + factor.toFixed(2) + '。多跟人做生意把名声做回来。'));
    }
  }

  function renderMarketBoard(container, marketState) {
    var s = marketState || {};
    // Every category createMarketState() tracks, labelled the same way the item badges are.
    var categories = [
      {key:'water',label:ITEM_TYPES.water.label}, {key:'food',label:ITEM_TYPES.food.label},
      {key:'material',label:'金属'}, {key:'tech',label:'电子'},
      {key:'medicine',label:ITEM_TYPES.medicine.label}, {key:'equipment',label:ITEM_TYPES.tool.label},
      {key:'alcohol',label:ITEM_TYPES.alcohol.label}, {key:'chemical',label:ITEM_TYPES.chemical.label},
      {key:'illegal',label:ITEM_TYPES.contraband.label}, {key:'misc',label:ITEM_TYPES.misc.label},
      {key:'tobacco',label:ITEM_TYPES.tobacco.label},
    ];
    container.innerHTML = '';
    container.style.cssText = '';
    container.className = 'wl-market-board';
    /* 缺陷 D83：行情冲击是**临时**的，行情板必须写出「还剩几天」。
     *
     * 以前这张卡只写当前系数（×1.50 / ×3.00），玩家看到的是一个**快照**，
     * 却不知道它几天后会精确回到基准（缺货 3~5 天 / 涌入 2~3 天 / 断供 5~7 天）。
     *
     * 于是玩家会在冲击的尾巴上高位囤货：
     *   看到「食物 ×1.50」→ 认定食物涨价了 → 囤一柜
     *   → 两天后冲击到期，系数回到 ×1.00，囤的货全砸手里。
     *
     * 口径在 core（Core.marketShockState），界面只查表 ——
     * 不许在这里自己扫 pendingShocks，那等于把判定抄一份（D80 的教训）。 */
    var shockInfo = (window.WastelandCore && window.WastelandCore.marketShockState)
      ? window.WastelandCore.marketShockState(s) : {byCategory:{},any:false};
    var shockByCat = shockInfo.byCategory || {};
    categories.forEach(function (cat) {
      /* 缺陷 D30：以前这里有一层「老格式兼容」回退：
       *   var legacy = s[cat.key] || s.prices && s.prices[cat.key] || {};
       *
       * 它读的两条路**都不存在**：
       *   · s[cat.key]      —— marketState 里没有按品类平铺的字段
       *   · s.prices        —— 顶层 state.prices 从来没被写、也从没被传进来
       *                      （界面拿到的是 state.market，不是整个 state）
       *
       * 所以 legacy 永远是 {}，这层回退是一段永远走不到的死代码，
       * 却让人误以为行情板兼容老存档格式。
       * 现在删掉：行情板的唯一真值就是 state.market 的 coefficients / stockout。
       * 系数取不到就回落 1.0（基准价），这是唯一合理的缺省。 */
      var value = s.coefficients && s.coefficients[cat.key];
      var coef = Number.isFinite(value) ? value : 1;
      var shortage = !!(s.stockout && s.stockout[cat.key] > 0);
      var delta = Math.round((coef - 1) * 100);
      var suffix = shortage ? 'scarce' : delta > 0 ? 'up' : delta < 0 ? 'down' : 'steady';
      var card = el('div', {class:'wl-market-card wl-market-card--' + suffix,'data-category':cat.key});
      card.appendChild(el('span', {}, cat.label));
      card.appendChild(el('span', {}, shortage ? '断供' : '基准比'));
      card.appendChild(el('b', {}, '×' + coef.toFixed(2)));
      card.appendChild(el('small', {}, shortage ? '供应紧张' : delta === 0 ? '持平' : (delta > 0 ? '+' : '') + delta + '%'));
      /* 缺陷 D83：写清楚这个系数**还剩多久**会回到基准。
       *
       * 三种情形：
       *   · 断供中      → 「断供还剩 N 天，之后恢复供应」
       *   · 有生效冲击  → 「涨价还剩 N 天，之后回到 ×1.00」/「跌价还剩 N 天」
       *   · 都没有      → 不写这一行（不谎报）
       *
       * 只在真的有冲击时才写 —— 平稳的品类写一句「还剩 0 天」是噪音。 */
      var rec = shockByCat[cat.key] || null;
      if (rec) {
        var days = rec.days;
        var note;
        if (rec.stockout) {
          note = '断供还剩 ' + days + ' 天，之后恢复供应';
        } else if (rec.direction === 'up') {
          note = '涨价还剩 ' + days + ' 天，之后回到 ×' + (rec.baseCoef || 1).toFixed(2);
        } else if (rec.direction === 'down') {
          note = '跌价还剩 ' + days + ' 天，之后回到 ×' + (rec.baseCoef || 1).toFixed(2);
        } else {
          note = '行情还剩 ' + days + ' 天';
        }
        card.appendChild(el('small', {class:'wl-market-card__shock'}, note));
      }
      container.appendChild(card);
    });
  }

  /* ── 情报板（缺陷 D57）──────────────────────────────────────
   *
   * 玩家买下的情报必须**看得见**，否则「提前知道」这件事在界面上不存在。
   *
   * 只显示 revealed 的排期 —— 没买的情报不许白送。
   * 每条写清：品类、几天后、涨还是跌、幅度、持续几天。
   * 这些数字与 market.forecasts 里那条**逐字对应** ——
   * 玩家照着它囤货，到点行情真的会动。 */
  function renderIntelBoard(container, forecasts, opts) {
    var o = opts || {};
    var list = (forecasts || []).filter(function (fc) { return fc && fc.revealed === true; });
    container.innerHTML = '';
    container.style.cssText = '';
    container.className = 'wl-intel-board';
    if (!list.length) {
      container.appendChild(el('p', {class:'wl-empty'}, o.emptyText || '还没有买到的情报。'));
      return;
    }
    list.forEach(function (fc) {
      var catName = (coreName('CATEGORY_NAMES', fc.category)) || fc.category;
      /* 天数口径与商店侧的文案、核心的兑现时刻**逐字对应**：
       * delay=N 就是「N 天后」，delay=0 也是「明天」。
       * 以前这里写 delay+1，于是板上写的兑现日比实际晚一天 ——
       * 玩家照着板囤货，货到的时候行情还没动。
       * 见 wasteland-shop.js 的 _intelText。 */
      var when = fc.delay > 0 ? fc.delay + ' 天后' : '明天';
      var up = fc.delta > 0;
      var row = el('div', {class:'wl-intel-row wl-intel-row--' + (up ? 'up' : 'down')});
      row.appendChild(el('b', {}, catName));
      row.appendChild(el('span', {}, when + '起 ' + (up ? '涨' : '跌') + ' ' +
        Math.abs(Math.round(fc.delta * 100)) + '%'));
      row.appendChild(el('small', {}, '持续 ' + fc.duration + ' 天'));
      container.appendChild(row);
    });
  }

  /* 缺陷 D60：欠条板（分期付款的应收账）。
   *
   * 以前这张欠条**完全不可见** ——
   * 玩家选了分期，当场拿到六成，剩下四成去哪了、什么时候到、稳不稳，
   * 界面上一个字都没有。
   *
   * 而风险判定用的正是玩家看得见的东西（见 _settleReceivables）：
   * 阵营声望。所以这张板必须把
   *   · 欠多少
   *   · 谁欠的
   *   · 还剩几天到期
   *   · 风险多大（逾期要赔多少声望）
   * 全部写出来 —— 玩家据此判断「这笔尾款稳不稳、值不值」。
   *
   * 风险等级用文字说，不用数字吓唬人：
   *   0    → 「信用良好」  → 必收
   *   1~3  → 「信用一般」
   *   4~6  → 「信用不稳」
   *   7~8  → 「风险很高」
   */
  function renderReceivables(container, receivables, opts) {
    var o = opts || {};
    var list = receivables || [];
    container.innerHTML = '';
    container.style.cssText = '';
    container.className = 'wl-receivable-board';
    if (!list.length) {
      container.appendChild(el('p', {class:'wl-empty'}, o.emptyText || '没有未结的尾款。'));
      return;
    }
    var today = typeof o.today === 'number' ? o.today : null;
    /* 缺陷 D61：玩家在**这个阵营**里的声望。
     *
     * D60 的违约判定是 `risk > 0 && factionRep < 0` ——
     * 「你在对方阵营里的名声已经烂了」。
     * 这个数是判据，却原本只在**另一个面板**（声望板）里显示。
     * 于是玩家在欠条板前看到「风险很高，逾期赔 6 声望」，
     * 却看不到自己在这个阵营的名声到底是正是负 ——
     * 判据摆在别的面板上，就不算判据。
     *
     * 现在把它写在这一行上：**正数 = 稳，负数 = 会烂账**。
     * 这样「要不要赊这笔账」在同一个视野里就能算完。
     */
    var factions = (o.reputation && o.reputation.factions) || {};
    list.forEach(function (rec) {
      if (!rec) return;
      var risk = rec.risk || 0;
      var level = risk === 0 ? 'good'
        : (risk <= 3 ? 'fair' : (risk <= 6 ? 'poor' : 'bad'));
      var levelText = risk === 0 ? '信用良好'
        : (risk <= 3 ? '信用一般' : (risk <= 6 ? '信用不稳' : '风险很高'));
      var row = el('div', {class:'wl-receivable-row wl-receivable-row--' + level});
      row.appendChild(el('b', {}, rec.npcName || '商旅'));
      /* 还剩几天 —— 到期日与商店侧的判定同源（dueDay）。 */
      var left = '';
      if (today !== null && typeof rec.dueDay === 'number') {
        var days = rec.dueDay - today;
        left = days <= 0 ? '今天到期' : (days + ' 天后到期');
      }
      row.appendChild(el('span', {}, '¤' + rec.amount));
      row.appendChild(el('small', {}, levelText +
        (risk > 0 ? '，逾期赔 ' + risk + ' 声望' : '') +
        (left ? ' · ' + left : '')));

      /* 缺陷 D61：这一行所属阵营的声望 —— 违约判据就在这儿。 */
      if (rec.faction) {
        var fv = Number(factions[rec.faction]);
        if (isFinite(fv)) {
          row.appendChild(el('small', {class:
            'wl-receivable-rep ' + (fv < 0 ? 'wl-receivable-rep--bad' : 'wl-receivable-rep--ok')},
            rec.faction + '声望 ' + (fv > 0 ? '+' + fv : String(fv)) +
            (fv < 0 ? '（会烂账）' : '')));
        }
      }
      container.appendChild(row);
    });
  }

  function renderItemDetail(container, item, tools, playerSkill, marketPrice, onRotate, onAppraise, onReappraise, appraisalOpts) {
    var aOpts = appraisalOpts || {};
    /* 缺陷 D88：代价必须是**这一件自己的**。
     *
     * 以前这里兜底写死 8（`aOpts.retryCost == null ? 8 : aOpts.retryCost`）——
     * 而结算用的是 _appraisalRetryCost（8 / 14 / 20 …），
     * 于是玩家看着「8 体力」点下去真扣 14，
     * 而且永远看不到涨价。
     *
     * 现在优先读 item.appraisalRetryCost（shop 从结算用的同一个公式算出来、
     * 逐件下发的数），拿不到才退回 opts.retryCost，
     * 再拿不到就不给按钮 —— **宁可不给，也不给一个错的数**。 */
    var retryCost = (item && item.appraisalRetryCost != null)
      ? item.appraisalRetryCost
      : aOpts.retryCost;
    /* 缺陷 D88：还剩几眼 + 看满了没有。
     *
     * 优先读**这一件自己的**（shop 从结算用的同一个公式算出来），
     * 拿不到才退回全局兜底。 */
    var retryLeft = (item && item.appraisalAttemptsLeft != null)
      ? item.appraisalAttemptsLeft
      : (aOpts.reappraiseMaxAttempts != null && item && item.appraisalAttempts != null
          ? Math.max(0, aOpts.reappraiseMaxAttempts - item.appraisalAttempts)
          : null);
    var retryExhausted = (item && item.appraisalExhausted === true) ||
      (retryLeft != null && retryLeft <= 0);
    /* 缺陷 D89：体力姿态 —— 余额、上限、每天恢复多少。
     *
     * 全部由 shop 从**结算用的同一个** _stamina() 算出来下发，
     * 界面不许自己读 state、也不许自己算「差多少」。 */
    var stam = aOpts.stamina || null;
    var stamNow = (stam && typeof stam.current === 'number') ? stam.current : null;
    var stamMax = (stam && typeof stam.max === 'number') ? stam.max : null;
    var stamRecover = (stam && typeof stam.recover === 'number') ? stam.recover : null;
    /* 差多少才够 —— 体力不够时玩家最想知道的那个数。
     * 算的是「这一次还差几点」，不是「差几天的恢复量」；
     * 后者要 ceil(缺口 / 每天恢复)，那个另算。 */
    var stamShortfall = (stamNow != null && Number.isFinite(retryCost))
      ? Math.max(0, retryCost - stamNow)
      : null;
    /* 体力不够时按钮必须**禁掉** —— 跟派遣面板那一条同源（D75）。
     * 玩家体力 3 点却看到一个能点的「再看一眼（8 体力）」，
     * 点下去只会被弹回来一句，白点一次。 */
    var stamAffordable = (stamNow == null || !Number.isFinite(retryCost))
      ? true
      : (stamNow >= retryCost);
    var bindSkill = aOpts.bindingSkill == null ? 1 : aOpts.bindingSkill;
    ensureStyles();    if (!item) { container.innerHTML = ''; return; }
    var conf = typeConf(item.type || item.category);

    container.innerHTML = '';
    container.style.cssText = '';
    container.className = 'wl-detail-content';

    // Header
    var hdr = el('div', { style: 'display:flex;align-items:center;gap:10px;' });
    hdr.appendChild(el('span', {
      style: 'font-size:36px;filter:drop-shadow(0 0 8px ' + PHOSPHOR + ');flex:0 0 auto;',
      'aria-hidden': 'true',
    }, item.icon || conf.icon));
    var titleWrap = el('div', {});
    titleWrap.appendChild(el('b', {class:'wl-detail-title',style:'display:block;font-size:15px;'}, esc(item.name || conf.label)));
    titleWrap.appendChild(el('span', {
      style: 'font-size:10px;padding:1px 6px;border:1px solid ' + conf.color + ';color:' + conf.color + ';',
    }, conf.icon + ' ' + conf.label));
    /* 缺陷 D41：真伪标记只反映**玩家自己的鉴定结论**。
     * 以前这里判的是 item.genuine —— 真相白送，
     * 于是「鉴定」这件事根本不存在（evaluateTrade / fakePenalty 全成死代码）。
     *
     * 现在：
     *   没鉴过 → 不显示任何标记（看不出来）
     *   鉴出是假 → 红字「仿品」
     *   看不准   → 灰字「存疑」
     *   鉴出是真 → 绿字「已验真」
     */
    if (item.appraised && item.appraisal) {
      var verdict = item.appraisal.verdict;
      var badgeText = verdict === 'fake' ? '仿品'
        : (verdict === 'uncertain' ? '存疑' : '已验真');
      var badgeColor = verdict === 'fake' ? '#ff7e8e'
        : (verdict === 'uncertain' ? '#8fa8c0' : '#85edbc');
      titleWrap.appendChild(el('span', {
        style: 'margin-left:4px;font-size:10px;padding:1px 6px;border:1px solid ' + badgeColor + ';color:' + badgeColor + ';',
      }, badgeText));
    }
    /* 缺陷 D63：违禁品在详情面板上要有**自己的徽标**。
     *
     * 以前违禁品的详情跟普通货完全一样 —— 玩家点开炸药块，
     * 看到的是「纯度 / 品质 / 来源 / 供货方」这些中性字段，
     * 没有一行写着「这是违禁品」。
     *
     * 现在标题旁边挂一枚红底徽标，并且下面加一行属性说明后果：
     * 执法人员拒收、黑市商人抬价 —— 玩家据此决定卖不卖、卖给谁。 */
    if (isContraband(item)) {
      titleWrap.appendChild(el('span', {
        class: 'wl-detail-contraband-tag', 'aria-label': '违禁品'
      }, '⚡ 违禁品'));
    }
    hdr.appendChild(titleWrap);
    container.appendChild(hdr);

    // Attribute list
    var attrs = [
      item.purity  != null ? ['纯度',     coreName('PURITY_NAMES', item.purity) || item.purity] : null,
      item.quality != null ? ['品质',     item.quality + (typeof item.quality === 'number' && item.quality <= 5 ? '/5' : '%')] : null,
      item.capacity!= null ? ['容量',     item.capacity] : null,
      item.container!=null ? ['容器',     item.container] : null,
      item.expiry  != null ? ['保质期',   item.expiry + ' 天'] : null,
      item.origin  != null ? ['来源',     coreName('ORIGIN_NAMES', item.origin) || item.origin] : null,
      item.agedDays != null ? ['陈年天数', item.agedDays + ' 天'] : null,
      /* 缺陷 D85：越放越值钱的**倍率**必须看得见。
       *
       * 以前这里只有「陈年天数」——
       * 玩家知道酒放了 40 天，却不知道这 40 天让它**贵了 40%**。
       *
       * aging 是 core 的唯一口径（Core.agingMultiplier），
       * 界面只负责显示，不许自己重写公式 —— 抄一份就会走散（D61 的教训）。 */
      (item.aging && Number.isFinite(item.aging.mult) && item.aging.mult > 1)
        ? ['陈年涨价', '+' + Math.round((item.aging.mult - 1) * 100) + '%（×' + item.aging.mult.toFixed(2) + '）']
        : null,
      /* 缺陷 D19：品牌必须看得见，还要看得出它值多少溢价。
       * 以前品牌只是数据里的一个字段，详情面板里连一行都没有 ——
       * 玩家挑品牌货、认出品牌货，全靠货名里那两个字。 */
      item.brand  != null && item.brand ? ['品牌', item.brand] : null,
      item.brandPremium != null && item.brandPremium > 1
        ? ['品牌溢价', '+' + Math.round((item.brandPremium - 1) * 100) + '%'] : null,
      /* 缺陷 D32：供货方要看得见。
       * 以前 item.supplier 恒为 null —— 目录里没有一条 sku 定义了 supplier，
       * 订购和兜售两条路也都没写它，于是这个字段永远是死的。 */
      item.supplier != null && item.supplier ? ['供货方', item.supplier] : null,
      /* 缺陷 D63：违禁品的后果要说清楚。
       * 「违禁」两个字本身没信息量，玩家要知道的是：
       * 谁会拒收、谁会抬价。 */
      isContraband(item) ? ['违禁后果', '执法人员拒收 · 黑市商人抬价'] : null,
    ].filter(Boolean);

    if (attrs.length) {
      var attrGrid = el('div', {
        style: 'display:grid;grid-template-columns:repeat(2,1fr);gap:4px 10px;',
      });
      attrs.forEach(function (pair) {
        var row = el('div', { style: 'display:flex;gap:4px;font-size:11px;' });
        row.appendChild(el('span', { style: 'color:' + MUTED + ';' }, pair[0] + ':'));
        row.appendChild(el('b', { style: 'color:' + PHOSPHOR + ';' }, esc(String(pair[1]))));
        attrGrid.appendChild(row);
      });
      container.appendChild(attrGrid);
    }

    /* 缺陷 D85：酒「越放越值钱」这条规则本身要写在脸上。
     *
     * 以前界面上只有一行「陈年天数：N 天」——
     * 玩家看到「陈年 40 天」，只知道数字，不知道这 40 天让它贵了 40%，
     * 更不知道涨到哪儿为止。
     *
     * 结果「这瓶酒再放二十天值不值」这个决策根本没法回答：
     *   · 不知道每天涨多少（+1%）；
     *   · 不知道封顶在哪儿（×3，200 天到顶）；
     *   · 不知道离顶还有几天。
     *
     * 现在三样都写出来：每天涨多少、封顶多少、还差几天到顶。
     * 数字全部来自 core 的唯一口径（item.aging），界面不写死。
     *
     * 注意这跟 D84 的「陈年酒加成 ×1.30」是**两回事**：
     *   · 陈年涨价（本块）  = 酒本身因为放久了而更值钱，影响**所有**估值口径；
     *   · 陈年酒加成（D84） = 藏家额外多给三成，只在柜台出价里生效。
     * 两者都叫「陈年」，不写清楚玩家会以为是一回事。 */
    var aging = item.aging;
    if (aging && Number.isFinite(aging.mult) && aging.days > 0) {
      var agBox = el('div', {class:'wl-detail__aging'});
      /* 数字全部直接取 core 的口径 —— 这里不写任何兜底常量。
       * 写兜底（比如 rate 缺失就当 0.01）等于在界面上又埋了一份数字，
       * core 改了封顶而界面还写着旧的 —— 两处口径分叉就是这么来的。
       * core 的 agingMultiplier 保证这几个字段永远在。 */
      var agRate = aging.rate;
      var agCap = aging.cap;
      agBox.appendChild(el('span', {class:'wl-detail__aging-label'}, '越放越值钱'));
      var agText = '每放一天涨 ' + Math.round(agRate * 100) + '%，封顶 ×' + agCap.toFixed(2) + '。';
      agText += '现在 ×' + aging.mult.toFixed(2) + '。';
      if (aging.capped) {
        agText += '已经到顶了，再放也不涨。';
      } else if (Number.isFinite(aging.daysToCap)) {
        agText += '再放 ' + aging.daysToCap + ' 天到顶（最多 ×' + agCap.toFixed(2) + '）。';
      }
      agBox.appendChild(el('p', {class:'wl-detail__aging-body'}, agText));
      container.appendChild(agBox);
    }

    /* 缺陷 D41：鉴定区。
     *
     * 真伪现在是**要玩家自己查**的 —— 界面不再白送「仿品」标记。
     * 没鉴过的货，这里显示「未鉴定」，并给一个「鉴定」按钮；
     * 鉴过的货，显示结论和把握程度。
     *
     * CSS 里 .wl-detail__auth / __auth-result--ok / --fake / --unknown /
     * __auth-estimate 这一整套样式早就是为它写的，从来没被渲染过。
     */
    var authBox = el('div', {class:'wl-detail__auth'});
    if (item.appraised && item.appraisal) {
      var v2 = item.appraisal.verdict;
      var resClass = v2 === 'fake' ? 'wl-detail__auth-result--fake'
        : (v2 === 'uncertain' ? 'wl-detail__auth-result--unknown' : 'wl-detail__auth-result--ok');
      var resText = v2 === 'fake' ? '是仿品'
        : (v2 === 'uncertain' ? '看不准' : '看着是真货');
      authBox.appendChild(el('b', {class:resClass}, '鉴定：' + resText));
      /* 「把握」这个词在原来那个数字上是有歧义的：
       * confidence 是「这件货是真货的概率」，
       * 一件十拿九稳的仿品会显示成「把握 5%」——
       * 明明是十拿九稳，却读作「几乎没把握」。
       * 现在说清楚它是哪个概率。 */
      authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
        style: 'display:block;margin-top:3px;'},
        '真货可能 ' + Math.round((item.appraisal.confidence || 0) * 100) + '%'));
      /* 缺陷 D47：这一眼**算不算数**，玩家必须看得见。
       * 不然他分不清「我看清了」和「我瞎猜的」。 */
      var eyeNow = Math.floor(typeof playerSkill === 'number' ? playerSkill : 0);
      var isBinding = item.appraisal.binding !== false;
      authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
        style: 'display:block;margin-top:3px;'},
        '眼力 ' + eyeNow + '/100 —— ' + (isBinding ? '这一眼算数' : '这一眼不算数')));
      var looked = item.appraisalAttempts || 0;
      if (looked > 1) {
        authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
          style: 'display:block;margin-top:3px;'},
          '这是第 ' + looked + ' 眼'));
      }
      /* 翻案出口（缺陷 D47）：看着不把握的一眼，玩家有权再看一次。
       * 眼力练出来之后给「再看一眼」（花体力），
       * 眼力还不够时不给 —— 再看也是白看。 */
      if (isBinding && eyeNow >= bindSkill && onReappraise && !retryExhausted &&
          Number.isFinite(retryCost)) {
        /* 缺陷 D88：代价与「还能看几眼」都要写出来。
         *
         * 以前这里写的是常数 retryCost（起步价 8）——
         * 而结算用的是 _appraisalRetryCost（8 / 14 / 20 …），
         * 于是玩家看着「8 体力」点下去真扣 14，
         * 而且永远看不到涨价。
         *
         * retryCost 现在是 shop 从**结算用的那个公式**算出来、
         * 逐件下发的数，所以这里写的跟真扣的一定是同一个。 */
        var reLabel = '🔁 再看一眼（' + retryCost + ' 体力）';
        if (retryLeft != null) reLabel += ' · 还能看 ' + retryLeft + ' 眼';
        var reBtn = el('button', {
          type: 'button',
          class: 'wl-btn wl-btn--sm',
          style: 'margin-top:6px;',
          'aria-label': '再看一眼',
        }, reLabel);
        /* 缺陷 D89：体力不够就把按钮**禁掉** ——
         * 跟派遣面板那一条同源（D75）。
         * 玩家体力 3 点却看到一个能点的「再看一眼（8 体力）」，
         * 点下去只会被弹回来一句，白点一次。 */
        reBtn.disabled = !stamAffordable;
        if (!stamAffordable) {
          reLabel += ' · 体力不够';
          reBtn.textContent = reLabel;
          reBtn.setAttribute('aria-label', '再看一眼（体力不够）');
        }
        on(reBtn, 'click', function () { onReappraise(item.id); });
        authBox.appendChild(reBtn);
        /* 缺陷 D89：差多少点体力、要等几天 —— 玩家最想知道的那句话。
         * 「差 N 点」是这一次还差几点；
         * 「等 M 天」是按**每天恢复多少**算出来的
         * （恢复量由 shop 下发，界面不自己写死 30）。 */
        if (!stamAffordable && stamShortfall != null && stamShortfall > 0) {
          var shortLine = '还差 ' + stamShortfall + ' 点体力';
          if (stamRecover > 0) {
            shortLine += '，睡 ' + Math.ceil(stamShortfall / stamRecover) + ' 天能回来';
          }
          shortLine += '（每天恢复 ' + stamRecover + ' 点' +
            (stamMax != null ? '，上限 ' + stamMax + ' 点' : '') + '）。';
          authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
            style: 'display:block;margin-top:3px;'},
            shortLine));
        }
        /* 体力够的时候也把余额摆出来 —— 玩家要能自己权衡
         * 「现在看这一眼，还是攒到明天再看另一件」。 */
        if (stamAffordable && stamNow != null) {
          authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
            style: 'display:block;margin-top:3px;'},
            '当前体力 ' + Math.floor(stamNow) +
            (stamMax != null ? ' / ' + stamMax : '') + ' 点' +
            (stamRecover != null ? '，每天恢复 ' + stamRecover + ' 点' : '') + '。'));
        }
      } else if (isBinding && eyeNow >= bindSkill && onReappraise && retryExhausted) {
        /* 看满了 —— 按钮换成一个说明，玩家不用点了才知道。 */
        authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
          style: 'display:block;margin-top:3px;'},
          '已经看满了，再看也不给新结论。'));
      } else if (!isBinding && eyeNow < bindSkill) {
        authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
          style: 'display:block;margin-top:3px;'},
          '这双眼睛还看不出真假 —— 多卖几件这类的货，眼力会涨。'));
      } else if (!isBinding) {
        authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
          style: 'display:block;margin-top:3px;'},
          '眼力够了，再查一次就能看准。'));
      }    } else {
      authBox.appendChild(el('b', {class:'wl-detail__auth-result--unknown'}, '未鉴定'));
      authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
        style: 'display:block;margin-top:3px;'},
        '看不出来是真是假 —— 得自己查。'));
      if (onAppraise) {
        var skillVal = typeof playerSkill === 'number' ? playerSkill : 0;
        var appBtn = el('button', {
          type: 'button',
          class: 'wl-btn wl-btn--sm wl-btn--primary',
          style: 'margin-top:6px;',
          'aria-label': '鉴定这件货',
        }, '🔍 鉴定一下');
        on(appBtn, 'click', function () { onAppraise(item.id); });
        authBox.appendChild(appBtn);
        authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
          style: 'display:block;margin-top:3px;'},
          '这一类货的眼力 ' + Math.floor(skillVal) + ' / 100' +
          (skillVal < bindSkill ? '（还不够，看不出真假）' : '')));
        if (skillVal < bindSkill) {
          authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
            style: 'display:block;margin-top:3px;'},
            '眼力够了才看得出真假 —— 成交几次这类的货就会长。'));
        }      }
    }
    container.appendChild(authBox);

    /* 缺陷 D32：备注块终于被渲染了。
     * CSS 里 .wl-detail__notes / __notes-label / __notes-body 三条样式
     * 早就是为它写的，但界面上从来没有过这一块 —— item.notes 恒为 ''。 */
    if (item.notes) {
      var notesBox = el('div', {class:'wl-detail__notes'});
      notesBox.appendChild(el('span', {class:'wl-detail__notes-label'}, '备注'));
      notesBox.appendChild(el('p', {class:'wl-detail__notes-body'}, esc(item.notes)));
      container.appendChild(notesBox);
    }

    // Price block
    if (marketPrice != null) {
      /* 缺陷 D91：价格块上的数必须来自**真实口径**。
       *
       * 以前这里写的是：
       *
       *   { label: '建议零售', value: Math.round(marketPrice * 1.3),  ... }
       *   { label: '建议收购', value: Math.round(marketPrice * 0.65), ... }
       *
       * 这两个数是界面里**写死**的：
       *   · 1.3 其实是陈年加成的值（COUNTER_AGED_BONUS），被当成了「零售建议」；
       *   · 0.65 不对应任何乘数；
       *   · 而真实结算里根本没有这两个系数 —— 柜台出价是八个乘数的产物，
       *     进货价是访客报价带 [0.86, 1.12] 的产物。
       *
       * 于是玩家被写在账本上的假承诺骗了：
       * 照着「建议收购 ¤13」摆货，柜台给的是另一个数。
       *
       * 现在显示的是 shop 下发的**真实区间**（item.priceGuide）：
       *   · 建议收购 = 进货区间（acquireLow ~ acquireHigh）
       *   · 建议零售 = 出货区间（counterLow ~ counterHigh）
       * 界面只负责显示，不许自己算 —— 抄一份就会走散（D61 的教训）。 */
      var guide = (item && item.priceGuide) || null;
      var gAcquireLow  = guide && isFinite(guide.acquireLow)  ? guide.acquireLow  : null;
      var gAcquireHigh = guide && isFinite(guide.acquireHigh) ? guide.acquireHigh : null;
      var gCounterLow  = guide && isFinite(guide.counterLow)  ? guide.counterLow  : null;
      var gCounterHigh = guide && isFinite(guide.counterHigh) ? guide.counterHigh : null;
      var gBonusLow    = guide && isFinite(guide.bonusLow)    ? guide.bonusLow    : null;
      var gBonusHigh   = guide && isFinite(guide.bonusHigh)   ? guide.bonusHigh   : null;

      var priceBlock = el('div', {
        style: 'border:1px solid ' + PHOSPHOR_DIM + ';padding:6px 8px;display:grid;grid-template-columns:repeat(3,1fr);gap:4px;',
      });
      [
        { label: '市场均价', value: marketPrice, color: PHOSPHOR },
        /* 拿不到真实区间就**不显示这一格** ——
         * 宁可少一格，也不给一个错的数（D88 的教训）。 */
        (gCounterLow != null && gCounterHigh != null)
          ? { label: '建议零售', value: null, color: AMBER,
              text: '¤ ' + Math.round(marketPrice * gCounterLow).toLocaleString() +
                    '~' + Math.round(marketPrice * gCounterHigh).toLocaleString() }
          : null,
        (gAcquireLow != null && gAcquireHigh != null)
          ? { label: '建议收购', value: null, color: PHOSPHOR_DIM,
              text: '¤ ' + Math.round(marketPrice * gAcquireLow).toLocaleString() +
                    '~' + Math.round(marketPrice * gAcquireHigh).toLocaleString() }
          : null,
      ].filter(Boolean).forEach(function (p) {
        var col = el('div', { style: 'text-align:center;' });
        col.appendChild(el('span', { style: 'display:block;font-size:9px;color:' + MUTED + ';letter-spacing:.06em;' }, p.label));
        col.appendChild(el('b', { style: 'display:block;font-size:13px;color:' + p.color + ';' },
          p.text != null ? p.text : '¤ ' + p.value.toLocaleString()));
        priceBlock.appendChild(col);
      });
      container.appendChild(priceBlock);
      /* 区间是多少倍、又是怎么来的，必须写出来 ——
       * 玩家得知道这不是市价的固定百分比，
       * 以及「为什么该卖给不同的人」。 */
      if (gCounterLow != null && gCounterHigh != null) {
        var guideLines = [];
        guideLines.push('零售区间（×' + gCounterLow.toFixed(2) + '~×' + gCounterHigh.toFixed(2) +
          '）是柜台出价**基础**部分：这个人本身给多少倍（身份定价 × 今天的态度）。' +
          '实际成交还要乘上你能争取的加成。');
        if (gBonusLow != null && gBonusHigh != null) {
          guideLines.push('加成区间 ×' + gBonusLow.toFixed(2) + '~×' + gBonusHigh.toFixed(2) +
            '：清单达成率、整单凑齐、陈年酒、议价本事、他的标签、你的名声 —— ' +
            '凑齐清单、拿到陈年酒、把名声养回来，都是往上涨的路。');
        }
        guideLines.push('收购区间（×' + gAcquireLow.toFixed(2) + '~×' + gAcquireHigh.toFixed(2) +
          '）是商旅的报价带：他急着脱手就压价，惜售就抬价。');
        container.appendChild(el('p', {class:'wl-detail__price-guide',
          style:'margin:4px 0 0;font-size:11px;color:#91a4bf;'},
          guideLines.join(' ')));
      }
    }

    // 转朝向：只有尺寸不对称（长条形）的货转了才有意义
    if (onRotate && item.w && item.h && item.w !== item.h) {
      var rotBtn = el('button', {
        type: 'button',
        style: 'margin-top:6px;padding:3px 10px;border:1px solid ' + PHOSPHOR_DIM + ';background:transparent;' +
          'color:' + PHOSPHOR + ';cursor:pointer;font-family:inherit;font-size:11px;',
      }, '↻ 转个方向');
      on(rotBtn, 'click', function () { onRotate(item.id); });
      container.appendChild(rotBtn);
    }

    /* 藏匿点入口（v0.1 缺口 V5）。
     *
     * 「藏东西」的入口放在**货物详情**里，而不是单独一个面板 ——
     * 因为要藏的是「这一件」，玩家是看着某件货决定藏不藏的。
     *
     * 按钮上必须写明**代价**：
     *   · 暗格：当场搬进去，隐蔽等级多少（玩家据此判断躲不躲得过搜查）
     *   · 隐藏仓库：要运几天（几天内既搜不到也取不回）
     * 这些数由 shop 层下发，界面不许自己算（SSOT 铁律）。 */
    var concealOpts = aOpts.concealed || null;
    if (concealOpts && concealOpts.targets && concealOpts.targets.length) {
      var concealRow = el('div', {style:'display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;'});
      concealOpts.targets.forEach(function (t) {
        var b = el('button', {
          type: 'button',
          style: 'padding:3px 10px;border:1px solid ' + PHOSPHOR_DIM + ';background:transparent;' +
            'color:' + PHOSPHOR + ';cursor:pointer;font-family:inherit;font-size:11px;',
        }, t.label);
        on(b, 'click', function () {
          if (concealOpts.onStash) concealOpts.onStash(item.id, t.key);
        });
        concealRow.appendChild(b);
      });
      container.appendChild(concealRow);
    }

    // Tools
    var matchTools = (tools || []).filter(function (t) {
      return !t.targetType || t.targetType === item.type;
    });
    if (matchTools.length) {
      var toolRow = el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' });
      matchTools.forEach(function (tool) {
        var btn = el('button', {
          type: 'button',
          style: 'padding:3px 10px;border:1px solid ' + PHOSPHOR_DIM + ';background:transparent;' +
            'color:' + PHOSPHOR + ';cursor:pointer;font-family:inherit;font-size:11px;',
        }, '🔬 ' + esc(tool.name));
        on(btn, 'click', function () {
          if (container._wlDetectCb) container._wlDetectCb(item.id, tool.id);
        });
        toolRow.appendChild(btn);
      });
      container.appendChild(toolRow);
    }
  }

  // ── 6. renderLootClaim ───────────────────────────────────
  function renderLootClaim(container, lootItems, callbacks) {
    ensureStyles();
    var cb = callbacks || {};
    var items = lootItems || [];

    container.innerHTML = '';
    container.style.cssText = crtPanel('padding:8px;display:flex;flex-direction:column;gap:6px;');

    container.appendChild(el('span', {
      style: 'font-size:10px;color:' + MUTED + ';letter-spacing:.1em;',
    }, '▶ 待领区'));

    if (!items.length) {
      container.appendChild(el('p', { style: 'color:' + MUTED + ';font-size:12px;margin:4px 0;' }, '暂无待领物资'));
      return;
    }

    /* 缺陷 D18：待领区混着两种来源，标题必须分开报数。
     *   salvage = 派遣带回的；order = 订购到货、仓库放不下而积压的。
     * 以前这里统一写「战利品 / 派遣归来」——
     * 玩家等着人脉订购的货，看到的却是「派遣归来」，找错了原因。 */
    var counts = { salvage: 0, order: 0, other: 0 };
    items.forEach(function (it) {
      if (!it) return;
      if (it.dispatchId) counts.salvage++;
      else if (it.origin === 'order') counts.order++;
      else counts.other++;
    });
    var titleBits = ['共 ' + items.length + ' 件'];
    if (counts.salvage) titleBits.push('派遣归来 ' + counts.salvage + ' 件');
    if (counts.order)   titleBits.push('订购到货 ' + counts.order + ' 件');
    if (counts.other)   titleBits.push('其它 ' + counts.other + ' 件');
    container.appendChild(el('p', {
      style: 'color:' + PHOSPHOR + ';font-size:11px;margin:0;font-weight:700;',
    }, '🎁 ' + titleBits.join(' · ')));

    var list = el('div', { style: 'display:flex;flex-direction:column;gap:4px;' });
    items.forEach(function (loot) {
      var conf = typeConf(loot.type);
      var qLvl = loot.quality != null ? Math.min(5, Math.max(1, Math.round(loot.quality))) : 0;
      var row = el('div', {
        style: 'display:flex;align-items:center;gap:8px;padding:5px 8px;border:1px solid ' + PHOSPHOR_DIM + ';',
      });
      row.appendChild(iconNode(loot.icon, conf.icon, 'wl-loot-icon'));
      var info = el('div', { style: 'flex:1;min-width:0;' });
      /* 缺陷 D19：品牌要看得见。
       * 品牌货比同款普通货值钱，玩家得能一眼认出哪件是牌子货。 */
      info.appendChild(el('b', { style: 'display:block;font-size:12px;color:' + PHOSPHOR + ';' },
        esc((loot.brand ? loot.brand + ' ' : '') + (loot.name || conf.label))));
      var sub = conf.label + (loot.qty > 1 ? ' ×' + loot.qty : '');
      /* 缺陷 D63：违禁品在待领区也要标出来。
       * 待领区是「领回来才知道」的货堆 ——
       * 玩家领回一箱东西，之前完全不知道里面掺了违禁品。 */
      if (isContraband(loot)) sub += ' · ⚡ 违禁品';
      /* 品牌溢价一并标出来：品牌货转手更值钱，这是订它的理由。
       *
       * 溢价倍率这里现算，不读 loot.brandPremium ——
       * 待领区传进来的是**原始 item**，不是 shop 侧 adaptItem 加工过的副本，
       * 原始 item 上没有 brandPremium 字段（它是 adaptItem 加的）。
       * 上一轮 D19 改的时候只顾着详情面板，
       * 待领区这一处就一直读着一个永远 undefined 的字段 ——
       * 品牌名看得见，溢价百分比永远不显示。 */
      var brandMult = 1;
      var coreRef = window.WastelandCore;
      if (loot.brand && coreRef && coreRef.brandMultiplier) {
        brandMult = coreRef.brandMultiplier(loot);
      }
      if (loot.brand && brandMult > 1) {
        sub += ' · 品牌 +' + Math.round((brandMult - 1) * 100) + '%';
      }
      /* 缺陷 D22：待领区不再是无视保质期的安全区。
       * 货在这儿躺着照样一天天过期，所以剩余保质期必须**看得见** ——
       * 玩家得知道哪件该先领、哪件干脆别领了。
       * 剩 3 天以内的用告警色标出来。 */
      if (loot.expiry != null) {
        var expDays = Math.max(0, Math.round(loot.expiry));
        sub += ' · 保质期 ' + expDays + ' 天';
        if (expDays <= 3) sub += '（快过期）';
      }
      /* 陈年酒的陈年天数同样会走 —— 放着不动也是白放着。
       *
       * 缺陷 D85：光写天数不够 —— 玩家要知道这 N 天让它**贵了多少**。
       * 倍数走 core 的唯一口径（Core.agingMultiplier），
       * 不许在这里重写一遍公式。 */
      if (loot.agedDays != null && loot.agedDays > 0) {
        sub += ' · 陈年 ' + loot.agedDays + ' 天';
        var ageMult = 1;
        var coreRef2 = window.WastelandCore;
        if (coreRef2 && coreRef2.agingMultiplier) {
          ageMult = coreRef2.agingMultiplier(loot).mult;
        }
        if (ageMult > 1) {
          sub += '（估值 ×' + ageMult.toFixed(2) + '）';
        }
      }
      info.appendChild(el('span', {
        style: 'font-size:10px;color:' + (loot.expiry != null && loot.expiry <= 3 ? '#e8a33d' : MUTED) + ';'
      }, sub));
      row.appendChild(info);
      if (qLvl) {
        var dotWrap = el('span', { style: 'display:flex;gap:2px;align-items:center;' });
        for (var i = 1; i <= 5; i++) {
          dotWrap.appendChild(el('i', {
            style: 'display:inline-block;width:5px;height:5px;border-radius:50%;font-style:normal;' +
              'background:' + (i <= qLvl ? PHOSPHOR : '#263b4a') + ';',
          }));
        }
        row.appendChild(dotWrap);
      }
      list.appendChild(row);
    });
    container.appendChild(list);

    var collectBtn = el('button', {
      type: 'button',
      style: 'width:100%;padding:7px;border:1px solid ' + PHOSPHOR + ';background:' + PHOSPHOR + '18;' +
        'color:' + PHOSPHOR + ';cursor:pointer;font-family:inherit;font-size:12px;font-weight:bold;' +
        'box-shadow:0 0 6px ' + PHOSPHOR + '44;',
    }, '全部收入仓库 →');
    on(collectBtn, 'click', function () {
      if (cb.onCollectAll) cb.onCollectAll(items.slice());
    });
    container.appendChild(collectBtn);
  }

  // ── 7. renderBaseView ────────────────────────────────────
  function renderBaseView(container, baseState, callbacks, options) {
    ensureStyles();
    var s = baseState || {};
    var opt = options || {};
    var facDefs = opt.defs || {};
    var facActive = opt.active || {};
    /* 状态四态：absent / running / offline（待机·断电）/ stalled（停摆·缺滤芯）
     * 旧版只有 installed + active 两个布尔量，于是「缺滤芯停摆」和「通电」，
     * 在界面上长得一模一样 —— 都显示「运行」。玩家看着绿灯，
     * 不知道自己的净水器其实早就不干了（缺陷 D11）。 */
    var facStatus = opt.status || {};
    var timers = (s.timers) || {};
    var fixed = s.fixedSlots || {};
    var freeGrid = Array.isArray(s.freeGrid)
      ? s.freeGrid
      : s.freeGrid && s.freeGrid.items
        // Core grids store {item, x, y} entries keyed by item ID
        ? Object.keys(s.freeGrid.items).map(function (id) {
          var entry = s.freeGrid.items[id];
          return entry && entry.item ? Object.assign({}, entry.item, {x:entry.x, y:entry.y}) : null;
        }).filter(Boolean)
        : (s.facilities || []);
    var cb = callbacks || {};

    container.innerHTML = '';
    container.style.cssText = '';
    container.className = 'wl-base-layout';

    // Left: 4 fixed slots
    var leftPanel = el('div', {
      style: 'display:flex;flex-direction:column;gap:8px;min-width:160px;',
    });
    leftPanel.appendChild(el('span', {
      style: 'font-size:10px;color:' + MUTED + ';letter-spacing:.1em;margin-bottom:2px;',
    }, '■ 固定设施'));

    var fixedDefs = [
      { key: 'power',          label: '电力',   icon: '⚡' },
      { key: 'security',       label: '安保',   icon: '🛡' },
      { key: 'water_purifier', label: '净水器', icon: '💧' },
      { key: 'storage',        label: '仓储',   icon: '📦' },
    ];
    fixedDefs.forEach(function (def) {
      var slot = fixed[def.key] || {};
      var installed = !!slot.installed;
      var level = slot.level || 0;
      var def2 = facDefs[def.key] || {};
      /* 电力本身只要通电就算运行；其余设施被断电拖累时显示为待机；
       * 净水器缺滤芯时是「停摆」，跟「断电」是两回事，必须分开显示。 */
      var status = facStatus[def.key] || (installed ? (facActive[def.key] !== false ? 'running' : 'offline') : 'absent');
      var running = status === 'running';
      var statusColor = running ? PHOSPHOR : (status === 'stalled' ? AMBER : (installed ? AMBER : MUTED));
      var statusLabel = status === 'absent' ? '未安装'
        : (status === 'stalled' ? '停摆·缺滤芯'
          : (status === 'offline' ? '待机·断电' : '运行'));

      var card = el('div', {class:'wl-facility-card'});
      var row = el('div', {class:'wl-facility-card__head'});
      var led = el('i', {
        style: 'display:inline-block;width:8px;height:8px;border-radius:50%;background:' + statusColor + ';' +
          'flex:0 0 auto;font-style:normal;' + (running ? 'box-shadow:0 0 5px ' + statusColor + ';' : ''),
      });
      row.appendChild(led);
      row.appendChild(iconNode(def.icon, '🏗', 'wl-facility-icon'));
      var info = el('div', { style: 'flex:1;min-width:0;' });
      info.appendChild(el('b', { style: 'display:block;font-size:11px;color:' + PHOSPHOR + ';' }, def.label));
      info.appendChild(el('span', { style: 'font-size:9px;color:' + statusColor + ';' },
        statusLabel + (level > 0 ? ' LV' + level : '') +
        (def.key === 'power' && installed ? ' · 燃料 ' + (slot.fuel || 0) + ' 天' : '') +
        /* 滤芯余量要写在脸上：玩家得知道净水器还剩几天就要停，
         * 否则它会毫无预警地从一个提供提价的设施变成一个纯烧钱的摆设。 */
        (def.key === 'water_purifier' && installed
          ? ' · 滤芯 ' + (timers.filter || 0) + ' 天' : '')));
      row.appendChild(info);
      card.appendChild(row);

      if (def2.desc) card.appendChild(el('p', {class:'wl-facility-card__desc'}, def2.desc));
      /* 维护费说明也要摆在脸上。
       * 以前 upkeep 只躺在 FACILITY_DEFS 里，界面从来没显示过 ——
       * 于是「每 12 天消耗 1 个净水滤芯」这条契约玩家根本看不到，
       * 净水器悄悄变成摆设他也不知道（缺陷 D11）。 */
      if (def2.upkeep) card.appendChild(el('p', {class:'wl-facility-card__desc'}, '维护：' + def2.upkeep));

      /* 缺陷 D71：安保这一级到底换来了什么，要写在脸上。
       *
       * 以前界面只给一个「累计失窃 N 次」的**事后**数字，
       * 玩家没法知道自己当前这一级安保能挡下什么 ——
       * 而 desc 里那句「降低失窃概率与损失」的后半截（损失）
       * 在代码里根本就是空的，界面却在替它背书。
       *
       * 现在两件事都摆在脸上：
       *   · 每日失窃概率（LV0 10% / LV1 7% / LV2 4% / LV3 1%）
       *   · 被闯入时货会怎么样（整件搬走 / 掉 N 级 / 完好无损）
       * 数字来自 shop 层的 _securityPosture() —— 单一真值源，
       * 界面显示的和结算发生的不会走散。 */
      if (def.key === 'security') {
        var sec = opt.security || {};
        var secLine;
        if (!sec.installed) {
          secLine = '未安装：每日失窃 10%，被闯入则整件被搬走。';
        } else if (!sec.active) {
          secLine = '待机·断电：安保不生效，每日失窃 10%，被闯入则整件被搬走。';
        } else if (sec.wholeLoss) {
          secLine = '每日失窃 ' + (sec.chance * 100).toFixed(0) +
            '%，被闯入则整件被搬走（安保 LV' + (sec.level || 0) + ' 未生效）。';
        } else if (sec.damage > 0) {
          secLine = '每日失窃 ' + (sec.chance * 100).toFixed(0) +
            '%，被闯入货还在、只掉 ' + sec.damage + ' 级品质/纯度。';
        } else {
          secLine = '每日失窃 ' + (sec.chance * 100).toFixed(0) +
            '%，被闯入当场拦下、货物完好无损。';
        }
        card.appendChild(el('p', {class:'wl-facility-card__desc'}, '当前效果：' + secLine));
      }

      /* 缺陷 D72：净水器这一级到底换来了什么，要写在脸上。
       *
       * 以前界面上只有一句「给小幅度提价」——
       * 听着像是有梯度，其实三个等级的提价幅度**完全相同**
       * （代码里固定 +1 级，从头到尾没看过 level）。
       * 玩家升到 LV3 之后，界面给不出一丁点提示说这一级跟 LV1 没区别，
       * 那 ¤860 升级费就此变成一笔没人看得见的糊涂账。
       *
       * 现在把当前档位实话说出来：提几级、处理哪几类、封顶在哪。
       * 数字来自 shop 层的 _purifierPosture() —— 单一真值源。 */
      if (def.key === 'water_purifier') {
        var pur = opt.purifier || {};
        var purCats = (pur.categories || []).map(function (c) {
          return typeConf(c).label;
        }).join('、');
        var purLine;
        if (!pur.installed) {
          purLine = '未安装：回收的打捞物不会提价。';
        } else if (!pur.active) {
          purLine = '待机：净水器没有运转，打捞物不会提价。';
        } else {
          purLine = '提 ' + (pur.grades || 0) + ' 级品质/纯度（最高 5 级），' +
            '适用：' + purCats + '。';
        }
        card.appendChild(el('p', {class:'wl-facility-card__desc'}, '当前效果：' + purLine));
      }

      var actions = el('div', {class:'wl-facility-card__actions'});
      if (!installed) {
        var installBtn = el('button', {type:'button',class:'wl-btn wl-btn--sm'},
          '安装 ¤' + (def2.installCost || 0));
        installBtn.disabled = (opt.gold || 0) < (def2.installCost || 0);
        on(installBtn, 'click', function () { if (cb.onInstall) cb.onInstall(def.key); });
        actions.appendChild(installBtn);
      } else {
        if (level < 3 && def2.upgradeCost) {
          var upCost = def2.upgradeCost[level - 1];
          var upBtn = el('button', {type:'button',class:'wl-btn wl-btn--sm'},
            '升级 LV' + (level + 1) + ' ¤' + upCost);
          upBtn.disabled = (opt.gold || 0) < upCost;
          on(upBtn, 'click', function () { if (cb.onUpgrade) cb.onUpgrade(def.key); });
          actions.appendChild(upBtn);
        } else if (level >= 3) {
          actions.appendChild(el('small', {class:'wl-facility-card__max'}, '已达最高等级'));
        }
        if (def.key === 'power' && opt.fuelSkus && opt.fuelSkus.length) {
          opt.fuelSkus.forEach(function (fuel) {
            var count = opt.fuelStock && opt.fuelStock[fuel.skuId] ? opt.fuelStock[fuel.skuId] : 0;
            var fBtn = el('button', {type:'button',class:'wl-btn wl-btn--sm',
              'aria-label':'消耗' + fuel.label + '补充燃料，可维持 ' + fuel.days + ' 天'},
              '加' + fuel.label + '（' + count + '）');
            fBtn.disabled = count <= 0;
            on(fBtn, 'click', function () { if (cb.onRefuel) cb.onRefuel(fuel.skuId); });
            actions.appendChild(fBtn);
          });
        }
      }
      card.appendChild(actions);
      leftPanel.appendChild(card);
    });

    /* 缺陷 D33：累计失窃次数。
     * timers.theft 以前恒为 0（没人加过、没人读过），
     * 于是「安保到底有没有用」玩家无从判断。现在这个数字摆在设施面板上。 */
    if (Number.isFinite(opt.theftCount) && opt.theftCount > 0) {
      var theftLine = el('p', {class:'wl-base__theft'});
      theftLine.textContent = '累计失窃 ' + opt.theftCount + ' 次';
      leftPanel.appendChild(theftLine);
    }

    /* 缺陷 D43：鉴定与议价技能。
     * 这两项以前只涨不显 —— 界面里「鉴定」「技能」「议价」三个词
     * 一次都没出现过，玩家不知道自己在练什么，
     * 「交易即练习」这条成长线等于不存在。
     *
     * 现在摆在设施面板下方，一眼能看见眼力和嘴皮子练到哪儿了。 */
    var skills = opt.skills || null;
    if (skills) {
      var skillBox = el('div', {class:'wl-base__skills'});
      skillBox.appendChild(el('span', {class:'wl-base__skills-title'}, '■ 手艺'));
      var skillRows = [];
      var identify = skills.identify || {};
      Object.keys(identify).forEach(function (cat) {
        skillRows.push({ label: typeConf(cat).label, value: identify[cat] });
      });
      skillRows.sort(function (a, b) { return b.value - a.value; });
      skillRows.forEach(function (row) {
        var line = el('div', {class:'wl-base__skill-row'});
        line.appendChild(el('span', {}, row.label));
        var meter = el('i', {class:'wl-base__skill-meter'});
        meter.style.width = Math.max(0, Math.min(100, row.value)) + '%';
        line.appendChild(meter);
        line.appendChild(el('b', {}, String(row.value)));
        skillBox.appendChild(line);
      });
      if (!skillRows.length) {
        skillBox.appendChild(el('p', {class:'wl-base__skill-empty'},
          '眼力还没练出来 —— 每卖出一件货，眼力就长一点。'));
      }
      var negLine = el('div', {class:'wl-base__skill-row'});
      negLine.appendChild(el('span', {}, '议价'));
      var negMeter = el('i', {class:'wl-base__skill-meter'});
      negMeter.style.width = Math.max(0, Math.min(100, skills.negotiate || 0)) + '%';
      negLine.appendChild(negMeter);
      negLine.appendChild(el('b', {}, String(Math.floor(skills.negotiate || 0))));
      skillBox.appendChild(negLine);
      skillBox.appendChild(el('p', {class:'wl-base__skill-empty'},
        '眼力越准，越能看出哪件货是仿的；嘴皮子越利，出价越高。'));
      leftPanel.appendChild(skillBox);
    }

    container.appendChild(leftPanel);

    // Right: 4x3 free grid (80px cells)
    var FCELL = 80;
    var FCOLS = 4, FROWS = 3;
    var rightPanel = el('div', {class:'wl-facility-panel',style:'display:flex;flex-direction:column;gap:8px;'});
    rightPanel.appendChild(el('span', {
      style: 'font-size:10px;color:' + MUTED + ';letter-spacing:.1em;',
    }, '□ 自由设施格'));

    var fOccupied = {};
    (freeGrid || []).forEach(function (facility) {
      for (var dy = 0; dy < (facility.h || 1); dy++) {
        for (var dx = 0; dx < (facility.w || 1); dx++) {
          fOccupied[(facility.x + dx) + ',' + (facility.y + dy)] = facility;
        }
      }
    });

    var fGrid = el('div', {class:'wl-facility-grid'});

    var fRendered = {};
    for (var row = 0; row < FROWS; row++) {
      for (var col = 0; col < FCOLS; col++) {
        var fKey = col + ',' + row;
        var fac = fOccupied[fKey];

        if (fac && fac.x === col && fac.y === row && !fRendered[fac.id || fKey]) {
          fRendered[fac.id || fKey] = true;
          var facDiv = el('div', {
            draggable: 'true',
            style: [
              'grid-column:' + (col + 1) + '/span ' + (fac.w || 1),
              'grid-row:' + (row + 1) + '/span ' + (fac.h || 1),
              'border:1px solid ' + PHOSPHOR,
              'background:' + PANEL_BG,
              'display:flex;flex-direction:column;align-items:center;justify-content:center',
              'cursor:pointer;font-size:11px;color:' + PHOSPHOR,
              'box-shadow:0 0 5px ' + PHOSPHOR + '55',
            ].join(';'),
          });
          // 机器摆进自由格后，走的是「设施网格」这条渲染路径，
          // 而机器对象自带的只是 catalog 里的 emoji。这里按 machineKey 补一次美术索引，
          // 否则同一个熔炉在机器区有图、在网格里是 emoji。
          var slotIcon = fac.icon;
          if (fac.machineKey && window.WL_ART && window.WL_ART['machine_' + fac.machineKey]) {
            slotIcon = 'img:' + window.WL_ART['machine_' + fac.machineKey];
          }
          facDiv.appendChild(iconNode(slotIcon, '🏗', 'wl-facility-slot-icon'));
          facDiv.appendChild(el('span', { style: 'font-size:9px;text-align:center;max-width:' + (FCELL * (fac.w || 1) - 8) + 'px;overflow:hidden;' },
            esc(fac.name || '设施')));
          /* 缺陷 D14：这台机器以前标了 draggable，却**没接 dragstart**。
           * 于是拖起来 dataTransfer 里是空的，drop 拿不到 id，
           * 自由格里的机器根本拖不动 —— 机器区是个只进不出的单向门。
           * 现在把 id 塞进 dataTransfer，机器才真的能挪。 */
          (function (fid) {
            if (!fid) return;
            on(facDiv, 'dragstart', function (e) {
              if (e && e.dataTransfer) {
                e.dataTransfer.setData('text/plain', fid);
                e.dataTransfer.effectAllowed = 'move';
              }
              facDiv.style.opacity = '.45';
            });
            on(facDiv, 'dragend', function () { facDiv.style.opacity = ''; });
          })(fac.id);
          fGrid.appendChild(facDiv);
        } else if (!fac) {
          var fEmpty = el('div', {
            'data-x': col,
            'data-y': row,
            style: 'grid-column:' + (col + 1) + ';grid-row:' + (row + 1) + ';' +
              'border:1px dashed ' + PHOSPHOR_DIM + '44;background:transparent;',
          });
          (function (cx, cy) {
            on(fEmpty, 'dragover', function (e) {
              e.preventDefault();
              fEmpty.style.background = PHOSPHOR + '12';
            });
            on(fEmpty, 'dragleave', function () { fEmpty.style.background = 'transparent'; });
            on(fEmpty, 'drop', function (e) {
              e.preventDefault();
              fEmpty.style.background = 'transparent';
              var facId = e.dataTransfer.getData('text/plain');
              if (cb.onFacilityDrop) cb.onFacilityDrop({ facId: facId, toX: cx, toY: cy });
            });
          }(col, row));
          fGrid.appendChild(fEmpty);
        }
      }
    }
    rightPanel.appendChild(fGrid);
    container.appendChild(rightPanel);
  }

  /* ══════════════════════════════════════════════════════════════
   * 暗格 / 隐藏仓库 —— 界面（v0.1 缺口 V5，设计文档第 16 章）
   * ══════════════════════════════════════════════════════════════
   *
   * 这一块以前根本不存在 —— 游戏里没有「藏东西」这个动作。
   *
   * 【界面不许自己算】容量、隐蔽等级、运输天数、解锁门槛
   * 全部由 shop 层的 _concealedPosture() 下发，界面只负责显示。
   * 这跟 D52 的教训是同一条：数字在界面里再抄一份，
   * 迟早会跟结算对不上，而玩家是按界面那个数做决定的。 */
  function renderConcealedStorage(container, data, callbacks) {
    ensureStyles();
    var d = data || {};
    var cb = callbacks || {};
    container.innerHTML = '';
    container.className = (container.className || '').replace(/\bwl-concealed\b/g, '').trim() + ' wl-concealed';

    var points = d.points || [];
    if (!points.length) return;

    container.appendChild(el('span', {
      style: 'font-size:10px;color:' + MUTED + ';letter-spacing:.1em;',
    }, '◧ 藏匿点'));

    points.forEach(function (pt) {
      var card = el('div', {class:'wl-concealed__card'});
      var head = el('div', {class:'wl-concealed__head'});
      head.appendChild(el('b', {style:'font-size:12px;color:' + PHOSPHOR + ';'},
        (pt.label || pt.key) + (pt.installed ? ' LV' + pt.level : '')));
      head.appendChild(el('span', {class:'wl-concealed__cap'},
        pt.installed
          ? ('容 ' + pt.capacity + ' 格 · 已用 ' + pt.used + ' 格 · 空 ' + pt.free + ' 格'
             + (pt.itemCount != null ? ' · 共 ' + pt.itemCount + ' 件' : ''))
          : '未建'));
      card.appendChild(head);

      /* 暗格：隐蔽等级必须写在脸上 ——
       * 玩家要能自己判断「这批货蹲不躲得过搜查」。 */
      if (pt.key === 'hideout') {
        var concealText = !pt.installed ? '没有暗格可查'
          : (pt.conceal >= 3 ? '隐蔽 3：彻查也翻不出来'
            : (pt.conceal === 2 ? '隐蔽 2：只有彻查会翻出来'
              : '隐蔽 1：重点排查就会翻出来'));
        card.appendChild(el('p', {class:'wl-concealed__desc'}, concealText));
      }

      /* 隐藏仓库：解锁门槛与运输天数。
       * 门槛没到就把「还差多少」写出来 —— 玩家得知道差什么才能去挣。 */
      if (pt.key === 'offsite') {
        if (!pt.installed && pt.unlock) {
          var u = pt.unlock;
          card.appendChild(el('p', {class:'wl-concealed__desc'},
            '解锁需要：整体声誉 ' + u.minRep + '（' + (u.repMet ? '已达成' : '还差 ' + u.repLeft) + '）' +
            '、成交 ' + u.minTrades + ' 笔（' + (u.tradesMet ? '已达成' : '还差 ' + u.tradesLeft) + '）。'));
        }
        if (pt.installed) {
          card.appendChild(el('p', {class:'wl-concealed__desc'},
            '运输耗时 ' + pt.transitDays + ' 天 —— 货在路上的这几天既搜不到也取不回。'));
        }
      }

      if (pt.desc) card.appendChild(el('p', {class:'wl-concealed__desc'}, pt.desc));

      /* 在途的货：单列，玩家看得见「还有几天到」。 */
      if (pt.transitList && pt.transitList.length) {
        var tr = el('div', {class:'wl-concealed__transit'});
        tr.appendChild(el('span', {class:'wl-concealed__transit-title'}, '在途 ' + pt.transitList.length + ' 件'));
        pt.transitList.forEach(function (t) {
          var line = el('div', {class:'wl-concealed__transit-row'});
          line.appendChild(el('span', {}, t.name || '货'));
          line.appendChild(el('b', {}, '第 ' + t.arriveDay + ' 天' + (t.back ? '到店' : '送达')));
          tr.appendChild(line);
        });
        card.appendChild(tr);
      }

      /* 藏匿点里的货：逐件列出，可取回。 */
      if (pt.items && pt.items.length) {
        var list = el('div', {class:'wl-concealed__items'});
        pt.items.forEach(function (it) {
          var row = el('div', {class:'wl-concealed__item-row'});
          row.appendChild(el('span', {}, it.icon + ' ' + (it.name || '货')));
          var btn = el('button', {type:'button',class:'wl-btn wl-btn--sm'},
            pt.key === 'offsite' ? '运回（' + pt.transitDays + ' 天）' : '取回');
          on(btn, 'click', function () {
            if (cb.onWithdraw) cb.onWithdraw(pt.key, it.id);
          });
          row.appendChild(btn);
          list.appendChild(row);
        });
        card.appendChild(list);
      }

      /* 建 / 升级 */
      var actions = el('div', {class:'wl-concealed__actions'});
      if (!pt.installed) {
        var blocked = (pt.key === 'offsite' && pt.unlock && !pt.unlock.unlocked);
        var iBtn = el('button', {type:'button',class:'wl-btn wl-btn--sm'},
          '建 ' + pt.label + ' ¤' + pt.installCost);
        iBtn.disabled = blocked || (d.gold || 0) < pt.installCost;
        if (blocked) iBtn.title = '解锁条件未达成';
        on(iBtn, 'click', function () { if (cb.onInstall) cb.onInstall(pt.key); });
        actions.appendChild(iBtn);
      } else if (pt.level < pt.maxLevel) {
        var cost = (pt.upgradeCost || [])[pt.level - 1];
        var uBtn = el('button', {type:'button',class:'wl-btn wl-btn--sm'},
          '升级 LV' + (pt.level + 1) + ' ¤' + cost);
        uBtn.disabled = (d.gold || 0) < cost;
        on(uBtn, 'click', function () { if (cb.onUpgrade) cb.onUpgrade(pt.key); });
        actions.appendChild(uBtn);
      } else {
        actions.appendChild(el('small', {class:'wl-concealed__max'}, '已达最高等级'));
      }
      card.appendChild(actions);
      container.appendChild(card);
    });
  }

  /* ══════════════════════════════════════════════════════════════
   * 搜查压力面板 —— v0.1 缺口 V3
   * ══════════════════════════════════════════════════════════════
   *
   * 这一块以前根本不存在 —— 游戏里没有「搜查」这个动作，
   * 玩家也就没有任何理由去建暗格、升级暗格。
   *
   * 【界面不许自己算】
   *   压力条、还差多少、够得着哪一档 —— 全部由 shop 层的
   *   searchPressure() 下发，界面只负责显示。
   *   跟 D52 的教训同一条：数字在界面里再抄一份，
   *   迟早会跟结算对不上，而玩家是按界面那个数做决定的。
   *
   * 【为什么这六条必须全列出来】
   *   「可能会被查」这种话对玩家没用。
   *   玩家要的是：哪几条已经满足、还差哪几条、差多少。
   *   差多少 → 他知道该先卖货还是先做别的。 */
  function renderSearchPressure(container, data, callbacks) {
    ensureStyles();
    var d = data || {};
    var cb = callbacks || {};
    container.innerHTML = '';
    container.className = (container.className || '').replace(/\bwl-search\b/g, '').trim() + ' wl-search';

    var pressure = d.pressure || {};
    var triggers = pressure.triggers || [];
    var tiers = d.tiers || [];

    container.appendChild(el('span', {
      style: 'font-size:10px;color:' + MUTED + ';letter-spacing:.1em;',
    }, '🔍 搜查压力'));

    /* 压力条：已满足 / 总条数。 */
    var met = pressure.metCount || 0;
    var total = pressure.total || triggers.length || 0;
    var bar = el('div', {class:'wl-search__bar'});
    var fill = el('div', {class:'wl-search__fill'});
    fill.style.width = (total ? Math.round(met / total * 100) : 0) + '%';
    if (pressure.ready) fill.className += ' wl-search__fill--hot';
    bar.appendChild(fill);
    bar.appendChild(el('span', {class:'wl-search__bar-text'},
      met + ' / ' + total + ' 条'));
    container.appendChild(bar);

    /* 六条条件逐条列出：已达 / 还差多少。 */
    var list = el('div', {class:'wl-search__list'});
    triggers.forEach(function (t) {
      var row = el('div', {class:'wl-search__row' + (t.met ? ' wl-search__row--met' : '')});
      row.appendChild(el('span', {class:'wl-search__row-label'},
        (t.met ? '✓ ' : '· ') + t.label));
      row.appendChild(el('span', {class:'wl-search__row-value'},
        t.met
          ? ('已达成（' + t.current + '）')
          : (t.current + ' / ' + t.target + '，还差 ' + t.left)));
      row.title = t.desc || '';
      list.appendChild(row);
    });
    container.appendChild(list);

    /* 三档搜查分别会查到哪、后果是什么。
     *
     * 玩家必须能看见「暗格升级买到了什么」——
     * 否则升级暗格就成了一次数值盲选。 */
    if (tiers.length) {
      var tlist = el('div', {class:'wl-search__tiers'});
      tiers.forEach(function (t) {
        var card = el('div', {class:'wl-search__tier'});
        var head = el('div', {class:'wl-search__tier-head'});
        head.appendChild(el('b', {}, t.label));
        head.appendChild(el('span', {class:'wl-search__tier-min'},
          '第 ' + t.minDays + ' 天起'));
        card.appendChild(head);
        card.appendChild(el('p', {class:'wl-search__tier-desc'}, t.desc || ''));
        var cost = el('p', {class:'wl-search__tier-cost'},
          '查到：' + (t.finds || []).map(function (f) {
            if (f === 'plain') return '明面';
            if (f === 'hideout1') return '普通暗格';
            if (f === 'hideout2') return '高级暗格';
            return f;
          }).join(' + ') +
          '　后果：声望 -' + (t.repLoss || 0) +
          '，黑市声望 -' + (t.blackRepLoss || 0) +
          '，罚款 ¤' + (t.fine || 0) +
          (t.closes ? '，并停业整顿一天' : ''));
        card.appendChild(cost);
        tlist.appendChild(card);
      });
      container.appendChild(tlist);
    }

    /* 当前状态一句话说清。 */
    var status;
    if (pressure.ready) {
      status = '六条条件都已满足 —— 官方随时会来查。' +
        (pressure.tier ? '按现在的经营天数，会来的是「' + (pressure.tierLabel || '') + '」。' : '');
    } else if (met > 0) {
      status = '风声紧起来了，但还没到动手的时候。';
    } else {
      status = '现在没人盯着你。';
    }
    container.appendChild(el('p', {class:'wl-search__status'}, status));

    /* 历史：被查过几次、每次查到了什么。 */
    var log = d.log || [];
    if (log.length) {
      var lbox = el('div', {class:'wl-search__log'});
      lbox.appendChild(el('span', {class:'wl-search__log-title'},
        '搜查记录 ' + log.length + ' 次'));
      log.slice().reverse().forEach(function (r) {
        var line = el('div', {class:'wl-search__log-row'});
        line.appendChild(el('span', {}, '第 ' + r.day + ' 天 · ' + (r.label || r.tier)));
        line.appendChild(el('b', {}, r.seizedCount > 0
          ? ('查获 ' + r.seizedCount + ' 件，罚 ¤' + r.fine)
          : ('未查获，罚 ¤' + r.fine)));
        lbox.appendChild(line);
      });
      container.appendChild(lbox);
    }
  }

  /* ══════════════════════════════════════════════════════════════
   * 生存面板 —— v0.1 缺口 V1（设计文档 14 章）
   * ══════════════════════════════════════════════════════════════
   *
   * 【这个面板为什么必须有】
   *   设计文档 14 章写着：玩家每天要吃要喝、断供会出事、
   *   长期单一饮食会营养失衡、患病是概率触发、
   *   发烧影响谈判鉴定、手抖影响鉴定精度、
   *   体力不足压低体力上限、中毒必须用解毒针清除。
   *
   *   而代码里一条都没有 —— 玩家不吃不喝也不会怎样。
   *
   * 【界面不许自己算】
   *   两条需求的值、症状列表、每个症状的具体系数、
   *   今天的患病概率、营养失衡天数、解毒针有几支 ——
   *   全部由 shop 层的 survivalPosture() 下发。
   *   跟 D52 的教训同一条：数字在界面里再抄一份，
   *   迟早会跟结算对不上，而玩家是按界面那个数做决定的。
   *
   * 【症状必须写出「具体影响什么」】
   *   光写「你发烧了」没用 —— 玩家得知道发烧压低了议价加成、
   *   压低了鉴定把握，那才知道发烧值不值得花解毒针。
   */
  function renderSurvival(container, data, callbacks) {
    ensureStyles();
    var d = data || {};
    var cb = callbacks || {};
    container.innerHTML = '';
    container.className = (container.className || '').replace(/\bwl-survival\b/g, '').trim() + ' wl-survival';

    var needs = d.needs || [];
    var symptoms = d.symptoms || [];

    container.appendChild(el('span', {
      style: 'font-size:10px;color:' + MUTED + ';letter-spacing:.1em;',
    }, '🧟 生存状态'));

    /* ── 两条需求条 ───────────────────────────────────────── */
    var bars = el('div', {class:'wl-survival__bars'});
    needs.forEach(function (n) {
      var row = el('div', {class:'wl-survival__need' + (n.low ? ' wl-survival__need--low' : '')});
      var head = el('div', {class:'wl-survival__need-head'});
      head.appendChild(el('span', {class:'wl-survival__need-label'},
        (n.icon || '') + ' ' + (n.label || '')));
      head.appendChild(el('span', {class:'wl-survival__need-value'},
        n.value + ' / ' + n.max));
      row.appendChild(head);

      var track = el('div', {class:'wl-survival__track'});
      var fill = el('div', {class:'wl-survival__fill'});
      fill.style.width = Math.max(0, Math.min(100, Math.round(n.value / (n.max || 100) * 100))) + '%';
      if (n.low) fill.className += ' wl-survival__fill--low';
      track.appendChild(fill);
      row.appendChild(track);

      /* 每天消耗多少、断供会掉多快 —— 玩家据此判断要囤多少。 */
      row.appendChild(el('div', {class:'wl-survival__need-meta'},
        '每天消耗 ' + n.drain +
        ' · 一件补回 ' + n.restore +
        ' · 断供每天多掉 ' + n.shortageDrain +
        (n.low ? '　⚠ 低于 ' + n.lowThreshold + '：患病风险上升' : '')));
      bars.appendChild(row);
    });
    container.appendChild(bars);

    /* ── 营养失衡 ─────────────────────────────────────────── */
    if (d.imbalanced) {
      container.appendChild(el('p', {class:'wl-survival__imbalance'},
        '⚠ 营养失衡：连续 ' + d.imbalanceDays + ' 天吃同一种东西' +
        (d.dietSubtype ? '（' + d.dietSubtype + '）' : '') +
        ' —— 体力恢复变慢，也更容易生病。'));
    } else if (d.imbalanceNeed) {
      container.appendChild(el('p', {class:'wl-survival__imbalance wl-survival__imbalance--ok'},
        '饮食均衡（同一类连续 ' + d.imbalanceDays + ' / ' + d.imbalanceNeed + ' 天就失衡）'));
    }

    /* ── 今天的患病概率 ───────────────────────────────────── */
    var risk = d.illnessRisk;
    if (Number.isFinite(risk)) {
      container.appendChild(el('p', {class:'wl-survival__risk'},
        '今日患病概率 ' + Math.round(risk * 100) + '%' +
        (d.exposure ? '（污染暴露 ' + d.exposure + '）' : '')));
    }

    /* ── 症状清单：每一条都写清楚「具体影响什么」 ─────────── */
    if (!symptoms.length) {
      container.appendChild(el('p', {class:'wl-survival__status'}, '身体没问题。'));
    } else {
      var list = el('div', {class:'wl-survival__symptoms'});
      symptoms.forEach(function (s) {
        var card = el('div', {class:'wl-survival__symptom' +
          (s.persistent ? ' wl-survival__symptom--persistent' : '')});
        var head = el('div', {class:'wl-survival__symptom-head'});
        head.appendChild(el('b', {}, (s.icon || '') + ' ' + (s.label || '')));
        head.appendChild(el('span', {class:'wl-survival__symptom-meta'},
          s.persistent
            ? '不会自己好'
            : ('还剩 ' + s.daysLeft + ' 天')));
        card.appendChild(head);
        card.appendChild(el('p', {class:'wl-survival__symptom-desc'}, s.desc || ''));
        if (s.effects && s.effects.length) {
          var fx = el('div', {class:'wl-survival__symptom-effects'});
          s.effects.forEach(function (e) {
            fx.appendChild(el('span', {class:'wl-survival__effect'},
              (e.label || '') + ' ' + (e.value || '')));
          });
          card.appendChild(fx);
        }
        list.appendChild(card);
      });
      container.appendChild(list);
    }

    /* ── 解毒针：中毒时必须给得出「用哪一支」 ─────────────── */
    if (d.poisoned) {
      var box = el('div', {class:'wl-survival__antidote'});
      box.appendChild(el('span', {class:'wl-survival__antidote-title'},
        '解毒针 / 解毒剂'));
      var antidotes = d.antidotes || [];
      if (!antidotes.length) {
        box.appendChild(el('p', {class:'wl-survival__antidote-empty'},
          '仓库里没有解毒物 —— 中毒不会自己好，只能等进货。'));
      } else {
        var row = el('div', {class:'wl-survival__antidote-row'});
        antidotes.forEach(function (a) {
          var btn = el('button', {class:'wl-btn wl-survival__antidote-btn', type:'button'},
            '用掉 ' + (a.icon || '') + ' ' + (a.name || ''));
          if (cb.onUseAntidote) {
            on(btn, 'click', function () { cb.onUseAntidote(a.id); });
          }
          row.appendChild(btn);
        });
        box.appendChild(row);
      }
      container.appendChild(box);
    }

    /* ── 体力：把「为什么少了体力」写出来 ─────────────────── */
    var st = d.stamina || {};
    if (Number.isFinite(st.current)) {
      var note = '体力 ' + Math.floor(st.current) + ' / ' + st.max +
        '　每天恢复 ' + st.recover;
      if (st.weakness) note += '　（体力不足：上限与恢复都被压低）';
      else if (st.imbalanced) note += '　（营养失衡：恢复变慢）';
      container.appendChild(el('p', {class:'wl-survival__stamina'}, note));
    }
  }

  /* ══════════════════════════════════════════════════════════════
   * 黑市面板 —— v0.1 缺口 V4
   * ══════════════════════════════════════════════════════════════
   *
   * 【门槛没到 → 面板整个不出现】
   *   「接触不到」必须真的接触不到。
   *   如果面板还在、按钮还在、只是灰掉，玩家会一直点、
   *   一直看到「条件不够」——
   *   那不是「接触不到」，那是「天天被提醒自己不够格」。
   *   所以 unlocked 为假时直接 return，界面上连痕迹都不留。
   *
   * 【界面不许自己算】
   *   门槛、还差多少、每个选项给多少钱、风险多大 ——
   *   全部由 shop 层的 blackMarketPosture() 下发。
   *   跟 D52 的教训同一条：数字在界面里再抄一份，
   *   迟早会跟结算对不上，而玩家是按界面那个数做决定的。
   *
   * 【持续风险必须看得见】
   *   私留的货进挂账队列之后，界面要一直显示：
   *   还有几天脱手、每天多少概率被查。
   *   风险如果只在玩家记忆里，它就不是风险，是陷阱。 */
  function renderBlackMarket(container, data, callbacks) {
    ensureStyles();
    var d = data || {};
    var cb = callbacks || {};
    container.innerHTML = '';
    container.className = (container.className || '').replace(/\bwl-black\b/g, '').trim() + ' wl-black';

    /* 门槛 —— 不够就整个面板不出现。 */
    if (!d.unlocked) return;

    container.appendChild(el('span', {
      style: 'font-size:10px;color:' + MUTED + ';letter-spacing:.1em;',
    }, '🗡 黑市渠道'));

    /* 门槛达成状态（已经是解锁后的样子，但玩家还是该看见自己站在哪）。 */
    var access = d.access || {};
    container.appendChild(el('p', {class:'wl-black__access'},
      '黑市派声望 ' + (access.blackRep || 0) +
      '（要 ' + (access.blackRepNeed || 0) + '）· 成交 ' + (access.trades || 0) +
      ' 笔（要 ' + (access.tradesNeed || 0) + ' 笔）'));

    /* 挂账队列 —— 持续风险必须一直在眼前。 */
    var holds = d.holds || [];
    if (holds.length) {
      var hbox = el('div', {class:'wl-black__holds'});
      hbox.appendChild(el('span', {class:'wl-black__holds-title'},
        '黑市挂账 ' + holds.length + ' 笔 · 共值 ¤' + (d.totalHoldValue || 0)));
      holds.forEach(function (h) {
        var line = el('div', {class:'wl-black__hold-row'});
        line.appendChild(el('span', {}, h.name || '货'));
        line.appendChild(el('b', {class:'wl-black__hold-meta'},
          h.riskLabel + ' · 每天 ' + Math.round((h.dailyCheckChance || 0) * 100) +
          '% 被查 · 还有 ' + h.daysLeft + ' 天脱手'));
        line.title = '到期自动脱手 —— 钱早收好了，风险到此为止。';
        hbox.appendChild(line);
      });
      container.appendChild(hbox);
    }

    /* 违禁品清单 + 三个处置选项。
     *
     * 每个选项单独一张卡：钱、两个方向的声望、风险，三样都要写出来。
     * 玩家做的是**权衡**，不是点一个按钮。 */
    var contraband = d.contraband || [];
    if (!contraband.length) {
      container.appendChild(el('p', {class:'wl-black__status'},
        '仓库里没有违禁品。这条线用不上。'));
      return;
    }

    var goods = el('div', {class:'wl-black__goods'});
    contraband.forEach(function (g) {
      var row = el('div', {class:'wl-black__good'});
      row.appendChild(el('span', {class:'wl-black__good-name'}, g.name || '违禁品'));
      row.appendChild(el('span', {class:'wl-black__good-value'},
        '¤' + g.value + ' · ' + (g.risk ? g.risk.label : '')));
      goods.appendChild(row);
    });
    container.appendChild(goods);

    var opts = d.options || [];
    var list = el('div', {class:'wl-black__options'});
    opts.forEach(function (o) {
      var card = el('div', {class:'wl-black__option wl-black__option--' + (o.riskTag || 'safe')});
      var head = el('div', {class:'wl-black__option-head'});
      head.appendChild(el('b', {}, (o.icon || '') + ' ' + o.label));
      head.appendChild(el('span', {class:'wl-black__option-payout'},
        o.payout ? ('收下 ¤' + o.payout) : '不给钱'));
      card.appendChild(head);

      card.appendChild(el('p', {class:'wl-black__option-desc'}, o.desc || ''));

      /* 双向声誉 —— 上报和私留都是一边涨一边跌。 */
      var rep = el('p', {class:'wl-black__option-rep'});
      var repParts = [];
      if (o.repGain) repParts.push('总体 +' + o.repGain);
      if (o.repLoss) repParts.push('总体 -' + o.repLoss);
      if (o.blackRepGain) repParts.push('黑市派 +' + o.blackRepGain);
      if (o.blackRepLoss) repParts.push('黑市派 -' + o.blackRepLoss);
      rep.textContent = repParts.length
        ? ('声望：' + repParts.join(' · '))
        : '声望：两个方向都不动';
      card.appendChild(rep);

      card.appendChild(el('p', {class:'wl-black__option-risk'},
        '风险：' + (o.risk || '') +
        (o.key === 'keep' && o.dailyCheckChance
          ? '（每天 ' + Math.round(o.dailyCheckChance * 100) + '%，' + o.holdDays + ' 天）'
          : '')));

      var btn = el('button', {type:'button',class:'wl-btn wl-btn--sm wl-black__btn'},
        o.label);
      on(btn, 'click', function () {
        if (cb.onDispose) cb.onDispose(contraband[0].itemId, o.key);
      });
      card.appendChild(btn);
      list.appendChild(card);
    });
    container.appendChild(list);

    /* 玩家手里的两档声望 —— 上报/私留的取舍全在这两个数之间。 */
    container.appendChild(el('p', {class:'wl-black__status'},
      '当前：执法派 ' + (d.lawRep || 0) + ' · 黑市派 ' + (d.blackRep || 0) +
      ' —— 上报和私留是**相反**的两条路，走一条就得罪另一头。'));
  }

  // ── Legacy: renderMarketTicker ────────────────────────────
  function renderMarketTicker(container, events) {
    ensureStyles();
    container.innerHTML = '';
    container.className = (container.className || '').replace(/\bwl-ticker\b/g, '').trim() + ' wl-ticker';
    var items = events || [];
    if (!items.length) return;
    var text = items.join('  ·  ');
    var dur = Math.max(12, items.length * 5);
    var full = text + '　　　·　　　' + text;
    var track = el('div', {
      class: 'wl-ticker__track',
      style: 'animation:wlTickerScroll ' + dur + 's linear infinite;',
    });
    // The container already carries aria-live; a second nested region made every event announce twice.
    track.appendChild(el('span', { class: 'wl-ticker__text', 'aria-hidden': 'true' }, full));
    container.appendChild(track);
  }

  // ── Legacy: renderDispatchPanel ───────────────────────────
  // ── renderDispatchPanel：派遣 —— 先选人，再选去处 ──────────
  // data: { dispatches, tiers, cap, inFlight, gold, powerOnline, visitors }
  // callbacks: { onSend(destinationKey, npcId) }
  function renderDispatchPanel(container, data, callbacks) {
    ensureStyles();
    var d = data || {}, cb = callbacks || {};
    var list  = d.dispatches || [];
    var tiers = d.tiers || {};
    var visitors = d.visitors || [];

    container.innerHTML = '';
    container.style.cssText = '';
    container.className = 'wl-dispatch';

    var head = el('div', {class:'wl-dispatch__head'});
    head.appendChild(el('h3', {class:'wl-dispatch__title'}, '派遣队'));
    head.appendChild(el('span', {class:'wl-dispatch__cap'},
      '在途 ' + (d.inFlight || 0) + ' / ' + (d.cap || 1) +
      (d.powerOnline ? '' : ' · 电力下线，名额受限')));
    container.appendChild(head);

    // 在途
    if (list.length) {
      var statusLabels = { out: '行进中', returned: '已归来', failed: '失败', waiting: '待命', active: '行进中' };
      list.forEach(function (trip) {
        if (!trip) return;
        var row = el('article', {class:'wl-dispatch-row'});
        row.appendChild(el('span', {class:'wl-dispatch-row__icon','aria-hidden':'true'}, '🧭'));
        var info = el('div', {class:'wl-dispatch-row__info'});
        info.appendChild(el('b', {}, esc(trip.npcName || '商旅') + ' → ' +
          esc((tiers[trip.destination] && tiers[trip.destination].label) || trip.destination || '?')));
        var days = trip.daysRemaining != null ? trip.daysRemaining : trip.daysLeft;
        info.appendChild(el('small', {}, days != null ? '还剩 ' + days + ' 天' : '行程未知'));
        /* 缺陷 D75：这趟花了多少体力，必须看得见。
         *
         * `trip.staminaCost` 以前写进存档就没人读 ——
         * 「这次派遣花了 17 点体力」记下来了，
         * 玩家在面板上永远看不到。
         * 现在在途队伍这一行把它显示出来。
         *
         * 旧存档里没有这个字段（undefined），所以要容错。 */
        if (typeof trip.staminaCost === 'number' && isFinite(trip.staminaCost)) {
          var stamLine = '已耗体力 ' + trip.staminaCost + ' 点';
          if (typeof trip.staminaBase === 'number' && trip.staminaBase > trip.staminaCost) {
            stamLine += '（基准 ' + trip.staminaBase + '，省 ' +
              (trip.staminaBase - trip.staminaCost) + '）';
          }
          info.appendChild(el('small', {class:'wl-dispatch-row__stamina'}, stamLine));
        }
        /* 缺陷 D76：在途派遣要写明这趟的空手率 ——
         * 玩家在等待期就该知道回来的概率是多少。 */
        if (typeof trip.emptyRate === 'number' && isFinite(trip.emptyRate)) {
          var emptyLine = '空手率 ' + Math.round(trip.emptyRate * 100) + '%';
          if (typeof trip.emptyRateBase === 'number' && trip.emptyRateBase > trip.emptyRate) {
            emptyLine += '（基准 ' + Math.round(trip.emptyRateBase * 100) + '%）';
          }
          info.appendChild(el('small', {class:'wl-dispatch-row__empty'}, emptyLine));
        }
        /* 缺陷 D78：这趟带回的货是什么品质 —— 等待期就该知道。
         *
         * 存的是**实际区间**（偏移被夹过之后的结果），
         * 不是笼统的「+1 级」。旧存档没有这两个字段（undefined），
         * 所以要容错。 */
        if (trip.qualityEffective && trip.qualityEffective.length >= 2) {
          var qLine = '货品质 ' + _qRangeText(trip.qualityEffective);
          if (trip.qualityBase && trip.qualityBase.length >= 2 &&
              (trip.qualityBase[0] !== trip.qualityEffective[0] ||
               trip.qualityBase[1] !== trip.qualityEffective[1])) {
            qLine += '（基准 ' + _qRangeText(trip.qualityBase) + '）';
            if (trip.qualityCollapsed) qLine += '，这一带只能这样';
            else if (trip.qualityClamped) {
              qLine += '，' + (trip.qualityEffective[1] > trip.qualityBase[1] ? '顶端' : '底端') + '那档没变';
            }
          }
          info.appendChild(el('small', {class:'wl-dispatch-row__quality'}, qLine));
        }
        /* 缺陷 D79：这趟大概能带回几件货 —— 等待期就该知道。
         *
         * 件数是这趟货值量级的直接决定因素（1 件和 5 件差好几倍），
         * 以前面板上从来没写过，玩家只能等回来才知道。
         *
         * 存的是**件数区间**（count:[lo,hi]），不是某个具体数 ——
         * 因为件数本身就是随机的。旧存档没有这个字段（undefined），
         * 所以要容错。 */
        if (trip.lootCount && trip.lootCount.length >= 2) {
          var cntLine = '预计带回 ' + _countText({countMin: trip.lootCount[0],
            countMax: trip.lootCount[1], countFixed: trip.lootCount[0] === trip.lootCount[1]});
          if (trip.rareChance > 0) {
            var rLo = Math.round((1 - Math.pow(1 - trip.rareChance, trip.lootCount[0])) * 100);
            var rHi = Math.round((1 - Math.pow(1 - trip.rareChance, trip.lootCount[1])) * 100);
            cntLine += ' · 稀有货 ' + (rLo === rHi ? rLo + '%' : rLo + '-' + rHi + '%');
          }
          info.appendChild(el('small', {class:'wl-dispatch-row__count'}, cntLine));
        }
        row.appendChild(info);
        row.appendChild(el('span', {class:'wl-dispatch-row__status'}, statusLabels[trip.status] || trip.status || '—'));
        container.appendChild(row);
      });
    } else {
      container.appendChild(el('p', {class:'wl-empty'}, '目前没有在途的派遣队。'));
    }

    // 选人
    var picker = el('div', {class:'wl-dispatch__picker'});
    picker.appendChild(el('span', {class:'wl-dispatch__label'}, '派谁去'));
    if (!visitors.length) {
      picker.appendChild(el('p', {class:'wl-empty'}, '今天没有空闲的商旅可以出行。'));
      container.appendChild(picker);
      return;
    }
    var chosenId = visitors[0].id;
    var chips = el('div', {class:'wl-dispatch__chips'});
    /* 缺陷 D75：换人以后，体力代价会变（不同委托人的标签不同）。
     * 所以档次那一排必须**跟着重画** —— 否则屏幕上写着 A 的体力，
     * 派出去的却是 B，账和界面又对不上了。
     *
     * renderTierRows 在下面用函数声明赋值，这里先占位。 */
    var renderTierRows = null;
    /* 缺陷 D77：商旅的**派遣后果**面板。
     *
     * 以前芯片上只有名字，标签和后果一个字都没有 ——
     * 而「武装」「可靠」「搜索:医疗」这些标签是真的在跑：
     * 体力 ×0.7、空手率 -8 个百分点、品质 +1、货更偏向某个品类。
     *
     * 现在把选中那个人的标签和逐条后果摆出来。 */
    var traitPanel = el('div', {class:'wl-dispatch__traits'});
    /* 缺陷 D77：每个委托人身上的标签与后果摘要（数据来自 shop 下发）。 */
    function _visitorTraits(v) {
      var t = (v && v.dispatchTraits) || null;
      var tags = (v && v.tags) || [];
      return {
        tags: tags,
        staminaFactor: t && typeof t.staminaFactor === 'number' ? t.staminaFactor : null,
        emptyDelta: t && typeof t.emptyDelta === 'number' ? t.emptyDelta : null,
        qualityShift: t && typeof t.qualityShift === 'number' ? t.qualityShift : null,
        lootCategories: (t && t.lootCategories) || [],
        effects: (t && t.effects) || []
      };
    }
    /* 品类键 → 人话。用 Core.CATEGORY_NAMES，界面不自己抄一份。 */
    function _catLabel(cat) {
      var core = window.WastelandCore;
      return (core && core.CATEGORY_NAMES && core.CATEGORY_NAMES[cat]) || cat;
    }
    /* 缺陷 D78：品质区间 → 人话。
     * 单点写「2 级」，区间写「2-3 级」——
     * 「必然 2 级」和「2 到 3 级之间」是两件不同的事，不能写成同一个形状。 */
    function _qRangeText(r) {
      if (!r || r.length < 2) return '?';
      if (r[0] === r[1]) return r[0] + ' 级';
      return r[0] + '-' + r[1] + ' 级';
    }
    /* 缺陷 D79：件数 → 人话。
     * 「固定 2 件」和「1-3 件」是两件不同的事 —— 同样不能写成同一个形状。 */
    function _countText(o) {
      if (!o) return '?';
      if (o.countFixed) return '固定 ' + o.countMin + ' 件';
      return o.countMin + '-' + o.countMax + ' 件';
    }
    /* 缺陷 D79：稀有命中率 → 人话。
     * 至少撞上一个的概率是个**区间**（因为件数本身随机），
     * 写成区间比写一个期望值诚实。 */
    function _rareText(o) {
      if (!o || !o.hasRare) return null;
      var lo = Math.round(o.rareAnyLow * 100);
      var hi = Math.round(o.rareAnyHigh * 100);
      if (lo === hi) return '稀有货 ' + lo + '%';
      return '稀有货 ' + lo + '-' + hi + '%';
    }
    function _renderTraits() {
      while (traitPanel.firstChild) traitPanel.removeChild(traitPanel.firstChild);
      var v = null;
      for (var i = 0; i < visitors.length; i++) {
        if (visitors[i].id === chosenId) { v = visitors[i]; break; }
      }
      if (!v) return;
      var tr = _visitorTraits(v);
      /* 标签本体 */
      if (tr.tags.length) {
        var tagRow = el('div', {class:'wl-dispatch__trait-tags'});
        tr.tags.slice(0, 8).forEach(function (t) {
          tagRow.appendChild(el('i', {class:'wl-trait-tag'}, t));
        });
        traitPanel.appendChild(tagRow);
      }
      /* 逐条后果 —— 数字全部来自 shop 下发的 effects，不在这里另算。 */
      if (tr.effects.length) {
        var effRow = el('p', {class:'wl-dispatch__trait-eff'});
        effRow.textContent = '他出门带着这些：' +
          tr.effects.map(function (e) {
            return (e.tag || '标签') + ' → ' + (e.text || '');
          }).join('，') + '。';
        traitPanel.appendChild(effRow);
      } else if (tr.tags.length) {
        traitPanel.appendChild(el('p', {class:'wl-dispatch__trait-eff'},
          '他身上的标签不影响派遣（空手率、体力、战利品都不变）。'));
      }
    }
    visitors.forEach(function (visitor, index) {
      var chip = el('button', {type:'button','data-npc':visitor.id,
        class:'wl-chip' + (index === 0 ? ' wl-chip--on' : ''),
        'aria-pressed': index === 0 ? 'true' : 'false'}, visitor.name || '商旅');
      on(chip, 'click', function () {
        chosenId = visitor.id;
        // 单选：把选中态收敛到这一颗
        var all = chips.children || [];
        for (var k = 0; k < all.length; k++) {
          var node = all[k];
          if (!node.classList || !node.classList.contains('wl-chip')) continue;
          var isThis = node === chip;
          node.classList.toggle('wl-chip--on', isThis);
          node.setAttribute('aria-pressed', isThis ? 'true' : 'false');
        }
        /* 缺陷 D75：换人 → 重画档次那一排（体力代价变了） */
        if (renderTierRows) renderTierRows();
        /* 缺陷 D77：换人 → 重画这个人的派遣后果 */
        _renderTraits();
      });
      chips.appendChild(chip);
    });
    picker.appendChild(chips);
    /* 缺陷 D77：选中那个人的标签与后果摆在这里。 */
    picker.appendChild(traitPanel);
    _renderTraits();
    container.appendChild(picker);

    // 选去处
    //
    // 档位列表必须**完全由传入的 tiers 决定**。
    //
    // 以前这里写死了 `['suburb', 'midrange', 'deepzone']`，
    // 于是宗门遗迹（sect_ruins）被整个丢掉了 ——
    // core 里有它的战利品表，shop 里按世界把它放出来，
    // 只有 UI 不知道它存在。结果是：
    //   · 宗门界最强的档位永远派不出去（期望货值 ¤532 / 每点体力 ¤14）
    //   · 只剩 sect_ruins 可用时，面板一个按钮都不渲染，
    //     玩家看到一堆提示文字却哪儿也派不出去
    // 硬编码一份「已知档位名单」= 每次新增档位都要记得改两个地方，
    // 漏了就是静默的功能缺失。这里改成遍历传入的 tiers，
    // 加档位只需要改 shop 那边一处。
    var destRow = el('div', {class:'wl-dispatch__dests'});
    /* 遍历顺序要稳定：按 label 排序会让按钮顺序随文案变化，
     * 用 key 的字母序则与定义顺序无关但可预期。 */
    var tierKeys = Object.keys(tiers).sort();
    /* 缺陷 D75：档次这一排要能**重画** ——
     * 换一个委托人，体力代价就可能变（不同人的标签不同）。
     * 所以它是一个函数，不是直接画一次。
     *
     * 体力代价的来源是 tier.staminaByNpc[委托人id]（shop 下发的表），
     * 界面只查表，不自己算 —— 免得两处口径分叉。 */
    renderTierRows = function () {
      while (destRow.firstChild) destRow.removeChild(destRow.firstChild);
      tierKeys.forEach(function (key) {
        var tier = tiers[key];
        if (!tier) return;
        var affordable = (d.gold || 0) >= tier.fee;
        var full = (d.inFlight || 0) >= (d.cap || 1);
        /* 缺陷 D75：体力也要算进「能不能派」。
         *
         * 以前面板只按钱和名额禁用按钮 ——
         * 体力不够的派遣，界面看着完全正常，
         * 点下去才被弹回来一句「体力不足」。
         * 玩家会以为这按钮坏了。 */
        var tierStamina = null;
        if (tier.staminaByNpc && tier.staminaByNpc[chosenId] != null) {
          tierStamina = tier.staminaByNpc[chosenId];
        } else if (typeof tier.stamina === 'number') {
          tierStamina = tier.stamina;
        }
        var haveStamina = (d.stamina == null || tierStamina == null)
          ? true
          : (d.stamina >= tierStamina);
        /* 缺陷 D76：空手率同样要算进「派谁」。
         *
         * 空手率取决于委托人标签（武装 / 可靠 / 不可靠），
         * 换一个人概率就变了 —— 和体力代价一个道理。
         * 数据来自 shop 下发的 tier.emptyByNpc[委托人id]。 */
        var tierEmpty = null;
        if (tier.emptyByNpc && tier.emptyByNpc[chosenId] != null) {
          tierEmpty = tier.emptyByNpc[chosenId];
        } else if (typeof tier.emptyRate === 'number') {
          tierEmpty = tier.emptyRate;
        }
        var btn = el('button', {type:'button',class:'wl-btn wl-btn--sm wl-dispatch__dest',
          'aria-label':'派遣前往' + tier.label + '，补给费 ¤' + tier.fee +
            (tierStamina != null ? '，体力 ' + tierStamina + ' 点' : '') +
            (tierEmpty != null ? '，空手率 ' + Math.round(tierEmpty * 100) + '%' : '')}, tier.label);
        // 同 disabled 的坑：el() 走 setAttribute，用属性赋值才不会落成字符串 "null"
        btn.disabled = !affordable || full || !haveStamina;
        on(btn, 'click', function () {
          if (cb.onSend) cb.onSend(key, chosenId);
        });
        /* 缺陷 D75：体力代价必须写在按钮旁边。
         *
         * 以前这一行只有「¤补给费 · N天」——
         * 体力是**真实扣掉**的资源（playerSkill.health），
         * 却不在这块面板上露出一个字。
         * 玩家点下去被弹回来才知道有这东西，
         * 而弹回来的那句话报的还是**基准值**，跟他真派成时扣的数对不上。
         *
         * 现在写清楚三件事：实付多少体力、当前还剩多少体力、
         * 以及如果这个人有「高体力」，省了多少。 */
        var metaParts = [];
        metaParts.push('¤' + tier.fee);
        metaParts.push(tier.days + '天');
        if (tierStamina != null) {
          var stamText = '体力 ' + tierStamina;
          if (tier.staminaBase != null && tier.staminaBase > tierStamina) {
            stamText += '（基准 ' + tier.staminaBase + '，省 ' +
              (tier.staminaBase - tierStamina) + '）';
          }
          metaParts.push(stamText);
        }
        /* 缺陷 D76：空手率必须写在按钮旁边。
         *
         * 以前这一行只有「¤补给费 · N天」——
         * 空手率是**真实概率**（回来时空手 = 白赔补给费），
         * 却不在这块面板上露出一个字。
         * 玩家派出之前不知道这趟有三成概率空手，
         * 空手了也不知道那是运气还是必然。
         *
         * 现在写清楚：实际空手率，以及比档位基准低了多少
         * （换了个「武装」「可靠」的人会低）。 */
        if (tierEmpty != null) {
          var emptyText = '空手 ' + Math.round(tierEmpty * 100) + '%';
          if (tier.emptyBase != null && tier.emptyBase > tierEmpty) {
            emptyText += '（基准 ' + Math.round(tier.emptyBase * 100) + '%，省 ' +
              Math.round((tier.emptyBase - tierEmpty) * 100) + ' 个百分点）';
          }
          metaParts.push(emptyText);
        }
        /* 缺陷 D77：这个人的**专长**在这个档位派不派得上。
         *
         * 品类偏置的机制在 core 的 _biasPool：把偏好品类的 SKU
         * 在池子里多放一份（权重 ×2）。但池子里一件都没有的时候，
         * 它原样返回 —— 偏置**等于没做**。
         *
         * 以前这件事没有任何地方说：
         * 派个「搜索:医疗」的人去近郊（那边一件药都没有），
         * 界面、事件、战利品生成全都不提 ——
         * 玩家派出去才发现「他跟个普通人带回的没区别」。
         *
         * 现在按档位说清楚：哪些专长用得上、哪些白搭。
         * 数据来自 shop 下发的 tier.biasByNpc[委托人id]。 */
        var bias = (tier.biasByNpc && tier.biasByNpc[chosenId]) || null;
        if (bias && bias.dead && bias.dead.length) {
          var deadText = '他的「' + bias.dead.map(_catLabel).join('、') +
            '」专长在这里用不上（这一带没有）';
          if (bias.useful && bias.useful.length) {
            deadText += '，只有「' + bias.useful.map(_catLabel).join('、') + '」用得上';
          }
          metaParts.push(deadText);
        }
        /* 缺陷 D78：这个档位带回的货**是什么品质**。
         *
         * 以前面板上只有「品质 +1 级」这种**偏移量**说法（来自 D77 的逐条后果），
         * 但：
         *   1. 档位自己的品质区间**从来没写过** ——
         *      玩家不知道派去近郊会带回 1–3 级的货还是 3–5 级的货；
         *   2. 偏移是被夹在档位区间里的 ——
         *      sect_outskirts 基准 [1,2]，「可靠」+1 → [2,2]（**必然 2 级**）；
         *      deepzone 基准 [2,5]，「可靠」+1 → [3,5]（顶端那档一点没涨）。
         *      同一个「可靠」在两个档位是两件完全不同的事，
         *      而面板上写的是同一句「+1 级」。
         *
         * 现在把**实际区间**写出来，并说明夹取：
         *   「品质 2-3 级（基准 1-3，靠得住 +1 级）」
         *   「品质 2 级（基准 1-2，这一带只能这样，靠得住 +1 级）」
         *
         * 数据来自 shop 下发的 tier.qualityByNpc[委托人id]，
         * 口径是 core 的 dispatchQualityRange。 */
        var qual = (tier.qualityByNpc && tier.qualityByNpc[chosenId]) || null;
        if (qual && qual.effective && qual.base) {
          var qText = '品质 ' + _qRangeText(qual.effective);
          /* 只有当这个人的标签真的改了品质时才提偏移 —— */
          /* 没改的人（shift=0）只报区间，不说「+0 级」。 */
          if (qual.shift) {
            var up = qual.shift > 0;
            qText += '（基准 ' + _qRangeText(qual.base) + '，' +
              (up ? '好' : '差') + ' ' + Math.abs(qual.shift) + ' 级';
            if (qual.collapsed) {
              /* 塌成单点 —— 承诺比「±1 级」强得多 */
              qText += '，这一带只能这样';
            } else if (qual.clamped) {
              /* 被夹 —— 区间顶端（或底端）那档的货一点没变。
               * 方向要说清楚：+1 被夹的是**顶端**，-1 被夹的是**底端**。 */
              qText += '，但' + (up ? '顶端' : '底端') + '那档没变';
            }
            qText += '）';
          }
          metaParts.push(qText);
        }
        /* 缺陷 D79：这趟带回**几件**、能不能撞上**稀有**货。
         *
         * 以前这一行只有「¤费 · N天 · 体力 · 空手率 · 品质 · 专长」，
         * 没有一样跟「这趟能带回多少货」有关。
         * 但 core 的战利品表里每个档位都声明了 count:[lo,hi] ——
         * 1 件和 5 件的货值差好几倍。
         *
         * 更要紧的是**稀有门槛**：
         * 每个档位自己声明 rare:{chance,skus}，chance 是**逐槽位**掷的，
         * 而稀有品是单品价值差一个数量级的那一批
         * （宗门遗迹的普通货均价 ¤164，稀有货均价 ¤791）。
         *
         * 这两个数以前一个都拿不到：
         *   · count / rare.chance 在 core 的 _DISPATCH_LOOT 里，模块私有；
         *   · D77 导出了 rareChance，但 shop 和 ui 一次都没读过 ——
         *     写了没人读，等于没写。
         *
         * 现在写清楚：
         *   「1-3 件 · 稀有货 30-76%」
         *
         * 数据来自 shop 下发的 tier.lootOdds，口径是 core 的 dispatchLootOdds。 */
        var odds = tier.lootOdds || null;
        if (odds) {
          metaParts.push(_countText(odds));
          var rareTxt = _rareText(odds);
          if (rareTxt) metaParts.push(rareTxt);
        }
        /* 缺陷 D79：撞到**稀有**槽时，这个人的专长还灵不灵？
         *
         * core 的生成顺序是「稀有门槛 → _biasPool」：
         * 稀有命中时池子里**只有稀有品**，偏置叠在稀有池上。
         * 所以一个只存在于普通池的品类，撞到稀有槽时**完全失效**。
         *
         * 实测（探针 D79-b）：深入禁区的稀有池是弹药/黑货/血清/手术包 ——
         * 「搜索:电子」「搜索:食物」「搜索:机械」撞到稀有就废。
         *
         * 这条机制任何地方都没写过。 */
        var rb = (tier.rareBiasByNpc && tier.rareBiasByNpc[chosenId]) || null;
        if (rb && rb.fails && rb.fails.length) {
          var rbText = '撞上稀有货时他的「' + rb.fails.map(_catLabel).join('、') +
            '」专长失效（稀有池里没有这些）';
          if (rb.works && rb.works.length) {
            rbText += '，只有「' + rb.works.map(_catLabel).join('、') + '」还在';
          }
          metaParts.push(rbText);
        }
        var meta = el('small', {class:'wl-dispatch__dest-meta'}, metaParts.join(' · '));
        var wrap = el('div', {class:'wl-dispatch__dest-wrap'});
        wrap.appendChild(btn);
        wrap.appendChild(meta);
        destRow.appendChild(wrap);
      });
    };
    renderTierRows();
    container.appendChild(destRow);
    /* 缺陷 D75：当前体力必须看得见 ——
     * 玩家要能自己算「派这一趟还够不够」。 */
    if (d.stamina != null) {
      container.appendChild(el('p', {class:'wl-dispatch__stamina'},
        '当前体力 ' + Math.floor(d.stamina) +
        (d.staminaMax != null ? ' / ' + d.staminaMax : '') +
        ' 点（每天恢复' +
        /* 缺陷 D89：恢复多少也要写出来 ——
         * 以前这里只写「每天恢复」，不写恢复多少，
         * 玩家差 4 点体力不知道要等几天。 */
        (d.staminaRecover != null ? ' ' + d.staminaRecover + ' 点' : '') +
        '，派遣与鉴定都会消耗）。'));
    }
    /* 提示文案必须跟着**实际渲染出来的档位**走。
     * 以前这句话写死了「近郊…深入禁区…」，于是宗门界里
     * 玩家读到的是三个根本不存在的档位的说明。 */
    container.appendChild(el('p', {class:'wl-dispatch__hint'},
      tierKeys.length
        ? '派遣是补贴：' + tierKeys.map(function (k) {
            var t = tiers[k];
            return t && t.label ? t.label : k;
          }).join('、') + '；越远越贵，空手概率也越高，且要先付得起补给费。'
        : '今天没有可派出的去处。'));
    /* 缺陷 D40：派遣面板必须说清「三段闭环」。
     *
     * 实测（tests/economy-contract.cjs）：
     *   只派遣、不变现      → 8 局全灭（第 42~50 天停业，金币 -228 ~ -388）
     *   派遣 + 领回 + 出货  → 8 局全活（第 60 天金币 252 ~ 572）
     *
     * 派遣费是**先付**的，回来的战利品只是货，**放着不卖一分钱都不回本**。
     * 以前这个面板只写「派遣是补贴」，玩家读完根本不知道自己还得把货卖出去，
     * 于是只派不卖，几十天后被租金磨死，还以为游戏经济有问题。
     *
     * 这里把三段直接写出来：派出去 → 领回来 → 摆上柜台卖。
     * 第三段是**唯一能回本的一步**，必须点明。 */    container.appendChild(el('p', {class:'wl-dispatch__loop'},
      '闭环：派出去 → 领回战利品 → 摆上柜台卖出去。' +
      '补给费先付，只有第 3 步卖掉才回本 —— 只派不卖会越派越穷。'));

  }

  // ── Legacy: renderLootPanel ───────────────────────────────
  function renderLootPanel(container, lootItems, onCollect) {
    renderLootClaim(container, lootItems, { onCollectAll: onCollect });
  }

  // ── Legacy: renderShopFloor ───────────────────────────────
  function renderShopFloor(container, state, callbacks) {
    var cb = callbacks || {};
    container.innerHTML = '';
    container.style.cssText = crtPanel('padding:10px;display:flex;flex-direction:column;gap:10px;');

    var topbar = el('div', { style: 'display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid ' + PHOSPHOR_DIM + ';padding-bottom:6px;' });
    topbar.appendChild(el('span', { style: 'font-size:13px;color:' + PHOSPHOR + ';' }, '第 ' + (state.day || 1) + ' 天'));
    topbar.appendChild(el('span', { style: 'font-size:13px;color:' + AMBER + ';' }, '¤ ' + (state.cash || 0).toLocaleString()));
    container.appendChild(topbar);

    var footer = el('div', { style: 'display:flex;justify-content:flex-end;' });
    var endBtn = el('button', {
      type: 'button',
      style: 'padding:6px 18px;border:1px solid ' + PHOSPHOR + ';background:' + PHOSPHOR + '18;' +
        'color:' + PHOSPHOR + ';cursor:pointer;font-family:inherit;font-size:13px;font-weight:bold;',
    }, '结束今天 →');
    on(endBtn, 'click', function () { if (cb.onEndDay) cb.onEndDay(); });
    footer.appendChild(endBtn);
    container.appendChild(footer);
  }

  // ── Legacy: renderAuction ────────────────────────────────
  function renderAuction(container, auctionState, callbacks) {
    var cb = callbacks || {};
    var s = auctionState || {};
    container.innerHTML = '';
    container.style.cssText = '';
    container.className = 'wl-auction-content';

    // 漂流货箱缩略图：让拍卖看起来像一件具体的东西，而不是一行字。
    // 图是深底带发光描边的，不需要抠，直接当卡片用。
    var crate = (window.WL_ART && window.WL_ART['ui_auction_crate']) || '';
    if (crate) {
      var crateHead = el('div', {class:'wl-auction-head'});
      var crateImg = el('img', {class:'wl-auction-crate', src:crate, alt:'', 'aria-hidden':'true', loading:'lazy'});
      crateImg.addEventListener('error', function () { if (crateImg.parentNode) crateImg.parentNode.removeChild(crateImg); });
      crateHead.appendChild(crateImg);
      crateHead.appendChild(el('b', { style: 'font-size:14px;color:' + PHOSPHOR + ';' },
        esc(s.containerName || '未知集装箱')));
      container.appendChild(crateHead);
    } else {
      container.appendChild(el('b', { style: 'font-size:14px;color:' + PHOSPHOR + ';' },
        esc(s.containerName || '未知集装箱')));
    }

    var statusBar = el('div', { style: 'display:flex;flex-wrap:wrap;gap:8px 12px;font-size:12px;color:' + AMBER + ';' });
    statusBar.appendChild(el('span', {}, '最高价: ' + (s.currentBid != null ? s.currentBid.toLocaleString() + ' ¤' : '—')));
    statusBar.appendChild(el('span', {}, '出价方: ' + esc(s.currentBidder || '—')));
    statusBar.appendChild(el('span', {}, '回合: ' + (s.round || 1) + '/' + (s.maxRound || '?')));
    container.appendChild(statusBar);

    /* 缺陷 D44：本周线索必须画出来。
     *
     * 线索是拍卖里**唯一**由玩家拿来判断「这箱货是什么」的依据，
     * 而它以前只存在于数据里：
     *   · 商店侧每一局都生成 1~3 条（_createAuctionState）
     *   · CSS 里整套 .wl-auction__clues / .wl-clue-grid / .wl-clue-card
     *     / .wl-clue-card--revealed / .wl-clue-card__icon
     *     / .wl-clue-card__label 早就是为它写的
     *   · 界面也**确实把 clues 传进来了**（shop 的 render 里有一行 clues: auc.clues）
     *
     * 但 renderAuction 从头到尾没有读过 s.clues —— 一次都没有。
     * 于是这一整套 CSS 是**死样式**，线索也是**死数据**：
     * 玩家每周开拍卖，看见的只有货箱名、价格和出价框，
     * 永远不知道这箱货的来历。
     *
     * 现在把它画出来，复用已有的那套样式（不新造 class）。
     * 揭开的线索给 --revealed 修饰，未揭开的按遮蔽画。
     */
    var clues = Array.isArray(s.clues) ? s.clues : [];
    if (clues.length) {
      var clueBox = el('div', {class:'wl-auction__clues'});
      var clueHead = el('p', {
        style: 'margin:0 0 6px;font-size:10px;letter-spacing:.16em;color:' + MUTED + ';',
      }, '本周线索');
      clueBox.appendChild(clueHead);
      var clueGrid = el('div', {class:'wl-clue-grid'});
      clues.forEach(function (clue) {
        if (!clue) return;
        var revealed = clue.revealed !== false;
        var card = el('div', {
          class: 'wl-clue-card' + (revealed ? ' wl-clue-card--revealed' : ''),
        });
        card.appendChild(el('span', {class:'wl-clue-card__icon', 'aria-hidden':'true'},
          revealed ? '🔍' : '❔'));
        card.appendChild(el('span', {class:'wl-clue-card__label'},
          revealed ? esc(clue.label || '') : '线索尚未查明'));
        clueGrid.appendChild(card);
      });
      clueBox.appendChild(clueGrid);
      container.appendChild(clueBox);
    }

    /* 冻结款必须写出来（缺陷 D10）。
     *
     * 玩家出价以后，那笔钱就**不能再花了**。
     * 但余额显示的是全额 —— 玩家看着 ¤3000 以为自己还能花 ¤3000，
     * 实际只能花 ¤500（¤2500 冻结在拍卖上）。
     * 不说的话，玩家只会觉得「明明有钱却买不了」，像 bug。
     */
    if (s.escrow > 0) {
      container.appendChild(el('p', {
        style: 'margin:6px 0 0;font-size:12px;color:#79e7ee;',
      }, '¤' + Number(s.escrow).toLocaleString() + ' 已冻结给本次拍卖，落拍原样退回。'));
    }

    /* 缺陷 D17：本档的**出价上限**必须写出来。
     *
     * 奖池里能开出的货值有上限（这一档最贵的货就值那么多），
     * 出价却可以更高 —— 收下钱再给一件便宜的货。
     * 玩家看不见这个上限，就只能靠事后才知道自己亏了。
     *
     * 所以上限既写在界面上，也钉在输入框的 max 上：
     * 浏览器本身就会拦一道，商店那侧再拦一道（防手改/防绕过）。 */
    var bidCap = Number(s.bidCap) || 0;
    if (bidCap > 0) {
      container.appendChild(el('p', {
        style: 'margin:6px 0 0;font-size:12px;color:' + AMBER + ';',
      }, '本档上限 ¤' + bidCap.toLocaleString() + '（奖池里最贵的货就值这个价）'));
    }

    /* 缺陷 D90：最低出价必须写出来 ——
     *
     * 玩家看着「当前最高 ¤1000」，很容易以为自己出 ¤1000 就行 ——
     * 那是**连续出价**，不是**加价**。最低要出「当前价 + 一次加价幅度」，
     * 而出价低于这条线**不是没反应**，是**弃权**：
     * 回合照样推进，这一拍就没了（这一局总共只有 5~8 拍）。
     *
     * 以前这句话一个字都没有：
     *   · 输入框的 min="..." / step="..." 属性里有这个数，
     *     但那是**看不见**的（要按 F12 打开开发者工具）；
     *   · 而且那两个属性里的数是界面**自己算**的
     *     （`(s.currentBid || 0) + (s.minIncrement || 1)`）——
     *     抄了一份规则，跟结算那侧迟早走散。
     *
     * 现在 shop 把**结算用的那个**最低出价下发下来，
     * 界面只负责显示与填输入框，不许自己再算一遍。 */
    var minBid = Number(s.minBid);
    var minStep = Number(s.minIncrement) || 0;
    if (isFinite(minBid) && minBid > 0) {
      container.appendChild(el('p', {
        style: 'margin:6px 0 0;font-size:12px;color:#79e7ee;',
      }, '至少要出 ¤' + minBid.toLocaleString() +
        (minStep > 0 ? '（当前价之上每次至少加 ¤' + minStep.toLocaleString() + '）' : '') +
        '。低于这条线算弃权，这一拍就没了。'));
    }

    /* 缺陷 D65：箱里装的是什么，必须写出来。
     *
     * 线索写的是「这箱货的来历」（箱底清单、拣货单），
     * 但玩家真正要判断的是「这箱里有没有违禁品」——
     * 那决定了执法人员会不会跟价、黑市商人会不会抬价。
     *
     * 以前这个信息**只存在于数据里**（D45 修好了线索可见），
     * 但没人把「这一档有 illegal 品类」明确告诉玩家。
     * 于是玩家看到「这一轮对面没人跟价」，
     * 不知道是自己出价不够、还是对面没人想要这箱货 ——
     * 这跟 D63 之前「看不出是违禁品却被拒收」是同一种毛病。
     *
     * 现在写一行：箱里有违禁品。
     * 玩家据此知道「对面不跟价是应该的」，而且知道自己在买什么。
     */
    var crate = s.crate || null;
    if (crate && crate.contraband) {
      /* 缺陷 D66：不但说「有违禁品」，还要说**是哪几件**。
       *
       * D65 只写了一句「箱里有违禁品」，判据只认 illegal 品类 ——
       * 于是 low 档的开锁工具套装（品类是 equipment、违禁写在标签上）
       * 被整档漏掉：界面不警告、执法人员照拍，
       * 玩家付了钱才发现拿回一件 ⚡。
       *
       * 现在判据跟游戏其他地方统一，那 low 档也成了「有违禁品」的一档。
       * 但光有一句「有违禁品」还不够 ——
       * 玩家要能对上号：到底是哪几件？
       * 所以把名字写出来，跟箱底清单上那条线索对得上。 */
      var names = Array.isArray(crate.contrabandNames) ? crate.contrabandNames : [];
      var tail = names.length ? ('：' + names.join('、')) : '';
      /* 缺陷 D70：这行字以前在断言**这只箱里有**违禁品 ——
       * 「箱里有违禁品：开锁工具套装」。
       *
       * 而实际交付的是**整批货里随机的一件**（low 档 4 件里只有 1 件违禁）。
       * 实测（tools/probe/auction-manifest-scope.cjs，low 档起拍价 ¤80）：
       * 只有 127/400 的局真的交到违禁品，
       * 其余 273 次交到的是完全合法的货（多功能刀 / 碎裂地图 / 滤芯）。
       *
       * 措辞必须改成**批次口径**：箱单列着哪些货是违禁品，
       * 但这只箱实际装哪一件，结算时才知道。
       * （顺带说明：这里不是「玩家被多收了钱」——
       *   D17 的封顶保证 charge <= 货值，实测 400/400 从没多收。
       *   毛病在**信息**：玩家按「箱里一定有违禁品」在做决策。）
       */
      container.appendChild(el('p', {
        style: 'margin:6px 0 0;font-size:12px;color:#ff8ea0;',
      }, '⚡ 箱单列着违禁品' + tail +
         '（本箱未必含，结算时才知道装哪一件）。执法人员不会跟价，黑市商人会加价。'));
    }

    if (s.ended) {
      /* 缺陷 D69：结局横幅必须按**实际到手**说话。
       *
       * 以前这里只有「拍得！」和「未能拍到」两档，
       * 判据是 s.won —— 而 s.won 以前是「出价领先」，
       * 于是仓库放不下时（钱没扣、货没入库），
       * 横幅照样写「拍得！成交 ¤80」。
       *
       * 现在按 outcome 说清楚三种收场：
       *   won      拍到了，货已入库
       *   refused  你领先了，但仓库放不下 —— 本次不成交，钱没扣
       *   lost     别人拍走了
       *   void     兜底收场，没交货也没扣钱
       *
       * 旧存档没有 outcome —— 那时按 playerWon 兜底（won / lost）。 */
      var outcome = s.outcome || (s.won ? 'won' : 'lost');
      var endText, endColor;
      if (outcome === 'won') {
        endText = '拍得！成交 ¤' + (s.currentBid || 0).toLocaleString();
        endColor = PHOSPHOR;
      } else if (outcome === 'refused') {
        endText = '未能拍到（仓库放不下，本次不成交，¤' +
          (s.currentBid || 0).toLocaleString() + ' 未扣除）';
        endColor = '#ff8ea0';
      } else if (outcome === 'void') {
        endText = '未能拍到（换局提前结算，未交货也未扣款）';
        endColor = '#ff8ea0';
      } else {
        endText = '未能拍到';
        endColor = '#ff7e8e';
      }
      container.appendChild(el('b', {
        style: 'color:' + endColor + ';font-size:13px;',
      }, endText));
    } else {
      /* 缺陷 D90：最低出价用 shop 下发的那个数 ——
       * 界面**不许自己算**（`(s.currentBid || 0) + (s.minIncrement || 1)`
       * 是抄了第二份规则，跟结算那侧迟早走散）。
       * 拿不到就退回 0（这时输入框不设下限，由商店那侧去挡）。 */
      var minBid = Number(s.minBid);
      if (!isFinite(minBid) || minBid <= 0) minBid = 0;
      var bidRow = el('div', { style: 'display:flex;gap:6px;align-items:center;' });
      /* max 只在「上限 ≥ 最低出价」时才写上去。
       * 上限低于最低出价时写 max 会造出 min > max 的非法输入框，
       * 浏览器会直接把这一栏判为无效 —— 那还不如不写，
       * 让玩家照常出价、由商店那侧去挡。 */
      var bidAttrs = {
        type: 'number',
        min: String(minBid),
        step: String(s.minIncrement || 1),
        value: s.myBid != null ? String(s.myBid) : String(minBid),
        'aria-label': '竞拍出价',
        style: 'flex:1;min-width:0;min-height:44px;padding:8px;border:1px solid ' + AMBER + ';background:' + GRID_BG + ';color:' + AMBER + ';font-family:inherit;font-size:12px;',
      };
      if (bidCap > 0 && bidCap >= minBid) bidAttrs.max = String(bidCap);
      var bidInput = el('input', bidAttrs);
      bidRow.appendChild(bidInput);
      var bidBtn = el('button', {
        type: 'button',
        style: 'min-height:44px;padding:8px 12px;border:1px solid ' + AMBER + ';background:' + AMBER + '18;color:' + AMBER + ';cursor:pointer;font-family:inherit;font-size:12px;',
      }, '出价');
      on(bidBtn, 'click', function () {
        var amount = parseFloat(bidInput.value);
        if (!isNaN(amount) && cb.onBid) cb.onBid(amount);
      });
      bidRow.appendChild(bidBtn);
      container.appendChild(bidRow);
    }

    /* 缺陷 D35：上一局的收场结果。
     *
     * state.lastAuctionResult 一直在记录「这一局是怎么收的」
     * （拍数推满 / 换周补拍 / 兜底 / 赢没赢 / 最终价），
     * 但拍卖面板从来没显示过它 —— 玩家只能看当前这一局，
     * 而拍卖对象又会被下一周的新局顶掉，于是「上一局怎么收的」
     * 在界面上根本查不到。
     *
     * 现在显示出来。三种收场方式说清楚：
     *   rounds  = 拍数推满，正常结束
     *   week    = 换周时补拍结束
     *   fallback = 连补拍都没兜住的保底
     */
    var last = s.lastResult;
    if (last && typeof last === 'object') {
      var settledLabel = last.settledBy === 'rounds' ? '拍数推满，正常结束'
        : last.settledBy === 'week' ? '换周时补拍结束'
        : last.settledBy === 'fallback' ? '兜底结算' : '收场方式未知';
      /* 缺陷 D69：「你拍到了」必须对应**真的拿到货**。
       *
       * 以前这里只看 last.playerWon，而它以前是「出价领先」——
       * 仓库放不下时（outcome='refused'）钱没扣、货没入库，
       * 这一行却写着「你拍到了」。
       *
       * 现在按 outcome 说清楚：
       *   won      你拍到了
       *   refused  没拍到（仓库放不下，本次不成交，钱没扣）
       *   void     没拍到（兜底结算，未交货也未扣款）
       *   lost     没拍到
       *
       * 旧存档没有 outcome —— 那时按 playerWon 兜底。 */
      var lastOutcome = last.outcome || (last.playerWon ? 'won' : 'lost');
      var wonLabel;
      if (lastOutcome === 'won') {
        wonLabel = '你拍到了';
      } else if (lastOutcome === 'refused') {
        wonLabel = '没拍到（仓库放不下，本次不成交，钱没扣）';
      } else if (lastOutcome === 'void') {
        wonLabel = '没拍到（兜底结算，未交货也未扣款）';
      } else {
        wonLabel = '没拍到';
      }
      var lastBox = el('div', {class:'wl-auction__last'});
      lastBox.appendChild(el('span', {class:'wl-auction__last-label'}, '上一局'));
      /* 缺陷 D70：「上一局」必须报出**实际到手的是哪一件**。
       *
       * 以前这里只写「你拍到了 · 成交 ¤X」—— 玩家不知道拿到了什么货，
       * 也就没法对着箱单核账（箱单列的是**这一批**里有哪些违禁品，
       * 本箱实际装哪一件要结算时才知道）。
       *
       * 现在把货名、品质、违禁标记一起报出来，
       * 玩家当场就能对账：「拿到的是多功能刀 —— 箱单上那件开锁工具套装这箱没有。」 */
      var prizeTail = '';
      if (lastOutcome === 'won' && last.prizeName) {
        prizeTail = ' · 拍到：' + last.prizeName +
          (last.prizeQuality ? '（品质 ' + last.prizeQuality + '）' : '') +
          (last.prizeContraband ? ' ⚡ 违禁品' : '');
      }
      lastBox.appendChild(el('p', {class:'wl-auction__last-body'},
        wonLabel +
        prizeTail +
        ' · 成交 ¤' + Number(last.currentBid || 0).toLocaleString() +
        ' · 第 ' + (last.round || 0) + '/' + (last.maxRounds || 0) + ' 拍 · ' + settledLabel));
      container.appendChild(lastBox);
    }
  }

  // ── 8. renderMachineZone：机器区 + 生产排产 ───────────────
  /* data: {
   *   machines: [{id, machineKey, name, icon, w, h, level, running:{recipeId,daysLeft,totalDays}|null}],
   *   available: {machineKey: def},          // 本世界能买的机器
   *   recipes: {recipeId: def},              // 全部配方
   *   craftable: {recipeId: enabled},        // 料够不够
   *   gold, powerOnline, worldName,
   *   cols, rows, cells                      // 机器区格位（用于显示空位）
   * }
   * callbacks: { onBuy(machineKey), onProduce(machineId, recipeId) }
   */
  function renderMachineZone(container, data, callbacks) {
    ensureStyles();
    var d = data || {}, cb = callbacks || {};
    var machines = d.machines || [];
    var available = d.available || {};
    var recipes = d.recipes || {};
    var craftable = d.craftable || {};
    var cat = (window.WastelandCore && window.WastelandCore.ITEM_CATALOG) || {};

    container.innerHTML = '';
    container.className = 'wl-machines';

    // 标题由页面的 pane-heading 提供，这里只放这一节的实时状态，避免出现两个「机器区」
    var head = el('div', {class:'wl-machines__head'});
    head.appendChild(el('span', {class:'wl-machines__world'},
      esc(d.worldName || '') + ' · ' + machines.length + ' 台在架'));
    container.appendChild(head);

    var power = el('p', {class:'wl-machines__power' + (d.powerOnline ? '' : ' wl-machines__power--off')},
      d.powerOnline ? '⚡ 电力在线，机器可以开工' : '⚠ 断电：机器停工，批次原地等待，不消耗原料');
    container.appendChild(power);

    /* 缺陷 D31：产线停摆原因与批次分布。
     * 以前这里只有一句「⚠ 断电」，玩家分不清
     * 「整条产线都在等电」和「只有某几批在等」。 */
    var prod = d.production || {};
    if (prod.total) {
      var prodLine = el('p', {class:'wl-machines__production'});
      prodLine.textContent = '在跑批次 ' + (prod.running || 0) + ' / ' + prod.total +
        (prod.parked ? '（' + prod.parked + ' 批停着：' + (prod.idleReason || '等条件') + '）' : '');
      container.appendChild(prodLine);
    }

    /* 机器区容量（缺陷 D14）：以前界面上一个数字都没有，
     * 玩家只收到一句「机器区已经排满。先腾个位置。」，
     * 却不知道自己有多少格、能不能扩、更不知道怎么腾。 */
    if (d.zoneCells) {
      var capLine = el('p', {class:'wl-machines__capacity'},
        '机器区 ' + (d.zoneUsed || 0) + '/' + (d.zoneCells || 0) + ' 格' +
        (d.zoneCanGrow ? '（升级仓储可再扩一排）' : ''));
      container.appendChild(capLine);
    }

    // 在架机器
    if (!machines.length) {
      container.appendChild(el('p', {class:'wl-empty'},
        '机器区还是空的。生产要在这里放机器——下面「可添置」里选一台。'));
    }
    machines.forEach(function (m) {
      var card = el('article', {class:'wl-machine'});
      var chead = el('div', {class:'wl-machine__head'});
      chead.appendChild(iconNode(m.icon, '🏗', 'wl-machine__icon'));
      var title = el('div', {class:'wl-machine__title'});
      title.appendChild(el('b', {}, esc(m.name)));
      title.appendChild(el('small', {}, 'LV' + (m.level || 1) + ' · ' + (m.w || 1) + '×' + (m.h || 1) + ' 格'));
      chead.appendChild(title);
      if (m.running) {
        chead.appendChild(el('span', {class:'wl-machine__busy'},
          '运行中 ' + (m.running.totalDays - m.running.daysLeft) + '/' + m.running.totalDays + ' 天'));
      }
      card.appendChild(chead);

      /* 拆解与升级（缺陷 D14）：
       * 拆机是机器区唯一的出口 —— 没有它，机器区满了之后产线就锁死了；
       * 升级是 machine.level 唯一的来源 —— 没有它，
       * 「机器越好越稳」那条失败率减免永远不生效。 */
      var acts = el('div', {class:'wl-machine__actions'});
      if (m.upgradeCost != null && cb.onUpgrade) {
        var upBtn = el('button', {type:'button',class:'wl-btn wl-btn--sm',
          'aria-label':'把' + m.name + '升到 LV' + ((m.level || 1) + 1)},
          '升级 LV' + ((m.level || 1) + 1) + ' ¤' + m.upgradeCost);
        /* 缺陷 D80：升级按钮必须写出**这笔钱买到了什么**。
         *
         * 以前只写「升级 LV3 ¤420」—— 玩家知道要花多少钱，
         * 但不知道机器升级到底带来了什么。
         * 实际上机器升级唯一的收益就是**降低失败率**
         * （core 的 recipeFailChance，每级减免 4 个百分点），
         * 而这个收益在界面上一个字都没有。
         *
         * 现在写「升级后失败率 X%」，玩家能拿它跟自己现在那台比。
         * 有几道配方会变，就报几道（全是同一个数时只报一个）。 */
        var nextRates = m.failRatesNext || null;
        if (nextRates) {
          var pairs = [];
          Object.keys(nextRates).forEach(function (rid) {
            var cur = (m.failRates && m.failRates[rid] != null) ? m.failRates[rid] : null;
            if (cur == null) return;
            if (Math.abs(cur - nextRates[rid]) < 0.0001) return;
            pairs.push([rid, cur, nextRates[rid]]);
          });
          if (pairs.length) {
            var rateTxt = pairs.map(function (p) {
              var r = recipes[p[0]];
              return (r && r.label ? r.label : p[0]) + ' ' +
                Math.round(p[1] * 100) + '%→' + Math.round(p[2] * 100) + '%';
            }).join('、');
            upBtn.title = '升级后失败率：' + rateTxt;
            acts.appendChild(el('small', {class:'wl-machine__upgrade-gain'},
              '升级后失败率 ' + rateTxt));
          }
        }
        upBtn.disabled = (d.gold || 0) < m.upgradeCost;
        on(upBtn, 'click', function () { if (cb.onUpgrade) cb.onUpgrade(m.id); });
        acts.appendChild(upBtn);
      } else if (m.upgradeCost == null && m.maxLevel) {
        acts.appendChild(el('small', {class:'wl-machine__max'}, '已达最高等级'));
      }
      if (cb.onScrap) {
        var scrapBtn = el('button', {type:'button',class:'wl-btn wl-btn--sm wl-btn--danger',
          'aria-label':'拆掉' + m.name + '，回收 ¤' + (m.scrapValue || 0)},
          '拆掉 ¤' + (m.scrapValue || 0));
        scrapBtn.disabled = !!m.running;
        on(scrapBtn, 'click', function () { if (cb.onScrap) cb.onScrap(m.id); });
        acts.appendChild(scrapBtn);
      }
      card.appendChild(acts);

      var list = el('div', {class:'wl-machine__recipes'});
      var def = (window.WastelandCore && window.WastelandCore.machineDef)
        ? window.WastelandCore.machineDef(m.machineKey) : null;
      var ids = (def && def.recipes) || [];
      /* 别界的机器：只留一条说明，不列配方。
       * 换了界以后，别的界买的机器还摆在机器区上（机器是玩家自己的资产，
       * 不该凭空消失），但它开不了工 —— 列着配方只会让人点了吃一句「这里做不了」。
       * 把话说清楚，机器区不会显得像坏了。 */
      if (m.foreign) {
        card.appendChild(el('p', {class:'wl-machine__foreign'}, m.foreignLabel || '别界的手艺，本界开不了工'));
        card.appendChild(list);
        container.appendChild(card);
        return;
      }
      ids.forEach(function (rid) {
        var recipe = recipes[rid];
        if (!recipe) return;
        /* 缺陷 D31：「能不能开工」由商店给权威答案（m.canRun），
         * 界面不再自己重算一遍。
         * 以前两边各算各的（界面：!m.running && d.powerOnline；商店：_machineCanRun），
         * 一旦不同步，玩家就会看到「按钮能点，点了却被拒」。 */
        var machineReady = (m.canRun !== undefined)
          ? !!m.canRun
          : (!m.running && d.powerOnline);
        var canDo = machineReady && craftable[rid];
        var blockedReason = !machineReady
          ? (m.busy ? '这台机器上还有一批活没做完' : '断电，机器停工')
          : (!craftable[rid] ? '原料不够' : '');
        var row = el('div', {class:'wl-machine__recipe'});
        var label = el('div', {class:'wl-machine__recipe-label'});
        label.appendChild(el('b', {}, esc(recipe.label)));
        var ins = (recipe.inputs || []).map(function (need) {
          var sku = cat[need.skuId];
          return (sku ? sku.name : need.skuId) + '×' + need.qty;
        }).join(' + ');
        var outSku = cat[recipe.output.skuId];
        /* 缺陷 D80：失败率要写**这台机器的实际值**。
         *
         * 以前写的是 recipe.failChance —— 配方基准值，与机器等级无关。
         * 于是「机器越好越稳」（每级减免 4 个百分点）在界面上完全隐形：
         * 一台 LV3 的机器实际失败率比这里写的低 8 个百分点，
         * 而每台机器写的都是同一个数。
         *
         * 现在用商店下发的 failRates（与真正判失败的那一处同源），
         * 拿不到就退回基准值（不崩、不说谎）。 */
        var actualFail = (m.failRates && m.failRates[rid] != null)
          ? m.failRates[rid]
          : (recipe.failChance || 0);
        var failLabel = '失败率 ' + Math.round(actualFail * 100) + '%';
        /* 有等级减免时明说「比基础低 N 个百分点」——
         * 玩家这才知道这台机器为什么比别台稳。 */
        var baseFail = recipe.failChance || 0;
        if (baseFail - actualFail > 0.0001) {
          failLabel += '（基础 ' + Math.round(baseFail * 100) + '%，LV' + (m.level || 1) +
            ' 低 ' + Math.round((baseFail - actualFail) * 100) + ' 个百分点）';
        }
        label.appendChild(el('small', {},
          ins + ' → ' + (outSku ? outSku.name : recipe.output.skuId) + '×' + recipe.output.qty +
          ' · ' + recipe.days + ' 天 · ' + failLabel));
        /* 缺陷 D81：失败时出什么货，必须写在配方卡上。
         *
         * 以前只写「失败率 8%」—— 失败时玩家拿到的是一堆废料，
         * 这个事实对损益的影响极大：
         *   自制电台 成功 ¤640，失败 烧毁电路×2 = ¤24 —— 差 616
         *   洗髓丹   成功 ¤1200，失败 废丹×3 = ¤66 —— 差 1134
         *
         * 玩家能算出失败率，却算不出失败后手里是什么、亏多少。
         * 而且失败产物可能**比成品还占仓库格子**：
         *   疗伤丹 失败 2 格 vs 成品 1 格
         *   洗髓丹 失败 3 格 vs 成品 1 格
         * 失败不只是亏钱，还堵仓库。
         *
         * 数据来自商店下发的 failOutputs / successOutputs（core 口径）。 */
        var failOut = (d.failOutputs && d.failOutputs[rid]) || null;
        if (failOut) {
          var okOut = (d.successOutputs && d.successOutputs[rid]) || null;
          var failTxt = '失败出 ' + failOut.name + '×' + failOut.qty +
            '（约 ¤' + failOut.totalValue + '）';
          if (okOut) {
            failTxt += '，成功值约 ¤' + okOut.totalValue +
              '，这一炉差 ¤' + Math.max(0, okOut.totalValue - failOut.totalValue);
          }
          if (failOut.cells > (okOut ? okOut.cells : 0)) {
            failTxt += '，且占 ' + failOut.cells + ' 格（成品只占 ' +
              (okOut ? okOut.cells : 1) + ' 格）';
          }
          label.appendChild(el('small', {class:'wl-machine__fail-out'}, failTxt));
        }
        row.appendChild(label);
        var btn = el('button', {type:'button',class:'wl-btn wl-btn--sm',
          'aria-label':'在' + m.name + '上开始' + recipe.label}, '开工');
        btn.disabled = !canDo;
        if (blockedReason) btn.title = blockedReason;
        on(btn, 'click', function () { if (cb.onProduce) cb.onProduce(m.id, rid); });
        row.appendChild(btn);
        list.appendChild(row);
      });
      card.appendChild(list);
      container.appendChild(card);
    });

    // 可添置的机器
    var keys = Object.keys(available);
    if (keys.length) {
      var shop = el('div', {class:'wl-machines__shop'});
      shop.appendChild(el('span', {class:'wl-machines__shop-title'}, '■ 可添置（本世界）'));
      keys.forEach(function (k) {
        var def = available[k];
        var card = el('div', {class:'wl-machine-buy'});
        var info = el('div', {class:'wl-machine-buy__info'});
        var buyHead = el('b', {});
        buyHead.appendChild(iconNode(def.icon, '🏗', 'wl-machine-buy__icon'));
        buyHead.appendChild(document.createTextNode(' ' + def.label));
        info.appendChild(buyHead);
        info.appendChild(el('small', {}, def.desc || ''));
        info.appendChild(el('small', {class:'wl-machine-buy__cost'},
          '¤' + def.cost + ' · ' + def.w + '×' + def.h + ' 格'));
        card.appendChild(info);
        var btn = el('button', {type:'button',class:'wl-btn wl-btn--sm'}, '添置 ¤' + def.cost);
        btn.disabled = (d.gold || 0) < def.cost;
        on(btn, 'click', function () { if (cb.onBuy) cb.onBuy(k); });
        card.appendChild(btn);
        shop.appendChild(card);
      });
      container.appendChild(shop);
    }

    // 在跑的批次
    var running = machines.filter(function (m) { return m.running; });
    if (running.length) {
      var prod = el('div', {class:'wl-machines__running'});
      prod.appendChild(el('span', {class:'wl-machines__shop-title'}, '■ 在跑'));
      running.forEach(function (m) {
        var recipe = recipes[m.running.recipeId];
        prod.appendChild(el('div', {class:'wl-machine-run'},
          esc(m.name) + ' · ' + esc(recipe ? recipe.label : m.running.recipeId) +
          ' · 还剩 ' + m.running.daysLeft + ' 天'));
      });
      container.appendChild(prod);
    }
  }

  // ── 9. renderWorldPicker：今天在哪一界开张 ────────────────
  /* data: { worldId, worldPlace, locked, worlds:[{id,name,mark,color,status}], day }
   * callbacks: { onPickWorld(worldId) }
   */
  function renderWorldPicker(container, data, callbacks) {
    ensureStyles();
    var d = data || {}, cb = callbacks || {};
    var worlds = d.worlds || [];

    container.innerHTML = '';
    container.className = 'wl-worlds';

    // 同上：标题交给 pane-heading，这里只说今天开在哪
    var head = el('div', {class:'wl-worlds__head'});
    head.appendChild(el('span', {class:'wl-worlds__place'},
      '第 ' + (d.day || 1) + ' 天 · 开在' + esc(d.worldPlace || '空间夹层')));
    container.appendChild(head);

    var grid = el('div', {class:'wl-worlds__grid'});
    worlds.forEach(function (w) {
      var playable = w.status === 'playable';
      var active = w.id === d.worldId;
      var card = el('button', {
        type: 'button',
        class: 'wl-world' + (active ? ' wl-world--active' : '') + (playable ? '' : ' wl-world--wip'),
        'aria-pressed': active ? 'true' : 'false',
      });
      // 场景缩略图：有图就把卡片做成一张小风景，没图退回原来的符号。
      // 开发中的世界也有图——玩家能看见规划，比一排灰框有说服力。
      var scene = (window.WL_ART && window.WL_ART['world_' + w.id]) || '';
      if (scene) {
        var thumb = el('img', {class:'wl-world__scene', src:scene, alt:'', 'aria-hidden':'true', loading:'lazy', decoding:'async'});
        thumb.addEventListener('error', function () {
          if (thumb.parentNode) thumb.parentNode.removeChild(thumb);
          card.classList.remove('wl-world--has-scene');
        });
        card.classList.add('wl-world--has-scene');
        card.appendChild(thumb);
      } else {
        card.appendChild(el('span', {class:'wl-world__mark','aria-hidden':'true'}, w.mark || '◇'));
      }
      card.appendChild(el('b', {class:'wl-world__name'}, esc(w.name)));
      card.appendChild(el('small', {class:'wl-world__status'},
        !playable ? '开发中' : (active ? '今天在这里' : '可转场')));
      // 开发中的世界是死按钮，但保留在那里，让玩家看得见规划
      card.disabled = !playable || active || d.locked;
      on(card, 'click', function () { if (cb.onPickWorld) cb.onPickWorld(w.id); });
      grid.appendChild(card);
    });
    container.appendChild(grid);

    if (d.locked) {
      container.appendChild(el('p', {class:'wl-worlds__note'},
        '今天已经开张接客，换世界要等明天结束营业。'));
    }
  }

  // ── mount / unmount helpers ──────────────────────────────
  function mount(node, fn) { if (fn) fn(node); }
  function unmount(node) { if (node) node.innerHTML = ''; }

  // ── 公开 API ─────────────────────────────────────────────
  window.WastelandUI = {
    VERSION: '3',
    // New CRT functions
    worldForNpc: worldForNpc,
    renderGrid: renderGrid,
    renderCounter: renderCounter,
    renderNpcQueue: renderNpcQueue,
    renderMarketBoard: renderMarketBoard,
    renderIntelBoard: renderIntelBoard,
    renderReceivables: renderReceivables,
    renderEventLog: renderEventLog,
    renderReputation: renderReputation,
    renderContacts: renderContacts,
    renderItemDetail: renderItemDetail,
    renderLootClaim: renderLootClaim,
    renderBaseView: renderBaseView,
    renderConcealedStorage: renderConcealedStorage,
    /* v0.1 缺口 V1：玩家生存面板。 */
    renderSurvival: renderSurvival,
    /* v0.1 缺口 V3：搜查压力面板。 */
    renderSearchPressure: renderSearchPressure,
    /* v0.1 缺口 V4：黑市面板。 */
    renderBlackMarket: renderBlackMarket,
    renderMachineZone: renderMachineZone,
    renderWorldPicker: renderWorldPicker,
    // Legacy compat
    renderShopFloor: renderShopFloor,
    renderAuction: renderAuction,
    renderMarketTicker: renderMarketTicker,
    renderDispatchPanel: renderDispatchPanel,
    renderLootPanel: renderLootPanel,
    mount: mount,
    unmount: unmount,
  };

}());
