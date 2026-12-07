require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D41 / D42 / D43 的修复逐条撤掉，
 * 确认 tests/authenticity-contract.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 11 次单点变异，每次只撤掉一处修复，
 * 然后跑 tests/authenticity-contract.cjs，看它是不是真的报红。
 *
 * 用法：node tests/authenticity-contract-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI   = path.join(root, 'src', 'wasteland-ui.js');

/* 每个变异：{ 名字, 文件, 从 [A] 换成 [B] }
 * 锚点要短、要唯一 —— 用整段代码当锚点太脆，源码一改就对不上。
 *
 * 注意：源码是 **CRLF** 行尾（Windows 上编辑出来的）。
 * 锚点如果写成 LF，换行符对不上就永远匹配不到 —— 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
/* 行尾无关的变异补丁器 ——
 *
 * 【为什么必须这样】
 *   以前锚点只按 CRLF 试（crlf(m.from)）——
 *   源码只要有一处行尾是 LF，锚点就打不中，
 *   变异**根本没施加**，但结果被算成「漏网」。
 *   也就是说那不是「测试抓不住」，是「测试根本没跑变异」——
 *   假红，而且假得很有说服力。
 *   现在两种行尾都试：原始、CRLF、LF；
 *   只要那段文字对得上，变异就一定生效。 */
function applyEither(src, from, to) {
  const variants = [
    [from, to],
    [from.replace(/\r?\n/g, '\r\n'), to.replace(/\r?\n/g, '\r\n')],
    [from.replace(/\r?\n/g, '\n'), to.replace(/\r?\n/g, '\n')]
  ];
  for (const [f, t] of variants) {
    if (src.includes(f)) return src.replace(f, t);
  }
  return null;
}


const MUTATIONS = [
  {
    /* D41：真伪真相又被送回界面 —— 玩家白拿鉴定结论。 */
    name: 'M1 adaptItem 把 item.genuine 原样送回界面（真相白送）',
    file: SHOP,
    from: `    /* 缺陷 D41：抹掉 genuine，改送玩家自己的鉴定结论。 */
    delete out.genuine;`,
    to: `    /* 变异：不再抹掉 genuine。 */
    out.genuine = item.genuine;`
  },
  {
    /* D41：界面不再只看玩家的鉴定结论，真相直接透出。 */
    /* 【锚点漂移修正】
     * 原来锚在未鉴过时的 return 上（`{appraised:false, verdict:null, confidence:0}`）。
     * 后来 D47 给这个返回值加了 `binding` 与 `attempts` 两个字段
     * （界面要靠 binding 判断「这一眼算不算数」），
     * 于是三行锚点失配 —— 变异静默没注进去，套件却报 PASS。
     *
     * 锚点缩到**第一行**（判空那一句），它到现在没变过。 */
    name: 'M2 _publicAuthenticity 直接回传真相（未鉴过也说真伪）',
    file: SHOP,
    from: `    if (!item || !item.appraised || !item.appraisal) {`,
    to: `    if (!item || !item.appraised || !item.appraisal) {
      return { appraised: true, verdict: item.genuine === false ? 'fake' : 'authentic',
               confidence: 1 };
    }
    if (false) {`
  },
  {
    /* D41：格子上的 ⚠ 又按真相画。 */
    name: 'M3 格子上的 ⚠ 改回按 item.genuine 画',
    file: UI,
    from: `          if (item.appraised && item.appraisal && item.appraisal.verdict === 'fake') {
            cell.appendChild(el('span', {class:'wl-inventory-warning','aria-label':'仿品'}, '⚠'));
          }`,
    to: `          if (item.genuine === false) {
            cell.appendChild(el('span', {class:'wl-inventory-warning','aria-label':'仿品'}, '⚠'));
          }`
  },
  {
    /* D41：货架上又标「来路可疑」。 */
    name: 'M4 货架上不再隐藏真伪标记',
    file: UI,
    from: `        if (offer.appraised && offer.appraisal && offer.appraisal.verdict === 'fake') {
          meta.appendChild(el('i', {class:'wl-supply-tag wl-supply-tag--fake'}, '是仿品'));
        }`,
    to: `        if (offer.genuine === false) {
          meta.appendChild(el('i', {class:'wl-supply-tag wl-supply-tag--fake'}, '来路可疑'));
        }`
  },
  {
    /* D41：详情面板的市场均价又按 0.35 倍的假货价显示 —— 看价格就知道真假。 */
    name: 'M5 详情面板市场均价改回用 computePrice（假货价泄底）',
    file: SHOP,
    from: `            var mkt  = entry.item.genuine === false
              ? _genuineScalePrice(entry.item)
              : Core.computePrice(state.market, entry.item);`,
    to: `            var mkt  = Core.computePrice(state.market, entry.item);`
  },
  {
    /* D41：柜台估值又用 computePrice —— 出价直接标出「这件是假的」。 */
    /* 【锚点漂移修正】
     * 原来锚在「仿品才按真货口径」的两行上：
     *   if (item.genuine === false) {
     *     truthPrice = _genuineScalePrice(item);
     *   }
     * 但后来 D47/D49 把这条改成了**无条件**用真货口径
     * （仿品按真货市价入账，否则 computePrice 的 0.35 倍会在出价上标出「这件是假的」）。
     * 于是锚点失配 —— 变异静默没注进去，套件却报 PASS。
     *
     * 新的锚点：那一行赋值本身。
     * 变异 = 换回按「玩家自己鉴出来的结论」压价，
     * 也就是让出价泄底（未鉴过的货也能被看出是次品）。 */
    name: 'M6 柜台估值改回用 computePrice（出价泄底）',
    file: SHOP,
    from: `      var truthPrice = _genuineScalePrice(item);`,
    to: `      /* 变异：改回按玩家自己的鉴定结论压价 —— 出价会泄底。 */
      var truthPrice = Core.computePrice(item);`
  },
  {
    /* D41：柜台上不再拦下已鉴出的仿品。 */
    /* 【锚点漂移修正】
     * 原来锚在两行上（`entry.item.appraised && ... &&` + `verdict === 'fake') {`）。
     * 后来 D47 给这个判定加了第三个条件 `_appraisalBinding(entry.item)`
     * （只有「算数」的鉴定结论才拦 —— 眼力不足时那一眼是瞎猜，
     * 拿噪声冒充结论不是保护玩家），
     * 于是锚点失配 —— 变异静默没注进去，套件却报 PASS。
     *
     * 锚点缩到**第一行**（它到现在没变过）。 */
    name: 'M7 柜台不再拦已鉴出的仿品',
    file: SHOP,
    from: `    if (entry.item.appraised && entry.item.appraisal &&`,
    to: `    if (false &&
        entry.item.appraised && entry.item.appraisal &&`
  },
  {
    /* D42：鉴定结论不再写进备注。 */
    /* 【锚点漂移修正】
     * 原来锚在三行上（`var line = '鉴定：' + label + '（把握 ' + ...` 起头）。
     * 但后来 D47 把文案从「（把握 N%）」改成了「（真货可能 N%）」，
     * 并在中间插进了 `if (result.binding === false) line += ' —— 这一眼不算数';`
     * —— 于是锚点失配，变异静默没注进去，套件却报 PASS。
     *
     * 锚点缩到**最后一句**（写入 item.notes 的那两支），
     * 它到现在没变过。 */
    name: 'M8 鉴定结论不再写进 item.notes',
    file: SHOP,
    from: `    if (item.notes) {
      if (item.notes.indexOf(line) === -1) item.notes = item.notes + '\\n' + line;
    } else {
      item.notes = line;
    }`,
    to: `    /* 变异：不再写备注。 */
    if (false) {
      item.notes = line;
    }`
  },
  {
    /* D43：技能条不再渲染。 */
    name: 'M9 设施面板不再渲染鉴定/议价技能条',
    file: UI,
    from: `    var skills = opt.skills || null;
    if (skills) {`,
    to: `    var skills = null;
    if (skills) {`
  },
  {
    /* D43：技能数据不再送到界面上。 */
    name: 'M10 设施面板不再收到技能数据',
    file: SHOP,
    from: `        skills: {
          identify:   _identifyAll(),
          negotiate: (state.playerSkill && state.playerSkill.negotiate) || 0
        }`,
    to: `        skills: null`
  },
  {
    /* D41：未鉴定的货也能被「鉴出是假」的结论白嫖（鉴定不再需要玩家动作）。 */
    name: 'M11 鉴定结论不再记进 item.appraisal',
    file: SHOP,
    from: `    item.appraised = true;
    item.appraisal = result;`,
    to: `    /* 变异：结论不落库。 */`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath, [path.join(root, 'tests', 'authenticity-contract.cjs')],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
    return {ok: true, out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

/* 备份 */
const backups = {};
for (const m of MUTATIONS) {
  if (!backups[m.file]) backups[m.file] = fs.readFileSync(m.file, 'utf8');
}

/* 先确认基线是绿的 */
const baseline = runTests();
if (!baseline.ok) {
  console.log('基线就红了 —— 先修好再谈变异测试。');
  console.log(baseline.out);
  process.exit(1);
}
console.log('基线：测试全绿');
console.log('');

let caught = 0, missed = 0;
for (const m of MUTATIONS) {
  const src = backups[m.file];
  const patched = applyEither(src, m.from, m.to);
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
    console.log('       ' + line.slice(0, 160));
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
