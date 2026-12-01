/* 探针：AUDIT.md 的两张维度清单是不是同一批。
 *
 * 用法：node tools/probe/audit-dimension-lists.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const report = fs.readFileSync(path.join(root, 'AUDIT.md'), 'utf8');

const reportedPass = report.match(/\| 通过（无告警） \| ([^|]+) \|/);
const passItems = reportedPass ? reportedPass[1].split('、').map(s => s.trim()).filter(Boolean) : [];
const coverLine = report.match(/审计覆盖 (\d+) 个维度：(.+?)。/);
const coverItems = coverLine ? coverLine[2].split('、').map(s => s.trim()).filter(Boolean) : [];
const claimedCover = coverLine ? Number(coverLine[1]) : NaN;

console.log('结论表条目: ' + passItems.length);
console.log('维度清单条目: ' + coverItems.length);
console.log('声明维度数: ' + claimedCover);
console.log('');
const strip = s => s.replace(/（.*?）/g, '');
const onlyPass = passItems.filter(p => !coverItems.some(d => strip(p) === strip(d) || p.includes(d) || d.includes(p)));
const onlyCover = coverItems.filter(d => !passItems.some(p => strip(p) === strip(d) || p.includes(d) || d.includes(p)));
console.log('只在结论表里的: ' + JSON.stringify(onlyPass));
console.log('只在维度清单里的: ' + JSON.stringify(onlyCover));
console.log('');
console.log('结论表:');
passItems.forEach((p, i) => console.log('  ' + (i + 1) + '. ' + p));
