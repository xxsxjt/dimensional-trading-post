'use strict';
/* 探针：core.js 的命名常量 —— 找出「参与结算但界面上问不到」的那些。 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
}
const core = stripComments(fs.readFileSync(path.join(root, 'src/wasteland-core.js'), 'utf8'));
const shop = stripComments(fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8'));
const ui = stripComments(fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8'));

console.log('=== core 的命名常量 ===');
const consts = [];
const re = /var\s+([A-Z][A-Z0-9_]{2,})\s*=\s*([^;\n]+);/g;
let m;
while ((m = re.exec(core)) !== null) consts.push({name: m[1], value: m[2].trim()});
for (const c of consts) {
  const num = c.value.match(/^-?\d+(\.\d+)?$/);
  const uses = (core.match(new RegExp('\\b' + c.name + '\\b', 'g')) || []).length +
               (shop.match(new RegExp('\\b' + c.name + '\\b', 'g')) || []).length;
  const inUi = ui.indexOf(c.name) >= 0;
  const numInUi = num && ui.indexOf(num[0]) >= 0;
  const inShopName = shop.indexOf(c.name) >= 0;
  const flagged = uses <= 2 && !inUi && !numInUi;
  console.log(
    (flagged ? 'DEAD? ' : '      ') +
    c.name.padEnd(36) + '= ' + String(c.value).slice(0, 34).padEnd(26) +
    ' 引用=' + uses + ' shop读名=' + (inShopName ? 'Y' : 'n') +
    ' ui读名=' + (inUi ? 'Y' : 'n') + ' ui有字面量=' + (numInUi ? 'Y' : 'n')
  );
}
