/* 探针：非设施的等级维度 —— 机器等级 / 玩家技能 / 声望
 *
 * D71/D72 都是「升级了但没变化」。
 * 这一轮看别的等级维度：
 *
 *   M1 机器等级 → 失败率下降     （recipeFailChance 看得到吗）
 *   M2 机器等级 → 产出数量/品质
 *   M3 机器等级 → 耗电/耗时
 *   M4 玩家鉴定技能 → 鉴定准确率
 *   M5 玩家议价技能 → 议价空间
 *   M6 玩家体力 → 派遣能力
 *   M7 声望等级 → 某处效果
 *   M8 NPC 标签效果 → 某处效果
 *
 * 手法：把每个等级变量读到的位置列出来，
 * 然后对照「有没有一个**只涨不影响**的地方」。
 *
 * 用法：node tools/probe/other-level-dimensions-probe.cjs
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

const src = {};
files.forEach(f => { src[f] = stripComments(fs.readFileSync(path.join(root, f), 'utf8')); });

const LEVELS = [
  { name: '机器等级 machine.level',    re: /machine\.level|m\.level|mt\.level/g, files: ['src/wasteland-core.js','src/wasteland-shop.js'] },
  { name: '鉴定技能 identify',        re: /playerSkill\.identify|identify\[|identify\./g, files: ['src/wasteland-core.js','src/wasteland-shop.js','src/wasteland-ui.js'] },
  { name: '议价技能 negotiate',       re: /playerSkill\.negotiate|negotiate/g, files: ['src/wasteland-core.js','src/wasteland-shop.js','src/wasteland-ui.js'] },
  { name: '体力 health',              re: /playerSkill\.health|health/g, files: ['src/wasteland-shop.js','src/wasteland-ui.js'] },
  { name: '声望 rep',                 re: /\brep\b|reputation|repTier/g, files: ['src/wasteland-core.js','src/wasteland-shop.js','src/wasteland-ui.js'] },
  { name: '机器区域 zoneRows',        re: /zoneRows|machineZoneRows/g, files: ['src/wasteland-core.js','src/wasteland-shop.js','src/wasteland-ui.js'] }
];

console.log('══ 探针：其它等级维度 ══');
console.log('');

LEVELS.forEach(L => {
  const hits = [];
  L.files.forEach(f => {
    const lines = src[f].split('\n');
    lines.forEach((ln, i) => {
      L.re.lastIndex = 0;
      if (L.re.test(ln)) hits.push({file: f, line: i + 1, text: ln.trim().slice(0, 110)});
    });
  });
  console.log('── ' + L.name + '  命中 ' + hits.length + ' 处');
  hits.slice(0, 14).forEach(h => {
    console.log('   ' + h.file + ':' + h.line + '  ' + h.text);
  });
  if (hits.length > 14) console.log('   … 还有 ' + (hits.length - 14) + ' 处');
  console.log('');
});
