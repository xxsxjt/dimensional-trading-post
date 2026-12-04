require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D50 / D51 的修复逐条撤掉，
 * 确认 tests/valuation-contract.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑 tests/valuation-contract.cjs，看它是不是真的报红。
 *
 * 用法：node tests/valuation-contract-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const CORE = path.join(root, 'src', 'wasteland-core.js');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');

/* 源码是 **CRLF** 行尾（Windows 上编辑出来的）。
 * 锚点如果写成 LF，换行符对不上就永远匹配不到 —— 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n，
 * 并且再准备一个 LF 版本，两种都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D50：纯度分支漏掉 genuineMult —— 仿品和真货一个价。 */
    name: 'M1 纯度分支不再乘 genuineMult（30 个纯度品类的仿品不打折）',
    file: CORE,
    from: `    var genuineMult=item.genuine?1.0:0.35;
    if(item.puritySystem){
      var purity=item.purity!=null?item.purity:3;
      var purityMult=PURITY_MULT[purity]||1.0;
      var base=item.basePrice*purityMult*coeff*brandMult*genuineMult;`,
    to: `    var genuineMult=item.genuine?1.0:0.35;
    if(item.puritySystem){
      var purity=item.purity!=null?item.purity:3;
      var purityMult=PURITY_MULT[purity]||1.0;
      var base=item.basePrice*purityMult*coeff*brandMult;`
  },
  {
    /* D50：把 genuineMult 挪回普通分支 —— 等于回到老样子。 */
    name: 'M2 genuineMult 退回普通分支（两条路径又走散了）',
    file: CORE,
    from: `    var genuineMult=item.genuine?1.0:0.35;
    if(item.puritySystem){`,
    to: `    if(item.puritySystem){`
  },
  {
    /* D50：折扣系数被改小 —— 口径从 0.35 跑偏。 */
    name: 'M3 仿品折扣系数从 0.35 改成 0.9（口径被改坏）',
    file: CORE,
    from: `var genuineMult=item.genuine?1.0:0.35;`,
    to: `var genuineMult=item.genuine?1.0:0.9;`
  },
  {
    /* D51：参考估价面板改回裸 computePrice —— 仿品显示三成价。 */
    name: 'M4 参考估价面板改回裸 computePrice（泄底）',
    file: SHOP,
    from: `      var item = entry.item;
      var price = item.genuine === false
        ? _genuineScalePrice(item)
        : Core.computePrice(state.market, item);`,
    to: `      var item = entry.item;
      var price = Core.computePrice(state.market, item);`
  },
  {
    /* D51：面板改成「只对真货走真货口径，仿品照样打折」——
     * 也就是把分支条件反过来，泄底照旧。 */
    name: 'M5 参考估价面板的分支条件写反（仿品照样打折）',
    file: SHOP,
    from: `      var price = item.genuine === false
        ? _genuineScalePrice(item)
        : Core.computePrice(state.market, item);`,
    to: `      var price = item.genuine === true
        ? _genuineScalePrice(item)
        : Core.computePrice(state.market, item);`
  },
  {
    /* D51：真货口径这个助手本身坏了 —— 它不再按真货重算。 */
    name: 'M6 _genuineScalePrice 不再把 genuine 改成 true（助手失效）',
    file: SHOP,
    from: `      brand: item.brand,
      genuine: true
    };
    return Core.computePrice(state.market, twin);`,
    to: `      brand: item.brand,
      genuine: item.genuine
    };
    return Core.computePrice(state.market, twin);`
  }
];

const backups = {};
MUTATIONS.forEach(function (m) {
  if (!backups[m.file]) backups[m.file] = fs.readFileSync(m.file, 'utf8');
});

function runTests() {
  try {
    execFileSync(process.execPath, [path.join(root, 'tests', 'valuation-contract.cjs')],
      {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
    return {ok: true, out: ''};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

console.log('变异测试：' + MUTATIONS.length + ' 条单点变异，' +
  '每次撤掉 D50 / D51 的一处修复，看回归测试会不会报红。');
console.log('');

let caught = 0, missed = 0;
for (const m of MUTATIONS) {
  const src = backups[m.file];
  let patched = null;
  for (const conv of [crlf, lf]) {
    const from = conv(m.from), to = conv(m.to);
    if (src.includes(from)) { patched = src.replace(from, to); break; }
  }
  if (patched === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了）');
    missed++;
    continue;
  }
  fs.writeFileSync(m.file, patched);
  const r = runTests();
  fs.writeFileSync(m.file, backups[m.file]);   /* 还原 */
  if (!r.ok) {
    caught++;
    const line = (r.out.split('\n').find(l => /AssertionError|Error:/.test(l)) || '').trim();
    console.log('CAUGHT ' + m.name);
    console.log('       ' + line.slice(0, 170));
  } else {
    missed++;
    console.log('MISSED ' + m.name + '   <<< 这条测试抓不住这个缺陷！');
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加强');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
