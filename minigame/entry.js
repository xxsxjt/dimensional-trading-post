/* 界门交易 · 微信小游戏 · 入口桩
 * ─────────────────────────────────────────────────────────────
 *
 * 微信小游戏的入口文件**必须**叫 game.js 且放在包根目录。
 *
 * 但真正的入口逻辑（game.js 本体）在 minigame/ 目录下，
 * 因为它和逻辑层三件（src/）之间有**固定的一层相对关系**：
 *
 *   minigame/logic-wx.js  →  require('../src/wasteland-core.js')
 *
 * 这条路径在仓库里是  minigame/ → src/  ✓
 * 在包里也必须是      minigame/ → src/  ✓
 *
 * 所以包的布局是：
 *
 *   dist/
 *     game.js      ← 本文件（入口桩，一行 require）
 *     game.json
 *     minigame/    ← 适配层（与仓库同名同层）
 *     src/         ← 逻辑三件（与仓库同名同层）
 *     assets/
 *
 * 这样「仓库里跑」和「包里跑」的相对路径**完全一致** ——
 * 不会出现「开发机好好的，上真机就 require 不到」。
 */

require('./minigame/game.js');
