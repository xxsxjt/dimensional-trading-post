/* 探针 D75：读了很多次，但从没被写过 —— 死读
 *
 * D74 那一轮扫的是「写了没人读」。
 * 这一轮反过来：**读了很多次，却从没被写过**。
 *
 * 形状：某个字段被读了好几个地方，
 * 但**没有任何一处给它赋值**（或赋的值恒等于初值）——
 * 于是它永远是一个常量/初始值，
 * 读它的人以为它在动，其实它**从来没动过**。
 *
 * 这跟 D72（净水器等级是死维度）同族：
 * 机制看起来在起作用，其实是死的。
 *
 * 做法（保守版）：
 *   1. 全仓找「读」某个标识符的行（排除赋值、排除注释、排除局部声明）
 *   2. 全仓找「写」它的行
 *   3. 读 >= 3 次、写 = 0 次 → 候选
 *
 * 误报肯定有（导出 API 的参数、回调、配置表的键），
 * 这份表是**人工核对清单**。
 *
 * 用法：node tools/probe/dead-read-scan.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const SRC = ['src/wasteland-core.js', 'src/wasteland-shop.js', 'src/wasteland-ui.js', 'src/wasteland-npc.js'];

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); })
    .replace(/(^|[^:'"])\/\/[^\n]*/g, function (m, p1) { return p1 + ' '.repeat(m.length - p1.length); });
}

console.log('══ 探针 D75：读了很多次却从没被写 ══');
console.log('');

const FILES = SRC.map(function (f) {
  const raw = fs.readFileSync(path.join(root, f), 'utf8');
  return {
    file: f.replace(/\\/g, '/'),
    raw: raw,
    lines: raw.split(/\r?\n/),
    code: stripComments(raw).split(/\r?\n/)
  };
});

/* 【一】找出所有「像状态字段」的标识符：
 *
 * 只认**在状态对象的字面量里声明过**的名字 ——
 * 也就是说，它必须是某个 state / cs / auc 对象的键。
 * 这样才能排除 appendChild / forEach / push 这类内置方法名。
 *
 * 顺带把「对象键声明」也算作一次写 —— 那才是真正的赋值点。 */
const NAMES = new Map();
function bump(n, kind, file, line, text) {
  if (!NAMES.has(n)) NAMES.set(n, {reads: [], writes: [], decls: []});
  NAMES.get(n)[kind].push({file: file, line: line, text: text});
}

FILES.forEach(function (src) {
  src.code.forEach(function (l, i) {
    const trimmed = l.trim();

    /* 【声明 = 一次写】对象字面量里的键。
     *
     * 键可以出现在行首，也可以挤在中间：
     *   `key:'smelter',label:'熔炉',cost:300,`
     * 所以不能只匹配行首 —— 那样一半以上的赋值都被漏掉，
     * 字段就��成「从没被写过」的假候选。
     *
     * 判据：前面是 `{` 或 `,`（对象字面量的键位），
     * 后面不是 `:` 的三元表达式（`? a : b` 里 `a` 后面是 `?`）。
     */
    const declRe = /(?:^|[{,])\s*([A-Za-z_][A-Za-z0-9_]{2,})\s*:\s*(?!function\b)/g;
    let dm;
    const isDeclLine = false;
    while ((dm = declRe.exec(l))) {
      bump(dm[1], 'writes', src.file, i + 1, trimmed);
    }

    /* 【读 / 写】`.name` 形态 */
    const re = /\.([A-Za-z_][A-Za-z0-9_]{2,})\b/g;
    let m;
    while ((m = re.exec(l))) {
      const n = m[1];
      /* 内置方法名直接跳过 */
      if (/^(appendChild|forEach|push|slice|indexOf|keys|random|floor|round|isFinite|isArray|createElement|getElementById|length|map|filter|reduce|join|split|replace|test|match|trim|toFixed|toString|sort|shift|unshift|pop|concat|includes|find|some|every|hasOwnProperty|valueOf|charAt|substr|substring|toUpperCase|toLowerCase|now|getTime|getFullYear|getMonth|getDate|getHours|getMinutes|getSeconds|log|warn|error|info|debug|stringify|parse|parseInt|parseFloat|keys|assign|freeze|defineProperty|createTextNode|removeChild|insertBefore|setAttribute|getAttribute|addEventListener|removeEventListener|querySelector|querySelectorAll|classList|parentNode|childNodes|firstChild|nextSibling|previousSibling|cloneNode|preventDefault|stopPropagation|dispatchEvent|getBoundingClientRect|offsetWidth|offsetHeight|clientWidth|clientHeight|scrollTop|scrollLeft|innerHTML|textContent|innerText|style|className|dataset|tagName|id|src|href|title|type|name|value|checked|disabled|placeholder|rows|cols)$/.test(n)) continue;
      /* 赋值判定：`x = v`、复合赋值 `x += v`（`x -= v` 也是写，不是读） */
      const assignRe = new RegExp('\\.' + n + '\\s*(?:[-+*/%|&^]|\\*\\*)?=(?!=)');
      if (assignRe.test(l)) bump(n, 'writes', src.file, i + 1, trimmed);
      else bump(n, 'reads', src.file, i + 1, trimmed);
    }
  });
});

/* 【二】候选：读 >= 4 次、全仓没有赋值 */
const CAND = [];
NAMES.forEach(function (e, n) {
  if (e.reads.length >= 4 && e.writes.length === 0) {
    CAND.push({name: n, reads: e.reads});
  }
});

CAND.sort(function (a, b) { return b.reads.length - a.reads.length; });

console.log('【一】读 >= 4 次、全仓没有赋值的地方');
console.log('');
if (!CAND.length) {
  console.log('  （没有候选）');
} else {
  CAND.slice(0, 40).forEach(function (c) {
    console.log('  .' + c.name + '   读 ' + c.reads.length + ' 次');
    c.reads.slice(0, 4).forEach(function (r) {
      console.log('      ' + r.file + ':' + r.line + '  ' + r.text.slice(0, 100));
    });
  });
  console.log('  共 ' + CAND.length + ' 条候选');
}
console.log('');

/* 【三】写 <= 1 次（可能是常量） */
console.log('【二】读 >= 4 次、写 <= 1 次（写一次 = 可能是常量）');
console.log('');
const CONST = [];
NAMES.forEach(function (e, n) {
  if (e.reads.length >= 4 && e.writes.length <= 1) {
    CONST.push({name: n, reads: e.reads.length, writes: e.writes});
  }
});
CONST.sort(function (a, b) { return b.reads - a.reads; });
CONST.slice(0, 30).forEach(function (c) {
  console.log('  .' + c.name + '   读 ' + c.reads + ' 写 ' + c.writes.length);
  c.writes.forEach(function (w) {
    console.log('      写: ' + w.file + ':' + w.line + '  ' + w.text.slice(0, 90));
  });
});
console.log('  共 ' + CONST.length + ' 条');
