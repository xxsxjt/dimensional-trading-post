'use strict';
/* 探针：找出 shop 里定义了、却**没有任何界面消费者**的数值口径。
 *
 * 手法：把 shop.js 里所有命名常量的值抽出来，
 * 再看 ui.js 里有没有对应的**字面量**或同名字段引用。
 * 一个常量既不参与计算、也不被界面读到 —— 它就是死维度。
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
}
const shop = stripComments(fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8'));
const ui = stripComments(fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8'));
const core = stripComments(fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8'));

console.log('=== shop 的命名常量 ===');
const consts = [];
const re = /var\s+([A-Z][A-Z0-9_]{2,})\s*=\s*([^;\n]+);/g;
let m;
while ((m = re.exec(shop)) !== null) {
  consts.push({name: m[1], value: m[2].trim()});
}
for (const c of consts) {
  const num = c.value.match(/^-?\d+(\.\d+)?$/);
  const inShopUse = (shop.match(new RegExp('\\b' + c.name + '\\b', 'g')) || []).length;
  const inUi = ui.indexOf(c.name) >= 0;
  const numInUi = num && ui.indexOf(num[0]) >= 0;
  console.log(
    (num && !numInUi && inShopUse <= 2 ? 'DEAD? ' : '      ') +
    c.name.padEnd(34) + '= ' + String(c.value).slice(0, 40).padEnd(28) +
    ' shop引用=' + inShopUse + ' ui读名字=' + (inUi ? 'Y' : 'n') +
    ' ui有字面量=' + (numInUi ? 'Y' : 'n')
  );
}

console.log('');
console.log('=== ui 里引用、但 shop/core 找不到对应字段的 state 字段 ===');
const uiFields = new Set();
const fre = /\bs\.([a-zA-Z][a-zA-Z0-9_]*)/g;
while ((m = fre.exec(ui)) !== null) uiFields.add(m[1]);
const missing = [...uiFields].filter(f => {
  const re2 = new RegExp('[\\.\\[]\\s*[\'"]?' + f + '[\'"]?\\s*[\\]\\)]', 'g');
  return !(shop + core).match(re2);
});
console.log(missing.length ? missing.join(', ') : '(无)');
