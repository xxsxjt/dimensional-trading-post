'use strict';
/* 变异测试：黑市系统（v0.1 缺口 V4）
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」。
 * 所以这里对实现**每一处关键写法**都做一次变异，看契约会不会红。
 * 红了 = 契约确实在守门。
 *
 * 变异覆盖：
 *   · 门槛写死 / 只查一条（两条必须都满足）
 *   · 门槛检查被去掉（够不到也能处置）
 *   · 三个选项的声誉口径（涨的一边必须跌另一边）
 *   · 收益口径（私留高价 / 上报没钱 / 销毁折损）
 *   · 货没离手（处置完货还在 = 印钞机）
 *   · 挂账不进队列（私留不再是持续风险）
 *   · 挂账永不过期（风险永久挂着 = 私留退化成只能销毁）
 *   · 被查不扣罚款 / 不扣声望
 *   · 违禁判据跟别处不一致
 *   · 迁移不补黑市状态（旧档崩）
 *   · 界面自带一份判据表（SSOT 违规）
 *   · 界面不再下发黑市数据 / 门槛没过还渲染
 *   · HTML 少挂载点
 *   · PRNG 契约：口径函数不许抽随机数
 */
require('./lib/mutation-guard.cjs');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'black-market-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');
const HTML = path.join(root, 'wasteland.html');

const MUTATIONS = [
  {
    /* 门槛只查声望，成交笔数不算数。 */
    name: 'M1 门槛只查声望（成交笔数不算数）',
    file: SHOP,
    from: `      unlocked: rep >= BLACK_MARKET_ACCESS.minBlackRep &&
                 trades >= BLACK_MARKET_ACCESS.minTrades,`,
    to: `      unlocked: rep >= BLACK_MARKET_ACCESS.minBlackRep,`
  },
  {
    /* 门槛只查成交笔数，声誉不算数。 */
    name: 'M2 门槛只查成交笔数（声誉不算数）',
    file: SHOP,
    from: `      unlocked: rep >= BLACK_MARKET_ACCESS.minBlackRep &&
                 trades >= BLACK_MARKET_ACCESS.minTrades,`,
    to: `      unlocked: trades >= BLACK_MARKET_ACCESS.minTrades,`
  },
  {
    /* 门槛写死成一个数：声望门槛被抹平。 */
    name: 'M3 声望门槛写死（20 变 0）',
    file: SHOP,
    from: `    minBlackRep: 20,`,
    to: `    minBlackRep: 0,`
  },
  {
    /* 门槛写死成一个数：成交门槛被抹平。 */
    name: 'M4 成交门槛写死（5 变 0）',
    file: SHOP,
    from: `    minTrades: 5,`,
    to: `    minTrades: 0,`
  },
  {
    /* 门槛检查被去掉 —— 接触不到也能处置。 */
    name: 'M5 门槛检查被去掉（够不到也能处置）',
    file: SHOP,
    from: `    if (!access.unlocked) {
      state.todayEvents.push(_makeEvent('black_market_fail', '黑市不接你的生意',`,
    to: `    if (false) {
      state.todayEvents.push(_makeEvent('black_market_fail', '黑市不接你的生意',`
  },
  {
    /* 上报执法：执法派不再涨（单向变双向的一半）。 */
    name: 'M6 上报执法执法派不涨',
    file: SHOP,
    from: `      repGain: 8, blackRepLoss: 10,`,
    to: `      repGain: 0, blackRepLoss: 10,`
  },
  {
    /* 上报执法：黑市派不再跌（不再双向）。 */
    name: 'M7 上报执法黑市派不跌',
    file: SHOP,
    from: `      repGain: 8, blackRepLoss: 10,`,
    to: `      repGain: 8, blackRepLoss: 0,`
  },
  {
    /* 私留：黑市派不再涨。 */
    name: 'M8 私留黑市派不涨',
    file: SHOP,
    from: `      repLoss: 6, blackRepGain: 6,`,
    to: `      repLoss: 6, blackRepGain: 0,`
  },
  {
    /* 私留：执法派不再跌（不再双向）。 */
    name: 'M9 私留执法派不跌',
    file: SHOP,
    from: `      repLoss: 6, blackRepGain: 6,`,
    to: `      repLoss: 0, blackRepGain: 6,`
  },
  {
    /* 私留不再是高价 —— 那就没有冒险的理由。 */
    name: 'M10 私留价不高于货值（没有冒险的理由）',
    file: SHOP,
    from: `      payoutRate: 1.35,`,
    to: `      payoutRate: 0.5,`
  },
  {
    /* 上报执法也发钱 —— 官方不给你钱。 */
    name: 'M11 上报执法也给钱',
    file: SHOP,
    from: `      repGain: 8, blackRepLoss: 10,
      payoutRate: 0,`,
    to: `      repGain: 8, blackRepLoss: 10,
      payoutRate: 1.2,`
  },
  {
    /* 销毁变成全额退款 —— 三个选项退化成一个。 */
    name: 'M12 销毁全额退款',
    file: SHOP,
    from: `      payoutRate: 0.15,`,
    to: `      payoutRate: 1.0,`
  },
  {
    /* 货没离手 —— 处置一次拿一次钱 = 印钞机。 */
    name: 'M13 处置后货还在仓库（印钞机）',
    file: SHOP,
    from: `    /* ④ 货先离手 —— 三条路都是「货没了换别的」。 */
    Core.remove(state.grid, itemId);`,
    to: `    /* ④ 变异：货不离手 */
    /* Core.remove(state.grid, itemId); */`
  },
  {
    /* 钱不进去 —— 处置没有收益。 */
    name: 'M14 处置不给钱',
    file: SHOP,
    from: `    if (payout > 0) state.gold += payout;`,
    to: `    /* 变异：不给钱 */`
  },
  {
    /* 私留不进挂账队列 —— 持续风险消失。 */
    name: 'M15 私留不进挂账队列（持续风险消失）',
    file: SHOP,
    from: `    if (o.key === 'keep') {
      var b = _blackRoot();`,
    to: `    if (false) {
      var b = _blackRoot();`
  },
  {
    /* 挂账永不过期 —— 风险永久挂着，私留退化成只能销毁。 */
    name: 'M16 挂账永不过期',
    file: SHOP,
    from: `    var expired = holds.filter(function (h) {
      return h && Number.isFinite(h.expireDay) && h.expireDay <= state.day;
    });`,
    to: `    var expired = [];`
  },
  {
    /* 被查不扣罚款 —— 持续风险没有代价。 */
    name: 'M17 被查不扣罚款',
    file: SHOP,
    from: `    if (state.gold >= fine) state.gold -= fine;`,
    to: `    /* 变异：不扣罚款 */`
  },
  {
    /* 被查不扣声誉 —— 持续风险没有代价。 */
    name: 'M18 被查不扣声望',
    file: SHOP,
    from: `      var effect = {overall: -repLoss, factions: {}};
      if (NPC && NPC.FACTIONS && NPC.FACTIONS.indexOf('黑市派') !== -1) {
        effect.factions['黑市派'] = -blackLoss;
      }
      NPC.applyEffect(state.reputation, effect);`,
    to: `      /* 变异：不扣声望 */
      void repLoss; void blackLoss;`
  },
  {
    /* 被查了却不清挂账 —— 同一笔被反复罚。 */
    name: 'M19 被查后不清挂账',
    file: SHOP,
    from: `    b.blackMarketHolds = holds.filter(function (h) {
      return caught.indexOf(h) === -1;
    });`,
    to: `    /* 变异：不清挂账 */`
  },
  {
    /* 违禁判据跟别处不一致 —— 会出现「搜查说不是，黑市说是」。 */
    name: 'M20 违禁判据跟别处不一致',
    file: SHOP,
    from: `    if (!Core.isContraband(entry.item)) {
      state.todayEvents.push(_makeEvent('black_market_fail', '这货不是违禁品',`,
    to: `    if (false) {
      state.todayEvents.push(_makeEvent('black_market_fail', '这货不是违禁品',`
  },
  {
    /* 清单判据不一致 —— 违禁品清单会漏。 */
    name: 'M21 清单判据不一致',
    file: SHOP,
    from: `      if (!Core.isContraband(entry.item)) return;`,
    to: `      if (false) return;`
  },
  {
    /* 迁移不补黑市状态 —— 旧存档读档即崩。
     * 两处兜底（_blackRoot 与 _migrateBlackMarket）必须**一起**去掉：
     * 只去掉一处，另一处会把它补回来，变异等于没发生。 */
    name: 'M22 迁移不补黑市状态',
    file: SHOP,
    froms: [
      `    if (!Array.isArray(state.baseState.blackMarketHolds)) {
      state.baseState.blackMarketHolds = [];
    }`,
      `    if (!Array.isArray(b.blackMarketHolds)) b.blackMarketHolds = [];`
    ],
    tos: [
      `    /* 变异：不补 */`,
      `    /* 变异：不补 */`
    ]
  },
  {
    /* 结算不跑黑市 —— 持续风险不兑现。 */
    name: 'M23 结算不跑黑市',
    file: SHOP,
    from: `    _settleBlackMarket();`,
    to: `    /* 变异：结算不跑黑市 */`
  },
  {
    /* 姿态出口被阉 —— 界面与测试都拿不到数字。 */
    name: 'M24 姿态出口被阉',
    file: SHOP,
    from: `    blackMarketPosture: function () { return _blackMarketPosture(); },`,
    to: `    blackMarketPosture: function () { return null; },`
  },
  {
    /* 三个出口被阉 —— 界面点不动。 */
    name: 'M25 上报出口被阉',
    file: SHOP,
    from: `    reportToLaw: function (itemId) { return reportToLaw(itemId); },`,
    to: `    reportToLaw: function (itemId) { return {ok: false, reason: 'locked'}; },`
  },
  {
    name: 'M26 私留出口被阉',
    file: SHOP,
    from: `    keepInBlackMarket: function (itemId) { return keepInBlackMarket(itemId); },`,
    to: `    keepInBlackMarket: function (itemId) { return {ok: false, reason: 'locked'}; },`
  },
  {
    name: 'M27 销毁出口被阉',
    file: SHOP,
    from: `    destroyContraband: function (itemId) { return destroyContraband(itemId); },`,
    to: `    destroyContraband: function (itemId) { return {ok: false, reason: 'locked'}; },`
  },
  {
    /* shop 不再下发黑市数据 —— 面板是空的。 */
    name: 'M28 shop 不再下发黑市数据',
    file: SHOP,
    from: `      UI.renderBlackMarket(blackEl, _blackMarketPanelData(), {`,
    to: `      UI.renderBlackMarket(blackEl, {unlocked: true, contraband: [], options: [], holds: []}, {`
  },
  {
    /* 门槛没过还渲染 —— 界面上留了假入口。 */
    name: 'M29 门槛没过还渲染面板',
    file: UI,
    from: `    if (!d.unlocked) return;`,
    to: `    /* 变异：门槛没过也渲染 */`
  },
  {
    /* 界面自带一份判据表 —— 第二份口径。 */
    name: 'M30 界面自带一份判据表',
    file: UI,
    from: `  function renderBlackMarket(container, data, callbacks) {`,
    to: `  function renderBlackMarket(container, data, callbacks) {
    var BLACK_MARKET_ACCESS = { minBlackRep: 20, minTrades: 5 };`
  },
  {
    /* 界面自己算钱 —— SSOT 违规。 */
    name: 'M31 界面自己算收益',
    file: UI,
    from: `        o.payout ? ('收下 ¤' + o.payout) : '不给钱'`,
    to: `        '收下 ¤' + (d.contraband && d.contraband[0] ? d.contraband[0].value : 0)`
  },
  {
    /* HTML 少挂载点 —— 面板永远不显示。 */
    name: 'M32 HTML 少挂载点',
    file: HTML,
    from: `<div id="wl-black"></div>`,
    to: ``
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

const baseline = runTests();
if (!baseline.ok) {
  console.log('基线就红了 —— 先修好再谈变异测试。');
  console.log(baseline.out);
  process.exit(1);
}
console.log('基线：测试全绿');
console.log('');

const crlf = s => s.replace(/\r?\n/g, '\r\n');
const lf = s => s.replace(/\r\n/g, '\n');

let caught = 0, missed = 0;
for (const m of MUTATIONS) {
  const src = backups[m.file];
  let patched = null;
  /* 支持多锚点变异（froms/tos）：几处必须**一起**改，
     否则另一处会把被改的那处兜底回来，等于没变异。 */
  const froms = m.froms || [m.from];
  const tos = m.tos || [m.to];
  for (const conv of [lf, crlf]) {
    let p = src;
    let ok = true;
    for (let i = 0; i < froms.length; i++) {
      const f = conv(froms[i]);
      if (!p.includes(f)) { ok = false; break; }
      p = p.replace(f, conv(tos[i]));
    }
    if (ok) { patched = p; break; }
  }
  if (patched === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了？）');
    missed++;
    continue;
  }
  fs.writeFileSync(m.file, patched);
  const r = runTests();
  fs.writeFileSync(m.file, src);
  if (!r.ok) {
    caught++;
    console.log('CAUGHT ' + m.name);
  } else {
    missed++;
    console.log('MISSED ' + m.name + '  — 测试抓不住这条！');
    console.log(r.out);
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加严。');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
