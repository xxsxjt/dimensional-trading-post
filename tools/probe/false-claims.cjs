/* 探针：找「注释/文案声称有某条规则，但代码里其实没有」。
 *
 * D60 的洞就是这个形状：
 *   注释说「到期不还要扣声望（-5）」，代码里根本没有那条路。
 *
 * 做法：把源码注释里出现的「后果型断言」抽出来 ——
 *   扣/减/赔/罚/损失 X 点
 *   扣/减/赔/罚 X 声望 / 体力 / 寿命 ...
 * 然后检查附近（同一个函数里）有没有对应的扣减代码。
 *
 * 只读文件、不改文件 —— 纯诊断。命中要人工复核，工具只负责把候选摆出来。
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');

const FILES = [
  'src/wasteland-core.js',
  'src/wasteland-npc.js',
  'src/wasteland-ui.js',
  'src/wasteland-shop.js',
].filter(f => fs.existsSync(path.join(root, f)));

/* 后果型断言的关键词。 */
const CLAIM = /(扣|减|赔|罚|损失|倒扣|扣掉|扣除)[^。；\n]{0,12}?(\d+)\s*(点|分)?\s*(声望|信誉|体力|寿命|健康|信用|进度|天数)/g;
/* 也抓「到期不还要扣声望」这种没有数字的。 */
const CLAIM_NO_NUM = /(到期|违约|赖账|失约|拖欠)[^。；\n]{0,20}?(扣|赔|罚|降)/g;

FILES.forEach(f => {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  const lines = src.split('\n');
  /* 按行扫，注释行才算。 */
  lines.forEach((line, i) => {
    const t = line.trim();
    const isComment = t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
    if (!isComment) return;
    const claims = [];
    let m;
    const r1 = new RegExp(CLAIM.source, 'g');
    while ((m = r1.exec(t))) claims.push(m[0]);
    const r2 = new RegExp(CLAIM_NO_NUM.source, 'g');
    while ((m = r2.exec(t))) claims.push(m[0]);
    if (!claims.length) return;
    /* 找这个注释所在的函数（往上找最近的 function 声明）。 */
    let fnStart = i;
    for (let k = i; k >= 0; k--) {
      if (/^\s*function\s+\w+|^\s*var\s+\w+\s*=\s*function/.test(lines[k])) { fnStart = k; break; }
    }
    /* 找函数结束（下一个同缩进的 } 或 空行块结束）。粗略取往后 60 行。 */
    let fnEnd = Math.min(lines.length, fnStart + 80);
    for (let k = fnStart + 1; k < fnEnd; k++) {
      if (/^\s*\}\s*$/.test(lines[k]) && k > fnStart + 3) { fnEnd = k; break; }
    }
    const body = lines.slice(fnStart, fnEnd).join('\n');
    /* 找同函数里有没有真的扣减。 */
    const hasDeduction = /(reputation|health|stamina|skill|gold|state\.)[^;\n]{0,40}?(-=|\+=|=\s*[^;]*-\s*(risk|amount|value|points?|penalt))/i.test(body)
      || /applyEffect\([^)]*\{[^}]*-\s*\d/.test(body)
      || /(扣|赔|罚)/.test(body) === false && /-=/.test(body);
    if (!hasDeduction) {
      console.log(`\n[${f}:${i + 1}] ${claims.join(' | ')}`);
      console.log(`  注释: ${t.slice(0, 120)}`);
      console.log(`  所在函数约在第 ${fnStart + 1} 行 —— 同函数里没找到对应扣减`);
    }
  });
});
