require('./lib/mutation-guard.cjs');
/* 变异测试 V1：把玩家生存层（v0.1 缺口 V1）的每一处修复逐条撤掉，
 * 确认 tests/survival-layer-contract.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑 tests/survival-layer-contract.cjs，看它是不是真的报红。
 *
 * 变异覆盖：
 *   · 需求条被去掉 / 断供不再加速
 *   · 挑吃的改成挑品质最高的
 *   · 营养失衡门槛被改成永远达不到
 *   · 患病概率被写死成 0（硬触发）或 1
 *   · 患病概率不再看阈值
 *   · 发烧不再压议价 / 不再压鉴定
 *   · 手抖不再放大噪声
 *   · 体力不足不再压上限 / 不再压恢复
 *   · 中毒开始自动消退
 *   · 任何东西都能解毒
 *   · 界面不再画具体影响
 *   · 界面自己抄了口径
 *   · 面板数据不再下发
 *
 * 用法：node tests/survival-layer-contract-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'survival-layer-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI   = path.join(root, 'src', 'wasteland-ui.js');

/* 源码行尾可能是 CRLF —— 锚点统一准备两种变体。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* 断供不再加速 —— 断供跟吃饱一样掉。 */
    name: 'M1 断供不再加速（需求掉得一样快）',
    file: SHOP,
    from: `      shortageDrain: 32,`,
    to: `      shortageDrain: 0,`
  },
  {
    /* 饮水断供不加速。 */
    name: 'M2 饮水断供不再加速',
    file: SHOP,
    from: `      shortageDrain: 40,`,
    to: `      shortageDrain: 0,`
  },
  {
    /* 改成先吃品质最高的 —— 玩家该先卖差货、留好货的规则被推翻。 */
    name: 'M3 改成先吃品质最高的',
    file: SHOP,
    from: `      if (aq < bq) { best = {key: ids[i], entry: entry}; continue; }`,
    to: `      if (aq > bq) { best = {key: ids[i], entry: entry}; continue; }`
  },
  {
    /* 营养失衡门槛改成永远达不到。 */
    name: 'M4 营养失衡门槛被改成 999（永远不会失衡）',
    file: SHOP,
    from: `  var SURVIVAL_IMBALANCE_DAYS = 3;`,
    to: `  var SURVIVAL_IMBALANCE_DAYS = 999;`
  },
  {
    /* 失衡门槛改成 1 天 —— 吃一天就失衡（也抓得住）。 */
    name: 'M5 营养失衡门槛被改成 1（口径被改坏）',
    file: SHOP,
    from: `  var SURVIVAL_IMBALANCE_DAYS = 3;`,
    to: `  var SURVIVAL_IMBALANCE_DAYS = 1;`
  },
  {
    /* 失衡的体力恢复折扣被去掉 —— 失衡没有可观测后果。 */
    name: 'M6 营养失衡不再压体力恢复',
    file: SHOP,
    from: `    if (_survivalImbalanced()) f *= 0.75;`,
    to: `    /* 变异：失衡不再影响恢复。 */`
  },
  {
    /* 患病概率被写死成 0 —— 永远不病（也抓得住：满状态仍有概率）。 */
    name: 'M7 患病概率被写死成 0',
    file: SHOP,
    from: `    var p = cfg.base;`,
    to: `    var p = 0;`
  },
  {
    /* 患病概率不看阈值 —— 饿到 5 点跟满状态一样安全。 */
    name: 'M8 患病概率不再看需求阈值',
    file: SHOP,
    from: `    if (food < foodLow) p += cfg.hungerWeight * ((foodLow - food) / foodLow);`,
    to: `    /* 变异：阈值不看。 */`
  },
  {
    /* 缺水也不看阈值。 */
    name: 'M9 患病概率不再看缺水阈值',
    file: SHOP,
    from: `    if (water < waterLow) p += cfg.thirstWeight * ((waterLow - water) / waterLow);`,
    to: `    /* 变异：阈值不看。 */`
  },
  {
    /* 失衡不再抬患病概率。 */
    name: 'M10 失衡不再抬患病概率',
    file: SHOP,
    from: `    if (h.imbalanced) p += cfg.imbalanceAdd;`,
    to: `    /* 变异：失衡不影响概率。 */`
  },
  {
    /* 患病判定改成硬触发（概率恒为 1）。 */
    name: 'M11 患病改成硬触发（每天都病）',
    file: SHOP,
    from: `    if (_survivalRandom('illness') < risk) {`,
    to: `    if (true) {`
  },
  {
    /* 患病判定完全不判 —— 概率触发变成永不触发。 */
    name: 'M12 患病判定被删掉（永不触发）',
    file: SHOP,
    from: `    if (_survivalRandom('illness') < risk) {`,
    to: `    if (false) {`
  },
  {
    /* 患病判定抽了全局随机数 —— 会把后面所有固定种子的判定挪位。 */
    name: 'M13 患病判定抽了全局随机数（PRNG 契约被破坏）',
    file: SHOP,
    from: `    if (_survivalRandom('illness') < risk) {`,
    to: `    if (Math.random() < risk) {`
  },
  {
    /* 发烧不再压议价加成。 */
    name: 'M14 发烧不再压议价加成',
    file: SHOP,
    from: `      negotiateFactor: 0.7,`,
    to: `      negotiateFactor: 1,`
  },
  {
    /* 发烧不再压鉴定把握。 */
    name: 'M15 发烧不再压鉴定把握',
    file: SHOP,
    from: `      appraisalConfidenceFactor: 0.7,`,
    to: `      appraisalConfidenceFactor: 1,`
  },
  {
    /* 手抖不再放大鉴定噪声。 */
    name: 'M16 手抖不再放大鉴定噪声',
    file: SHOP,
    from: `      appraisalNoiseFactor: 2.0,`,
    to: `      appraisalNoiseFactor: 1.0,`
  },
  {
    /* 噪声系数被搬到别处 —— 鉴定不再问症状调参。 */
    name: 'M17 鉴定不再问症状调参',
    file: SHOP,
    from: `    var tune = _appraisalTuning();`,
    to: `    var tune = {confidenceFactor: 1, noiseFactor: 1, uncertainBand: 0.15};`
  },
  {
    /* 体力不足不再压体力上限。 */
    name: 'M18 体力不足不再压体力上限',
    file: SHOP,
    from: `    var f = _symptomFactor('weakness', 'staminaMaxFactor', 1);`,
    to: `    var f = 1;`
  },
  {
    /* 体力不足不再压每天恢复。 */
    name: 'M19 体力不足不再压每天恢复',
    file: SHOP,
    from: `    var f = _symptomFactor('weakness', 'staminaRecoverFactor', 1);`,
    to: `    var f = 1;`
  },
  {
    /* 中毒开始自动消退 —— 文档写的是「需解毒针清除」。 */
    name: 'M20 中毒开始自动消退',
    file: SHOP,
    from: `      if (!def || def.persistent) return;`,
    to: `      if (!def) return;`
  },
  {
    /* 中毒被标成「会自己好」。 */
    name: 'M21 中毒被标成非持久症状',
    file: SHOP,
    from: `      persistent: true,`,
    to: `      persistent: false,`
  },
  {
    /* 任何东西都能解毒 —— 铁锭也能解毒。 */
    name: 'M22 任何东西都能解毒',
    file: SHOP,
    from: `    if (!isAntidote) return { ok: false, reason: 'not_antidote' };`,
    to: `    /* 变异：什么都能解毒。 */`
  },
  {
    /* 解毒针被用了但中毒没清。 */
    name: 'M23 解毒针被消耗但中毒没解除',
    file: SHOP,
    from: `    delete h.symptoms.poison;`,
    to: `    /* 变异：不解毒。 */`
  },
  {
    /* 面板数据不再下发需求条。 */
    name: 'M24 面板不再下发两条需求',
    file: SHOP,
    from: `    var needs = SURVIVAL_NEED_ORDER.map(function (k) {`,
    to: `    var needs = []; var _unusedMap = SURVIVAL_NEED_ORDER.map(function (k) {`
  },
  {
    /* 面板不再下发症状清单。 */
    name: 'M25 面板不再下发症状清单',
    file: SHOP,
    from: `    var symptoms = SURVIVAL_SYMPTOM_ORDER.filter(function (k) {`,
    to: `    var symptoms = []; var _unusedFilter = SURVIVAL_SYMPTOM_ORDER.filter(function (k) {`
  },
  {
    /* 症状清单不再带具体影响。 */
    name: 'M26 症状清单不再带具体影响',
    file: SHOP,
    from: `        effects: def.effects || [],`,
    to: `        effects: [],`
  },
  {
    /* 面板不再标出中毒。 */
    name: 'M27 面板不再标出中毒',
    file: SHOP,
    from: `      poisoned: _symptomActive('poison')`,
    to: `      poisoned: false`
  },
  {
    /* 面板不再下发解毒物清单。 */
    name: 'M28 面板不再下发解毒物清单',
    file: SHOP,
    from: `      antidotes: antidotes,`,
    to: `      antidotes: [],`
  },
  {
    /* 面板不再下发患病概率。 */
    name: 'M29 面板不再下发患病概率',
    file: SHOP,
    from: `      illnessRisk: _illnessRisk(),`,
    to: `      illnessRisk: 0,`
  },
  {
    /* 迁移不再补 needs —— 旧存档会崩。 */
    name: 'M30 迁移不再补齐 needs',
    file: SHOP,
    from: `    _migrateSurvival();`,
    to: `    /* 变异：不迁移。 */`
  },
  {
    /* 结算不再接生存层。 */
    name: 'M31 结算不再接生存层',
    file: SHOP,
    from: `    var survivalReport = _settleSurvival();`,
    to: `    var survivalReport = {sick: false};`
  },
  {
    /* 断供没有可读事件 —— 玩家不知道自己饿着。
     *
     * 锚点必须跟着实现一起改：这里原来写的是 `_makeEvent(...)`，
     * 生存事件后来换成了 `_makeSurvivalEvent(...)`（PRNG 契约 ——
     * 生存事件是条件触发的，走 _makeEvent 会把整条种子随机流往后推），
     * 锚点没跟着换 → 脚本报 SKIP → **源码根本没被改**，
     * 而 SKIP 被算成「漏网」—— 于是这一轮变异测试是假红。 */
    name: 'M32 断供没有可读事件',
    file: SHOP,
    from: `      state.todayEvents.push(_makeSurvivalEvent('survival_shortage', '没有吃的',`,
    to: `      /* 变异：不出事件。 */`
  },
  {
    /* 界面不再画具体影响。 */
    name: 'M33 界面不再画症状的具体影响',
    file: UI,
    from: `        if (s.effects && s.effects.length) {`,
    to: `        if (false) {`
  },
  {
    /* 界面自己写死断供掉量 —— 抄了一份口径。 */
    name: 'M34 界面自己写死断供掉量',
    file: UI,
    from: `        ' · 断供每天多掉 ' + n.shortageDrain +`,
    to: `        ' · 断供每天多掉 0' +`
  },
  {
    /* 界面自己写死症状系数。 */
    name: 'M35 界面自己写死症状系数',
    file: UI,
    from: `            fx.appendChild(el('span', {class:'wl-survival__effect'},
              (e.label || '') + ' ' + (e.value || '')));`,
    to: `            fx.appendChild(el('span', {class:'wl-survival__effect'}, '效果'));`
  },
  {
    /* 界面不再画两条需求。 */
    name: 'M36 界面不再画两条需求',
    file: UI,
    from: `    needs.forEach(function (n) {`,
    to: `    [].forEach(function (n) {`
  },
  {
    /* 界面不再写患病概率。 */
    name: 'M37 界面不再写患病概率',
    file: UI,
    from: `    if (Number.isFinite(risk)) {`,
    to: `    if (false) {`
  },
  {
    /* 界面不再给解毒按钮。 */
    name: 'M38 界面不再给解毒按钮',
    file: UI,
    from: `          if (cb.onUseAntidote) {`,
    to: `          if (false) {`
  },
  {
    /* 面板不再挂到页面上。 */
    name: 'M39 生存面板不再挂到 #wl-survival',
    file: SHOP,
    from: `    var survivalEl = document.getElementById('wl-survival');`,
    to: `    var survivalEl = null;`
  },
  {
    /* 顶栏不再显示需求与症状。 */
    name: 'M40 顶栏不再显示需求与症状',
    file: SHOP,
    from: `    var statNeeds = document.getElementById('wl-stat-needs');`,
    to: `    var statNeeds = null;`
  },
  {
    /* 生存姿态的对外出口被删掉。 */
    name: 'M41 生存姿态的对外出口被删掉',
    file: SHOP,
    from: `    survivalPosture: function () { return _survivalPanelData(); },`,
    to: `    survivalPosture: function () { return null; },`
  },
  {
    /* 解毒出口被删掉。 */
    name: 'M42 解毒出口被删掉',
    file: SHOP,
    from: `    useAntidote: function (itemId) { return useAntidote(itemId); },`,
    to: `    useAntidote: function (itemId) { return {ok: false, reason: 'disabled'}; },`
  },
  {
    /* 结算不再消耗食物 —— 需求永远满。 */
    name: 'M43 结算不再消耗食物',
    file: SHOP,
    from: `    report.food = _consumeNeed('food');`,
    to: `    report.food = {taken: false, shortage: false, dirty: false};`
  },
  {
    /* 结算不再消耗饮水。 */
    name: 'M44 结算不再消耗饮水',
    file: SHOP,
    from: `    report.water = _consumeNeed('water');`,
    to: `    report.water = {taken: false, shortage: false, dirty: false};`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath, [TEST], {encoding: 'utf8', cwd: root});
    return {ok: true, out: out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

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
