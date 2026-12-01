/* 探针：文案里承诺的数字，代码里到底有没有算？
 *
 * D71 和 D72 是同一型：
 *   文案写了一个梯度/一个承诺，实现里那一条是**空的**。
 *
 * 这一轮换个角度：不看单个设施，而是把**全仓所有带数字的文案**
 * 抓出来，逐条问「这个数字在代码里有没有对应的计算」。
 *
 * 判据：
 *   文案里出现「N%」「N 天」「N 级」「N 队」这类**带数字的承诺**，
 *   那么代码里必须能找到对应的计算或常量。
 *
 * 用法：node tools/probe/number-promise-probe.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const files = [
  'src/wasteland-core.js',
  'src/wasteland-shop.js',
  'src/wasteland-ui.js',
  'src/wasteland-npc.js'
];
const sources = {};
files.forEach(f => { sources[f] = fs.readFileSync(path.join(root, f), 'utf8'); });

/* 剥注释 */
function stripComments(text) {
  let out = '', i = 0;
  const n = text.length;
  let quote = null;
  while (i < n) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\') { out += text[i + 1] || ''; i += 2; continue; }
      if (ch === quote) quote = null;
      i++; continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i++; continue; }
    if (ch === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i++;
      }
      i += 2; continue;
    }
    out += ch; i++;
  }
  return out;
}
const code = {};
files.forEach(f => { code[f] = stripComments(sources[f]); });
const allCode = Object.values(code).join('\n');

/* 抓文案里带数字的承诺。
 * 只看**面向玩家的文案**：desc / upkeep / label / title / 提示文本。 */
const PROMISES = [
  /* 模式, 人类可读名 */
  [/(\d+)\s*%/, '百分比'],
  [/每\s*(\d+)\s*天/, '天数'],
  [/(\d+)\s*级/, '等级'],
  [/(\d+)\s*队/, '队伍数'],
  [/(\d+)\s*倍/, '倍率'],
  [/(\d+)\s*格/, '格位'],
  [/(\d+)\s*点/, '点数']
];

/* 收集所有带数字的文案片段。 */
function collectPromises() {
  const out = [];
  files.forEach(f => {
    const src = sources[f];
    /* desc / upkeep 字段 */
    const re = /(desc|upkeep|label|title|note|hint|tip)\s*:\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`)/g;
    let m;
    while ((m = re.exec(src))) {
      const text = m[2] || m[3] || m[4] || '';
      if (!text) continue;
      out.push({file: f, kind: m[1], text: text});
    }
    /* 界面上直接写的提示字符串 */
    const re2 = /'([^']*[\d][^']*)'/g;
    while ((m = re2.exec(src))) {
      const text = m[1];
      /* 只要像人话的中文提示，含数字 */
      if (!/[\u4e00-\u9fa5]/.test(text)) continue;
      if (text.length > 120) continue;
      out.push({file: f, kind: 'inline', text: text});
    }
  });
  return out;
}

const promises = collectPromises();

/* 提取文案里出现的所有数字。 */
function numbersIn(text) {
  const out = [];
  const re = /(\d+)/g;
  let m;
  while ((m = re.exec(text))) out.push(Number(m[1]));
  return out;
}

console.log('══ 探针：文案里承诺的数字 ══');
console.log('');
console.log('文案片段总数: ' + promises.length);
console.log('');

/* 找出那些**代码里找不到对应常量**的数字。 */
const suspicious = [];
promises.forEach(p => {
  const nums = numbersIn(p.text);
  nums.forEach(n => {
    if (n === 0 || n === 1 || n === 2 || n === 3 || n === 4 || n === 5) return;
    /* 在代码里找这个数字 */
    const re = new RegExp('(^|[^0-9])' + n + '([^0-9]|$)');
    if (!re.test(allCode)) {
      suspicious.push({file: p.file, kind: p.kind, num: n, text: p.text.slice(0, 110)});
    }
  });
});

/* 去掉重复 */
const seen = new Set();
const uniq = suspicious.filter(s => {
  const k = s.file + '|' + s.num + '|' + s.text;
  if (seen.has(k)) return false;
  seen.add(k);
  return true;
});

console.log('可疑项（文案里的数字在代码里找不到）：' + uniq.length);
console.log('');
uniq.forEach(s => {
  console.log('  [' + s.file + ' / ' + s.kind + '] 数字 ' + s.num);
  console.log('     ' + s.text);
  console.log('');
});
