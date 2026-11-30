/* ── 剥注释：认得正则字面量 ──────────────────────────────────
 *
 * 为什么需要自己写：
 *   朴素做法有两种坑 ——
 *   ① 用正则一次性删块注释：字符串里出现块注释起始符会被当注释开头，
 *      注释里出现块注释结束符又会提前结束。
 *   ② 逐字符扫描（跳过字符串）：**正则字面量里的引号不是字符串的开始。**
 *      src/wasteland-ui.js 第 74 行有 .replace(引号斜杠g, '&quot;') 这种形状 ——
 *      扫描器一看到那个引号就进入字符串状态，
 *      于是后面所有的真注释都被当成字符串内容原样留下，
 *      注释里一句「Core.isContraband」就能把「界面里出现裸 Core」这条审计项打红。
 *
 * 判别「正则字面量」还是「除号」，看**上一个有效字符**：
 *   前面是运算符 / 括号 / 逗号 / 等号 → 正则字面量；
 *   前面是标识符 / 数字 / 右括号 → 除号。
 */
function stripComments(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  let quote = null;          // 当前所在字符串的引号（null = 不在字符串里）
  let lastSig = '';          // 上一个「有效字符」（跳过空白与注释）
  const REGEX_PREV = '(,=:[!&|?{};+-*%~^<>';
  function isRegexStart(prev) {
    if (!prev) return true;
    return REGEX_PREV.indexOf(prev) !== -1;
  }
  while (i < n) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\') { out += text[i + 1] || ''; i += 2; continue; }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i++; continue; }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '/' && isRegexStart(lastSig)) {
      /* 正则字面量：原样保留，但要跳过它的定界符与字符类，
       * 免得里面的引号 / 斜杠把状态机带偏。 */
      out += ch;
      i++;
      let inClass = false;
      while (i < n) {
        const c2 = text[i];
        out += c2;
        if (c2 === '\\') { out += text[i + 1] || ''; i += 2; continue; }
        if (c2 === '[') inClass = true;
        else if (c2 === ']') inClass = false;
        else if (c2 === '/' && !inClass) { i++; break; }
        else if (c2 === '\n') { break; }
        i++;
      }
      lastSig = '/';
      continue;
    }
    out += ch;
    if (!/\s/.test(ch)) lastSig = ch;
    i++;
  }
  return out;
}

module.exports = { stripComments };
module.exports.stripComments = stripComments;
