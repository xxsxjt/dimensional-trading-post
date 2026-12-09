/* 开发机 / 测试 · 逻辑层装载器（vm 沙箱）
 * ─────────────────────────────────────────────────────────────
 *
 * 与 logic-wx.js 的差别只有一处：**隔离**。
 *
 * 小游戏运行时里逻辑层是全局单例（一个游戏进程一份），天然不会串。
 *
 * 但测试要在一个进程里造**多个** Game 实例，
 * 每个都必须是干净的 —— 天数、仓库、存档不能互相污染。
 * 所以这里用 node:vm 给每个实例开一个独立沙箱，
 * 沙箱里造一个自己的 window。
 *
 * 这也是之前踩过的坑：
 *   早先 platform.js 的存储是模块级单例，require 缓存让
 *   所有实例共用一份存档 —— 测试之间互相串档。
 *   现在存储是工厂，vm 沙箱也是每个实例一份，
 *   两道隔离都补上了。
 *
 * 【与真机保持一致的关键：window 注入】
 *   真机（logic-wx.js）靠**构建期注入前缀**给逻辑三件一个 window：
 *
 *     var window = require('../minigame/root.js').root;
 *
 *   这里不能照抄那行 require —— vm 沙箱里的 require 解析不了包内相对路径。
 *   但**语义必须一样**：逻辑三件看到的 window 标识符，
 *   得是那扇共享的「窗」。
 *
 *   所以这里用同一个办法：**在沙箱里注入同一行前缀**。
 *   沙箱的 window 是沙箱级全局，逻辑三件都在这个沙箱里求值，
 *   于是 `var window = ...` 会遮蔽沙箱全局的 window —— 与真机行为一致。
 *
 *   更重要的是：这保证了**测的就是跑的**。
 *   如果测试用一种 window 机制、真机用另一种，
 *   那测试通过的结论对真机就没有说服力。
 */

var fs = require('node:fs');
var path = require('node:path');
var vm = require('node:vm');

var LOGIC_FILES = ['wasteland-core', 'wasteland-npc', 'wasteland-shop'];

var ROOT = path.join(__dirname, '..');

/* 注入前缀 —— 必须与 build.mjs 里的 INJECT_PROLOGUE **逐字符一致**。
 * 不一致的话，测试验的就不是真机跑的那份东西。
 *
 * 区别只有一个：真机那行是 require 包内的 root.js，
 * 这里直接引用沙箱里的 wlRoot —— 因为 vm 沙箱里没有包内 require。
 * 但对逻辑三件而言，效果完全一样：window / document 标识符
 * 指向那扇共享的窗。 */
var INJECT_PROLOGUE =
  '/* 界门交易 · 小游戏构建注入（勿手改）\n' +
  ' * 把逻辑层挂到共享 root 上 —— 详见 minigame/root.js 的说明。\n' +
  ' * 这一行**只在产物里**，仓库 src/ 未做任何改动。 */\n' +
  'var window = require(\'../minigame/root.js\').root;\n' +
  'var document = window.document;\n';

function load(document, storage, opt) {
  opt = opt || {};

  /* 那扇「窗」—— 逻辑三件共同挂载点。 */
  var win = {
    document: document,
    localStorage: {
      getItem: function (k) { return storage.getItem(k); },
      setItem: function (k, v) { storage.setItem(k, v); },
      removeItem: function (k) { storage.removeItem(k); }
    }
  };

  var context = vm.createContext({
    window: win,
    document: document,
    console: console,
    Math: Math, Date: Date, JSON: JSON, Object: Object, Array: Array,
    String: String, Number: Number, Boolean: Boolean,
    parseInt: parseInt, parseFloat: parseFloat, isNaN: isNaN
  });

  /* 沙箱里的 wlRoot —— 对应真机的 minigame/root.js 的 root。
   * 注入前缀引用它，所以逻辑三件拿到的 window 就是这个对象。 */
  context.wlRoot = win;

  LOGIC_FILES.forEach(function (name) {
    var code = fs.readFileSync(path.join(ROOT, 'src', name + '.js'), 'utf8');
    /* 与真机一致的注入语义：给 window 标识符一个共享 root。 */
    var injected = INJECT_PROLOGUE.replace(
      "require('../minigame/root.js').root", 'wlRoot') + code;
    vm.runInContext(injected, context, { filename: name + '.js' });
    if (opt.eachFile) opt.eachFile(name);
  });

  return win;
}

module.exports = { load: load, LOGIC_FILES: LOGIC_FILES, INJECT_PROLOGUE: INJECT_PROLOGUE };
