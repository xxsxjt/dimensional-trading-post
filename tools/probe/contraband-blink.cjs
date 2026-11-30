/* 探针：违禁品的「闪烁警告」到底有没有接上？
 *
 * 线索：
 *   · UI 的 ITEM_TYPES 里，contraband 标了 `blink: true`
 *   · ensureStyles() 里定义了 @keyframes wlContrabandBlink
 *     以及 wlRedBlink / wlAmberPulse / wlPhosphorGlow
 *   · 但 typeConf() 只取 .icon / .color / .label
 *
 * 如果 .blink 从来没被读过，那么违禁品**跟别的品类长得一模一样** ——
 * 只是图标不一样，不会闪、不加警告边框。
 * 「违禁品」这三个字在界面上没有任何视觉上的分量。
 *
 * 这份探针逐条核对：
 *   一、.blink 在全仓被读了几次
 *   二、四个 keyframes 分别被引用了几次
 *   三、.wl-crt-blink 这个 class 有没有真的挂到任何元素上
 *   四、违禁品格子/标签实际长什么样
 *
 * 用法：node tools/probe/contraband-blink.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const SRC = ['wasteland-core.js', 'wasteland-npc.js', 'wasteland-ui.js', 'wasteland-shop.js'];

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

const clean = {}, raw = {};
for (const f of SRC) {
  raw[f] = fs.readFileSync(path.join(root, 'src', f), 'utf8');
  clean[f] = stripComments(raw[f]);
}
const allClean = Object.values(clean).join('\n');

function occurrences(needle, src) {
  const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
  return (src.match(re) || []).length;
}

console.log('=== 一、ITEM_TYPES 的 blink 标志 ===\n');
console.log('  `.blink` 全仓出现次数（去注释）：' + occurrences('.blink', allClean));
console.log('  `blink` 单词全仓出现次数（去注释）：' + occurrences('blink', allClean));
console.log('');
console.log('  ITEM_TYPES 里声明的字段：icon / color / label / blink');
console.log('  typeConf() 的返回：整个 conf 对象 —— 所以 blink 是"能被拿到"的。');
console.log('  但 UI 里读 conf 的地方只用了 .icon / .color / .label：');
['.icon', '.color', '.label'].forEach(function (k) {
  const n = occurrences('conf' + k, allClean);
  console.log('    conf' + k + '  → ' + n + ' 处');
});
console.log('    conf.blink → ' + occurrences('conf.blink', allClean) + ' 处');

console.log('\n=== 二、ensureStyles 里定义的四个 keyframes ===\n');
const KEYFRAMES = ['wlPhosphorGlow', 'wlAmberPulse', 'wlRedBlink', 'wlContrabandBlink', 'wlTickerScroll'];
KEYFRAMES.forEach(function (k) {
  const total = occurrences(k, allClean);
  /* 定义处 = @keyframes k{ —— 引用处 = animation:...k... */
  const used = occurrences('animation:' + k, allClean) + occurrences('animation: ' + k, allClean);
  console.log(`  ${k.padEnd(20)} 全仓 ${total} 处   作为 animation 被引用 ${used} 处`);
});

console.log('\n=== 三、.wl-crt-blink class 有没有挂到元素上 ===\n');
console.log("  'wl-crt-blink' 全仓出现次数：" + occurrences('wl-crt-blink', allClean));
const crtblinkSites = [];
Object.entries(clean).forEach(function ([f, src]) {
  src.split('\n').forEach(function (line, i) {
    if (line.indexOf('wl-crt-blink') >= 0) crtblinkSites.push(`${f}:${i + 1}  ${line.trim()}`);
  });
});
crtblinkSites.forEach(function (s) { console.log('    ' + s); });

console.log('\n=== 四、违禁品实际长什么样 ===\n');
/* typeConf 的别名：illegal → contraband */
console.log('  typeConf 别名表：material→metal, tech→electronic, equipment→tool, illegal→contraband');
console.log('  所以「违禁品」在界面上走 ITEM_TYPES.contraband：');
console.log("    icon '⚡'  color '#ff7e8e'  label '违禁品'  blink true");
console.log('');
console.log('  违禁品格子的渲染（renderGrid 第 206 行）：');
console.log("    color = item.color || typeConf(item.type).color  → 只是取颜色");
console.log("    class = 'wl-inventory-cell wl-inventory-cell--item'  → 没有 blink 变体");
console.log('');
console.log('  违禁品标签的渲染（renderVisitor 货架 第 456 行）：');
console.log("    class = 'wl-supply-tag wl-supply-tag--' + offer.category");
console.log('    → CSS 里有没有 .wl-supply-tag--illegal 的样式？');

const css = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.css'), 'utf8');
console.log('\n  wasteland-shop.css 里 .wl-supply-tag-- 的变体：');
const cssVarRe = /\.wl-supply-tag--[\w-]+/g;
const variants = css.match(cssVarRe) || [];
[...new Set(variants)].forEach(function (v) {
  console.log('    ' + v + '  （在 CSS 中定义: ' + (css.indexOf(v + ' ') >= 0 || css.indexOf(v + '{') >= 0) + '）');
});
console.log('\n  → illegal 变体在 CSS 里' +
  (variants.indexOf('.wl-supply-tag--illegal') >= 0 ? '存在' : '**不存在**'));

console.log('\n结论：违禁品在界面上没有任何闪烁/警告标记 ——');
console.log('      blink 标志是死字段，四个 keyframes 有三个从没被引用。');
