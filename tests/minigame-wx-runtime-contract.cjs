/* 微信小游戏运行时契约 —— 真机没有 window，也没有 Node
 * ─────────────────────────────────────────────────────────────
 *
 * 【这份测试在守什么】
 *   前面三套契约测的是**逻辑对不对**。
 *   这一套测的是**能不能在真机上活下来**。
 *
 *   微信小游戏的运行时和浏览器有三条硬差异，
 *   每一条都足以让整包白屏：
 *
 *     1. **没有 window 全局**。
 *        微信的 require 把每个文件包进一层**独立的函数作用域**，
 *        那层作用域里 `typeof window === 'undefined'`、`this === undefined`。
 *        而 shop.js 结尾是 `}(window));` —— 直接 ReferenceError。
 *
 *     2. **没有 Node API**。
 *        game.js 早先 require('node:fs') / require('node:vm')，
 *        小游戏运行时一 require 就炸。
 *
 *     3. **逻辑层是全局单例**。
 *        真机上所有模块必须挂在**同一个** root 上，
 *        否则 core/npc/shop 三者互相看不见对方的导出。
 *
 * 【这份测试测的是「产物」，不是仓库源码】
 *   这是关键。
 *
 *   真机跑的是 **minigame/dist/** 里的构建产物，
 *   而产物里的逻辑三件**多了一行注入前缀**：
 *
 *     var window = require('../minigame/root.js').root;
 *
 *   （为什么需要注入，见 minigame/root.js 的说明。）
 *
 *   所以这份测试要**加载 dist/ 里的文件** ——
 *   测的必须是真正会发到用户手机上的那份东西。
 *   只测仓库源码的话，注入这一步就没人守了。
 *
 *   没构建过就跳过（不算失败）—— 先跑 npm run minigame:build。
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const MG_DIR = path.join(ROOT, 'minigame');
const DIST = path.join(MG_DIR, 'dist');

let passed = 0;
function ok(cond, label) {
  if (!cond) { console.error('  X ' + label); process.exitCode = 1; return; }
  passed++;
}

/* ══ 模拟真机沙箱 ═════════════════════════════════════════════
 *
 * 与 core-loop 契约的假沙箱不同，这里刻意**拿走**三样东西：
 *   · window
 *   · node:fs / node:vm / node:path
 *   · 每实例独立的 vm 沙箱（真机是全局单例）
 */
function makeWxRuntime() {
  const canvas = {
    width: 375, height: 667,
    getContext: () => ({
      measureText(t) { return { width: String(t).length * 7 }; },
      save() {}, restore() {}, setTransform() {}, clearRect() {},
      fillRect() {}, strokeRect() {}, fillText() {}, drawImage() {},
      font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textBaseline: 'top'
    })
  };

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
    onShow() {},
    setStorageSync(k, v) { storage.setItem(k, v); },
    getStorageSync(k) { return storage.getItem(k) || ''; },
    removeStorageSync(k) { storage.removeItem(k); }
  };

  const sandbox = {
    console, Math, Date, JSON, Object, Array, String, Number, Boolean,
    parseInt, parseFloat, isNaN, setTimeout, clearTimeout,
    wx: fakeWx,
    module: { exports: {} },
    exports: {},
    process: undefined,        /* 小游戏没有 process */
    __MINIGAME_NO_AUTOBOOT: true,
    __dirname: DIST,
    __filename: path.join(DIST, 'game.js')
  };
  /* 真机的全局对象叫 GameGlobal. */
  sandbox.GameGlobal = sandbox;
  /* 没有 window —— 这是这轮测试要守的核心. */
  if ('window' in sandbox) delete sandbox.window;

  const ctx = vm.createContext(sandbox);
  ctx.globalThis = ctx;
  ctx.GameGlobal = ctx;

  /* 模块缓存 —— 微信的 require 是**带缓存**的.
   * 这条很要紧:
   *   共享 root 必须**只建一次**,
   *   否则三个逻辑模块拿到三个不同的 root, 互相看不见对方的导出.
   *   真机上靠微信的缓存保证, 这里必须照样实现. */
  const moduleCache = new Map();

  /* ── 迷你 CommonJS 装载器 ────────────────────────────────────
   *
   * 【为什么不能直接用 Node 的 require】
   *   微信的 require 是在**游戏上下文**里求值文件,
   *   所以文件里的 `window` / `this` 都能拿到全局.
   *
   *   Node 的 require 在**模块作用域**里求值:
   *   文件里的 `this` 是 module.exports, `window` 走 Node 的全局.
   *
   *   差别是致命的 —— 逻辑三件的收尾:
   *     core:  }(typeof window!=='undefined'?window:this);
   *     shop:  }(window);
   *   用 Node require 求值, 它们会挂到**另一个对象**上,
   *   core/npc/shop 三者互相看不见对方的导出.
   *
   * 所以这里用 vm.runInContext 在沙箱里求值 —— 和微信一致.
   *
   * 【相对路径按「调用方文件所在目录」解析】
   *   微信的 require('./platform.js') 是相对**发起 require 的那个文件**,
   *   不是相对包根.
   *
   *   【踩过的坑: require 必须是「每个模块一份」的词法绑定】
   *     早先这里把 require 挂在 ctx 上（全局可变）,
   *     进入文件前改 ctx.require, 退出时还原.
   *     那样做**只在 require 立即执行时正确** ——
   *     可 logic-wx.js 里的 require 是在**函数里延迟调用**的
   *     （load() 被 Game 构造时才调）,
   *     那时 ctx.require 早就被别的模块覆盖/还原了,
   *     于是 require('./root.js') 按 dist/ 解析 → dist/root.js → ENOENT.
   *
   *     微信的做法是: require 是**每个模块自己的**词法绑定 ——
   *     每个文件被包成 function(module, exports, require, ...) 求值,
   *     require 固定指向那个文件所在目录.
   *     所以这里必须照做: 用一个 wrapper 函数把 require 传进去,
   *     而不是靠全局变量传递.
   *
   * 【另一个坑: module 必须逐层保存/还原】
   *   嵌套 require 时如果不还原 ctx.module,
   *   内层文件结尾的 `module.exports = {...}` 会写到**外层**的 module 上.
   *   症状是 `screens.MenuScreen is not a constructor` —— 极难定位. */
  function makeRequire(baseDir) {
    return function mgRequire(id) {
      if (id.startsWith('node:')) {
        throw new Error('真机没有 Node API, 却 require 了 ' + id);
      }
      if (!id.startsWith('.')) return require(id);

      /* 相对**调用方文件**所在目录 —— 与微信一致. */
      const resolved = path.resolve(baseDir, id);

      /* 命中缓存就直接返回 —— 与微信一致. */
      if (moduleCache.has(resolved)) return moduleCache.get(resolved);

      const code = fs.readFileSync(resolved, 'utf8');

      /* 每个文件一份独立的 module / exports —— 和 CommonJS 语义一致. */
      const mod = { exports: {} };
      const prev = {
        module: ctx.module, exports: ctx.exports,
        dirname: ctx.__dirname, filename: ctx.__filename
      };
      ctx.module = mod;
      ctx.exports = mod.exports;
      ctx.__dirname = path.dirname(resolved);
      ctx.__filename = resolved;
      try {
        /* 关键: 把 require 当**参数**传进去 ——
         * 这样文件里（哪怕是延迟调用的函数里）拿到的 require
         * 永远绑定**自己**的目录, 不受外层影响.
         * 微信正是这么做的. */
        const wrapper = vm.runInContext(
          '(function(module, exports, require, __dirname, __filename){\n' +
          code + '\n})',
          ctx, { filename: resolved }
        );
        /* 调用 wrapper —— 参数就是这一份 module / exports / require. */
        wrapper(mod, mod.exports, makeRequire(path.dirname(resolved)),
          path.dirname(resolved), resolved);
      } finally {
        ctx.module = prev.module;
        ctx.exports = prev.exports;
        ctx.__dirname = prev.dirname;
        ctx.__filename = prev.filename;
      }
      /* 入缓存 —— 与微信一致. */
      moduleCache.set(resolved, mod.exports);
      return mod.exports;
    };
  }
  ctx.require = makeRequire(DIST);
  /* 包根的 game.js 是**入口桩** —— 它只做一件事:
   *   require('./minigame/game.js');
   * 桩本身没有 module.exports.
   *
   * 【为什么这里要跟着取一次真入口的导出】
   *   微信运行小游戏时, 入口 game.js 的返回值没人用 ——
   *   它只是「跑起来」的触发器.
   *   但测试要拿到 Game 类才能造实例,
   *   所以这里额外 require 一次真入口, 取它的 module.exports.
   *   微信的 require 有缓存, 所以这只是读缓存, 不会重复执行. */
  const entrySrc = fs.readFileSync(path.join(DIST, 'game.js'), 'utf8');
  let threw = null;
  let gameExports = null;
  try {
    vm.runInContext(entrySrc, ctx, { filename: 'game.js' });
    gameExports = ctx.require('./minigame/game.js');
  } catch (e) {
    threw = e;
  }

  /* 沙箱内求值助手.
   * 【为什么要在沙箱里断言】
   *   vm 的 contextify 会为每次属性访问生成代理包装,
   *   跨边界做 `a === b` 的对象同一性比较不可靠.
   *   真机上的不变量是「三个逻辑模块挂在同一个 root 上」——
   *   这件事必须在沙箱**内部**断言才有意义. */
  function evalIn(code) {
    return vm.runInContext(code, ctx, { filename: '<assert>' });
  }

  return { ctx, canvas, storage, threw, sandbox, evalIn, gameExports };
}

/* ══ 0. 产物必须存在 ═════════════════════════════════════════ */

if (!fs.existsSync(DIST)) {
  console.log('\n小游戏真机运行时契约：跳过（未构建）');
  console.log('  先跑：npm run minigame:build');
  process.exit(0);
}

/* ══ 1. 真机运行时能起来 ═════════════════════════════════════ */

console.log('\n[1] 真机运行时');
{
  const rt = makeWxRuntime();
  ok(!rt.threw, '1.1 入口在「无 window / 无 Node」环境下不炸' +
    (rt.threw ? '：' + rt.threw.message : ''));

  const Game = rt.gameExports && rt.gameExports.Game;
  ok(typeof Game === 'function', '1.2 导出了 Game 类');

  let game = null;
  let gthrew = null;
  try { game = new Game(rt.canvas); } catch (e) { gthrew = e; }
  ok(!gthrew, '1.3 能造出游戏实例' + (gthrew ? '：' + gthrew.message : ''));
  ok(game && !game.fatal, '1.4 没有致命错误' + (game && game.fatal ? '：' + game.fatal : ''));
}

/* ══ 2. 逻辑层挂到了同一个 root ═════════════════════════════ */

console.log('\n[2] 逻辑层挂载');
{
  const rt = makeWxRuntime();
  const Game = rt.gameExports.Game;
  /* 逻辑层是在构造 Game 时才装载的（logic-wx.js 负责），
   * 所以必须先造实例再看挂载结果. */
  const game = new Game(rt.canvas);

  /* 注入前缀让逻辑三件的 window 指向共享 root.
   *
   * 【为什么断言的是 GameGlobal.__WL_ROOT，而不是 window】
   *   注入的效果是: 在**每个逻辑模块自己的作用域**里
   *   用 `var window = ...` 遮蔽了全局.
   *   所以沙箱全局里**本来就不该有** window ——
   *   有的话反而说明注入没生效、逻辑层用了错的全局.
   *
   *   真正的不变量是「三个逻辑模块挂在同一个 root 上」，
   *   那个 root 就是 GameGlobal.__WL_ROOT。 */
  ok(rt.evalIn('typeof GameGlobal.__WL_ROOT') === 'object', '2.1 共享 root 建好了');
  ok(rt.evalIn('!!GameGlobal.__WL_ROOT.WastelandCore') === true, '2.3 WastelandCore 挂上了');
  ok(rt.evalIn('!!GameGlobal.__WL_ROOT.WastelandNPC') === true, '2.4 WastelandNPC 挂上了');
  ok(rt.evalIn('!!GameGlobal.__WL_ROOT.WastelandShop') === true, '2.5 WastelandShop 挂上了');

  /* 沙箱全局里不该有 window —— 这正是「注入生效」的证据：
   * 逻辑层用的是自己作用域里遮蔽出来的 window，不是全局的。 */
  ok(rt.evalIn('typeof window') === 'undefined', '2.2 全局里没有 window（注入遮蔽成功）');

  /* shop 挂上时 Core/NPC 必须已经就位 —— 顺序错了这里会挂空. */
  ok(rt.evalIn('typeof GameGlobal.__WL_ROOT.WastelandShop.enter') === 'function', '2.6 Shop 接口完整');
  ok(!!game.win, '2.7 Game 拿到了那扇窗');
  ok(rt.evalIn('!!(GameGlobal.__WL_ROOT.WastelandShop && ' +
    'GameGlobal.__WL_ROOT.WastelandCore && ' +
    'GameGlobal.__WL_ROOT.WastelandCore.VERSION !== undefined)') === true,
    '2.8 Core 的导出在同一个 root 上（互相看得见）');

  /* root 上必须带着 DOM 替身与存储 —— 逻辑层的 DOM 调用全靠它。 */
  ok(rt.evalIn('!!GameGlobal.__WL_ROOT.document') === true, '2.9 root 上有 document');
  ok(rt.evalIn('!!GameGlobal.__WL_ROOT.localStorage') === true, '2.10 root 上有 localStorage');
}

/* ══ 3. 走完一天 ═════════════════════════════════════════════ */

console.log('\n[3] 核心循环');
{
  const rt = makeWxRuntime();
  const Game = rt.gameExports.Game;
  const game = new Game(rt.canvas);

  const before = game.state.day;
  const btn = game.doc.getElementById('wl-end-day-btn');
  ok(btn && typeof btn.onclick === 'function', '3.1 结算按钮挂上了');
  if (btn && typeof btn.onclick === 'function') btn.onclick();
  const after = rt.evalIn('GameGlobal.__WL_ROOT.WastelandShop.getState().day');
  ok(after === before + 1, '3.2 结算后进入第 ' + (before + 1) + ' 天（实际 ' + after + '）');

  ok(!!rt.storage.getItem('xxsxWastelandShopV1'), '3.3 存档写进了 wx 存储');
}

/* ══ 4. 五个屏都搭得起来 ═════════════════════════════════════ */

console.log('\n[4] 五个屏');
{
  const rt = makeWxRuntime();
  const Game = rt.gameExports.Game;
  const game = new Game(rt.canvas);
  ['menu', 'grid', 'queue', 'counter', 'dayend'].forEach(function (name) {
    let threw = null;
    try { game.goScreen(name); game.draw(); } catch (e) { threw = e; }
    ok(!threw, '4.1 ' + name + ' 屏能搭能画' + (threw ? '：' + threw.message : ''));
  });
}

/* ══ 5. 触摸能触发点击 ═══════════════════════════════════════ */

console.log('\n[5] 触摸');
{
  const rt = makeWxRuntime();
  const Game = rt.gameExports.Game;
  const game = new Game(rt.canvas);
  game.goScreen('grid');
  game.layout.layout(game.root, 0, 0, 375, 667);

  const clickables = require(path.join(DIST, 'minigame', 'ui-canvas.js')).collectClickables(game.root);
  ok(clickables.length > 0, '5.1 有可点元素（' + clickables.length + ' 个）');

  let fired = 0;
  const target = clickables[0];
  const orig = target.onClick;
  target.onClick = function (e) { fired++; return orig && orig.call(this, e); };
  const r = target.rect;
  game.onTouchStart({ x: r.x + r.width / 2, y: r.y + r.height / 2, id: 1 });
  game.onTouchEnd({ x: r.x + r.width / 2, y: r.y + r.height / 2, id: 1 });
  ok(fired === 1, '5.2 触摸触发了一次点击');
}

/* ══ 6. 产物布局与「零改动复用」不变量 ═══════════════════════
 *
 * 包的布局必须**镜像仓库**，否则相对路径对不上.
 * 这一条要在构建之后才成立 —— 没构建就跳过, 不算失败. */

console.log('\n[6] 包布局与注入不变量');
{
  ok(fs.existsSync(path.join(DIST, 'game.js')), '6.1 包根有 game.js（微信入口要求）');
  ok(fs.existsSync(path.join(DIST, 'game.json')), '6.2 包根有 game.json');
  ok(fs.existsSync(path.join(DIST, 'project.config.json')), '6.3 包根有 project.config.json');
  ok(fs.existsSync(path.join(DIST, 'minigame', 'game.js')), '6.4 包内有 minigame/game.js');
  ok(fs.existsSync(path.join(DIST, 'minigame', 'logic-wx.js')), '6.5 包内有 minigame/logic-wx.js');
  ok(fs.existsSync(path.join(DIST, 'minigame', 'root.js')), '6.5b 包内有 minigame/root.js');

  ['wasteland-core', 'wasteland-npc', 'wasteland-shop'].forEach(function (n) {
    ok(fs.existsSync(path.join(DIST, 'src', n + '.js')), '6.6 包内 src/' + n + '.js 在');
  });

  /* 关键不变量: 仓库 src/ 一个字节都没改.
   * 产物比源码多几行注入前缀 —— 去掉前缀后必须逐字节相等.
   * 这才是「零改动复用」的准确表述. */
  const PROLOGUE_MARK =
    "var window = require('../minigame/root.js').root;\n" +
    'var document = window.document;\n';
  ['wasteland-core', 'wasteland-npc', 'wasteland-shop'].forEach(function (n) {
    const src = fs.readFileSync(path.join(ROOT, 'src', n + '.js'), 'utf8');
    const built = fs.readFileSync(path.join(DIST, 'src', n + '.js'), 'utf8');
    ok(built.includes(PROLOGUE_MARK), '6.7 ' + n + '.js 有 window/document 注入前缀');

    const idx = built.indexOf(PROLOGUE_MARK);
    const stripped = built.slice(idx + PROLOGUE_MARK.length).replace(/^\r?\n/, '');
    ok(stripped === src, '6.8 ' + n + '.js 去掉注入前缀后与仓库源码逐字节一致');
  });

  /* 仓库里的 src/ 不能被构建污染过. */
  ['wasteland-core', 'wasteland-npc', 'wasteland-shop'].forEach(function (n) {
    const src = fs.readFileSync(path.join(ROOT, 'src', n + '.js'), 'utf8');
    ok(!src.includes('minigame/root.js'), '6.9 仓库 src/' + n + '.js 未被注入污染');
  });
}

console.log('\n小游戏真机运行时契约：' + passed + ' 项通过');
