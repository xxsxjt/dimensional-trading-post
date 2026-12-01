/* 探针：NPC 标签效果与订购契约 —— 承诺 vs 实际
 *
 * D71/D72 的形状：文案/规则说了一套，实现里那一半是空的。
 *
 * 这一轮查两个系统：
 *   G1 NPC 标签效果（TAG_EFFECTS）—— 每个 tag 承诺的效果真的发生吗
 *   G2 订购契约（contact tier）—— 门槛（minRep / minTrades）真的被检查吗
 *   G3 NPC 标签在柜台/委托/派遣里真的生效吗
 *
 * 用法：node tools/probe/tag-and-contract-probe.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const core = fs.readFileSync(path.join(root, 'src', 'wasteland-core.js'), 'utf8');
const npc  = fs.readFileSync(path.join(root, 'src', 'wasteland-npc.js'), 'utf8');
const shop = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');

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
const coreC = stripComments(core), npcC = stripComments(npc), shopC = stripComments(shop);

console.log('══ 探针：NPC 标签效果与订购契约 ══');
console.log('');

/* 【G1】TAG_EFFECTS 声明了哪些效果，代码里真的用了吗 */
console.log('【G1】TAG_EFFECTS 声明的效果，逐条查有没有落地');
{
  const m = /TAG_EFFECTS\s*=\s*\{([\s\S]*?)\n\s*\};/.exec(coreC + '\n' + npcC);
  if (!m) {
    console.log('   没找到 TAG_EFFECTS');
  } else {
    const block = m[1];
    const keys = [];
    const re = /(\w+)\s*:\s*\{/g;
    let mm;
    while ((mm = re.exec(block))) keys.push(mm[1]);
    console.log('   声明的 tag 效果键: ' + keys.join(', '));
    console.log('');
    keys.forEach(k => {
      /* 这个键在 shop/ui 里有没有被读 */
      const inShop = new RegExp('\\.' + k + '\\b').test(shopC);
      const inNpc = new RegExp('\\.' + k + '\\b').test(npcC);
      const inCore = new RegExp('\\.' + k + '\\b').test(coreC);
      const where = [];
      if (inCore) where.push('core');
      if (inNpc) where.push('npc');
      if (inShop) where.push('shop');
      console.log('   ' + k.padEnd(18) + ' 出现在: ' + (where.join(', ') || '（无 —— 死效果！）'));
    });
  }
}

/* 【G2】订购门槛 */
console.log('');
console.log('【G2】订购契约的门槛真的被检查吗');
{
  const m = /minRep\s*:\s*(\d+)/.exec(coreC + shopC);
  console.log('   minRep 门槛声明: ' + (m ? m[1] : 'n/a'));
  /* 检查处 */
  const i = shopC.indexOf('def.minRep');
  console.log('   检查处: ' + (i > 0 ? shopC.slice(Math.max(0, i - 220), i + 180).replace(/\s+/g, ' ') : '没找到！'));
}

/* 【G3】标签在三条链路上生效吗 */
console.log('');
console.log('【G3】标签效果在三条链路上生效吗');
{
  const lines = [
    ['柜台', /tagBonus/, shopC],
    ['委托/订单', /tagBonus|tagAdjust/, shopC],
    ['派遣', /tagBonus|tagAdjust|tagEmpty/, shopC]
  ];
  lines.forEach(([name, re, src]) => {
    const hits = [];
    src.split('\n').forEach((ln, i) => { if (re.test(ln)) hits.push(i + 1); });
    console.log('   ' + name + ': tagBonus 命中行 ' + (hits.join(', ') || '（无）'));
  });
}
