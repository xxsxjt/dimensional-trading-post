require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D47 / D48 / D49 的修复逐条撤掉，
 * 确认 tests/appraisal-contract.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑 tests/appraisal-contract.cjs，看它是不是真的报红。
 *
 * 用法：node tests/appraisal-contract-mutation.cjs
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
 * 所以这里统一把锚点里的 \n 换成 \r\n，
 * 并且再准备一个 LF 版本，两种都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D47：眼力不足时又给出硬结论 —— 零信息的动作变成永久判刑。 */
    name: 'M1 眼力不足时不再标 binding=false（瞎猜又变成硬结论）',
    file: SHOP,
    from: `    if (_identifySkill(item.category) < APPRAISE_BINDING_SKILL) {
      // 一点眼力都没有：这一次什么也没看出来。
      // 「看不准」是诚实的答案 —— 硬说「是仿品」那是拿噪声冒充结论。
      return { verdict: 'uncertain', confidence: 0.5, method: 'skill', binding: false };
    }`,
    to: `    if (_identifySkill(item.category) < APPRAISE_BINDING_SKILL) {
      // 变异：又变回纯噪声硬结论。
      conf = 0.5 + (Math.random() - 0.5) * 0.6;
      var v0 = conf > 0.5 ? 'authentic' : 'fake';
      if (Math.abs(conf - 0.5) < 0.15) v0 = 'uncertain';
      return { verdict: v0, confidence: Math.round(conf * 100) / 100, method: 'skill' };
    }`
  },
  {
    /* D47：柜台又拦下所有「是仿品」的结论 —— 不问算不算数。 */
    name: 'M2 柜台不再问结论算不算数（瞎猜也拦）',
    file: SHOP,
    from: `    if (entry.item.appraised && entry.item.appraisal &&
        entry.item.appraisal.verdict === 'fake' &&
        _appraisalBinding(entry.item)) {`,
    to: `    if (entry.item.appraised && entry.item.appraisal &&
        entry.item.appraisal.verdict === 'fake') {`
  },
  {
    /* D47：结论又变成一次定终身 —— 玩家没有翻案机会。 */
    name: 'M3 鉴定结论又变成一次定终身',
    file: SHOP,
    from: `    if (item.appraised && item.appraisal && _appraisalBinding(item)) {
      return item.appraisal;
    }`,
    to: `    if (item.appraised && item.appraisal) {
      return item.appraisal;
    }`
  },
  {
    /* D47：复核动作消失 —— 错判永远翻不了案。 */
    name: 'M4 复核动作被删掉（错判永久成立）',
    file: SHOP,
    from: `  function reappraiseItem(itemId) {`,
    to: `  function reappraiseItem_DISABLED(itemId) {`
  },
  {
    /* D47：复核不再消耗体力 —— 可以无限刷。 */
    name: 'M5 复核不再消耗体力',
    file: SHOP,
    from: `    _spendStamina(cost);`,
    to: `    /* 变异：不再花体力。 */`
  },
  {
    /* D47：复核次数不再设上限。 */
    name: 'M6 复核次数上限被取消',
    file: SHOP,
    from: `    if (attempts >= APPRAISE_MAX_ATTEMPTS) {`,
    to: `    if (false) {`
  },
  {
    /* D47：binding 闸门失效 —— 瞎猜也拿去压价。 */
    name: 'M7 估值不再问结论算不算数（瞎猜也压价 65%）',
    file: SHOP,
    from: `  function _playerVerdict(item) {
    if (!item || !item.appraised || !item.appraisal) return null;
    if (!_appraisalBinding(item)) return null;
    return item.appraisal.verdict || null;
  }`,
    to: `  function _playerVerdict(item) {
    if (!item || !item.appraised || !item.appraisal) return null;
    return item.appraisal.verdict || null;
  }`
  },
  {
    /* D48：APPRAISE_COST 又变回只声明不用的死常量。 */
    name: 'M8 APPRAISE_COST 又变回没人用的死常量',
    file: SHOP,
    from: `  var APPRAISE_COST = 0;             // 第一次鉴定的**金钱**代价（故意是 0）`,
    to: `  var APPRAISE_COST_UNUSED = 0;      // 变异：没人用这个常量。`
  },
  {
    /* D48：体力代价从源码里消失。 */
    name: 'M9 鉴定链不再扣体力（「代价是体力」又只是注释）',
    file: SHOP,
    from: `    var cost = _appraisalRetryCost(item);`,
    to: `    var cost = 0;`
  },
  {
    /* D48：复核费用不再随次数递增 —— 可以无限白嫖。 */
    name: 'M10 复核费用不再随次数递增',
    file: SHOP,
    from: `    return APPRAISE_RETRY_COST + APPRAISE_RETRY_STEP * Math.max(0, attempts - 1);`,
    to: `    return APPRAISE_RETRY_COST;`
  },
  {
    /* D49：鉴定后不再重算柜台出价 —— 玩家白丢 65% 的价差。 */
    name: 'M11 鉴定后不再重算柜台出价',
    file: SHOP,
    from: `  function _refreshCounterOfferAfterAppraisal(item) {
    var cs = state.counterState;
    if (!cs || !item || !item.id) return false;
    if (!Array.isArray(cs.slots) || cs.slots.indexOf(item.id) === -1) return false;
    if (cs.phase !== 'active' && cs.phase !== 'negotiating') return false;
    evaluateCounterOffer();
    return true;
  }`,
    to: `  function _refreshCounterOfferAfterAppraisal(item) {
    /* 变异：出价不再重算。 */
    return false;
  }`
  },
  {
    /* D49：台面上的货不再带鉴定状态。 */
    name: 'M12 柜台载荷不再带鉴定状态',
    file: SHOP,
    from: `          reappraiseCost: APPRAISE_RETRY_COST,
          reappraiseMaxAttempts: APPRAISE_MAX_ATTEMPTS,
          bindingSkill: APPRAISE_BINDING_SKILL`,
    to: `          reappraiseCost: 0,
          reappraiseMaxAttempts: 999,
          bindingSkill: 999`
  },
  {
    /* D49：台面上的货不再带玩家眼力。 */
    name: 'M13 台面槽位不再带玩家眼力',
    file: SHOP,
    from: `            out.identifySkill = _identifySkill(item.category);`,
    to: `            out.identifySkill = 0;`
  },
  {
    /* D47：界面不再说「这一眼算不算数」。 */
    name: 'M14 详情面板不再说结论算不算数',
    file: UI,
    from: `      authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
        style: 'display:block;margin-top:3px;'},
        '眼力 ' + eyeNow + '/100 —— ' + (isBinding ? '这一眼算数' : '这一眼不算数')));`,
    to: `      authBox.appendChild(el('span', {class:'wl-detail__auth-estimate',
        style: 'display:block;margin-top:3px;'},
        '眼力 ' + eyeNow + '/100'));`
  },
  {
    /* D47：界面的翻案按钮消失。 */
    name: 'M15 详情面板不再给「再看一眼」按钮',
    file: UI,
    from: `      if (isBinding && eyeNow >= bindSkill && onReappraise && !retryExhausted &&
          Number.isFinite(retryCost)) {`,
    to: `      if (false && isBinding && eyeNow >= bindSkill && onReappraise && !retryExhausted &&
          Number.isFinite(retryCost)) {`
  },
  {
    /* D49：台面不再显示鉴定状态。 */
    name: 'M16 柜台不再显示台面货物的鉴定状态',
    file: UI,
    from: `      authPanel.appendChild(el('h3', {class:'wl-counter-auth__title'}, '台面上的货 · 鉴定'));`,
    to: `      authPanel.appendChild(el('h3', {class:'wl-counter-auth__title'}, '台面上的货'));`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath, [path.join(root, 'tests', 'appraisal-contract.cjs')],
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
  /* 源码行尾可能不一致 —— 两种变体都试，命中哪个用哪个。 */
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
