/* 界门交易 · 小游戏 · 共享 root
 * ─────────────────────────────────────────────────────────────
 *
 * 【为什么需要这个文件】
 *
 *   微信小游戏的 require 把每个文件包进**一层独立的函数作用域**，
 *   那层作用域里既没有 `window` 全局，`this` 也是 undefined。
 *   实测（开发者工具 2.02.2608080 / 基础库 3.18.2）：
 *
 *     [probe-top] {"topThisUndefined":true,"topThisType":"undefined",
 *                  "hasWindow":false,"hasGameGlobal":true,"hasGlobalThis":true}
 *
 *   而逻辑三件的收尾是：
 *     core:  }(typeof window!=='undefined'?window:this);
 *     npc:   }(typeof window!=='undefined'?window:this);
 *     shop:  }(window);
 *
 *   所以它们拿不到 root：
 *     · core/npc 退到 `this` → undefined → "Cannot set properties of undefined"
 *     · shop 直接 `window` → ReferenceError
 *
 *   另外两条常规路子也都堵死了：
 *     · 改全局 window —— GameGlobal.window 是 getter、无 setter、
 *       non-configurable，改不了（实测 hasSet:false conf:false）。
 *     · 运行时读源码再 new Function —— 包内 .js 用
 *       wx.getFileSystemManager().readFileSync 读会 permission denied
 *       （实测 src/wasteland-core.js 读不出来），所以拿不到源码字符串。
 *
 * 【解法】
 *   因为模块作用域是**函数作用域**，`var window = X` 会**遮蔽**外层的全局。
 *   所以构建时给逻辑三件各加一行「注入前缀」：
 *
 *     var window = require('./../minigame/root.js').root;
 *
 *   这一行让 shop.js 的 `}(window));` 拿到我们的 root，
 *   也让 core.js 的 `typeof window!=='undefined'?window:this` 走 window 那条路。
 *
 *   三个文件拿到的必须是**同一个**对象 —— 所以 root 挂在
 *   GameGlobal 上（小游戏运行时是全局单例，天然不串），
 *   并且 require 缓存保证同一进程只建一次。
 *
 * 【零改动复用还在吗】
 *   在 —— **仓库里的 src/ 一个字节都没动**。
 *   注入只发生在**构建产物**里（minigame/dist/src/），
 *   源文件与产物文件都能通过「去掉注入前缀后逐字节相等」这条校验。
 *   见 build.mjs 的 verifyLogicInjection() 与
 *   tests/minigame-wx-runtime-contract.cjs 的第 6 组。
 */

/* 已建好的 root —— 进程内唯一。 */
var root = null;

/* 造 root。
 *
 * document / localStorage 由调用方注入（小游戏里是 DOM 替身 + wx 存储，
 * 测试里是 vm 沙箱里的替身）。
 *
 * 【踩过的坑: create 必须能「补齐」已有的 root】
 *   早先这里写成 `if (root) return root;` —— 于是:
 *     · module.exports.root 在模块加载时就调了 get()，root 变成空壳
 *     · 之后 create(doc, storage) 看到 root 非空，**直接返回**
 *     · document / localStorage 永远没被塞进去
 *   症状是 shop.js 的 mount() 里 `root.document` 是 null → 返回 null
 *   → 报「模块装载失败」。
 *
 *   修法: create 无论 root 在不在，都要把 document / localStorage 补上。 */
function create(doc, storage) {
  if (!root) root = { WL_ART: null };
  root.document = doc;
  root.localStorage = {
    getItem: function (k) { return storage.getItem(k); },
    setItem: function (k, v) { storage.setItem(k, v); },
    removeItem: function (k) { storage.removeItem(k); }
  };
  return root;
}

/* 拿 root —— 没有就先造一个空的（让调用方后续补 document）。 */
function get() {
  if (!root) root = { document: null, localStorage: null, WL_ART: null };
  return root;
}

module.exports = {
  root: get(),
  create: create,
  get: get,
  /* 供测试用：重置单例（真机上永远用不到）。 */
  _reset: function () { root = null; return get(); }
};
