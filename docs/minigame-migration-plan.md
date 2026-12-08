# 微信小游戏迁移 · 架构方案

> 分支：`feature/minigame-core` · 范围：核心循环先行

## 一、盘点结论（实测，非估计）

| 文件 | 行数 | DOM 耦合 | 结论 |
|---|---|---|---|
| `src/wasteland-core.js` | ~2200 | **2 处**（仅 `localStorage` 存/取档） | **原样复用** |
| `src/wasteland-npc.js` | ~1700 | **0** | **原样复用** |
| `src/wasteland-shop.js` | ~11900 | 13 个函数 / 1662 行 | **原样复用**（DOM 面可枚举） |
| `src/wasteland-ui.js` | ~4100 | 25 个 render 函数，全是 DOM 构造 | **重写**（canvas 版） |
| `src/*.css` | 78KB | flex 78 处 / grid 18 处 | **重写**（canvas 无 CSS 引擎） |

**关键发现**：`shop.js` 的 251 个顶层函数里 **238 个是纯逻辑**（7140 行），
只有 13 个碰 DOM（1662 行）。且这 13 个全部是**单向输出**：
拿到数据 → 交给 `UI.renderXxx()`。

`shop.js` 对 DOM 的**方法级**需求，全部可枚举：

```
document.createElement()      68    container.appendChild     19
document.getElementById()     43    wrap.appendChild          16
document.addEventListener()    1    modal.setAttribute         2
document.removeEventListener() 1    document.body              1
document.querySelector()       1
```

`shop.js` 里的 DOM **读取**只有一处（`document.querySelector`，
用于把焦点还给「购买情报」按钮）—— 其余全是写。
这意味着 `shop.js` **不需要改一行代码**，只要小游戏侧提供一个等价的 DOM 替身。

## 二、架构：三层 + 一个替身

```
┌─────────────────────────────────────────────────────────┐
│  minigame/game.js          入口：canvas、帧循环、路由       │
├─────────────────────────────────────────────────────────┤
│  minigame/platform.js      平台适配层                      │
│    · Storage（localStorage → wx.setStorageSync）          │
│    · Platform（canvas 2D、触摸、图片加载）                 │
├─────────────────────────────────────────────────────────┤
│  minigame/domshim.js       ★ DOM 替身（关键）              │
│    给 shop.js 提供它要的那几个方法，内部转成「绘制指令」     │
│    → shop.js 一行不改                                   │
├─────────────────────────────────────────────────────────┤
│  minigame/ui-canvas.js     canvas 版 WastelandUI           │
│    保留原 25 个 render* 接口签名，内部改 canvas 绘制       │
├─────────────────────────────────────────────────────────┤
│  src/wasteland-core.js     ← 原样复用                      │
│  src/wasteland-npc.js      ← 原样复用                      │
│  src/wasteland-shop.js     ← 原样复用                      │
└─────────────────────────────────────────────────────────┘
```

### 为什么用 DOM 替身而不是改 shop.js

三条理由，每条都指向实测证据：

1. **`shop.js` 是 11900 行的规则引擎**，改它就要重测 2047 项。
   替身方案下，`shop.js` 的**行为保证与浏览器版逐字节一致** ——
   因为它跑的就是同一份源码。

2. **改 `shop.js` 会污染浏览器版**。
   浏览器版仍在服务用户，而小程序是新增端。
   把两个端的差异塞进共享文件，等于让每一处差异都变成双向负担。

3. **替身要实现的方法只有 12 个**（见上表），
   而 `wasteland-ui.js` 要实现的是 25 个 render 函数、几百次 DOM 构造 ——
   成本差了两个数量级。

### DOM 替身的设计

替身不是「模拟浏览器」，而是把 DOM 调用**翻译成绘制意图**：

| shop.js 做的事 | 替身翻译成 |
|---|---|
| `document.getElementById(id)` | 返回一个**面板句柄**（记 id + 屏幕矩形） |
| `container.appendChild(child)` | 追加到面板的子节点树 |
| `el.textContent = 'x'` | 子节点记为「一段文字」 |
| `el.style.cssText = '...'` | 解析出 `color` / `background` / `font-size` / `display` |
| `el.addEventListener('click', cb)` | 记为**可点区域**（矩形 + 回调） |
| `el.innerHTML = '<p>x</p>'` | 走同一条路（替身自带极简 HTML 解析） |

渲染时，UI 层遍历这棵树，按 `display:flex` / `grid` 的语义做**手算布局**，
再 `ctx.fillText` / `fillRect` / `drawImage` 画出来。

**注意**：这不是「完整实现 CSS」——
只实现这个游戏实际用到的那几十条声明。
布局支持 `flex`（row/column、gap、justify、align）、`grid`（等分列）、
`block`/`inline` 流式。够用即可，不做通用排版引擎。

## 三、核心循环的屏幕清单

范围：**主菜单 → 仓库 → 商旅接待 → 议价 → 结算 → 第二天**。

| 屏幕 | 复用的 render 接口 | 备注 |
|---|---|---|
| 主菜单 | 自绘 | 新开 / 继续 |
| 仓库 + 详情 | `renderGrid` / `renderItemDetail` | 拖拽改写成触摸 |
| 商旅队列 | `renderNpcQueue` | |
| 柜台（议价） | `renderCounter` | 核心 |
| 顶栏状态 | 直接读 shop 的 stats | 天数/余额/声誉/体力/需求 |
| 结算 | `endDay()` + 事件日志 | |

**这一版不做**：拍卖、派遣、黑市、搜查、藏匿点、生存面板、基地视图、世界选择。
它们在 `shop.js` 里都已经在（逻辑是通的），只是 UI 还没画 ——
后续批次按同样的「补一个 render 接口」方式逐个加上。

## 四、风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 触摸拖拽没有 `dataTransfer` | 仓库挪货、摆柜台要重写 | 触摸层保留完整序列（start/move/end），UI 层自己判定「跨过阈值 = 拖拽」 |
| 图片异步加载 | 首帧画不出图标 | `Platform.preload()` 预载 `WL_ART` 索引，加载完触发重绘 |
| 字体度量差异 | 文本溢出/截断 | canvas `measureText` 量宽度，超宽自动缩小字号或截断 |
| `localStorage` 语义不同 | 存档丢失 | `Storage` 适配层，`wx.setStorageSync` 失败时退到内存 |
| 小游戏包体限制 4MB | 258 张 PNG 放不下 | 图片走 CDN 或分包；v0.1 先只带必需图集 |
| `shop.js` 里有 `window` 依赖 | 装载失败 | 载入时建一个 `globalThis` 替身并挂 `localStorage` |

## 五、测试策略

**现有 2047 项套件必须继续全绿** —— 这是逻辑层没被改坏的唯一证据。

做法：把 `tests/lib/sandbox.cjs` 的假 DOM 换成**同一个 DOM 替身**，
这样浏览器侧的测试跑的就是小游戏侧真正用的那套 DOM 语义。

新增小游戏专属套件：
- `tests/minigame-domshim-contract.cjs` —— 替身行为与浏览器 DOM 的等价性（39 项）
- `tests/minigame-layout-contract.cjs` —— 布局算得对（不重叠、不出屏、点击命中）（52 项）
- `tests/minigame-core-loop-contract.cjs` —— 核心循环接得上（31 项）：
  启动不崩、五个屏搭得起来、shop.js 的数据真的送到 UI、
  触摸能触发点击、结算能推进到第二天、存档能存能取、
  各屏绘制不崩、点空白不崩、连玩三天不出错

三个套件都已进默认 `npm test`。

### 踩过的三个坑（留档）

1. **测试自建的 document ≠ game.js 自建的 document**。
   `game.js` 内部 `new ShimDocument()`，测试里另写一份 `new ShimDocument()`
   是**两个不同实例** —— 用错的那份查 `getElementById` 只会拿到空壳节点，
   `onclick` 自然是 undefined。查节点必须用 `game.doc`。

2. **`platform.js` 的存储不能是模块级单例**。
   `require` 有缓存 —— 单例意味着同一进程里造出来的多个 `Game`
   （比如测试里一个个 `makeGame`）**共用同一份存档**。
   第 9 个测试读档时读到的是第 5 个测试写下的数据，天数对不上。
   现在改成 `makeStorage(api)` 工厂：谁要谁 new。

3. **`ui-canvas.js` 的 `pad4` 必须返回对象**。
   写成返回数组会让所有布局坐标变成 `NaN` —— 表现为「画面全空」，
   但不报任何错，很难定位。

## 六、里程碑

| 阶段 | 交付 | 验收 |
|---|---|---|
| M1 | 骨架 + 平台层 + DOM 替身 | 替身能跑通现有全部套件 |
| M2 | canvas UI 框架（面板/文本/按钮/图片/列表） | 渲染契约套件绿 |
| M3 | 核心循环五个屏幕 | 能完整走完一天 |
| M4 | 触摸交互（点击 + 拖拽） | 拖拽契约绿 |
| M5 | 小游戏构建 + 真机预览 | 微信开发者工具里跑起来 |

**当前进度**：M1–M4 的点击部分已完成，M3 的五个屏幕能走完完整一天
（`tests/minigame-core-loop-contract.cjs` 31 项全绿）。
拖拽挪货与真机预览留在下一批次。

## 七、本批次交付物

| 文件 | 作用 |
|---|---|
| `minigame/game.js` | 入口：装载顺序、帧循环、触摸路由、UI 接口接线 |
| `minigame/platform.js` | 平台适配层：存储 / 画布 / 触摸 / 图片 |
| `minigame/domshim.js` | ★ DOM 替身 —— `shop.js` 一行不改的关键 |
| `minigame/ui-canvas.js` | 布局引擎 + 画笔 + 命中测试 |
| `minigame/screens.js` | 五个核心循环屏幕的 canvas 实现 |
| `minigame/game.json` / `project.config.json` | 微信开发者工具导入配置 |
| `minigame/build.mjs` | 构建打包 + **逻辑层逐字节一致性校验** |
| `tools/minigame/assets-pipeline.mjs` | 资源缩放管线（57.68MB → 2.59MB） |

**包体**：3.43 MB / 4 MB 上限（微信开发者工具导入 `minigame/dist/`）。

**关键不变量**：构建脚本每次都会校验 `src/wasteland-core.js`、
`src/wasteland-npc.js`、`src/wasteland-shop.js` 三件在包内与仓库源码
**逐字节一致**。一旦有人在小游戏侧偷偷改了逻辑层，构建直接失败。
