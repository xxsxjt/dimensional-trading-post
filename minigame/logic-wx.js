/* 微信小游戏运行时 · 逻辑层装载器
 * ─────────────────────────────────────────────────────────────
 *
 * 【为什么单独一个文件】
 *   game.js 里原来用 node:fs + node:vm 读源码并跑沙箱。
 *   那是**开发机**的做法 —— 微信小游戏运行时没有 Node API，一 require 就炸。
 *
 *   所以拆成两个装载器：
 *     logic-wx.js   —— 真机用。无 Node 依赖。
 *     logic-node.js —— 测试用。vm 沙箱，每个实例独立，状态不串。
 *
 *   game.js 通过全局 __MINIGAME_LOGIC_LOADER__ 决定用哪个，缺省就是 logic-wx.js。
 *
 * 【真机的 window 问题 —— 已实测的结论】
 *
 *   微信的 require 把每个文件包进**一层独立的函数作用域**，
 *   那层作用域里既没有 `window` 全局，`this` 也是 undefined：
 *
 *     [probe-top] {"topThisUndefined":true,"topThisType":"undefined",
 *                  "hasWindow":false,"hasGameGlobal":true,"hasGlobalThis":true}
 *
 *   而逻辑三件的收尾是：
 *     core:  }(typeof window!=='undefined'?window:this);
 *     npc:   }(typeof window!=='undefined'?window:this);
 *     shop:  }(window);
 *
 *   常规两条路都堵死了：
 *     · 改全局 window —— GameGlobal.window 是 getter、无 setter、
 *       non-configurable（实测 hasSet:false conf:false），改不了。
 *     · 运行时读源码再 new Function —— 包内 .js 用
 *       wx.getFileSystemManager().readFileSync 读会 permission denied，
 *       拿不到源码字符串。
 *
 * 【解法：模块作用域注入】
 *   既然模块作用域是**函数作用域**，`var window = X` 就会**遮蔽**外层全局。
 *   构建时给逻辑三件各加一行前缀（只在**产物**里加，仓库 src/ 一个字节不动）：
 *
 *     var window = require('../minigame/root.js').root;
 *
 *   探针在真机上验证过（[probe-inject] writeOk:true / shadowed:true /
 *   sameShared:true / cross.sameRoot:true）—— 这条路成立。
 *
 *   所以本文件现在只做一件事：**按依赖顺序 require 那三个文件**。
 *
 * 【装载顺序】
 *   core → npc → shop。shop 挂 WastelandShop 时要读
 *   root.WastelandCore / root.WastelandNPC，顺序错了就是 undefined。
 */

var LOGIC_FILES = ['wasteland-core', 'wasteland-npc', 'wasteland-shop'];

/* 拿到全局对象。小游戏是 GameGlobal；Node 是 globalThis；都没有就退到 this。 */
function globalScope() {
  if (typeof GameGlobal !== 'undefined' && GameGlobal) return GameGlobal;
  if (typeof globalThis !== 'undefined' && globalThis) return globalThis;
  if (typeof global !== 'undefined' && global) return global;
  return this;
}

/* 装载逻辑层。
 *
 * @param {object} document  DOM 替身
 * @param {object} storage   存储适配层（getItem/setItem/removeItem）
 * @param {object} [opt]     可选：{ eachFile }
 * @return {object} 那扇「窗」—— 逻辑三件的挂载点
 */
function load(document, storage, opt) {
  opt = opt || {};
  var g = globalScope();

  /* 共享 root —— 逻辑三件都挂在它上面。
   * 必须是**同一个对象**：core/npc/shop 互相要读对方的导出。
   *
   * root.js 是 require 进来的，模块缓存保证同一进程只建一次；
   * 小游戏运行时本身是全局单例，天然不串。 */
  var rootModule = require('./root.js');
  var root = rootModule.create(document, storage);

  /* 顺带把 window 挂到全局上 —— 有些逻辑会读全局的 window。
   * 注意 GameGlobal.window 是只读 getter，不能直接赋值，
   * 所以这里挂到 root 上就够了（逻辑层用的是注入的局部 window）。 */
  try { g.__WL_ROOT = root; } catch (e) { /* 挂不上也不影响 —— 逻辑层不依赖它 */ }

  /* 按依赖顺序装载。 */
  LOGIC_FILES.forEach(function (name) {
    require('../src/' + name + '.js');
    if (opt.eachFile) opt.eachFile(name);
  });

  return root;
}

module.exports = {
  load: load,
  LOGIC_FILES: LOGIC_FILES,
  globalScope: globalScope
};
