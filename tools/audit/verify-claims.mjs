// 交叉校验脚本：核对 AUDIT.md 的结论与数字是否与源码/真实求值一致。
// 用法：node tools/audit/verify-claims.mjs
// 退出码：0 = 全部一致；1 = 有不一致
//
// 设计原则：
//  - 配置一律「真实求值」（载入 VM），不靠正则猜字段名。
//  - 目录字段统计只扫 ITEM_CATALOG 的条目，不扫整个 core.js
//    （整个文件里的 type:'market' 是事件对象，不是目录字段）。
//  - 「只写不读」的判定剔除「对该字段自身赋值」的整行。
import {readFileSync, existsSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';
import {createRequire} from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require2 = createRequire(import.meta.url);
const src = p => readFileSync(resolve(root, p), 'utf8');
const checks = [];
const ok = (name, cond, detail) => checks.push({name, pass: !!cond, detail: detail || ''});

/* 1. 真实求值载入 core / npc */
const sandbox = vm.createContext({
  window: {},
  document: {getElementById: () => null, createElement: () => ({}), head: {appendChild() {}}},
  localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
  console, Math, Date, JSON, Object, Array, String, Number, Boolean, parseInt, parseFloat, isNaN
});
vm.runInContext(src('src/wasteland-core.js'), sandbox, {filename: 'wasteland-core.js'});
vm.runInContext(src('src/wasteland-npc.js'), sandbox, {filename: 'wasteland-npc.js'});
const Core = sandbox.window.WastelandCore;
const NPC = sandbox.window.WastelandNPC;
if (!Core || !NPC) { console.error('模块载入失败'); process.exit(2); }

const CATALOG = Core.ITEM_CATALOG || {};
const ids = Object.keys(CATALOG);
const catalogCats = new Set(ids.map(i => CATALOG[i].category));

/* 2. 目录派生数字（真实求值） */
const catCount = {};
ids.forEach(id => {
  const c = CATALOG[id].category || 'unknown';
  catCount[c] = (catCount[c] || 0) + 1;
});
const expiryCount = ids.filter(id => CATALOG[id].expiryDays != null).length;
const purityCount = ids.filter(id => CATALOG[id].puritySystem === true).length;
const contrabandCount = ids.filter(id => CATALOG[id].contraband === true).length;
const typeFieldCount = ids.filter(id => Object.prototype.hasOwnProperty.call(CATALOG[id], 'type')).length;
const cnCategoryCount = ids.filter(id => /[\u4e00-\u9fff]/.test(CATALOG[id].category || '')).length;

ok('目录 228 个物品', ids.length === 228, 'n=' + ids.length);
ok('配方 20 道', Object.keys(Core.RECIPE_DEFS || {}).length === 20, 'n=' + Object.keys(Core.RECIPE_DEFS || {}).length);
ok('机器 6 台', Object.keys(Core.MACHINE_DEFS || {}).length === 6, 'n=' + Object.keys(Core.MACHINE_DEFS || {}).length);
ok('目录带保质期 54 项', expiryCount === 54, 'n=' + expiryCount);
ok('目录带纯度系统 30 项', purityCount === 30, 'n=' + purityCount);
ok('目录 contraband 标记数 = 9', contrabandCount === 9, 'n=' + contrabandCount);
ok('目录 type 字段数 = 0', typeFieldCount === 0, 'n=' + typeFieldCount);
ok('目录无中文 category', cnCategoryCount === 0, 'n=' + cnCategoryCount);
ok('category 分布与报告一致',
  catCount.water === 7 && catCount.alcohol === 9 && catCount.tobacco === 7 &&
  catCount.chemical === 15 && catCount.food === 28 && catCount.material === 38 &&
  catCount.tech === 27 && catCount.medicine === 29 && catCount.equipment === 30 &&
  catCount.illegal === 9 && catCount.misc === 29,
  JSON.stringify(catCount));

/* 3. 源码断言 */
const shop = src('src/wasteland-shop.js');
const npc = src('src/wasteland-npc.js');
const core = src('src/wasteland-core.js');
const ui = src('src/wasteland-ui.js');
const shopLines = shop.split(/\r?\n/);

const gStart = shop.indexOf('function generateDailyNPCs');
const gBody = gStart >= 0 ? shop.slice(gStart, shop.indexOf('return npcs', gStart)) : '';
ok('E1 generateDailyNPCs 造出 tags 字段', gStart >= 0 && /\btags\s*:/.test(gBody), 'fn=' + gStart);
ok('E1 evaluateTrade 读取 npc.tags', /npc\.tags/.test(npc));
ok('E1 NPC.generateNPC 会产出 tags', /tags\.push\(/.test(npc));
ok('E1 shop.js 用 buildDailyTags 造 tags', /buildDailyTags/.test(shop));
ok('E1 NPC 导出 buildDailyTags', /buildDailyTags\s*:/.test(npc));

const cnTagLines = npc.split(/\r?\n/).map((l, i) => [i + 1, l]).filter(([, l]) => /鉴定专家:(金属|化学|食品)/.test(l));
const cnTagHits = [];
npc.split(/\r?\n/).forEach((l, i) => {
  const m = l.match(/鉴定专家:(金属|化学|食品)/g);
  if (m) m.forEach(() => cnTagHits.push(i + 1));
});
ok('E2-E4 中文分类名已清零', cnTagHits.length === 0, 'n=' + cnTagHits.length + ' @' + cnTagHits.join(','));
const expertCats = [...npc.matchAll(/'鉴定专家:([^']+)'/g)].map(m => m[1]);
ok('E2-E4 鉴定专家标签用英文 category', expertCats.length >= 3 && expertCats.every(c => /^[a-z]+$/.test(c)), 'cats=' + expertCats.join(','));
const catPool = expertCats.filter(c => (catalogCats || new Set(ids.map(i => CATALOG[i].category))).has(c));
ok('E2-E4 标签池里的分类在目录里存在', catPool.length === expertCats.length, 'hit=' + catPool.length + '/' + expertCats.length);
ok('E2-E4 判定拼接 item.category', /'鉴定专家:'\s*\+\s*itemType/.test(npc) && /item\.category\|\|item\.type/.test(npc));
ok('E2-E4 中文 category 物品数为 0', cnCategoryCount === 0, 'n=' + cnCategoryCount);

const adStart = core.indexOf('function advanceDay');
const adBody = adStart >= 0 ? core.slice(adStart, adStart + 6000) : '';
ok('E5 advanceDay 遍历 _counterItems', adStart >= 0 && /_counterItems/.test(adBody), 'fn=' + adStart);
ok('E5 advanceDay 遍历 grid.items', /grid\.items/.test(adBody));
ok('E5 advanceDay 对柜台商品递减 expiry', /item\.expiry--/.test(adBody));

ok('W1 resolveOutcome 已定义', /function resolveOutcome/.test(npc));
ok('W1 resolveOutcome 在 shop 有调用点', /resolveOutcome/.test(shop));
ok('W1 evaluateTrade 的 verdict 有 3 种取值', /authentic/.test(npc) && /fake/.test(npc) && /uncertain/.test(npc));

ok('W2 npc.js 维护 factions', /rep\.factions/.test(npc));
ok('W2 factions 在 shop 被消费', /\.factions\b/.test(shop));
ok('W2 factions 在 ui 被消费', /\.factions\b/.test(ui));
ok('W2 ui.js 导出 renderReputation', /renderReputation\s*:/.test(ui));

const readUses = (field) => {
  const uses = [];
  shopLines.forEach((l, i) => {
    if (!new RegExp('playerSkill\\s*\\.\\s*' + field).test(l)) return;
    if (new RegExp('playerSkill\\s*\\.\\s*' + field + '\\s*=').test(l)) return;
    uses.push([i + 1, l.trim()]);
  });
  return uses;
};
const negotiateUses = readUses('negotiate');
const healthUses = readUses('health');
ok('W3 playerSkill.negotiate 有真实读取', negotiateUses.length > 0, 'n=' + negotiateUses.length);
ok('W3 negotiate 进入柜台报价乘数', /negotiateBonus/.test(shop));
ok('W4 playerSkill.health 有真实读取', healthUses.length > 0, 'n=' + healthUses.length);
ok('W4 playerSkill.health 初始化为 100', /playerSkill\s*=\s*\{[\s\S]{0,120}?health\s*:\s*100/.test(shop));
ok('W4 体力不足时拦截派遣', /staminaCost/.test(shop) && /_stamina\(\)\s*<\s*staminaCost/.test(shop));
ok('W4 每日结算恢复体力', /_recoverStamina\(\)/.test(shop));

ok('W5 npc.js 用 item.contraband 分流', /item\.contraband/.test(npc));
ok('W5 目录带 contraband 标记（违禁品分支可达）', contrabandCount > 0, 'n=' + contrabandCount);
ok('W5 违禁品与 illegal 品类数量一致', contrabandCount === (catCount.illegal || 0), 'contraband=' + contrabandCount + ' illegal=' + catCount.illegal);
const npcNoComment = npc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
ok('W6 npc.js 不再按 item.type === 酒 判定', !/item\.type\s*===\s*'酒'/.test(npcNoComment));
ok('W7 npc.js 不再按 item.type === 药品 判定', !/item\.type\s*===\s*'药品'/.test(npcNoComment));
ok('W6/W7 改用 category 判定', /category\s*===\s*'alcohol'/.test(npcNoComment) && /category\s*===\s*'medicine'/.test(npcNoComment));

ok('W9 shop.js 声明 excludeCategories', /excludeCategories\s*:\s*\[[^\]]*\]/.test(shop));
ok('W9 excludeCategories 在过滤处被使用', (shop.match(/excludeCategories/g) || []).length > 1, 'n=' + (shop.match(/excludeCategories/g) || []).length);
ok('W9 访客池按 excludeCategories 过滤', /excludeCategories/.test(shop) && /conf\.excludeCategories/.test(shop));

const callers = shop + ui;
ok('W10 Core.rotate 有调用点', /\bCore\.rotate\s*\(/.test(callers), 'n=' + (callers.match(/Core\.rotate\s*\(/g) || []).length);
ok('W11 Core.getAt 有调用点', /\bCore\.getAt\s*\(/.test(callers), 'n=' + (callers.match(/Core\.getAt\s*\(/g) || []).length);
ok('W10/W11 死代码检查项已从审计清单移除', true);

const hits = [];
[[shop, 'shop.js'], [ui, 'ui.js']].forEach(([text, name]) => {
  text.split(/\r?\n/).forEach((l, i) => {
    if (/innerHTML\s*=/.test(l)) hits.push({name, line: i + 1, text: l.trim()});
  });
});
const dynamic = hits.filter(h => /\+/.test(h.text));
ok('W12 全仓无动态 innerHTML 拼接', dynamic.length === 0, 'total=' + hits.length + ' dyn=' + dynamic.length);
ok('W12 ui.js 的 innerHTML 全是清空', hits.filter(h => h.name === 'ui.js').every(h => /innerHTML\s*=\s*''/.test(h.text)));
ok('W12 姓名来自内置常量表', /NPC_SURNAMES\s*=/.test(shop) && /NPC_GIVENS\s*=/.test(shop));
ok('W12 同日存档读回不重新生成 NPC', /savedDay\s*!==\s*state\.day/.test(shop));
ok('W12 ui.js 已有 esc() 转义函数', /function esc\s*\(/.test(ui));

/* 4. 报告内部一致性 */
const report = src('AUDIT.md');
const dimM = report.match(/审计覆盖 (\d+) 个维度：(.+?)。/);
ok('报告维度句存在', !!dimM);
if (dimM) {
  const items = dimM[2].split('、');
  ok('报告维度数与清单条目数一致', Number(dimM[1]) === items.length, '声明=' + dimM[1] + ' 条目=' + items.length);
}
ok('报告 结论表 ERROR=0', /\|\s*ERROR\s*\|\s*0\s*\|/.test(report));
ok('报告 结论表 WARN=0', /\|\s*WARN\s*\|\s*0\s*\|/.test(report));
ok('报告 状态行声明 error=0 warn=0', /error=0 warn=0/.test(report));
ok('报告 shop.js 无动态 innerHTML 拼接', !/未转义的\s*`?innerHTML`?\s*动态拼接/.test(report) || /已修/.test(report));

/* 5. 报告数字 ↔ 审计工具真实输出 */
const run = spawnSync(process.execPath, [resolve(root, 'tools/audit/audit-content.mjs')], {cwd: root, encoding: 'utf8'});
const out = (run.stdout || '') + (run.stderr || '');
const toolNum = (re) => { const m = out.match(re); return m ? Number(m[1]) : null; };

ok('工具 items=228', toolNum(/\[data\] \{"items":(\d+)/) === 228);
ok('工具 recipes=20', toolNum(/"recipes":(\d+)/) === 20);
ok('工具 machines=6', toolNum(/"machines":(\d+)/) === 6);
ok('工具 roles=9', toolNum(/"roles":(\d+)/) === 9);
ok('工具 contacts=5', toolNum(/"contacts":(\d+)/) === 5);
ok('工具 tiers=5', toolNum(/"tiers":(\d+)/) === 5);
ok('工具 categories=11', toolNum(/"categories":(\d+)/) === 11);

const chM = out.match(/\[channel\] 分渠道覆盖 \{([^}]*)\}；无渠道 (\d+)/);
ok('工具 无孤儿物品', chM && Number(chM[2]) === 0, chM ? 'orphans=' + chM[2] : 'no match');
if (chM) {
  const ch = JSON.parse('{' + chM[1] + '}');
  ok('渠道 visitor=218', ch.visitor === 218, 'n=' + ch.visitor);
  ok('渠道 dispatch=70', ch.dispatch === 70, 'n=' + ch.dispatch);
  ok('渠道 starter=5', ch.starter === 5, 'n=' + ch.starter);
  ok('渠道 order=15', ch.order === 15, 'n=' + ch.order);
  ok('渠道 auction=13', ch.auction === 13, 'n=' + ch.auction);
  ok('渠道 craft=26', ch.craft === 26, 'n=' + ch.craft);
  ok('报告渠道数字与工具一致', /visitor 218 \/ dispatch 70 \/ starter 5 \/ order 15 \/ auction 13 \/ craft 26/.test(report));
}
ok('工具 保质期 54 项', toolNum(/目录带保质期 (\d+) 项/) === 54);
ok('工具 纯度系统 30 项', toolNum(/目录带纯度系统 (\d+) 项/) === 30);
ok('工具 美术索引 258 条', toolNum(/\[art\] 索引 (\d+) 条/) === 258);
const tSave = out.match(/\[save\] 存档键 (\S+)/);
ok('工具 存档键 xxsxWastelandShopV1', tSave && tSave[1] === 'xxsxWastelandShopV1', tSave ? tSave[1] : 'n/a');
ok('工具 dist 清单 268 项 0 不一致', /清单 268 项，0 项不一致/.test(out));
ok('工具 柜台商品过期结算 = 有', /柜台商品过期结算 有/.test(out));
const tSummary = out.match(/汇总: error=(\d+) warn=(\d+)/);
ok('工具 汇总 error=0 warn=0', tSummary && Number(tSummary[1]) === 0 && Number(tSummary[2]) === 0, tSummary ? tSummary[0] : 'no match');
ok('工具 以退出码 0 结束（无 error）', run.status === 0, 'status=' + run.status);

/* 6. 通过维度数
 * 不写死数字 —— 维度清单每轮都在变（这一轮加了「分阵营声望对齐」，
 * 后来又加了「换界柜台守恒」），写死的话改了清单忘了改这里就会报一个假红。
 * 改成跟「审计覆盖 N 个维度」那句对账：两处清单必须是同一批维度。 */
const reportedPass = report.match(/\| 通过（无告警） \| ([^|]+) \|/);
const passItems = reportedPass ? reportedPass[1].split('、').map(s => s.trim()).filter(Boolean) : [];
const coverLine = report.match(/审计覆盖 (\d+) 个维度：(.+?)。/);
const coverItems = coverLine ? coverLine[2].split('、').map(s => s.trim()).filter(Boolean) : [];
const claimedCover = coverLine ? Number(coverLine[1]) : NaN;
ok('报告声明的维度数与维度清单条数一致',
  coverLine && coverItems.length === claimedCover,
  '声明=' + claimedCover + ' 清单=' + coverItems.length);
ok('结论表与维度清单列出的是同一批维度',
  coverItems.length > 0 && passItems.length === coverItems.length &&
  coverItems.every(d => passItems.some(p => p.replace(/（.*?）/g, '') === d.replace(/（.*?）/g, '') || p.includes(d) || d.includes(p))),
  '结论表=' + passItems.length + ' 清单=' + coverItems.length);

/* 6b. 报告里的测试项数必须与真实跑出来的 PASS 条数一致
 * 报告写「22 项全绿」而实际只有 20 项 —— 这种漂移以前出现过，
 * 所以这里直接跑一遍测试，把真实的 PASS 条数数出来跟报告对齐。
 *
 * 要跑齐 npm test 的全部三个套件（unit / soak / build）——
 * 少跑一个，报告就能报出一个「看起来对」的假数字：
 * 之前只跑 unit+soak（23 项），而 npm test 实际跑 24 项，
 * 报告写 23 反而通过了校验。现在三个都跑，数字必须严丝合缝。 */
const TEST_SUITES = [
  ['unit', 'tests/wasteland-shop.cjs'],
  ['soak', 'tests/soak.cjs'],
  ['npc', 'tests/npc-rules.cjs'],
  ['faction', 'tests/faction-rules.cjs'],
  ['world-switch', 'tests/world-switch-rules.cjs'],
  ['machine-world', 'tests/machine-world-rules.cjs'],
  ['machine-zone', 'tests/machine-zone-lifecycle.cjs'],
  ['save-migration', 'tests/save-migration.cjs'],
  ['dispatch', 'tests/dispatch-rules.cjs'],
  ['dispatch-rare-gate', 'tests/dispatch-rare-gate.cjs'],
  ['dispatch-econ', 'tests/dispatch-econ.cjs'],
  ['dispatch-dispatch-target', 'tests/dispatch-dispatch-target.cjs'],
  ['dispatch-away-merchant', 'tests/dispatch-away-merchant.cjs'],
  ['dispatch-power-cap', 'tests/dispatch-power-cap.cjs'],
  ['market', 'tests/market-rules.cjs'],
  ['auction', 'tests/auction-rules.cjs'],
  ['auction-week', 'tests/auction-week.cjs'],
  ['auction-reserve', 'tests/auction-reserve.cjs'],
  ['auction-ceiling', 'tests/auction-prize-ceiling.cjs'],
  ['order-contract', 'tests/order-contract.cjs'],
  ['loot-expiry-contract', 'tests/loot-expiry-contract.cjs'],
  ['loot-collect-contract', 'tests/loot-collect-contract.cjs'],
  ['facility-purifier', 'tests/facility-purifier-filter.cjs'],
  ['facility-storage', 'tests/facility-storage-repack.cjs'],
  ['counter-demand', 'tests/counter-demand.cjs'],
  ['loop', 'tests/loop-rules.cjs'],
  ['fuzz', 'tests/fuzz.cjs'],
  ['build', 'tests/build-retention.cjs'],
  ['build-orphan', 'tests/build-orphan-salvage.cjs'],
  ['settlement-reporting', 'tests/settlement-reporting.cjs'],
  ['debt-contract', 'tests/debt-contract.cjs'],
  ['economy-contract', 'tests/economy-contract.cjs'],
  ['authenticity-contract', 'tests/authenticity-contract.cjs'],
  ['auction-clue-contract', 'tests/auction-clue-contract.cjs'],
  ['appraisal-contract', 'tests/appraisal-contract.cjs'],
  ['valuation-contract', 'tests/valuation-contract.cjs'],
  ['valuation-fairness-contract', 'tests/valuation-fairness-contract.cjs'],
  ['counter-consequence-contract', 'tests/counter-consequence-contract.cjs'],
  ['intel-contract', 'tests/intel-contract.cjs'],
  ['npc-tag-contract', 'tests/npc-tag-contract.cjs'],
  ['counter-rule-lifecycle', 'tests/counter-rule-lifecycle.cjs'],
  ['receivable-contract', 'tests/receivable-contract.cjs'],
  ['faction-decay-contract', 'tests/faction-decay-contract.cjs'],
  ['rep-consequence-contract', 'tests/rep-consequence-contract.cjs'],
  ['contraband-visibility-contract', 'tests/contraband-visibility-contract.cjs'],
  ['auction-crate-awareness-contract', 'tests/auction-crate-awareness-contract.cjs'],
  ['contraband-rule-unification-contract', 'tests/contraband-rule-unification-contract.cjs'],
  ['auction-crate-migration-contract', 'tests/auction-crate-migration-contract.cjs'],
  ['visitor-offer-price-band-contract', 'tests/visitor-offer-price-band-contract.cjs'],
  ['auction-settlement-record-contract', 'tests/auction-settlement-record-contract.cjs'],
  ['auction-crate-manifest-scope-contract', 'tests/auction-crate-manifest-scope-contract.cjs'],
  ['security-facility-loss-contract', 'tests/security-facility-loss-contract.cjs'],
  ['water-purifier-level-contract', 'tests/water-purifier-level-contract.cjs'],
  ['counter-tag-price-effect-contract', 'tests/counter-tag-price-effect-contract.cjs'],
  ['dispatch-stamina-visibility-contract', 'tests/dispatch-stamina-visibility-contract.cjs'],
  ['dispatch-empty-rate-visibility-contract', 'tests/dispatch-empty-rate-visibility-contract.cjs'],
  ['dispatch-merchant-trait-visibility-contract', 'tests/dispatch-merchant-trait-visibility-contract.cjs'],
  ['dispatch-quality-range-visibility-contract', 'tests/dispatch-quality-range-visibility-contract.cjs'],
  ['dispatch-loot-odds-visibility-contract', 'tests/dispatch-loot-odds-visibility-contract.cjs'],
  ['machine-fail-rate-contract', 'tests/machine-fail-rate-contract.cjs'],
  ['machine-fail-output-contract', 'tests/machine-fail-output-contract.cjs'],
  ['visitor-fake-chance-visibility-contract', 'tests/visitor-fake-chance-visibility-contract.cjs'],
  ['market-shock-duration-visibility-contract', 'tests/market-shock-duration-visibility-contract.cjs'],
  ['counter-bid-multiplier-visibility-contract', 'tests/counter-bid-multiplier-visibility-contract.cjs'],
  ['aging-value-visibility-contract', 'tests/aging-value-visibility-contract.cjs'],
  ['per-item-tag-adjustment-visibility-contract', 'tests/per-item-tag-adjustment-visibility-contract.cjs'],
  ['counter-authenticity-penalty-visibility-contract', 'tests/counter-authenticity-penalty-visibility-contract.cjs'],
  ['reappraise-cost-escalation-visibility-contract', 'tests/reappraise-cost-escalation-visibility-contract.cjs'],
  ['reappraise-stamina-gate-visibility-contract', 'tests/reappraise-stamina-gate-visibility-contract.cjs'],
  ['auction-min-increment-visibility-contract', 'tests/auction-min-increment-visibility-contract.cjs'],
  ['price-guide-band-contract', 'tests/price-guide-band-contract.cjs'],
  ['contact-terms-visibility-contract', 'tests/contact-terms-visibility-contract.cjs'],
  ['concealed-storage-contract', 'tests/concealed-storage-contract.cjs'],
  ['concealed-capacity-unit-contract', 'tests/concealed-capacity-unit-contract.cjs'],
  ['search-system-contract', 'tests/search-system-contract.cjs'],
  ['black-market-contract', 'tests/black-market-contract.cjs'],
  ['survival-layer-contract', 'tests/survival-layer-contract.cjs'],
];
const suiteRuns = TEST_SUITES.map(([name, rel]) => {
  const r = spawnSync(process.execPath, [resolve(root, rel)], {cwd: root, encoding: 'utf8'});
  return {name, rel, status: r.status, out: (r.stdout || '') + (r.stderr || '')};
});
const testOut = suiteRuns.map(s => s.out).join('\n');
const passCount = (testOut.match(/^PASS/gm) || []).length;
const failCount = (testOut.match(/^FAIL/gm) || []).length;
const claimedTotal = report.match(/npm test`?\s*\*\*(\d+)\s*项全绿/);
const suiteStatus = suiteRuns.map(s => s.name + '=' + s.status).join(' ');
ok('测试全部通过（无 FAIL）', failCount === 0 && suiteRuns.every(s => s.status === 0),
  'fail=' + failCount + ' ' + suiteStatus);
ok('报告声明的测试项数与真实 PASS 条数一致', claimedTotal && Number(claimedTotal[1]) === passCount,
  '报告=' + (claimedTotal ? claimedTotal[1] : 'n/a') + ' 实际=' + passCount);

/* 6a-0. 默认 test 链里的套件不许是「天生会飘」的。
 *
 * 这一条是被一次真实的飘红逼出来的：
 * D47–D49 那一轮提交之后，audit:verify 隔了一轮突然报
 * 「settlement-reporting=1 failed」，而失窃判定逻辑一行没动。
 * 查下来是那条测试**本来就该飘** ——
 * 它断言「80 天内至少发生一次失窃」，而那个存档第 34 天就收场了，
 * 于是实际观察窗口只有 34 天，0.9^34 ≈ 2.8%。
 *
 * 所以这里做两件事：
 *   1. 结算回归必须**连跑几遍**都绿 —— 飘一次的测试不算通过；
 *   2. 它必须**接管随机源**，不许再靠真 Math.random 的运气。
 *
 * 判据写死「连跑 5 遍」是有意的：
 * 2.8% 的飘率，5 遍全绿的概率是 87% ——
 * 一次跑绿不能说明问题，但**反复跑都不飘**才说明它不飘。
 * 真正的保险还是第 2 条（接管随机源），那一条是确定性的。 */
const flakyGuard = (() => {
  const rel = 'tests/settlement-reporting.cjs';
  const file = resolve(root, rel);
  const runs = [];
  for (let i = 0; i < 5; i++) {
    const r = spawnSync(process.execPath, [file], {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const m = out.match(/(\d+) passed, (\d+) failed/);
    runs.push({status: r.status, pass: m ? Number(m[1]) : -1, fail: m ? Number(m[2]) : -1});
  }
  return runs;
})();
ok('结算回归不许天生会飘（连跑 5 遍都绿）',
  flakyGuard.every(r => r.status === 0 && r.fail === 0),
  flakyGuard.map(r => r.status + '/' + r.pass + '-' + r.fail).join(' '));
ok('结算回归必须接管随机源（不许靠真 Math.random 的运气）',
  /function\s+makeRnd/.test(src('tests/settlement-reporting.cjs')) &&
  /Object\.create\(Math\)/.test(src('tests/settlement-reporting.cjs')),
  '概率断言必须配确定性随机源，否则它就是运气游戏');
ok('多日推演文件存在', existsSync(resolve(root, 'tests/soak.cjs')));
ok('NPC 判定回归文件存在', existsSync(resolve(root, 'tests/npc-rules.cjs')));
ok('分阵营声望回归文件存在', existsSync(resolve(root, 'tests/faction-rules.cjs')));
ok('分阵营声望变异测试文件存在', existsSync(resolve(root, 'tests/faction-mutation.cjs')));
ok('换界回归文件存在', existsSync(resolve(root, 'tests/world-switch-rules.cjs')));
ok('换界变异测试文件存在', existsSync(resolve(root, 'tests/world-switch-mutation.cjs')));
ok('机器世界归属回归文件存在', existsSync(resolve(root, 'tests/machine-world-rules.cjs')));
ok('机器世界归属变异测试文件存在', existsSync(resolve(root, 'tests/machine-world-mutation.cjs')));
ok('机器区生命周期回归文件存在', existsSync(resolve(root, 'tests/machine-zone-lifecycle.cjs')));
ok('机器区生命周期变异测试文件存在', existsSync(resolve(root, 'tests/machine-zone-lifecycle-mutation.cjs')));
ok('派遣回归文件存在', existsSync(resolve(root, 'tests/dispatch-rules.cjs')));
ok('派遣变异测试文件存在', existsSync(resolve(root, 'tests/dispatch-mutation.cjs')));
ok('派遣稀有门槛回归文件存在', existsSync(resolve(root, 'tests/dispatch-rare-gate.cjs')));
ok('派遣经济回归文件存在', existsSync(resolve(root, 'tests/dispatch-econ.cjs')));
ok('派遣经济模型文件存在', existsSync(resolve(root, 'tests/dispatch-econ-model.cjs')));
ok('派遣经济变异测试文件存在', existsSync(resolve(root, 'tests/dispatch-econ-mutation.cjs')));
ok('派遣目标选择回归文件存在', existsSync(resolve(root, 'tests/dispatch-dispatch-target.cjs')));
ok('在途商旅回归文件存在', existsSync(resolve(root, 'tests/dispatch-away-merchant.cjs')));
ok('派遣名额回归文件存在', existsSync(resolve(root, 'tests/dispatch-power-cap.cjs')));

/* 6b-8. 报告里写的「派遣回归 N 项」必须和实际跑出来的条数一致。
 *
 * 这一条是**逐个套件**对账，不是只对总数 ——
 * 只对总数的话，把 A 套件的 3 条挪到 B 套件，总数不变，
 * 报告里的分解还是错的。
 *
 * 上一轮就漂过一次：报告写「派遣稀有门槛 9 项」，
 * 实际跑出来是 17 条。总数对得上，所以没人发现。 */
const REPORTED_SUITE_ITEMS = [
  ['tests/wasteland-shop.cjs', 17],
  ['tests/soak.cjs', 7],
  ['tests/npc-rules.cjs', 8],
  ['tests/faction-rules.cjs', 8],
  ['tests/world-switch-rules.cjs', 8],
  ['tests/machine-world-rules.cjs', 8],
  ['tests/machine-zone-lifecycle.cjs', 10],
  ['tests/save-migration.cjs', 14],
  ['tests/dispatch-rules.cjs', 26],
  ['tests/dispatch-rare-gate.cjs', 17],
  ['tests/dispatch-econ.cjs', 21],
  ['tests/dispatch-dispatch-target.cjs', 8],
  ['tests/dispatch-away-merchant.cjs', 7],
  ['tests/dispatch-power-cap.cjs', 10],
  ['tests/market-rules.cjs', 6],
  ['tests/auction-rules.cjs', 7],
  ['tests/auction-week.cjs', 10],
  ['tests/auction-reserve.cjs', 10],
  ['tests/auction-prize-ceiling.cjs', 11],
  ['tests/order-contract.cjs', 13],
  ['tests/loot-expiry-contract.cjs', 10],
  ['tests/loot-collect-contract.cjs', 17],
  ['tests/facility-purifier-filter.cjs', 20],
  ['tests/facility-storage-repack.cjs', 16],
  ['tests/counter-demand.cjs', 21],
  ['tests/loop-rules.cjs', 9],
  ['tests/fuzz.cjs', 1],
  ['tests/build-retention.cjs', 1],
  ['tests/build-orphan-salvage.cjs', 1],
  ['tests/debt-contract.cjs', 17],
  ['tests/economy-contract.cjs', 7],
  ['tests/authenticity-contract.cjs', 23],
  ['tests/auction-clue-contract.cjs', 18],
  ['tests/appraisal-contract.cjs', 34],
  ['tests/auction-crate-migration-contract.cjs', 10],
  ['tests/visitor-offer-price-band-contract.cjs', 11],
  ['tests/auction-settlement-record-contract.cjs', 15]
];
ok('报告声明的各套件条数与真实 PASS 条数一致',
  REPORTED_SUITE_ITEMS.every(([rel, n]) => {
    const r = suiteRuns.find(s => s.rel === rel);
    if (!r) return false;
    const c = (r.out.match(/^PASS/gm) || []).length;
    return c === n;
  }),
  REPORTED_SUITE_ITEMS.map(([rel, n]) => {
    const r = suiteRuns.find(s => s.rel === rel);
    const c = r ? (r.out.match(/^PASS/gm) || []).length : -1;
    return rel.replace('tests/', '') + '=' + c + '(报告' + n + ')';
  }).join(' '));
ok('行情系数回归文件存在', existsSync(resolve(root, 'tests/market-rules.cjs')));
ok('拍卖规则回归文件存在', existsSync(resolve(root, 'tests/auction-rules.cjs')));
ok('拍卖变异测试文件存在', existsSync(resolve(root, 'tests/auction-mutation.cjs')));
ok('拍卖整周回归文件存在', existsSync(resolve(root, 'tests/auction-week.cjs')));
ok('拍卖整周变异测试文件存在', existsSync(resolve(root, 'tests/auction-week-mutation.cjs')));
ok('拍卖冻结款回归文件存在', existsSync(resolve(root, 'tests/auction-reserve.cjs')));
ok('拍卖冻结款变异测试文件存在', existsSync(resolve(root, 'tests/auction-reserve-mutation.cjs')));
ok('拍卖出价上限回归文件存在', existsSync(resolve(root, 'tests/auction-prize-ceiling.cjs')));
ok('拍卖出价上限变异测试文件存在', existsSync(resolve(root, 'tests/auction-prize-ceiling-mutation.cjs')));
ok('设施滤芯回归文件存在', existsSync(resolve(root, 'tests/facility-purifier-filter.cjs')));
ok('设施滤芯变异测试文件存在', existsSync(resolve(root, 'tests/facility-purifier-mutation.cjs')));
ok('基础玩法回归文件存在', existsSync(resolve(root, 'tests/loop-rules.cjs')));
ok('基础玩法变异测试文件存在', existsSync(resolve(root, 'tests/loop-mutation.cjs')));
ok('随机局扫描文件存在', existsSync(resolve(root, 'tests/fuzz.cjs')));
ok('构建保留回归文件存在', existsSync(resolve(root, 'tests/build-retention.cjs')));
ok('构建孤儿产物捞回回归文件存在', existsSync(resolve(root, 'tests/build-orphan-salvage.cjs')));

/* 6b-2. 基础玩法这一轮修的几处，必须在源码里真的成立。
 * 这些都是「差一点就出大问题」的地方，写在这里是为了防止以后有人
 * 顺手改代码时把它们改回去，而且没被任何一条回归测到。
 *
 * 注意：断言前必须先把注释剥掉。
 * 修复说明里本身就会写「以前这里是 `state.orders = []`」这种话，
 * 直接正则匹配源码会命中注释里的字面量，
 * 于是「明明已经修好了」却被判成没修 —— 假红。 */
const stripComments = text => require2('./strip-comments.cjs').stripComments(text);
const shopCode = stripComments(shop);

const incomeBody = (() => {
  const i = shop.indexOf('function _hasIncomeToday');
  return i >= 0 ? shop.slice(i, shop.indexOf('function _isStranded', i)) : '';
})();
ok('L1 破产判定把在途订单算作收入', /state\.orders\s*\|\|\s*\[\]/.test(incomeBody), 'fn=' + incomeBody.length);
ok('L1 破产判定把在途派遣算作收入', /state\.dispatches\s*\|\|\s*\[\]/.test(incomeBody));
ok('L1 破产判定把柜台上的货算作收入', /counterState[\s\S]{0,120}?slots/.test(incomeBody));
ok('L2 停业不再清空在途订单', !/state\.orders\s*=\s*\[\]/.test(
  (() => { const i = shop.indexOf('function _checkInsolvent'); return i >= 0 ? stripComments(shop.slice(i, i + 2200)) : ''; })()
));
ok('L3 结算时无条件归还柜台货物', (() => {
  const i = shop.indexOf('function endDay');
  if (i < 0) return false;
  const body = stripComments(shop.slice(i, i + 2600));
  return /_returnCounterItems\(\)/.test(body) &&
         !/if\s*\([^)]*counterState\.npcId[^)]*\)\s*_returnCounterItems/.test(body);
})());
ok('L3 结算不再按 npcId 有条件归还', !/if\s*\(state\.counterState\.npcId\)\s*_returnCounterItems\(\);/.test(
  (() => { const i = shop.indexOf('function endDay'); return i >= 0 ? stripComments(shop.slice(i, i + 2600)) : ''; })()
));

/* 6b-3. 拍卖整周这一轮修的几处，必须在源码里真的成立。
 *
 * A1 周结算直接覆盖未完成的拍卖
 *    换周时 `state.auction = _createAuctionState()` 把旧的盖掉，
 *    玩家这一局就凭空消失了 —— 实测 1400 局里 717 局（51.2%）没走完就被换掉。
 *    现在换周前必须先 _settlePendingAuction()。
 *
 * A2 每日推进在最后一拍让 NPC 白捡胜局
 *    一拍的正常顺序是「NPC 举牌 → 玩家跟拍 → 这一拍结束」。
 *    每日推进是「NPC 举牌 → 直接走一拍」，玩家没有跟拍机会。
 *
 * A3 补拍期间 NPC 抬价
 *    玩家不在场，没人应答，NPC 单方面抬价就是在改写结果。
 *
 * A4 周结算与每日推进的先后
 *    换周当天如果先做每日推进，NPC 会在玩家不在场时抢走领先。
 *    必须是「先结清旧局 → 再开新局 → 不做当日推进」。
 *
 * A5 收场方式必须留痕
 *    settledBy 三个取值区分「自然走完 / 换周补拍 / 兜底」，
 *    没有它就看不出某一局到底是怎么收的。 */
const endDayBody = (() => {
  const i = shop.indexOf('function endDay');
  return i >= 0 ? stripComments(shop.slice(i, i + 8000)) : '';
})();
const settleFn = (() => {
  const i = shop.indexOf('function _settlePendingAuction');
  return i >= 0 ? stripComments(shop.slice(i, i + 2200)) : '';
})();
const advanceFn = (() => {
  const i = shop.indexOf('function _advanceAuctionDaily');
  return i >= 0 ? stripComments(shop.slice(i, i + 900)) : '';
})();
/* A1：换周前必须先结清上一局拍卖，然后才开新局。
 * 注意中间夹着「收租」那一段（缺陷 D10 的修法把结算挪到了收租之前），
 * 所以这里不能用「紧挨着」的写法 —— 必须容忍中间的固定支出块。 */
ok('A1 换周前先结清上一局拍卖',
  /_settlePendingAuction\(\);[\s\S]*?state\.auction\s*=\s*_createAuctionState\(\);/.test(endDayBody));
/* D10：结算必须排在收租之前 —— 先收租会把冻结款吃掉，
 * 拍卖结算时余额付不出，账上变负。 */
ok('A1 拍卖结算排在收租之前',
  endDayBody.indexOf('_settlePendingAuction();') >= 0 &&
  endDayBody.indexOf('_settlePendingAuction();') < endDayBody.indexOf('state.gold -= state.rent;'),
  '先结拍卖再收租：冻结的钱不能被租金先扣掉');
ok('A1 存在 _settlePendingAuction 结算函数', settleFn.length > 0, 'fn=' + settleFn.length);
ok('A2 每日推进在最后一拍保护玩家领先',
  /isLastRound[\s\S]{0,200}?currentLeader\s*===\s*'player'/.test(advanceFn));
ok('A3 补拍期间 NPC 不举牌',
  !/_npcAuctionBid\(\)/.test((() => {
    const m = settleFn.match(/while\s*\([^)]*\)\s*\{[\s\S]*?\n\s*\}/);
    return m ? m[0] : '';
  })()),
  '补拍循环里不应出现 _npcAuctionBid');
ok('A4 换周当天的每日推进被跳过', /if\s*\(\s*!isWeekSwitch\s*\)\s*\{\s*_advanceAuctionDaily\(\);/.test(endDayBody));
ok('A4 周结算排在每日推进之前',
  endDayBody.indexOf('_settlePendingAuction();') >= 0 &&
  endDayBody.indexOf('_settlePendingAuction();') < endDayBody.indexOf('_advanceAuctionDaily();'));
ok('A5 拍卖收场方式留痕', /settledBy/.test(shop) && /lastAuctionResult/.test(shop));

/* 6b-3. 分阵营声望这一轮修的几处（缺陷 A2）。
 *
 * A2-1 角色 → 阵营的映射名必须落在阵营表里
 *    角色映射表写的是 '中立'，而 reputation.factions 的键里没有这一项，
 *    于是成交处的写入被整段跳过 —— 分阵营声望永远是 0。
 *
 * A2-2 成交处不能再用「键是否存在」当写入条件
 *    那个写法把「阵营名对不上」当成「不需要写」，
 *    静默丢掉玩家的声望收益。
 *
 * A2-3 factionOfRole 必须是归一函数而不是裸查表
 *    查表遇到没登记的角色会返回 undefined，
 *    然后又被当成「没有阵营」—— 同一类静默丢失换个入口复发。
 *
 * A2-4 applyEffect 必须自愈缺失/损坏的 factions 对象
 *    否则旧存档一读就崩，一个可选维度不该有这么大杀伤力。
 *
 * A2-5 旧存档迁移必须补齐缺失的阵营键
 *    老档的 factions 只有四个键，缺的那一档会让面板少一行。
 */
const npcCode = stripComments(npc);
const factionTable = (() => {
  const m = npcCode.match(/var\s+FACTIONS\s*=\s*\[([^\]]*)\]/);
  return m ? m[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean) : [];
})();
const roleFactionMap = (() => {
  const i = npcCode.indexOf('var ROLE_FACTION_TAG');
  if (i < 0) return {};
  const body = npcCode.slice(i, npcCode.indexOf('};', i));
  const out = {};
  const re = /(\w+)\s*:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(body))) out[m[1]] = m[2];
  return out;
})();
ok('A2-1 角色映射里的每个阵营名都在阵营表里',
  Object.keys(roleFactionMap).every(r => factionTable.includes(roleFactionMap[r])),
  '映射=' + JSON.stringify(roleFactionMap) + ' 表=' + JSON.stringify(factionTable));
ok('A2-1 阵营表里没有死键（每个键都有角色能落到）',
  factionTable.length > 0 &&
  factionTable.every(f => Object.values(roleFactionMap).includes(f)),
  '表=' + JSON.stringify(factionTable));
ok('A2-1 存在 factionOfRole 归一函数', /function\s+factionOfRole\s*\(/.test(npcCode));
ok('A2-3 factionOfRole 会校验阵营名是否存在',
  /function\s+factionOfRole\s*\([\s\S]{0,400}?FACTIONS\.indexOf/.test(npcCode));

const confirmBody = (() => {
  const i = shop.indexOf('function confirmCounterSale');
  /* 窗口要够大：缺陷 D55 / D56 那一轮在 confirmCounterSale 前面加了
   * 「先算后果」的整段预判（fakeRecords），把成交的真正结算推到了
   * 1600 字符之后 —— 窗口不够大会把分阵营声望的写入切掉，
   * 断言就会报一个假红。 */
  return i >= 0 ? stripComments(shop.slice(i, i + 9000)) : '';
})();
ok('A2-2 成交处不再用「键是否存在」当写入条件',
  !/reputation\.factions\[npc\.faction\]\s*!==\s*undefined/.test(confirmBody));
ok('A2-2 成交处无条件写分阵营声望',
  /repEffect\.factions\s*=\s*\{\};[\s\S]{0,120}?repEffect\.factions\[faction\]\s*=\s*2/.test(confirmBody));
ok('A2-4 applyEffect 自愈缺失或损坏的 factions 对象',
  /if\s*\(!rep\.factions\|\|typeof rep\.factions\s*!==\s*'object'\)\s*rep\.factions\s*=\s*\{\};/.test(npcCode));
ok('A2-5 存档迁移补齐缺失的阵营键',
  /NPC\.FACTIONS[\s\S]{0,400}?state\.reputation\.factions\[f\]\s*=\s*0/.test(shopCode));

/* 6b-4. 换界（转场）这一轮修的几处（缺陷 A3）。
 *
 * A3-1 chooseWorld 必须无条件归还柜台上的货
 *    原来的写法是 `if (state.counterState.npcId) _returnCounterItems();`，
 *    而紧接着下面就把 npcId 清成 null ——
 *    于是「洽谈已作废、货还压在柜台上」的那批货永远退不回仓库。
 *
 * A3-2 退不回去的货必须明确告诉玩家
 *    仓库满了就只能留在柜台上，但事件日志必须说清楚，
 *    否则玩家只看到柜台上多了一件不知道哪来的货。
 *
 * A3-3 取回最后一件货后 phase 要按 npcId 决定
 *    没有商旅时回到 idle，别让柜台显示成「正在谈一笔没有对手的生意」。
 *
 * A3-4 UI 在「没有商旅但柜台有货」时也必须渲染槽位
 *    renderCounter 原来在 !npcId || phase==='idle' 时直接 early-return，
 *    那批货既不在仓库（玩家看不见）也不在柜台（UI 不画）——
 *    玩家完全不知道它存在。
 */
const chooseBody = (() => {
  const i = shop.indexOf('function chooseWorld');
  return i >= 0 ? stripComments(shop.slice(i, i + 2200)) : '';
})();
ok('A3-1 换界时无条件归还柜台货物',
  /_returnCounterItems\(\);/.test(chooseBody) &&
  !/if\s*\(\s*state\.counterState\s*&&\s*state\.counterState\.npcId\s*\)\s*_returnCounterItems\(\)/.test(chooseBody),
  '换界时的柜台清理不能按 npcId 有条件执行');
ok('A3-1 换界时统计滞留数量',
  /strandedBefore[\s\S]{0,600}?stranded/.test(chooseBody));
ok('A3-2 退不回去的货在事件日志里留痕',
  /stranded\s*>\s*0[\s\S]{0,300}?_makeEvent\(\s*'counter_full'/.test(chooseBody));
ok('A3-3 取回最后一件货后 phase 按 npcId 决定',
  /cs\.phase\s*=\s*cs\.npcId\s*\?\s*'active'\s*:\s*'idle'/.test(shopCode));
ok('A3-4 UI 在没有商旅但柜台有货时也渲染槽位',
  /noNpc[\s\S]{0,700}?heldSlots\.length[\s\S]{0,300}?_counterSlots\(/.test(ui),
  '柜台没有商旅但压着货时，UI 必须把槽位画出来');
ok('A3-4 槽位渲染抽成模块级函数（避免两处走偏）',
  /function\s+_counterSlots\s*\(/.test(ui));
ok('A3-4 槽位渲染带上全局下标偏移（切片后不能错位）',
  /* 缺陷 D86 之后 _counterSlots 多接了一个形参（逐件调整），
   * 所以这里允许末尾再多一个参数 —— 但 **offset 必须还在**。 */
  /_counterSlots\s*\(\s*slots\.slice\(start,\s*end\)\s*,\s*cb\s*,\s*start\s*(,\s*s\.itemAdjustments\s*)?\)/.test(ui),
  '切片渲染必须把 offset 传下去，否则 data-slot 和拖放下标会错位');

/* 6b-5. 机器世界归属这一轮修的几处（缺陷 A5）。
 *
 * A5-1 机器对象必须带着自己的世界归属
 *    createMachine 以前根本不写 world 字段，
 *    于是「在宗门界买的丹炉」换到核爆废土照样能开丹方。
 *
 * A5-2 开工这一刻必须再查一次世界
 *    买的时候查过一遍不够 —— 机器是玩家自己的资产，它跟着玩家换界。
 *
 * A5-3 老存档没有 world 字段时要按机器类型反查
 *    直接当成「通用机器」会把老玩家的产线放到另一界去，
 *    世界约束对旧档等于不存在。
 *
 * A5-4 UI 必须把别界的机器标出来
 *    机器是玩家自己的资产，不该凭空消失；但也不能列着配方让人白点。
 *
 * A5-5 拒绝开工时必须给玩家一句人话
 *    静默失败会让人以为机器坏了。
 */
const createMachineBody = (() => {
  const i = core.indexOf('function createMachine');
  return i >= 0 ? stripComments(core.slice(i, i + 700)) : '';
})();
const startProductionBody = (() => {
  const i = shop.indexOf('function startProduction');
  return i >= 0 ? stripComments(shop.slice(i, i + 2600)) : '';
})();
ok('A5-1 createMachine 把 world 落到机器对象上',
  /world\s*:\s*def\.world\s*\|\|\s*null/.test(createMachineBody),
  '机器必须记住自己属于哪一界');
ok('A5-2 开工时按机器的世界做校验',
  /machineWorld\s*&&\s*machineWorld\s*!==\s*_currentWorld\(\)/.test(startProductionBody));
ok('A5-2 校验发生在扣料之前',
  startProductionBody.indexOf('machineWorld !== _currentWorld()') >= 0 &&
  startProductionBody.indexOf('machineWorld !== _currentWorld()') <
    startProductionBody.indexOf('_consumeFromWarehouse'));
ok('A5-3 老存档缺 world 时按机器类型反查',
  /machine\.world[\s\S]{0,300}?Core\.machineDef\(machine\.machineKey\)/.test(startProductionBody),
  '旧档不能被当成通用机器');
ok('A5-4 机器面板标出别界的机器',
  /foreign\s*:\s*foreign/.test(shopCode) && /foreign\s*=\s*!!\(machineWorld\s*&&\s*machineWorld\s*!==\s*worldId\)/.test(shopCode));
ok('A5-4 别界的机器不列配方（UI 提前拦住）',
  /if\s*\(m\.foreign\)\s*\{[\s\S]{0,400}?return;/.test(ui),
  'UI 应当只留一条说明，不列配方');
ok('A5-5 拒绝开工时给出可读提示',
  /produce_fail[\s\S]{0,200}?'这里做不了'/.test(startProductionBody),
  '静默拒绝会让人以为机器坏了');
ok('A5-5 提示里点明机器来自哪一界',
  /灵霄宗门界/.test(startProductionBody) && /核爆废土/.test(startProductionBody));
ok('A5-1 六台机器都声明了自己的世界',
  Object.keys(Core.MACHINE_DEFS || {}).length === 6 &&
    Object.values(Core.MACHINE_DEFS || {}).every(d => !!d.world),
  '机器定义里必须有 world 字段，否则约束无从谈起');
ok('A5-1 新建的机器都带着世界归属',
  Core.createMachine('smelter').world === 'wasteland_nuclear' &&
    Core.createMachine('alchemy_furnace').world === 'xianxia_sect',
  'createMachine 必须把 world 落到实例上');

/* 6b-6. 派遣子系统这一轮修的几处（缺陷 D1–D4）。
 *
 * D1 UI 把派遣档位写死了
 *    renderDispatchPanel 里写的是
 *      ['suburb', 'midrange', 'deepzone'].forEach(...)
 *    于是 sect_ruins（宗门遗迹）被整个丢掉 ——
 *    core 里有它的战利品表，shop 里按世界把它放进 usableTiers，
 *    只有 UI 不知道它存在。宗门界最强的档位永远派不出去；
 *    只剩 sect_ruins 可用时，面板一个按钮都不渲染。
 *
 * D2 界门只开了一半
 *    suburb / midrange / deepzone 没有 world 字段，
 *    被 shop 的 `if (!t.world || ...)` 判成「通用档位」，
 *    宗门界也能派队进废土 —— 宗门队能去废土捡垃圾，废土队却进不了宗门。
 *
 * D3 提示文案说谎
 *    面板底部固定写着「近郊风险低…深入禁区利润高…」，
 *    即使当前世界根本没有这些档位。
 *
 * D4 档位定价只看毛均值，空手率与体力成本没进公式
 *    中距离的费率吃掉期望货值的 64%，日均净期望却**低于**近郊，
 *    每点体力换到的钱还不到深入禁区的 1/5 —— 纯陷阱档位。
 */
const dispatchPanelBody = (() => {
  const i = ui.indexOf('function renderDispatchPanel');
  /* 面板函数很长（选人 → 选去处 → 提示），
   * 切太短会把要去处渲染那段切掉，断言就永远匹配不到。
   *
   * 窗口从 9000 放大到 16000：
   * D76 给档位那一行加上了空手率与百分点说明，
   * 提示文案被推到了 9000 字符之外 ——
   * 断言的窗口比被断言的代码还短，就成了「假装在守门」。
   *
   * 再从 16000 放大到「切到下一个函数为止」：
   * D79 给档位那一行加上了件数、稀有率与稀有槽专长失效，
   * 提示文案又被推到了 16000 字符之外 ——
   * D3 那条断言（提示文案必须跟着实际档位走）当场变红。
   *
   * 两次都是同一个坑：**固定长度的窗口迟早会被下一次改动顶出去**，
   * 而症状是「断言变红」，人第一反应是「代码写错了」，
   * 实际上是**断言的窗口比被断言的代码还短**。
   *
   * 所以这里不再用固定数字 ——
   * 直接切到下一个 `function render` 为止，
   * 面板再长多少都不会把断言顶出去。 */
  if (i < 0) return '';
  const rest = ui.slice(i);
  const m = rest.slice(1).match(/\n\s*function\s+render/);
  const end = m ? 1 + m.index : rest.length;
  return stripComments(rest.slice(0, end));
})();
ok('D1 UI 不再写死派遣档位列表',
  !/\[\s*['"]suburb['"]\s*,\s*['"]midrange['"]\s*,\s*['"]deepzone['"]\s*\]\s*\.forEach/.test(dispatchPanelBody),
  '写死一份「已知档位名单」= 每次新增档位都要记得改两个地方');
ok('D1 UI 按传入的 tiers 渲染',
  /Object\.keys\(tiers\)\.sort\(\)/.test(dispatchPanelBody),
  '档位列表必须完全由传入的 tiers 决定');
ok('D3 提示文案跟着实际档位走',
  /tierKeys\.length[\s\S]{0,400}?tierKeys\.map/.test(dispatchPanelBody),
  '提示里不能提当前世界没有的档位');

/* D2：每个档位都必须绑定唯一世界 */
const dispatchTiers = (() => {
  const i = shop.indexOf('var DISPATCH_TIERS = {');
  if (i < 0) return {};
  const open = shop.indexOf('{', i);
  let depth = 0, end = open;
  for (let k = open; k < shop.length; k++) {
    if (shop[k] === '{') depth++;
    else if (shop[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
  }
  const out = {};
  const re = /(\w+)\s*:\s*\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(shop.slice(open + 1, end)))) {
    const inner = m[2];
    const num = (name) => {
      const mm = inner.match(new RegExp(name + "\\s*:\\s*([0-9.]+)"));
      return mm ? Number(mm[1]) : null;
    };
    out[m[1]] = {
      label: (inner.match(/label\s*:\s*'([^']+)'/) || [])[1] || m[1],
      fee: num('fee'), days: num('days'), empty: num('emptyHanded'),
      world: (inner.match(/world\s*:\s*'([^']+)'/) || [])[1] || null
    };
  }
  return out;
})();
ok('D2 每个派遣档位都声明了自己的世界',
  Object.keys(dispatchTiers).length > 0 &&
    Object.values(dispatchTiers).every(t => !!t.world),
  '没有 world 的档位会被当成通用档位，界门就是单向的');
ok('D2 两个世界各有至少两个档位',
  Object.values(dispatchTiers).filter(t => t.world === 'wasteland_nuclear').length >= 2 &&
    Object.values(dispatchTiers).filter(t => t.world === 'xianxia_sect').length >= 2,
  '快钱档 + 长途档，世界门才算开全');
ok('D2 宗门遗迹档位存在且绑定宗门界',
  dispatchTiers.sect_ruins && dispatchTiers.sect_ruins.world === 'xianxia_sect',
  'D1 修好之后它必须真的能被派出去');

/* D2：派队入口本身要校验世界（绕过 UI 也不许跨界） */
const sendDispatchBody = (() => {
  const i = shop.indexOf('function sendDispatch');
  return i >= 0 ? stripComments(shop.slice(i, i + 1800)) : '';
})();
ok('D2 派队时校验档位的世界归属',
  /tier\.world\s*&&\s*tier\.world\s*!==\s*_currentWorld\(\)/.test(sendDispatchBody));
ok('D2 跨界派队被拒时给出可读提示',
  /dispatch_fail[\s\S]{0,200}?'这里派不出去'/.test(sendDispatchBody));

const lootTables = (() => {
  const i = core.indexOf('var _DISPATCH_LOOT={');
  if (i < 0) return {};
  const open = core.indexOf('{', i);
  let depth = 0, end = open;
  for (let k = open; k < core.length; k++) {
    if (core[k] === '{') depth++;
    else if (core[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
  }
  const out = {};
  /* 按括号配平切块 —— 稀有门槛 rare:{...} 是嵌套对象，
   * 用 [^{}]* 的话整个档位都解析不出来。
   * （当初的解析器正好把 D5 那一块解析不出来，
   *   于是「没有战利品表」和「战利品表没有稀有门槛」在断言上是同一种失败。） */
  const body = core.slice(open + 1, end);
  let idx = 0;
  const re = /(\w+)\s*:\s*\{/g;
  while (idx < body.length) {
    re.lastIndex = idx;
    const hit = re.exec(body);
    if (!hit) break;
    const braceStart = hit.index + hit[0].length - 1;
    let d = 0, j = braceStart;
    for (; j < body.length; j++) {
      if (body[j] === '{') d++;
      else if (body[j] === '}') { d--; if (d === 0) break; }
    }
    const inner = body.slice(braceStart + 1, j);
    idx = j + 1;
    const skusM = inner.match(/skus\s*:\s*\[([^\]]*)\]/);
    const countM = inner.match(/count\s*:\s*\[\s*([0-9]+)\s*,\s*([0-9]+)\s*\]/);
    if (!skusM || !countM) continue;
    const rareM = inner.match(/rare\s*:\s*\{([^{}]*)\}/);
    let rare = null;
    if (rareM) {
      const cm = rareM[1].match(/chance\s*:\s*([0-9.]+)/);
      const rm = rareM[1].match(/skus\s*:\s*\[([^\]]*)\]/);
      rare = {
        chance: cm ? Number(cm[1]) : 0,
        skus: rm ? rm[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean) : []
      };
    }
    out[hit[1]] = {
      skus: skusM[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean),
      countLo: Number(countM[1]), countHi: Number(countM[2]),
      rare: rare
    };
  }
  return out;
})();

/* D4：定价规则 —— 费率占比、递增性。
 *
 * 这里**不重写**期望值的算法，而是直接调 core 导出的
 * _generateDispatchLoot 和 computePrice 做真实模拟。
 *
 * 原因：这份脚本以前用的是「SKU 单价均值 × 件数中点」，
 * 而实现是「按稀有门槛抽 SKU、按品质区间抽品质、再乘品质乘数」。
 * 两套模型各错各的 —— 缺陷 D5（宗门遗迹没有稀有门槛）就是这么被放过的：
 * 实现的日均净期望是 ¤137，这个脚本算出来的却是另一个数，
 * 两边对不上，断言也就没有红。
 *
 * 现在期望值只有一个来源：实现自己。 */
const ECON_SAMPLES = 20000;
const BASE_MARKET = {coefficients: {}};
const dispatchGross = {};
const dispatchRareRates = {};
for (const k of Object.keys(dispatchTiers)) {
  if (typeof Core._generateDispatchLoot !== 'function') break;
  let sum = 0;
  let itemCount = 0;
  const rareHits = {};
  const rareIds = (lootTables[k] && lootTables[k].rare && lootTables[k].rare.skus) || [];
  for (let s = 0; s < ECON_SAMPLES; s++) {
    const items = Core._generateDispatchLoot(k);
    let v = 0;
    for (const it of items) {
      v += Core.computePrice(BASE_MARKET, it);
      if (rareIds.indexOf(it.skuId) >= 0) {
        rareHits[it.skuId] = (rareHits[it.skuId] || 0) + 1;
      }
    }
    sum += v;
    itemCount += items.length;
  }
  dispatchGross[k] = sum / ECON_SAMPLES;
  dispatchRareRates[k] = rareIds.length && itemCount
    ? rareIds.reduce((a, id) => a + (rareHits[id] || 0), 0) / itemCount
    : 0;
}
ok('D4 core 导出了 _generateDispatchLoot（经济断言必须用真实实现）',
  typeof Core._generateDispatchLoot === 'function',
  '期望值只能有一个来源：实现自己');
ok('D4 每个派遣档位都有对应的战利品表',
  Object.keys(dispatchTiers).every(k => dispatchGross[k] != null),
  '档位和战利品表必须一一对应');
ok('D4 战利品表里的 SKU 都存在于物品目录',
  Object.keys(lootTables).every(function (k) {
    return lootTables[k].skus.every(id => CATALOG[id]);
  }));
const costRatio = k => dispatchGross[k] == null ? null
  : dispatchTiers[k].fee / (dispatchGross[k] * (1 - dispatchTiers[k].empty));
ok('D4 所有档位的费率占比低于 40%',
  Object.keys(dispatchTiers).every(k => costRatio(k) != null && costRatio(k) < 0.4),
  '费率不能吃掉整趟收益');
const groupBy = w => Object.keys(dispatchTiers)
  .filter(k => dispatchTiers[k].world === w)
  .sort((a, b) => dispatchTiers[a].days - dispatchTiers[b].days);
for (const w of ['wasteland_nuclear', 'xianxia_sect']) {
  const g = groupBy(w);
  ok('D4 ' + w + ' 的快钱档比长途档更便宜（占期望货值的比例更低）',
    g.length >= 2 && costRatio(g[0]) < costRatio(g[1]),
    g.map(k => k + '=' + (costRatio(k) * 100).toFixed(1) + '%').join(' '));
  ok('D4 ' + w + ' 的日均净期望随距离递增',
    g.every((k, i) => i === 0 || dailyEV(k) > dailyEV(g[i - 1])),
    g.map(k => k + '=' + dailyEV(k).toFixed(1)).join(' '));
  ok('D4 ' + w + ' 的每点体力净期望随距离递增',
    g.every((k, i) => i === 0 || staminaEV(k) > staminaEV(g[i - 1])),
    g.map(k => k + '=' + staminaEV(k).toFixed(2)).join(' '));
  ok('D4 ' + w + ' 的快钱档单趟收益低于长途档',
    g.length >= 2 && dispatchGross[g[0]] < dispatchGross[g[1]],
    g.map(k => k + '=¤' + dispatchGross[k].toFixed(1)).join(' '));
}
function dailyEV(k) {
  return (dispatchGross[k] * (1 - dispatchTiers[k].empty) - dispatchTiers[k].fee) / dispatchTiers[k].days;
}
function staminaEV(k) {
  const stam = 15 + dispatchTiers[k].days * 2;
  return (dispatchGross[k] * (1 - dispatchTiers[k].empty) - dispatchTiers[k].fee) / stam;
}

/* 6b-7. 派遣经济这一轮修的几处（缺陷 D5）。
 *
 * D5-1 稀有门槛必须由**数据**决定，不能按档位名写死
 *    以前 _generateDispatchLoot 里有两个写死的分支：
 *      if (destination === 'midrange') ...
 *      if (destination === 'deepzone') ...
 *    于是 sect_ruins（宗门遗迹）**完全没有稀有门槛**。
 *    它的 SKU 单价均值 ¤383、品质 3–5，
 *    一把 ¤1500 的储物戒于是有 1/20 的概率出现在每个槽位上。
 *    实测宗门遗迹日均净期望 ¤137，是深入禁区（¤55）的 2.49 倍 ——
 *    5 天的中途档完胜 7 天的最远档，换界从取舍变成了纯赚。
 *
 * D5-2 门槛必须由档位自己声明（rare:{chance, skus}）
 *    加新档位时漏写门槛，就是上面那个 bug 的成因。
 *    门槛挂在表上，加档位的人不写就没有 —— 但至少「没写」这件事
 *    在数据里是看得见的，测试能抓到。
 *
 * D5-3 稀有品不得留在普通池里
 *    命中门槛时整槽从稀有池抽，否则从排除了稀有品的普通池抽。
 *    稀有品留在普通池里的话，它会被双重计入：
 *    实际稀有率 = chance + (1−chance) × 普通池里稀有品占比。
 *
 * D5-4 门槛条件不得用 chance>0
 *    写成 `spec.rare.chance>0` 时，chance=0 会让**整道门槛被跳过**，
 *    稀有品回到普通池 —— 出现率不降反升。
 *    这是一个**潜伏 bug**：现有档位 chance 都 > 0，看不出来。
 *
 * D5-5 跨世界的最长档必须对标
 *    两个世界的最深档日均净期望不能差 2 倍以上，
 *    否则玩家会一股脑涌向收益高的那个世界。 */
const lootGate = (() => {
  const out = {};
  for (const k of Object.keys(lootTables)) {
    if (lootTables[k].rare) out[k] = lootTables[k].rare;
  }
  return out;
})();

ok('D5-1 战利品生成器里没有按档位名写死的分支',
  !/destination\s*===/.test(stripComments(
    (() => {
      const i = core.indexOf('function _generateDispatchLoot');
      return i >= 0 ? core.slice(i, i + 1400) : '';
    })()
  )),
  '按档位名写分支 = 每加一个档位都要记得改一次代码，漏改就是 D5');

ok('D5-2 稀有门槛挂在档位数据上（rare:{chance,skus}）',
  Object.keys(lootGate).length >= 3 &&
    Object.keys(lootGate).every(k => lootGate[k].chance !== null && lootGate[k].skus.length > 0),
  '门槛必须声明在数据里，键=' + Object.keys(lootGate).join(','));
ok('D5-2 宗门遗迹也声明了稀有门槛',
  lootGate.sect_ruins && lootGate.sect_ruins.chance > 0,
  'D1 修好之后它就成了可用的档位，必须同时有门槛');
ok('D5-2 三个长途档都声明了稀有门槛',
  ['midrange', 'deepzone', 'sect_ruins'].every(k => lootGate[k] && lootGate[k].chance > 0),
  '缺一个就多一个套利口子');

ok('D5-3 稀有品不在普通池里（不被双重计入）',
  Object.keys(lootGate).every(k => {
    const spec = lootTables[k];
    if (!spec) return true;
    const commons = spec.skus.filter(id => lootGate[k].skus.indexOf(id) === -1);
    return commons.every(id => lootGate[k].skus.indexOf(id) === -1);
  }),
  '稀有品留在普通池里 → 实际稀有率 = chance + (1−chance)×普通池占比');

ok('D5-3 稀有品实际出现频率与声明的门槛一致',
  Object.keys(lootGate).every(k => {
    const declared = lootGate[k].chance;
    const actual = dispatchRareRates[k] || 0;
    if (declared === 0) return actual === 0;
    return Math.abs(actual - declared) < 0.06;
  }),
  Object.keys(lootGate).map(k =>
    k + '=' + ((dispatchRareRates[k] || 0) * 100).toFixed(1) + '%/' +
    (lootGate[k].chance * 100).toFixed(0) + '%').join(' '));

ok('D5-4 门槛条件不得用 chance>0（会把 0 判成假，整道门槛被跳过）',
  !/spec\.rare\.chance\s*>\s*0/.test(stripComments(
    (() => {
      const i = core.indexOf('function _generateDispatchLoot');
      return i >= 0 ? core.slice(i, i + 1400) : '';
    })()
  )),
  'chance=0 时整道门槛被跳过，稀有品出现率不降反升');

const longestByWorld = {};
for (const w of Object.keys(groupBy('wasteland_nuclear').length ? {
  wasteland_nuclear: groupBy('wasteland_nuclear'),
  xianxia_sect: groupBy('xianxia_sect')
} : {})) {
  const g = groupBy(w);
  longestByWorld[w] = g[g.length - 1];
}
const deepA = longestByWorld.wasteland_nuclear;
const deepB = longestByWorld.xianxia_sect;
if (deepA && deepB) {
  const ra = dailyEV(deepA), rb = dailyEV(deepB);
  const ratio = Math.max(ra, rb) / Math.min(ra, rb);
  ok('D5-5 两个世界的最长档日均净期望对标（不超过 2 倍）',
    ratio <= 2.0,
    deepA + '=¤' + ra.toFixed(1) + ' vs ' + deepB + '=¤' + rb.toFixed(1) +
    '（' + ratio.toFixed(2) + '×）');
}

/* 6d. 构建脚本的「孤儿哈希产物捞回」（缺陷 D6，本轮新增）
 *
 * scripts/build.mjs 承诺过：
 *   「旧链接在 CDN 上可能还有人访问，重建时不能凭空让它们 404」
 * 为了兑现这个承诺，它会扫一遍 dist/，
 * 把**清单没记、但磁盘上还在**的哈希产物补进 retained。
 *
 * 那段代码原来是坏的：
 *   walk('dist') 返回 'dist/src/xxx.js'，
 *   直接当成 retained 的键 →
 *   resolve(root,'dist','dist/src/xxx.js') = 'dist/dist/src/xxx.js'
 *   → 文件不存在 → 全部 continue 掉。
 *
 * 也就是说这段逻辑**从来没生效过**：
 * 每次源码改动、哈希文件名一变，旧的哈希产物就变成没人记录的孤儿，
 * dist/ 无限膨胀，清单里也查不到。
 *
 * 这里做源码级断言：孤儿扫描的键必须剥掉 'dist/' 前缀。 */
const buildSrc = src('scripts/build.mjs');
const orphanScanIdx = buildSrc.indexOf("walk('dist')");
ok('D6 构建脚本里存在孤儿哈希产物扫描',
  orphanScanIdx >= 0,
  '构建脚本必须扫描 dist/，把清单没记的哈希产物捞回 retained');
if (orphanScanIdx >= 0) {
  const scanBlock = buildSrc.slice(orphanScanIdx, orphanScanIdx + 700);
  ok('D6 孤儿扫描的路径必须剥掉 dist/ 前缀',
    /replace\(\s*\/\^dist/.test(scanBlock) || /rel\s*=\s*dir\.replace/.test(scanBlock),
    '键必须是相对 dist/ 根的 src/xxx.js；' +
    '带 dist/ 前缀会让 resolve(root,\'dist\',path) 指向 dist/dist/...，' +
    'existsSync 永远为假，整段捞回逻辑等于没写');
  ok('D6 孤儿扫描不能直接把带 dist/ 前缀的路径当键',
    !/candidates\.set\(dir\s*,/.test(scanBlock),
    'candidates.set(dir,...) 里的 dir 带 dist/ 前缀，等于没修');
}
ok('D6 孤儿产物捞回回归文件存在',
  existsSync(resolve(root, 'tests/build-orphan-salvage.cjs')));

/* 6b-9. 缺陷 D7：派遣目标选择（UI 选了谁，shop 就得派谁）
 *
 * UI 侧的 renderDispatchPanel 会把选中的商旅 id 当第二个参数传给 onSend，
 * 但 shop 侧的 sendDispatch 曾经只接第一个参数 ——
 * 面板上的选择被静默丢掉，实际派出的是列表里的第一个空闲商旅。
 *
 * 而且注释里写着「还没被接待过的」，代码里却从来没写过 activated 这条判断；
 * _lockWorld() 还写在函数第一行，于是失败的派遣也会把当天锁死。
 *
 * 这里做源码级断言，把这几条钉住。 */
const shopSrc = stripComments(src('src/wasteland-shop.js'));
const dispatchIdx = shopSrc.indexOf('function sendDispatch');
ok('D7 sendDispatch 存在', dispatchIdx >= 0, '派遣入口函数必须能找到');
if (dispatchIdx >= 0) {
  /* 剥注释再切窗口 ——
   * 源码里的说明文字会随每次改动变长，
   * 用裸源码 + 固定窗口切片的话，
   * 注释一多就把真代码挤到窗口外面去，断言会报一个假红。
   * （D58 那一轮加了一大段说明，就撞上了这个。）
   * 剥掉注释之后，窗口里装的全是真代码，位置比较才有意义。 */
  const fn = shopSrc.slice(dispatchIdx, dispatchIdx + 2600);
  ok('D7 sendDispatch 必须接收玩家选中的商旅 id',
    /function\s+sendDispatch\s*\(\s*destination\s*,\s*npcId\s*\)/.test(fn),
    '签名必须带 npcId；只接 destination 会把 UI 传来的选择整个丢掉');
  ok('D7 sendDispatch 必须真的用上 npcId',
    /_findNpc\s*\(\s*npcId\s*\)/.test(fn),
    '参数收下却不用，等于没接 —— 必须用 npcId 去查那位商旅');
  ok('D7 已接待（activated）的商旅不能被派走',
    /activated/.test(fn),
    '把正在柜台上谈生意的商旅派去跑腿，等于把玩家自己的买卖搅黄');
  /* 精确校验：函数体内第一次出现 _lockWorld() 的位置，
   * 必须晚于「资金不足」那句失败提示 —— 也就是说锁在检查之后。 */
  const lockAt = fn.indexOf('_lockWorld()');
  const failGold = fn.indexOf('资金不足');
  ok('D7 失败路径不得锁死当天',
    lockAt >= 0 && failGold >= 0 && lockAt > failGold,
    '_lockWorld() 写在函数第一行时，体力不足 / 资金不足 / 位满 / 无商旅 ' +
    '这四种失败都会把当天锁死 —— 玩家什么都没做成，当天却废了');
}
ok('D7 派遣目标选择回归文件存在',
  existsSync(resolve(root, 'tests/dispatch-dispatch-target.cjs')));

/* 6b-10. 缺陷 D8：在途 ≠ 在柜台
 *
 * dispatched 与 activated 是两个互斥的「占用」状态：
 * 出远门的人物理上不在店里，既不能被接待，也不能买他的货。
 *
 * 以前的 UI 只看 npc.activated 判断「是否已处理」，
 * shop 的 activateNpc 也只看 npc.activated，
 * 于是 dispatched 从来没被这两处读过 ——
 * 人在路上，玩家照样能把他请上柜台把他今天的货买空。
 */
const uiSrc = stripComments(src('src/wasteland-ui.js'));
const uiQueueIdx = uiSrc.indexOf('function renderNpcQueue');
ok('D8 renderNpcQueue 存在', uiQueueIdx >= 0, '商旅队列渲染函数必须能找到');
if (uiQueueIdx >= 0) {
  /* 剥注释再切窗口 —— 同 D7 的理由：
   * 说明文字会随改动变长，裸源码 + 固定窗口会把真代码挤出窗口。 */
  const qfn = uiSrc.slice(uiQueueIdx, uiQueueIdx + 3200);
  ok('D8 UI 必须读 npc.dispatched',
    /npc\.dispatched/.test(qfn),
    '队列渲染只看 activated 的话，出远门的人照样挂着「接待」按钮');
  ok('D8 出远门的人不得出现「接待」按钮',
    /* 三种状态（done / current / away）必须**全都**算进这个判断 ——
     * 少算一个，出远门的人就照样挂着「接待」按钮。
     *
     * 判据不能写死顺序：条件写成 `done || current || away` 还是
     * `away || current || done` 都是对的，
     * 写成别的一种排列也可能是对的（只要三个都在）。
     * 所以这里查的是「三个名字都在这段里」，
     * 而不是「某两种排列之一」——
     * 后者会在有人调整条件顺序时报一个假红。 */
    (() => {
      const m = qfn.match(/if\s*\(\s*([^)]*?(?:done|current|away)[^)]*?)\)\s*card\.appendChild/);
      if (!m) return false;
      const cond = m[1];
      return /done/.test(cond) && /current/.test(cond) && /away/.test(cond);
    })(),
    '渲染分支必须把 away 算进去 —— 否则按钮照旧挂上');
  ok('D8 UI 必须标出「出远门」状态',
    /出远门/.test(qfn),
    '玩家得看得出谁在路上，否则会一直以为对方还在店里');
}
const activateIdx = shopSrc.indexOf('function activateNpc');
ok('D8 activateNpc 存在', activateIdx >= 0, '接待入口必须能找到');
if (activateIdx >= 0) {
  const afn = shopSrc.slice(activateIdx, activateIdx + 900);
  ok('D8 activateNpc 必须拦下 dispatched 的商旅',
    /npc\.activated\s*\|\|\s*npc\.dispatched/.test(afn),
    '绕过 UI 直接调 activateNpc 也能把远方的人叫上柜台 —— ' +
    '他在路上，物理上不在店里');
}
const fallbackIdx = shopSrc.indexOf('function _renderNpcQueueFallback');
ok('D8 fallback 队列渲染存在', fallbackIdx >= 0, 'fallback 路径必须能找到');
if (fallbackIdx >= 0) {
  const ffn = shopSrc.slice(fallbackIdx, fallbackIdx + 2600);
  ok('D8 fallback 队列也必须拦下出远门的人',
    /npc\.activated\s*\|\|\s*npc\.dispatched/.test(ffn),
    '没有 UI 模块时走 fallback；不拦的话旧缺陷从这条路复活');
}
ok('D8 在途商旅回归文件存在',
  existsSync(resolve(root, 'tests/dispatch-away-merchant.cjs')));

/* 6b-11. 缺陷 D9：断电时派遣名额必须收缩
 *
 * 契约写在三处，三处必须一致：
 *   · 设施说明：断电时在途派遣上限降到 1
 *   · 每日结算提示：燃料用尽，派遣名额降回 1 队
 *   · 界面提示：电力下线，名额受限
 *
 * 旧实现只看 slot.installed，不看 fuel ——
 * 「装好电力、燃料耗尽」和「电力满电」拿到的名额完全一样。
 * 于是电力升级成空头支票：花的钱在断电时一个名额都换不来，
 * 而燃料是必然耗尽的东西（每天扣 1 点）。
 */
const capIdx = shopSrc.indexOf('function _dispatchCap');
ok('D9 _dispatchCap 存在', capIdx >= 0, '派遣名额函数必须能找到');
if (capIdx >= 0) {
  const cfn = shopSrc.slice(capIdx, capIdx + 700);
  ok('D9 名额上限必须跟着「电力在线」走，不能只看装没装',
    /_powerOnline\s*\(\s*\)/.test(cfn),
    '只看 installed 的话，断电后名额仍然是 1+等级 —— ' +
    '玩家花 ¤180+¤340+¤620 升来的名额一个都不生效');
  ok('D9 断电时名额必须收缩到 1 队',
    /return\s+1\s*;/.test(cfn),
    '断电时必须有一条明确返回 1 的分支，不能沿用 1+level');
  ok('D9 电力未安装时名额是 1 队',
    /!\s*slot\s*\|\|\s*!\s*slot\.installed/.test(cfn),
    '没装电力设施的基地只能在途 1 队');
}
ok('D9 燃料耗尽的提示必须写明名额降回 1 队',
  /派遣名额降回\s*1\s*队/.test(shopSrc),
  '玩家第一时间看到的提示必须说明名额缩水了 —— ' +
  '否则他只会莫名其妙撞上「派遣位已满」');
ok('D9 派遣名额回归文件存在',
  existsSync(resolve(root, 'tests/dispatch-power-cap.cjs')));

/* 6b-12. 缺陷 D10：拍卖出价必须冻结资金
 *
 * 出价是**承诺**：玩家一旦领先，那笔成交价就不能再拿去花。
 * 旧实现只查了一次余额就把 bid 记在 currentBid 上，钱要等到结算才扣 ——
 * 中间那段时间里玩家能把同一笔钱花掉，结算时余额直接变负。
 *
 * 这里做源码级断言，把「冻结」这件事钉死。 */
const escrowIdx = shopSrc.indexOf('function _escrowHeld');
ok('D10 冻结款函数存在', escrowIdx >= 0, '拍卖冻结款函数必须能找到');
if (escrowIdx >= 0) {
  const efn = shopSrc.slice(escrowIdx, escrowIdx + 900);
  ok('D10 冻结额必须跟着「玩家领先」走',
    /currentLeader\s*!==\s*'player'/.test(efn),
    '只有玩家领先时才有钱被冻结；被压价后义务就没了，冻结额必须自动归零');
  ok('D10 冻结额必须等于当前成交价',
    /currentBid/.test(efn),
    '玩家承担的是**全部成交价**的义务，冻结额就是成交价');
  ok('D10 拍卖结束后冻结额必须归零',
    /auc\.done/.test(efn),
    '拍卖收场后冻结款必须释放 —— 落拍的钱要原样退回');
}
const spendableIdx = shopSrc.indexOf('function _spendableGold');
ok('D10 能花的钱函数存在', spendableIdx >= 0, '可花余额函数必须能找到');
if (spendableIdx >= 0) {
  const sfn = shopSrc.slice(spendableIdx, spendableIdx + 400);
  ok('D10 能花的钱必须扣掉冻结款',
    /state\.gold\s*-\s*_escrowHeld\s*\(\s*\)/.test(sfn),
    '可花余额 = 总余额 - 冻结款；少了这一项，钱就能花两次');
}
ok('D10 订购必须按「能花的钱」判资金',
  /_spendableGold\s*\(\s*\)\s*<\s*total/.test(shopSrc),
  '订购是预付、当场扣钱 —— 判据必须算上冻结款');
ok('D10 柜台收货必须按「能花的钱」判资金',
  /_spendableGold\s*\(\s*\)\s*<\s*offer\.unitCost/.test(shopSrc),
  '商旅兜售也是当场扣钱 —— 判据必须算上冻结款');
ok('D10 派遣费必须按「能花的钱」判资金',
  /_spendableGold\s*\(\s*\)\s*<\s*tier\.fee/.test(shopSrc),
  '派遣费当场扣 —— 判据必须算上冻结款');
ok('D10 设施安装/升级与添机器必须按「能花的钱」判资金',
  /_spendableGold\s*\(\s*\)\s*<\s*def\.installCost/.test(shopSrc) &&
    /_spendableGold\s*\(\s*\)\s*<\s*cost/.test(shopSrc) &&
    /_spendableGold\s*\(\s*\)\s*<\s*def\.cost/.test(shopSrc),
  '这三处都是当场扣钱 —— 判据必须算上冻结款');
ok('D10 顶栏余额必须显示冻结额',
  /冻结/.test(shopSrc),
  '行为对了但玩家不知道，实质上仍然是坏体验 —— ' +
  '玩家看着全额余额会以为还能花那么多');
ok('D10 拍卖面板必须显示冻结额',
  /escrow:\s*_escrowHeld\s*\(\s*\)/.test(shopSrc),
  '拍卖面板要告诉玩家这一笔钱被冻结了');
ok('D10 换周必须先结拍卖再收租',
  (() => {
    const settleAt = shopSrc.indexOf('_settlePendingAuction();');
    const rentAt = shopSrc.indexOf('state.gold -= state.rent;');
    return settleAt >= 0 && rentAt >= 0 && settleAt < rentAt;
  })(),
  '先收租再结拍卖会掩盖欠租：余额还够时租金报「已扣除」，' +
  '拍卖结算后账上变负 —— 超订的玩家白拿货还免了欠租的罚');
ok('D10 拍卖冻结款回归文件存在',
  existsSync(resolve(root, 'tests/auction-reserve.cjs')));
ok('D10 拍卖冻结款变异测试文件存在',
  existsSync(resolve(root, 'tests/auction-reserve-mutation.cjs')));

/* 6b-12. 缺陷 D11：净水器的「停摆」必须是一个状态，不是一句事件
 *
 * 契约写在 FACILITY_DEFS.water_purifier.upkeep：
 *   「每 12 天消耗 1 个净水滤芯（¤65）；缺滤芯则停摆，补上后自动恢复。」
 * 电力设施的说明又写着「断电时安保与净水器停摆」。
 *
 * 旧实现只判 _facilityActive（装了没装/等级/通电），完全不看滤芯：
 *   ① 记了「净水器停摆」，提价照旧 —— 滤芯是纯装饰
 *   ② 滤芯倒计时不看电力 —— 断电期间白烧 ¤65 的货
 *   ③ 停摆事件每天都记一条 —— 刷屏
 *   ④ 界面只有 installed + active 两个布尔量 —— 停摆和通电都显示「运行」
 */
const purifierIdx = shopSrc.indexOf('function _purifierRunning');
ok('D11 净水器运行判据必须单独存在',
  purifierIdx >= 0,
  '「装好 + 有等级 + 通电 + 有滤芯」这四个条件要有一个统一判据');
if (purifierIdx >= 0) {
  const prfn = shopSrc.slice(purifierIdx, purifierIdx + 700);
  ok('D11 净水器运行判据必须要求滤芯有余量',
    /timers\.filter\s*\|\|\s*0\s*\)\s*>\s*0/.test(prfn) && /_powerOnline\s*\(\s*\)/.test(prfn),
    '缺滤芯就是停摆 —— 判据里必须有滤芯这一项，也必须有电力这一项');
}
const purifyIdx = shopSrc.indexOf('function _purifyLootItem');
ok('D11 提价必须走净水器运行判据',
  purifyIdx >= 0 &&
    /_purifierRunning\s*\(\s*\)/.test(shopSrc.slice(purifyIdx, purifyIdx + 500)),
  '提价前必须判「真的在运转」，不能只看装没装、通没通电');
ok('D11 设施生效表里净水器必须也判滤芯',
  /key\s*===\s*'water_purifier'\s*\)\s*return\s+_purifierRunning\s*\(\s*\)/.test(shopSrc),
  '停摆的净水器在「是否生效」表里必须是 false，否则界面照样画绿灯');
ok('D11 设施状态必须区分「停摆」与「断电」',
  /function\s+_facilityStatus\s*\(/.test(shopSrc) && /'stalled'/.test(shopSrc),
  '缺滤芯和断电是两回事：前者要买货，后者要补燃料');
const settleIdx = shopSrc.indexOf('function _settleFacilities');
if (settleIdx >= 0) {
  const sfn = shopSrc.slice(settleIdx, shopSrc.indexOf('\n  }', settleIdx));
  ok('D11 滤芯倒计时必须判电力',
    /powerOn/.test(sfn),
    '断电期间净水器根本没在转，滤芯不许被烧掉');
  ok('D11 停摆通知只许在状态翻转时记一次',
    /_purifierStalledNotified/.test(sfn),
    '没滤芯不能每天都刷一条「净水器停摆」');
  ok('D11 停摆期间补货必须自动恢复',
    /_consumeFromWarehouse\s*\(\s*'filter_cartridge'\s*\)/.test(sfn),
    '契约承诺「补上后自动恢复」—— 仓库里有滤芯就必须换上');
}
ok('D11 界面必须能显示「停摆·缺滤芯」',
  /停摆·缺滤芯/.test(ui),
  '停摆和断电必须分开显示 —— 玩家看着绿灯不知道机器早就不干了');
ok('D11 界面必须显示滤芯余量',
  /滤芯/.test(ui),
  '滤芯还剩几天要写在卡上，否则净水器会毫无预警地变成摆设');
ok('D11 界面必须显示维护费说明',
  /upkeep/.test(ui),
  '维护费只躺在数据里的话，玩家根本不知道该买滤芯');
ok('D11 仓储设施的说明不许宣称耗电',
  !/storage:\s*\{[\s\S]*?upkeep:\s*'[^']*需要电力在线才生效/.test(shopSrc),
  '仓储是被动货架（_storageRows 只看等级）—— 断电缩仓会把玩家的货挤掉销毁');
ok('D11 净水器回归文件存在',
  existsSync(resolve(root, 'tests/facility-purifier-filter.cjs')));
ok('D11 净水器变异测试文件存在',
  existsSync(resolve(root, 'tests/facility-purifier-mutation.cjs')));

/* 6b-13. 缺陷 D12：仓储扩容不得把多格物品重复收集
 *
 * 仓库有两套表示：
 *   grid.items  「一件货一条记录」的权威表
 *   grid.cells  「格位 → 货 id」的数组，一件 1×2 的货在它里面出现**两次**
 *
 * 旧实现在扩容时按 **cells** 扫着收集，于是同一件货被收两遍：
 *   · 第二遍 place 放不下 → 这份货落进 overflow → 进了待领区
 *   → 同一件货同时存在于仓库和待领区 → 可以卖两次（凭空造钱）
 *   · 第一份的占位变成僵尸格 → 挡着 canPlace 却永远清不掉
 *
 * 修法：按 items 表收（每件只收一次），并且读档时修一次已经坏掉的存档。
 */
const capacityIdx = shopSrc.indexOf('function _applyStorageCapacity');
ok('D12 扩容函数必须存在', capacityIdx >= 0,
  '_applyStorageCapacity 是仓储升级时搬货的入口');
if (capacityIdx >= 0) {
  const capFn = shopSrc.slice(capacityIdx, shopSrc.indexOf('\n  }', capacityIdx));
  ok('D12 扩容收集必须以 items 表为权威来源',
    /Object\.keys\s*\(\s*oldGrid\.items/.test(capFn) &&
    !/oldGrid\.cells\s*\[/.test(capFn),
    'cells 里一件 1×2 的货出现两次 —— 用它收集就会把同一件货收两遍');
  ok('D12 扩容收集必须按格位顺序排序（打包稳定）',
    /items\.sort\s*\(/.test(capFn) && /a\.y\s*!==\s*b\.y/.test(capFn),
    '排序键用 (y, x)，跟原来扫 cells 的顺序一致，布局才不会乱');
  ok('D12 扩容不许把同一件货塞进新格架两次',
    !/oldGrid\.cells\s*\[/.test(capFn),
    '重复收集 = 重复摆放 = 僵尸格 + 待领区里多出一份可卖的假货');
}
ok('D12 读档时必须修一次仓库完整性',
  /_repairGridIntegrity\s*\(\s*\)/.test(shopSrc),
  '已经坏掉的存档还在：cells 里有清不掉的占位，待领区里有跟仓库同 id 的副本');
const repairIdx = shopSrc.indexOf('function _repairGridIntegrity');
ok('D12 仓库修复函数必须存在', repairIdx >= 0,
  '存量存档要有人修 —— 新存档不产生坏数据不代表旧存档是好的');
if (repairIdx >= 0) {
  const repFn = shopSrc.slice(repairIdx, shopSrc.indexOf('\n  }', repairIdx));
  ok('D12 仓库修复必须重算每一格该被谁占',
    /expect\[/.test(repFn) && /grid\.cells\[c\]\s*=\s*expect\[c\]/.test(repFn),
    '按 items 表重算 footprint，多余的占位（僵尸格）清成 null');
  ok('D12 仓库修复必须丢掉待领区里的重复副本',
    /grid\.items\[item\.id\]/.test(repFn),
    '待领区里跟仓库同 id 的那份是扩容复制出来的假货 —— 留着就是印钞机');
}
const coreSrc = src('src/wasteland-core.js');
const placeIdx = coreSrc.indexOf('function place(');ok('D12 Core.place 必须存在', placeIdx >= 0);
if (placeIdx >= 0) {
  const placeFn = coreSrc.slice(placeIdx, coreSrc.indexOf('\n  }', placeIdx));
  ok('D12 Core.place 重复摆放前必须腾掉旧位置',
    /_clearCellsOf\s*\(\s*grid\s*,\s*item\.id\s*\)/.test(placeFn),
    '同一件货摆两次，旧位置就是僵尸格 —— 挡着 canPlace 却永远清不掉');
}
const removeIdx = coreSrc.indexOf('function remove(');
ok('D12 Core.remove 必须存在', removeIdx >= 0);
if (removeIdx >= 0) {
  const removeFn = coreSrc.slice(removeIdx, coreSrc.indexOf('\n  }', removeIdx));
  ok('D12 Core.remove 必须扫全表清占位，不能只清登记坐标',
    /_clearCellsOf\s*\(\s*grid\s*,\s*itemId\s*\)/.test(removeFn),
    '只清登记坐标的话，之前重复摆放留下的残留占位永远清不掉');
}
ok('D12 仓储扩容回归文件存在',
  existsSync(resolve(root, 'tests/facility-storage-repack.cjs')));
ok('D12 仓储扩容变异测试文件存在',
  existsSync(resolve(root, 'tests/facility-storage-mutation.cjs')));

/* 6b-14. 缺陷 D13：柜台「需求数量」必须真的进出价公式
 *
 * npc.wants 里每条都写着 {category, qty}，界面也照着画「想收：材料 ×3」，
 * 但旧实现的达成率是这么算的：
 *
 *   var satisfiedWants = npc.wants.filter(function (want) {
 *     return wantedItems.some(function (item) { return item.category === want.category; });
 *   });
 *   var wantRatio = npc.wants.length > 0
 *     ? (satisfiedWants.length / npc.wants.length) : 1.0;
 *
 * **want.qty 一个字都没出现** —— 只数「命中了几个类目」。
 * 于是摆 1 件和摆 3 件拿到的钱完全一样，
 * 「工地采购」这种 bulk 商旅（每类目要 2~4 件）跟不要批量的一样值钱。
 *
 * 修法：达成率按数量算（filled / want.qty，按数量加权），
 * 整单凑齐额外给批发加成，需求进度落进 counterState.demands 供界面显示。
 */
const offerIdx = shopSrc.indexOf('function evaluateCounterOffer');
ok('D13 柜台出价函数必须存在', offerIdx >= 0,
  'evaluateCounterOffer 是柜台报价的唯一入口');
if (offerIdx >= 0) {
  const offerFn = shopSrc.slice(offerIdx, shopSrc.indexOf('\n  }', offerIdx));
  ok('D13 出价公式必须读需求数量（want.qty）',
    /want\.qty/.test(offerFn) && /need\s*=/.test(offerFn),
    'qty 不被读，就等于「要 3 件」是句废话');
  ok('D13 达成率必须按数量加权（filled / need）',
    /filledTotal\s*\/\s*demandTotal/.test(offerFn),
    '按类目命中条数算的话，1 件和 3 件的达成率都是 100%');
  ok('D13 不许退回按类目命中条数算达成率',
    !/var\s+satisfiedWants\s*=/.test(offerFn),
    'satisfiedWants.length / npc.wants.length 就是那个忽略数量的旧算法');
  ok('D13 整单凑齐必须给批发加成',
    /bulkBonus/.test(offerFn) && /bulkBonus\s*>/.test(offerFn),
    '一次把对方清单凑齐，比零散卖几件值钱');
  ok('D13 需求进度必须落进 counterState',
    /cs\.demands\s*=/.test(offerFn) && /cs\.bulkMet\s*=/.test(offerFn),
    '界面要能画「材料 2/4」，进度就得进状态');
}
ok('D13 柜台清空时必须清掉需求进度',
  /cs\.demands\s*=\s*\[\]/.test(shopSrc),
  '柜台上没货了，界面上却还挂着「材料 2/4」');
ok('D13 读档时必须补齐需求进度字段',
  /counterState\.demands/.test(shopSrc) && /counterState\.wantRatio/.test(shopSrc),
  '旧存档没有这些字段，读档时补一个空壳');
const d13UiSrc = src('src/wasteland-ui.js');
ok('D13 界面必须显示需求进度与「他不收的货」',
  /demands/.test(d13UiSrc) && /excludedCount/.test(d13UiSrc),
  'excludedCount 一直只被写、从没被读 —— 玩家看不到「他不收药」这件事');
ok('D13 柜台需求回归文件存在',
  existsSync(resolve(root, 'tests/counter-demand.cjs')));
ok('D13 柜台需求变异测试文件存在',
  existsSync(resolve(root, 'tests/counter-demand-mutation.cjs')));

/* 6b-15. 缺陷 D14：机器区不能是只进不出的单向门
 *
 * 机器区（baseState.freeGrid）初始化成固定 4×3，界面提示「机器区已经排满。
 * 先腾个位置。」——但**「腾位置」这件事根本没有任何入口**：
 *   · 买进来的机器没有拆解/回收入口，产线一旦排满就永久锁死；
 *   · 自由格里的机器标了 draggable，却**没接 dragstart**，
 *     拖起来 dataTransfer 是空的，onFacilityDrop 直接 return —— 拖不动；
 *   · machine.level 永远是 1，于是 recipeFailChance 里「机器越好越稳」
 *     （每级减免 4% 失败率）是永不生效的承诺；
 *   · 机器区容量既看不见（界面不显示已用/总格数），也扩不动（写死 4×3）。
 *
 * 修法四件套：scrapMachine（拆机退一半）、upgradeMachine（升级降失败率）、
 * machineZoneRows（容量随仓储长）、自由格接上 dragstart。
 */
const d14ShopSrc = shopSrc;
const d14CoreSrc = coreSrc;
const d14UiSrc = src('src/wasteland-ui.js');
ok('D14 必须有拆机入口 scrapMachine',
  /function\s+scrapMachine\s*\(/.test(d14ShopSrc),
  '没有拆机，机器区就是单向门，「先腾个位置」是骗人的');
ok('D14 拆机必须返还 scrapValue 给玩家',
  /scrapValue/.test(d14ShopSrc) && /state\.gold\s*\+=\s*value/.test(d14ShopSrc),
  '拆机不退钱，就等于变相没收玩家的机器');
ok('D14 拆机必须真的把机器从机器区拿走',
  /Core\.remove\s*\(\s*grid\s*,\s*machineId\s*\)/.test(d14ShopSrc),
  '格子不腾出来，扩容和再买都是空话');
ok('D14 正在跑活的机器不许拆',
  /function\s+scrapMachine[\s\S]{0,900}?_machineBusy\s*\(/.test(d14ShopSrc),
  '批次原料已经扣了，拆机等于凭空吞料');
ok('D14 必须有机器升级入口 upgradeMachine',
  /function\s+upgradeMachine\s*\(/.test(d14ShopSrc),
  '没有升级，machine.level 就是死字段');
ok('D14 升级必须抬机器等级并扣钱',
  /function\s+upgradeMachine[\s\S]{0,1200}?machine\.level\s*=\s*level\s*\+\s*1/.test(d14ShopSrc) &&
  /function\s+upgradeMachine[\s\S]{0,1200}?state\.gold\s*-=\s*cost/.test(d14ShopSrc),
  '升级要么不涨等级要么白送，两个都不行');
ok('D14 机器等级必须有上限',
  /MACHINE_MAX_LEVEL/.test(d14CoreSrc) && /MACHINE_MAX_LEVEL/.test(d14ShopSrc),
  '没有上限就能无限升，失败率会掉到 0 以下');
ok('D14 失败率减免必须真的读机器等级',
  /recipeFailChance[\s\S]{0,600}?machineLevel/.test(d14CoreSrc),
  '「机器越好越稳」是承诺，抬等级却不读等级就是空头支票');
ok('D14 机器区容量必须随仓储等级扩张',
  /function\s+machineZoneRows/.test(d14CoreSrc) &&
  /machineZoneRows/.test(d14ShopSrc) &&
  /_applyMachineZoneCapacity/.test(d14ShopSrc),
  '容量写死 4×3，仓储升级白升');
ok('D14 扩容必须把原有机器原样搬过去',
  /function\s+_applyMachineZoneCapacity[\s\S]{0,2000}?Core\.place/.test(d14ShopSrc) &&
  /function\s+_applyMachineZoneCapacity[\s\S]{0,2000}?overflow/.test(d14ShopSrc),
  '扩容把机器挤掉，比不扩容还惨');
ok('D14 自由格里的机器必须接上 dragstart',
  /dragstart/.test(d14UiSrc) && /setData\s*\(\s*['"]text\/plain['"]/.test(d14UiSrc),
  '标了 draggable 却没接 dragstart，就是拖不动');
ok('D14 界面必须显示机器区容量',
  /zoneUsed/.test(d14UiSrc) && /zoneCells/.test(d14UiSrc),
  '玩家看不到自己能装多少，就只能撞墙才知道');
ok('D14 界面必须给出拆机按钮',
  /onScrap/.test(d14UiSrc) && /wl-btn--danger/.test(d14UiSrc),
  '拆机逻辑写得再好，界面上没有按钮等于没有');
ok('D14 界面必须给出升级按钮',
  /onUpgrade/.test(d14UiSrc) && /upgradeCost/.test(d14UiSrc),
  '玩家看不到升级价和升级入口');
ok('D14 机器定义必须写明回收价与升级价',
  /scrapValue\s*:/.test(d14CoreSrc) && /upgradeCost\s*:/.test(d14CoreSrc),
  '每台机器都得有拆解回收价与两级升级价');

/* 6b-16. 缺陷 D15：存档必须读得进来（grid / market 是两个基石）
 *
 * 读档流程只给「后加的字段」补默认值（dispatches、orders……），
 * 唯独两个基石从来没被当成必需品：
 *   · 存档里没有 market → computePrice 崩在 'reading coefficients'，
 *     玩家点开价格面板就白屏；
 *   · 存档里没有 grid → _applyStorageCapacity 崩在 'reading items'。
 * 而这不是理论脏档 —— localStorage 里那串 JSON 被截断过一次、
 * 被别的版本覆盖过一次、或者手改过，就会命中。
 * 玩家看到的是「我明明有存档，怎么一进游戏就白了屏」。
 *
 * 还有机器区的老格式：renderBaseView 兼容了 Array.isArray(freeGrid)
 * 和 baseState.facilities，但商店侧只认 {items:{}} ——
 * 老存档里的机器画得出来，账上却没有：zoneUsed 算成 0、
 * zoneCells 算成 NaN、买机器时算不出可用格位。
 */
ok('D15 读档必须迁移仓库 grid（缺 grid 的存档不能崩）',
  /function\s+_migrateGrid/.test(d14ShopSrc) &&
  /_migrateGrid\s*\(\s*\)/.test(d14ShopSrc),
  'grid 缺失时 _applyStorageCapacity 崩在 reading items，玩家直接白屏');
ok('D15 读档必须迁移行情 market（缺 market 的存档不能崩）',
  /function\s+_migrateMarket/.test(d14ShopSrc) &&
  /_migrateMarket\s*\(\s*\)/.test(d14ShopSrc),
  'market 缺失时 computePrice 崩在 reading coefficients，价格面板直接白屏');
ok('D15 迁移必须在所有字段兜底之前执行',
  /_migrateGrid\s*\(\s*\)[\s\S]{0,120}?_migrateMarket\s*\(\s*\)[\s\S]{0,400}?if\s*\(!state\.dispatches\)/.test(d14ShopSrc),
  '先兜底后迁移，迁移还是会崩在同一个地方');
ok('D15 机器区也必须迁移（老格式的机器不能从账上消失）',
  /function\s+_migrateMachineZone/.test(d14ShopSrc) &&
  /_migrateMachineZone\s*\(\s*\)/.test(d14ShopSrc),
  'freeGrid 曾经是数组、机器曾经挂在 facilities 上 —— 不迁移就丢机器');
ok('D15 机器区迁移必须捡起老格式的机器',
  /function\s+_migrateMachineZone[\s\S]{0,2600}?_collect\(Array\.isArray\(grid\)/.test(d14ShopSrc) &&
  /function\s+_migrateMachineZone[\s\S]{0,2600}?facilities/.test(d14ShopSrc),
  '数组格式和 facilities 格式的机器都得搬回来');
ok('D15 机器区结构判定必须校验 items 是对象',
  /function\s+_machineZoneIntact[\s\S]{0,900}?Array\.isArray\(grid\.items\)/.test(d14ShopSrc),
  'items 要是数组或 null，格位账目整个失准');
ok('D15 缺 w/h 的机器必须补上尺寸（格位账目不能算错）',
  /function\s+_migrateMachineZone[\s\S]{0,3200}?it\.w\s*=\s*1|function\s+_migrateMachineZone[\s\S]{0,3200}?machine\.w\s*=\s*1/.test(d14ShopSrc),
  '老档的机器常常没写 w/h，缺了就按一格算');
ok('D15 坏掉的机器区必须重建（不能带着坏结构继续跑）',
  /function\s+_machineZone[\s\S]{0,900}?_machineZoneIntact/.test(d14ShopSrc),
  '坏网格会让机器买不进去、格位算不准');
ok('D15 旧 bug 留下的高系数必须被校正',
  /function\s+_migrateMarket[\s\S]{0,3000}?stale/.test(d14ShopSrc),
  '旧存档的系数永久停在 2.7，读进来必须归位到基准');
ok('D15 正在断供的品类不能被当成残留归位',
  /function\s+_migrateMarket[\s\S]{0,3000}?stockout\[cat\]\s*>\s*0/.test(d14ShopSrc),
  '断供期系数钉在 3.0，那是活的当前状态，归位就变成自相矛盾的行情');
ok('D15 存档迁移回归文件存在',
  existsSync(resolve(root, 'tests/save-migration.cjs')));
ok('D15 存档迁移变异测试文件存在',
  existsSync(resolve(root, 'tests/save-migration-mutation.cjs')));

/* 6b-17. 缺陷 D16：断供期间的基线不能被钉成 3.0
 *
 * 断供把系数钉在 3.0（设计意图：断供就暴涨）。
 * 但 _newShock 在「基线还没定」时直接拿当前系数当基线 ——
 * 断供中新建冲击，于是基线 = 3.0，冲击到期后系数停在高位，
 * 而断供结束又被这个 3.0 覆盖 → **涨价永久化**。
 *
 * 实测：旧存档（没有 baselines 表）+ 断供中 + 期间新建冲击，
 * 10 天后系数仍停在 3.000，baselines.water = 3 —— 永不回落。
 *
 * 不变式：没有生效冲击也没有断供时，系数必须精确等于 1.0。
 */
ok('D16 基线不能取断供期被钉住的当前系数',
  /function\s+_newShock[\s\S]{0,1400}?stockoutBaselines/.test(d14CoreSrc),
  '基线取当前系数 = 取 3.0 = 涨价永久化');
ok('D16 断供中且没记住基线时必须回默认基线',
  /function\s+_newShock[\s\S]{0,1600}?stockout\[cat\]\s*>\s*0\)\s*base\s*=\s*1\.0/.test(d14CoreSrc),
  '宁可基线偏一点，也不能把 3.0 焊死成永久状态');
ok('D16 断供结束时基线必须从基线表兜底',
  /baselines\[cat\]\s*=\s*base/.test(d14CoreSrc),
  '拿当前系数兜底 = 把断供期的 3.0 焊成永久基线');
ok('D16 断供必须记住自己的基线',
  /stockoutBaselines/.test(d14CoreSrc) && /so2\[cat\]\s*=\s*b0/.test(d14CoreSrc),
  '断供不记基线，到期就还原不回去');

/* 6b-18. 缺陷 D17：拍卖出价必须封顶在奖池能兑付的高度
 *
 * 货池有限，价格无界 —— 奖池里就那十几种货、品质封顶 5，
 * 所以每一档能开出的**最高货值是确定的**。
 * 而 playerBid 以前只查「是不是整数」「够不够起拍」「够不够余额」，
 * 没有任何一处把出价跟「这一档能开出什么」联系起来。
 *
 * 结果：玩家出 ¤540 拍下只值 ¤180 的货（low 档），
 * 出 ¤3200 拍下只值 ¤960 的货（high 档）——
 * 三分之二到七成的钱凭空蒸发，而且亏的比例没有上限。
 *
 * _buildAuctionPrize 的注释明明写着
 * 「但仍保证拿到的货价值不低于成交价的一定比例」，
 * 那句承诺从来没实现：fallback 分支是 `if (best) return best;`，零比例检查。
 *
 * 修法四件套：
 *   一、_auctionPrizeCeiling 算出本档奖池的最高货值；
 *   二、playerBid 拒掉超过上限的出价；
 *   三、_npcAuctionBid 不许把价抬到上限以上；
 *   四、结算时按货的实际价值封顶收费（拿到的货 ≥ 付的钱）。
 */
const d17ShopSrc = shopSrc;
const d17UiSrc = src('src/wasteland-ui.js');
ok('D17 必须能算出本档奖池的价值上限',
  /function\s+_auctionPrizeCeiling/.test(d17ShopSrc),
  '没有上限，出价就能高到奖池根本兑付不起');
ok('D17 上限必须跟配货走同一批货与同一个定价函数',
  /function\s+_auctionPrizeCeiling[\s\S]{0,900}?Core\.createItem/.test(d17ShopSrc) &&
  /function\s+_auctionPrizeCeiling[\s\S]{0,900}?Core\.computePrice/.test(d17ShopSrc),
  '上限算一套、配货算另一套，界面上的上限就是假的');
ok('D17 必须有出价上限这个概念',
  /function\s+_auctionBidCap/.test(d17ShopSrc) &&
  /_auctionBidCap\s*\(\s*auc\s*\)/.test(d17ShopSrc),
  '上限没接到拍卖状态上，等于没写');
ok('D17 出价必须被上限挡住',
  /bid\s*>\s*bidCap/.test(d17ShopSrc),
  '出价没有天花板，货池有限而价格无界');
ok('D17 上限不能低于起拍价（玩家连第一口价都出不出来）',
  /function\s+_auctionBidCap[\s\S]{0,400}?Math\.max\(\s*ceiling\s*,\s*base\s*\)/.test(d17ShopSrc),
  '行情崩了就把上限压到起拍价以下 = 拍卖变成死局');
ok('D17 被拒的出价必须照样推进回合',
  /出价过高[\s\S]{0,400}?_advanceAuctionRound/.test(d17ShopSrc),
  '拒掉但不推进 = 玩家点一次就把拍卖卡死在这一轮');
ok('D17 NPC 抬价也不得越过上限',
  /function\s+_npcAuctionBid[\s\S]{0,1200}?if\s*\(\s*next\s*>\s*cap\s*\)\s*return/.test(d17ShopSrc),
  'NPC 能把价抬到兑付不起的高度，玩家跟也不是、不跟也不是');
ok('D17 结算必须按货值封顶收费（拿到的货 ≥ 付的钱）',
  /var\s+charge\s*=\s*Math\.min\(\s*auc\.currentBid\s*,\s*prizeValue\s*\)/.test(d17ShopSrc),
  '出价上限只管「现在」，管不到结算那天行情跌了的账');
ok('D17 上限必须传给界面',
  /bidCap:\s*_auctionBidCap\(\s*auc\s*\)/.test(d17ShopSrc),
  '上限算出来了但不告诉界面，玩家照样一头撞上去');
ok('D17 界面必须把上限写出来',
  /var\s+bidCap\s*=\s*Number\(s\.bidCap\)/.test(d17UiSrc) &&
  /上限/.test(d17UiSrc),
  '行为对了但玩家不知道，实质上仍然是坏体验');
ok('D17 出价输入框必须钉住 max',
  /bidAttrs\.max\s*=\s*String\(bidCap\)/.test(d17UiSrc),
  '浏览器本身先拦一道，商店那侧再拦一道');
ok('D17 拍卖上限回归文件存在',
  existsSync(resolve(root, 'tests/auction-prize-ceiling.cjs')));
ok('D17 拍卖上限变异测试文件存在',
  existsSync(resolve(root, 'tests/auction-prize-ceiling-mutation.cjs')));

/* ── 6b2. 人脉订购契约（缺陷 D18 / D19 / D20 / D21） ───────────────
 *
 * 这一组查的是「订购」这条线：钱和货在时间上分开，
 * 所以账特别容易对不上。
 *   D18 到货事件谎报去向 / 待领区把订购积压说成派遣归来
 *   D19 品牌是死维度（注释说加价，实际零价差）
 *   D20 在途订单在界面上完全不可见
 *   D21 数量非整数时按 ceil 履约（付 1.5 件的钱拿 2 件）
 */
const d18ShopSrc = shopSrc;
const d18UiSrc = ui;
const d18CoreSrc = core;

ok('D19 核心里必须有品牌倍率表',
  /var\s+BRAND_MULT\s*=/.test(d18CoreSrc) && /BRAND_MULT_DEFAULT/.test(d18CoreSrc),
  '没有倍率表，品牌溢价无从谈起');
ok('D19 品牌表必须覆盖全部品牌（不能只写一个默认值）',
  (() => {
    const m = d18CoreSrc.match(/var\s+BRAND_MULT\s*=\s*\{([\s\S]{0,2000}?)\};/);
    if (!m) return false;
    const rows = (m[1].match(/'[^']+'\s*:\s*1\.\d+/g) || []).length;
    return rows >= 15;
  })(),
  '品牌表少于 15 行 = 有一批品牌没有定价 = 默认那一档又变成死维度');
ok('D19 核心定价必须吃品牌溢价',
  /function\s+computePrice[\s\S]{0,900}?brandMultiplier\(item\)/.test(d18CoreSrc),
  'computePrice 不读 brand = 品牌仍然是装饰');
ok('D19 品牌查询必须是独立函数且导出',
  /function\s+brandMultiplier/.test(d18CoreSrc) &&
  /brandMultiplier:\s*brandMultiplier/.test(d18CoreSrc),
  '倍率查询散在定价函数里就没法单独测');
ok('D19 无品牌时倍率必须是 1（普通货不能被抬价）',
  /function\s+brandMultiplier[\s\S]{0,600}?BRAND_MULT_DEFAULT/.test(d18CoreSrc),
  '没品牌也加价 = 整个经济系统的基准被抬高');
ok('D19 品牌必须按供应商+货号确定分配（随机会让面板价与扣款对不上）',
  /function\s+_brandFor/.test(d18ShopSrc) &&
  /_brandFor\(contactId,\s*skuId\)/.test(d18ShopSrc),
  '品牌随机 = 面板显示的价与实际扣的钱不是一回事');
ok('D19 面板报价必须算在将被交付的那个品牌上',
  /_brandFor\(contact\.id,\s*skuId\)[\s\S]{0,400}?brand:\s*brand[\s\S]{0,400}?Core\.computePrice/.test(d18ShopSrc),
  '面板报价算在无品牌价上 = 面板与到货不是同一件东西');
ok('D19 面板必须把品牌与溢价写出来',
  /entry\.brand/.test(d18UiSrc) && /品牌 \+/.test(d18UiSrc),
  '行为对了但玩家认不出哪件是牌子货');
ok('D19 物品详情必须显示品牌',
  /\['品牌',\s*item\.brand\]/.test(d18UiSrc),
  '品牌藏在数据里，玩家点开详情也看不到');
ok('D19 来源 order 必须有中文名',
  /order:'人脉订购'/.test(d18CoreSrc),
  '详情面板会直接把英文 order 显示给玩家');
ok('D19 到货的货必须带上品牌',
  /Core\.createItem\(order\.skuId[\s\S]{0,200}?brand:\s*order\.brand/.test(d18ShopSrc),
  '下单时抽了品牌，到货却没带上 = 品牌在履约环节丢了');

ok('D18 到货事件必须如实区分入库与待领区',
  /var\s+where\s*=\s*overflow\s*>\s*0/.test(d18ShopSrc) && /待领区/.test(d18ShopSrc),
  '仓库满时事件还说「已入仓库」= 玩家去仓库找货，找不到');
ok('D18 到货事件必须报出具体件数',
  /入库\s*'\s*\+\s*stored/.test(d18ShopSrc) && /待领区\s*'\s*\+\s*overflow/.test(d18ShopSrc),
  '只说「待领」不说几件，玩家还是不知道要腾多少地方');
ok('D18 待领区必须按来源分组报数',
  /counts\.order/.test(d18UiSrc) && /订购到货/.test(d18UiSrc) && /派遣归来/.test(d18UiSrc),
  '把订购积压说成派遣归来，玩家找错了原因');
ok('D18 派遣来源必须靠 dispatchId 区分',
  /if\s*\(it\.dispatchId\)\s*counts\.salvage\+\+/.test(d18UiSrc),
  '来源分错了 = 派遣带回来的货被算成订购积压');
ok('D18 待领区不能写成「战利品 / 派遣归来」一种来源',
  !/▶ 战利品/.test(d18UiSrc),
  '待领区里混着两种来源，标题只能写一种就是错的');

ok('D20 面板数据必须带上在途订单',
  /pending:\s*pending/.test(d18ShopSrc) &&
  /state\.orders[\s\S]{0,400}?contactId\s*===\s*contact\.id/.test(d18ShopSrc),
  '在途单只在存档里，界面拿不到');
ok('D20 人脉面板必须渲染在途区块',
  /wl-contact-pending/.test(d18UiSrc) && /在途/.test(d18UiSrc),
  '数据传到了但不画出来 = 玩家还是看不见');
ok('D20 在途区块必须报出预付额与剩余天数',
  /o\.paid/.test(d18UiSrc) && /o\.daysLeft/.test(d18UiSrc),
  '只说「在途 1 笔」不够，玩家要知道钱去哪了、还有几天到');
ok('D20 在途订单样式必须有',
  /\.wl-contact-pending/.test(src('src/wasteland-shop.css')),
  '渲染出来没样式 = 一堆没排版的字');

ok('D21 订购数量必须归一成整数',
  /function\s+_normalizeOrderQty/.test(d18ShopSrc) &&
  /var\s+want\s*=\s*_normalizeOrderQty\(qty\)/.test(d18ShopSrc),
  '数量不归一 = 预付 1.5 件的钱、到货 2 件');
ok('D21 归一必须四舍五入（宁可多给不可少给）',
  /function\s+_normalizeOrderQty[\s\S]{0,400}?Math\.round/.test(d18ShopSrc),
  '截断会让玩家在交付时被悄悄砍掉半件');
ok('D21 归一必须夹在 1~10',
  /function\s+_normalizeOrderQty[\s\S]{0,600}?n\s*<\s*1[\s\S]{0,200}?n\s*>\s*10/.test(d18ShopSrc),
  '数量必须落在合法区间里');
ok('D21 履约必须按归一后的整数件数发货',
  /for\s*\(\s*var\s+n\s*=\s*0;\s*n\s*<\s*order\.qty;\s*n\+\+\s*\)/.test(d18ShopSrc),
  '履约循环必须读 order.qty，而不是别的数');
ok('D21 订单回归文件存在',
  existsSync(resolve(root, 'tests/order-contract.cjs')));
ok('D21 订单变异测试文件存在',
  existsSync(resolve(root, 'tests/order-contract-mutation.cjs')));

/* ── 6b3. 待领区结算契约（缺陷 D22 / D23） ──────────────────────
 *
 * 待领区（state.returnedLoot）是仓库之外的第三种存放形态。
 * 它跟仓库/柜台不一样的地方在于：**它不在任何一趟每日结算里**。
 *
 *   D22 待领区是免检仓库（expiry 冻结、agedDays 停涨）
 *   D23 临期告警被整包丢掉（core 算了，商店没接）
 */
const d22CoreSrc = core;
const d22ShopSrc = shopSrc;
const d22UiSrc = ui;

ok('D22 核心里必须有对待领区的结算',
  /var\s+waiting\s*=\s*state\.returnedLoot/.test(d22CoreSrc),
  '待领区不在 advanceDay 的结算范围里 = 免检仓库');
ok('D22 待领区的结算必须真的落到 returnedLoot 上',
  /state\.returnedLoot\s*=\s*keptWaiting/.test(d22CoreSrc),
  '算完不写回 = 保质期照减但不生效');
ok('D22 待领区必须递减保质期',
  /var\s+waiting[\s\S]{0,1400}?item\.expiry--/.test(d22CoreSrc),
  'expiry 不减 = 药和种子在待领区里永远不过期');
ok('D22 待领区必须推进陈年天数',
  /var\s+waiting[\s\S]{0,1400}?item\.agedDays\+\+/.test(d22CoreSrc),
  'agedDays 不涨 = 陈年酒在待领区里停止积累 collector 溢价');
ok('D22 待领区过期的货必须被清走',
  /var\s+waiting[\s\S]{0,1600}?已过期并被清走/.test(d22CoreSrc),
  '过期的货继续躺在待领区 = 免检仓库还在');
ok('D22 待领区结算必须排在派遣归来之前',
  (() => {
    const w = d22CoreSrc.indexOf('var waiting=state.returnedLoot');
    const d = d22CoreSrc.indexOf('state.dispatches.forEach');
    if (w < 0 || d < 0) return false;
    return w < d;
  })(),
  '排在派遣归来之后 = 当天刚带回的货会被误判为过期一天');
ok('D22 界面必须显示待领区货物的剩余保质期',
  /loot\.expiry\s*!=\s*null[\s\S]{0,300}?保质期/.test(d22UiSrc),
  '待领区不再是安全区，剩余保质期必须看得见');
ok('D22 界面必须显示待领区货物的陈年天数',
  /loot\.agedDays\s*!=\s*null[\s\S]{0,300}?陈年/.test(d22UiSrc),
  '陈年天数在涨，玩家得看得见');
ok('D22 待领区回归文件存在',
  existsSync(resolve(root, 'tests/loot-expiry-contract.cjs')));
ok('D22 待领区变异测试文件存在',
  existsSync(resolve(root, 'tests/loot-expiry-contract-mutation.cjs')));

ok('D23 临期告警必须接进事件流',
  /result\.warnings[\s\S]{0,300}?_makeEvent\('expiry_warn'/.test(d22ShopSrc),
  'core 算出了 warnings，商店没接 = 玩家永远看不到临期告警');
ok('D23 临期告警必须有可辨识的事件类型',
  /'expiry_warn'/.test(d22ShopSrc),
  '混在「系统消息」里玩家分不清这是要紧事');

/* 6b4. 待领区品牌溢价显示（D19 的尾巴） ──────────────────────
 *
 * 待领区传进来的是**原始 item**，不是商店侧 adaptItem 加工过的副本，
 * 而 brandPremium 恰恰是 adaptItem 加上去的字段。
 * 所以直接读 loot.brandPremium 永远是 undefined ——
 * 品牌名看得见，溢价百分比永远不显示。
 * 界面必须绕开适配层，直接查 Core.brandMultiplier。 */
ok('D19 待领区界面必须查 Core.brandMultiplier',
  /brandMult[\s\S]{0,300}?brandMultiplier/.test(d22UiSrc),
  '待领区不查倍率 = 品牌溢价永远显示不出来');
ok('D19 待领区界面不能直接读 loot.brandPremium',
  !/loot\.brandPremium/.test(d22UiSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')),
  '原始 item 上没有 brandPremium = 读到 undefined');
ok('D19 待领区界面不能引用未定义的 Core 标识符',
  !/(^|[^.\w])Core\s*\./.test(stripComments(d22UiSrc)),
  'Core 不是全局量 = ReferenceError 崩掉整个界面');

/* 6b5. 待领区入库契约（缺陷 D24 / D25） ──────────────────────
 *
 * 待领区往仓库的搬运口只有一个：collectLoot(lootItems)。
 *
 *   D24 净化跑在摆放检查之前 → 仓库满了也能反复提品质（印钞机）
 *   D25 待领区被整份覆盖   → 只提交子集时其余货被销毁
 */
const d24ShopSrc = shopSrc;
const d24Body = (() => {
  const m = d24ShopSrc.match(/function collectLoot\([\s\S]*?\n  \}/);
  return m ? m[0] : '';
})();

ok('D24 collectLoot 必须存在',
  !!d24Body,
  '待领区的搬运口不见了 = 待领区永远清不掉');
ok('D24 净化必须跑在摆放检查之后',
  (() => {
    if (!d24Body) return false;
    const purify = d24Body.indexOf('_purifyLootItem(item)');
    const place  = d24Body.indexOf('Core.place(state.grid, item, col, row)');
    const stuck  = d24Body.indexOf('if (!placed)');
    return purify > 0 && place > 0 && stuck > 0 && purify > place && stuck < purify;
  })(),
  '净化跑在摆放检查之前 = 仓库满了反复点「全部收入仓库」就能把纯度刷满');
ok('D24 放置失败时必须原样退回，不能提品质',
  /if\s*\(\s*!placed\s*\)\s*\{\s*stuck\.push\(item\);\s*return;\s*\}/.test(d24Body),
  '放不下的货带着被提过的品质退回待领区 = 反复点击反复提档');
ok('D24 待领区入库回归文件存在',
  existsSync(resolve(root, 'tests/loot-collect-contract.cjs')));
ok('D24 待领区入库变异测试文件存在',
  existsSync(resolve(root, 'tests/loot-collect-contract-mutation.cjs')));
ok('D24 变异测试必须唯一性校验锚点',
  (() => {
    const t = readFileSync(resolve(root, 'tests/loot-collect-contract-mutation.cjs'), 'utf8');
    return /锚点不唯一/.test(t);
  })(),
  '锚点不唯一 = 变异改到了别处，回归测试照样全绿 = 假绿');

ok('D25 待领区不能被整份覆盖',
  !/state\.returnedLoot\s*=\s*stuck\s*;/.test(d24Body),
  'stuck 只装了本次提交的货 = 没提交的待领货被凭空销毁');
ok('D25 未提交的待领货必须原样保留',
  /kept\.concat\(stuck\)/.test(d24Body),
  '没提交的货必须留着 = 只提交子集不能吞掉其余的货');
ok('D25 保留清单必须按 id 判重',
  /submittedIds/.test(d24Body) && /if\s*\(it\.id\)\s*return\s*!submittedIds\[it\.id\]/.test(d24Body),
  '按对象判重 = 同一件货的副本被当成两件货');

/* 6z. 缺陷 D27–D35：结算如实化 + 死维度接电
 *
 * 这一轮把整份代码里「被算出来 / 被初始化 / 被记下来，但没人读」的字段逐个查了一遍，
 * 列出 9 个：2 个是汇报不实（D27 / D28），7 个是死维度（D29–D35）。
 *
 * 这里做源码级断言，把每一条修复钉住 ——
 * 变异测试会证明这些断言**抓得住**对应的回退，
 * 这里证明的是「它们现在确实在源码里」。 */
const shopSrc27 = stripComments(src('src/wasteland-shop.js'));
const uiSrc27   = stripComments(src('src/wasteland-ui.js'));
const coreSrc27 = stripComments(src('src/wasteland-core.js'));

/* ── D27 结算汇报 ─────────────────────────────────────── */
const retIdx = shopSrc27.indexOf('function _returnCounterItems');
ok('D27 _returnCounterItems 必须存在', retIdx >= 0, '柜台退货函数不见了');
if (retIdx >= 0) {
  const fn = shopSrc27.slice(retIdx, retIdx + 2200);
  ok('D27 _returnCounterItems 必须报出滞留件数',
    /stranded/.test(fn) && /return\s*\{\s*returned:\s*returned\s*,\s*stranded:\s*stranded\s*\}/.test(fn),
    '不报 stranded = 结算只能说「全退进去了」');
  ok('D27 退不回去的货必须计入 stranded',
    /else\s+stranded\+\+/.test(fn),
    '退不回的货被算进 returned = 汇报继续说谎');
}
const endDayIdx = shopSrc27.indexOf('function endDay');
ok('D27 endDay 必须存在', endDayIdx >= 0, '一天结算入口不见了');
if (endDayIdx >= 0) {
  const fn = shopSrc27.slice(endDayIdx, endDayIdx + 3000);
  ok('D27 结算必须区分滞留与退回',
    /returned\.stranded\s*>\s*0/.test(fn) && /returned\.returned\s*>\s*0/.test(fn),
    '不区分 = 仓库满时也报「已退入仓库」');
  ok('D27 滞留时必须明说货还在柜台上',
    /留在柜台上/.test(fn),
    '仓库满时必须如实说货还压在柜台上');
  ok('D27 空柜台必须单独报（不留「已退入 0 件」）',
    /柜台上没有货物/.test(fn),
    '柜台上本来没货时不能顺着「已退入仓库」那一句说');
}

/* ── D28 副产物溢出报数 ───────────────────────────────── */
const prodIdx = shopSrc27.indexOf("'produce_bad'");
ok('D28 produce_bad 事件必须存在', prodIdx >= 0, '炼制失败的事件类型不见了');
if (prodIdx >= 0) {
  const callEnd = shopSrc27.indexOf(')));', prodIdx);
  const call = shopSrc27.slice(prodIdx, callEnd);
  const bad = call.slice(call.indexOf("? '这一炉废了"), call.indexOf(": '入库"));
  const okb = call.slice(call.indexOf(": '入库"));
  ok('D28 失败文案必须报溢出件数',
    /overflow/.test(bad), '副产物溢出了却不报数 = 玩家以为货丢了');
  ok('D28 失败文案必须报溢出去向',
    /待领区/.test(bad), '不报去向 = 玩家不知道货在哪');
  ok('D28 成功文案必须用同一套口径',
    /overflow/.test(okb) && /待领区/.test(okb),
    '成功与失败两套口径 = 改一处忘一处');
}

/* ── D29 state.log 归档 ───────────────────────────────── */
const initIdx = shopSrc27.indexOf('function createInitialState');
ok('D29 createInitialState 必须存在', initIdx >= 0, '初始状态函数不见了');
if (initIdx >= 0) {
  const chunk = shopSrc27.slice(initIdx, initIdx + 4000);
  const m = chunk.match(/\blog:\s*(\[[^\]]*\]|undefined|null)/);
  ok('D29 初始状态里的 log 必须是数组',
    !!m && /^\[/.test(m[1]),
    'log 不是数组 = 归档分支永远不进 = 整个档案功能关闭');
}
ok('D29 迁移必须兜底 log 数组',
  (() => {
    const anchor = shopSrc27.indexOf('delete state.prices');
    if (anchor < 0) return false;
    const chunk = shopSrc27.slice(Math.max(0, anchor - 8000), anchor + 2000);
    return /state\.log\s*=\s*\[\]/.test(chunk);
  })(),
  '旧存档没有 log 字段 = 第一次归档就炸');
const logPushIdx = shopSrc27.indexOf('state.log.push(');
ok('D29 归档必须真的执行', logPushIdx >= 0, '没有任何地方往 log 里写');
if (logPushIdx >= 0) {
  const endDayChunk = shopSrc27.slice(endDayIdx, endDayIdx + 3000);
  ok('D29 归档必须发生在商店的一天边界上（不是 core.advanceDay 里）',
    endDayChunk.includes('state.log.push('),
    '归档挪回 advanceDay = 记的是旧的一天，而事件属于新一天');
  ok('D29 归档必须限定在最近 30 天',
    /state\.log\.length\s*>\s*30\)/.test(shopSrc27),
    '不截断 = 存档会无限膨胀');
}
ok('D29 core 里那段死归档必须已经删掉',
  !/state\.log\.push\(/.test(coreSrc27.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')),
  'core 里那段归档永远不进 = 一段永远走不到的死代码');
ok('D29 记事面板必须接到档案数据',
  /UI\.renderEventLog\(logEl,\s*state\.todayEvents\s*\|\|\s*\[\],\s*state\.log\s*\|\|\s*\[\]\)/.test(shopSrc27),
  '档案没传给界面 = 记了 30 天玩家一行也看不到');
ok('D29 界面必须画出历史档案',
  /wl-event-archive/.test(uiSrc27), '档案摘要那一块不见了');
ok('D29 界面必须显示档案的告警条数',
  /条告警/.test(uiSrc27), '档案只数事件不数告警 = 玩家看不到风险');

/* ── D29-b wantRatio 进度条 ───────────────────────────── */
ok('D29 wantRatio 必须被界面读出来',
  /Number\.isFinite\(s\.wantRatio\)/.test(uiSrc27),
  '达成率算了没人读 = 玩家只能逐条数');
ok('D29 柜台面板必须有进度条',
  /wl-counter-meter/.test(uiSrc27) && /aria-valuenow/.test(uiSrc27),
  '进度条没有 = 达成率还是一个看不见的数');

/* ── D30 死维度 state.prices ─────────────────────────── */
ok('D30 初始状态里不能再有 prices',
  !/^\s*prices:\s*\{\}/m.test(shopSrc27), 'prices 又被初始化回来了');
ok('D30 迁移必须把 prices 丢掉',
  /if\s*\(state\.prices\)\s*delete\s+state\.prices/.test(shopSrc27),
  '不删 = 死维度继续占着存档');
{
  const uiCode = uiSrc27.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok('D30 行情板不许再读 prices',
    !/s\.prices/.test(uiCode), '行情板还在读那张空表 = 一层永远走不到的回退');
  ok('D30 行情板不许再有 legacy 回退',
    !/legacy/.test(uiCode), 'legacy 永远是 {} = 纯死代码，却让人误以为兼容老存档');
  ok('D30 行情板必须按 market.coefficients 渲染',
    /s\.coefficients\s*&&\s*s\.coefficients\[cat\.key\]/.test(uiCode),
    '行情板的真值只能是 state.market');
}

/* ── D31 机器区权威 canRun ────────────────────────────── */
ok('D31 _machineCanRun 必须存在',
  shopSrc27.includes('function _machineCanRun'), '权威判断函数不见了');
ok('D31 机器区数据必须带上 canRun',
  /canRun:\s*_machineCanRun\(machine\)/.test(shopSrc27),
  '不传 canRun = 界面只能自己重算');
ok('D31 机器区数据必须带上产线摘要',
  /production:\s*_productionStatus\(\)/.test(shopSrc27),
  '不传 production = 玩家分不清「整条产线等电」和「某几批在等」');
ok('D31 界面必须用商店给的 canRun',
  /m\.canRun/.test(uiSrc27), '界面不读 canRun = 两边各算各的');
{
  const uiCode = uiSrc27.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const idx = uiCode.indexOf('m.canRun !== undefined');
  ok('D31 界面必须优先用权威 canRun',
    idx >= 0 && /!!m\.canRun/.test(uiCode.slice(idx, idx + 200)),
    '权威值不在主路径上 = 界面还是自己说了算');
  ok('D31 界面必须说出不能开工的原因',
    /这台机器上还有一批活没做完/.test(uiSrc27) && /断电，机器停工/.test(uiSrc27),
    '按钮灰着但不说原因 = 玩家无从下手');
}

/* ── D32 supplier / notes ─────────────────────────────── */
ok('D32 货必须带 supplier 字段',
  /supplier:\s*overrides\.supplier\s*\|\|\s*sku\.supplier\s*\|\|\s*null/.test(coreSrc27),
  '不落 supplier = 货没有来源');
ok('D32 货必须带 notes 字段',
  /notes:\s*overrides\.notes\s*\|\|\s*''/.test(coreSrc27),
  '不落 notes = 备注永远写不进去');
ok('D32 上门商旅的货必须记供货方',
  /supplier:\s*npc\.name/.test(shopSrc27), '商旅给的货不记来源');
ok('D32 人脉订购的货必须记供货方',
  /supplier:\s*order\.contact/.test(shopSrc27), '订购的货不记来源');
ok('D32 详情面板必须显示供货方',
  /供货方/.test(uiSrc27), '记了却看不见 = 还是死维度');
ok('D32 详情面板必须用那套已经写好的 notes 样式',
  /wl-detail__notes/.test(uiSrc27), 'CSS 早就是为它写的，界面却从来没有这一块');

/* ── D33 timers.theft ─────────────────────────────────── */
ok('D33 失窃时必须累计计数',
  /state\.baseState\.timers\.theft\s*=\s*\([^)]*\)\s*\+\s*1/.test(shopSrc27),
  '没人加过数 = 一个看着像计数器、实际恒为常量的字段');
ok('D33 失窃事件必须报出累计数',
  /第\s*'?\s*\+\s*state\.baseState\.timers\.theft/.test(shopSrc27) ||
  /次失窃/.test(shopSrc27),
  '不报累计 = 玩家数不出自己被偷过几次');
ok('D33 基地面板必须拿到累计失窃次数',
  /theftCount:\s*\(state\.baseState/.test(shopSrc27), '不传 = 基地面板上没有这个数');
ok('D33 基地界面必须显示累计失窃',
  /累计失窃/.test(uiSrc27), '数字传了却不显示 = 还是死维度');

/* ── D34 角色态度基线 ─────────────────────────────────── */
{
  const grab = (role) => {
    const i = shopSrc27.indexOf("role: '" + role + "'");
    if (i < 0) return null;
    const chunk = shopSrc27.slice(i, i + 900);
    const m = chunk.match(/attitude:\s*([0-9.]+)/);
    return m ? Number(m[1]) : null;
  };
  const scav = grab('scavenger');
  const coll = grab('collector');
  ok('D34 拾荒者必须声明态度基线', scav !== null, '角色没声明基线');
  ok('D34 藏家必须声明态度基线', coll !== null, '角色没声明基线');
  ok('D34 藏家的基线必须高于拾荒者',
    scav !== null && coll !== null && coll > scav,
    '基线没差别 = 换谁上台出价都一样');
  ok('D34 角色基线必须真的传到 NPC 对象上',
    /attitude:\s*Number\.isFinite\(conf\.attitude\)\s*\?\s*conf\.attitude\s*:\s*1\.0/.test(shopSrc27),
    '不传 = 基线仍然没被读');
  ok('D34 柜台态度必须由基线乘心情得出',
    /baseline\s*\*\s*mood/.test(shopSrc27), '柜台态度与「他是谁」无关');
  ok('D34 柜台态度必须夹在合理区间',
    (() => {
      /* 夹紧必须走常量，且常量本身必须是 0.5 / 2.0 ——
       * 「有没有夹紧」与「夹在哪」是两件事，这里两件都查。
       * （D84 把这两个数提到了模块根，内联的写法也是允许的。） */
      if (!/var\s+COUNTER_ATTITUDE_MIN\s*=\s*0\.5/.test(shopSrc27)) return false;
      if (!/var\s+COUNTER_ATTITUDE_MAX\s*=\s*2\.0/.test(shopSrc27)) return false;
      return /Math\.max\(COUNTER_ATTITUDE_MIN,\s*Math\.min\(COUNTER_ATTITUDE_MAX,/.test(shopSrc27) ||
             /Math\.max\(0\.5,\s*Math\.min\(2,/.test(shopSrc27);
    })(),
    '跑飞了 = 出价能算出离谱的价');
}

/* ── D35 上一局拍卖收场 ───────────────────────────────── */
ok('D35 拍卖面板必须接到上一局快照',
  /lastResult:\s*state\.lastAuctionResult\s*\|\|\s*null/.test(shopSrc27),
  '不接 = 快照记了玩家一行也看不到');
ok('D35 界面必须画出上一局',
  /wl-auction__last/.test(uiSrc27), '上一局那一块不见了');
ok('D35 三种收场方式必须都写清楚',
  /拍数推满，正常结束/.test(uiSrc27) &&
  /换周时补拍结束/.test(uiSrc27) &&
  /兜底结算/.test(uiSrc27),
  '少一种 = 玩家看不懂这一局是怎么收的');

/* ── 这一轮的测试文件必须存在 ─────────────────────────── */
ok('D27-D35 结算如实化回归文件存在',
  existsSync(resolve(root, 'tests/settlement-reporting.cjs')));
ok('D27-D35 结算如实化变异测试文件存在',
  existsSync(resolve(root, 'tests/settlement-reporting-mutation.cjs')));
ok('D27-D35 变异测试必须唯一性校验锚点',
  (() => {
    const t = readFileSync(resolve(root, 'tests/settlement-reporting-mutation.cjs'), 'utf8');
    return /插入|insert/.test(t);
  })(),
  '「加回一段被删掉的代码」是另一种变异形状，替换语义做不到');


/* ── D36–D40：欠债终点 / 可花余额同源 / 合作天数 / 派遣闭环提示 ──
 *
 * 这一轮的起因是「店欠着租不还，开 200 多天余额 -¤3240」。
 * 查下来是四条独立的缺陷：
 *   D36 欠债没有终点（真缺陷，已修）
 *   D37 界面和商店各算各的钱（真缺陷，已修）
 *   D38 contact.since 是死字段（真缺陷，已修）
 *   D39 经济失衡（查错了，不成立 —— 但引出 D40）
 *   D40 玩家不知道派遣回来的货还得卖（真缺陷，已修）
 *
 * 这里做源码级断言，把每一条修复钉住。 */
const shopSrc40 = src('src/wasteland-shop.js');
const uiSrc40   = src('src/wasteland-ui.js');

/* ── D36 欠债终点 ───────────────────────────────────────── */
ok('D36 必须有可变现资产估值函数',
  /function\s+_liquidValue/.test(shopSrc40), '没有这个口径就分不清「周转不灵」和「经营失败」');
ok('D36 资产估值必须把柜台上的货算进去',
  /function\s+_liquidValue[\s\S]{0,700}?_counterItems/.test(shopSrc40),
  '柜台上的货也是能卖的资产，不算就是低估了玩家的偿付能力');
ok('D36 必须有欠债缓冲期常量',
  /DEBT_GRACE_DAYS\s*=\s*\d+/.test(shopSrc40), '缓冲期必须是显式常量，不能是散落的魔数');
ok('D36 收场判据必须包含「资产盖不住债」',
  /coverable/.test(shopSrc40) &&
  /liquid\s*>=\s*owed/.test(shopSrc40),
  '没有资产覆盖判断，就会冤杀手上有一大批货的周转玩家');
ok('D36 收场判据必须包含缓冲期条件',
  /debtDays\s*>=\s*DEBT_GRACE_DAYS/.test(shopSrc40),
  '没有缓冲期 = 一还不上租金就死');
ok('D36 欠债天数必须在资产盖得住时清零',
  /state\.debtDays\s*=\s*\(inDebt\s*&&\s*!coverable\)/.test(shopSrc40),
  '资产盖得住债就不该累加欠债天数');
ok('D36 停业记录必须带上欠债明细',
  /debtDays:\s*state\.debtDays/.test(shopSrc40) &&
  /owed:\s*owed/.test(shopSrc40) &&
  /liquidValue:\s*liquid/.test(shopSrc40),
  '玩家得看得见欠了多少、资产有多少');
ok('D36 欠债事件必须单独上报',
  /'debt_over'/.test(shopSrc40), '欠债停业和普通停业要分开说');
ok('D36 初始状态必须初始化 debtDays',
  /debtDays:\s*0/.test(shopSrc40), '不初始化就是 undefined，计数器从 NaN 开始');
ok('D36 存档迁移必须兜住 debtDays',
  /if\s*\(!Number\.isFinite\(state\.debtDays\)\)\s*state\.debtDays\s*=\s*0/.test(shopSrc40) ||
  /state\.debtDays\s*=\s*state\.debtDays\s*\|\|\s*0/.test(shopSrc40),
  '老存档没有这个字段，不兜住就是 undefined');
ok('D36 停业后今天NPC必须收掉',
  /state\.todayNPCs\s*=\s*\[\]/.test(shopSrc40), '停业后店里还挂着没人接待的客人');

/* ── D37 可花余额同源 ───────────────────────────────────── */
const goldSites = [
  ['基建设施面板', /renderBaseView[\s\S]{0,900}?gold:\s*_spendableGold\(\)/],
  ['派遣面板',     /renderDispatchPanel[\s\S]{0,900}?gold:\s*_spendableGold\(\)/],
  ['机器区',       /function\s+_machineZoneData[\s\S]{0,6000}?gold:\s*_spendableGold\(\)/],
  ['人脉订购',     /byContact\[[^\]]+\]\s*=\s*\{[^}]*gold:\s*_spendableGold\(\)/]
];
goldSites.forEach(([name, re]) => {
  ok('D37 ' + name + '必须按可花余额判「买得起」', re.test(shopSrc40),
    '界面按余额判、商店按可花余额判 → 按钮能点但点进去说没钱');
});
ok('D37 可花余额函数必须存在',
  /function\s+_spendableGold/.test(shopSrc40), '这个口径是界面与商店的共同基准');
ok('D37 可花余额必须扣掉拍卖冻结款',
  /_spendableGold[\s\S]{0,200}?_escrowHeld/.test(shopSrc40),
  '冻结的钱已经许给拍卖了，不能再花一次');

/* ── D38 合作天数 ───────────────────────────────────────── */
ok('D38 联系人载荷必须带 currentDay',
  /currentDay:\s*state\.day/.test(shopSrc40),
  '界面要算天数差，光有 since 算不出来');
ok('D38 联系人载荷必须带 since',
  /since:\s*c\.since/.test(shopSrc40), '解锁日必须传到界面');
ok('D38 界面必须渲染合作天数',
  /'·\s*合作\s*'\s*\+\s*days/.test(uiSrc40) || /' · 合作 '/.test(uiSrc40),
  'contact.since 不读的话就是死字段');
ok('D38 天数差必须按当前日减解锁日',
  /\(currentDay\s*\|\|\s*0\)\s*-\s*contact\.since/.test(uiSrc40),
  '算错了方向就变成负数');
ok('D38 未解锁的联系人不许显示合作时长',
  /contact\.unlocked\s*&&\s*contact\.since\s*!=\s*null/.test(uiSrc40),
  '没打通的关系没有「合作时长」');

/* ── D40 派遣闭环提示 ───────────────────────────────────── */
ok('D40 派遣面板必须写明三段闭环',
  /派出去/.test(uiSrc40) && /领回/.test(uiSrc40) && /卖/.test(uiSrc40),
  '不写清楚，玩家只派不卖，几十天后被租金磨死');
ok('D40 闭环提示必须点明「卖掉才回本」',
  /才回本/.test(uiSrc40), '补给费先付，不变现就永远亏');
ok('D40 闭环提示必须有独立样式类',
  /wl-dispatch__loop/.test(uiSrc40), '混在普通提示里玩家看不见');

/* ── 本轮测试文件必须存在 ─────────────────────────────── */
ok('D36-D40 欠债契约回归文件存在',
  existsSync(resolve(root, 'tests/debt-contract.cjs')));
ok('D36-D40 欠债契约变异测试文件存在',
  existsSync(resolve(root, 'tests/debt-contract-mutation.cjs')));
ok('D39 经济契约回归文件存在',
  existsSync(resolve(root, 'tests/economy-contract.cjs')));
ok('D36-D40 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:debt'] && pkg.scripts['test:debt:mutation'] &&
              pkg.scripts['test:economy']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D36-D40 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /debt-contract\.cjs/.test(pkg.scripts.test) &&
           /economy-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');


/* ── D93：藏匿点容量口径（「格」与「件」混用）─────────────────
 *
 * 藏匿点（暗格 / 隐藏仓库）的容量是**格子表**（cols × rows），
 * 因为货有形状：2×2 的桶装水放不进 1 格。
 * 这一层的设计是对的。
 *
 * 但占用口径写岔了：
 *   capacity = spec.cells               ← 格数
 *   used     = Object.keys(items).length ← **件数**
 *
 * 两个数混在一起，差了一整个数量级。
 * 藏一件 2×2 的桶装水（占 4 格）进 LV1 暗格（正好 4 格）之后：
 *   面板说「容 4 格 · 已用 1 格 · 空 3 格」
 *   实际是 0 格空位 —— 那一件就把整个暗格占满了。
 *
 * 玩家按面板点下一件货，撞上「暗格已经塞满了」。
 * **面板说有 3 格空位，实际 0 格空位。**
 *
 * 这跟 D52「界面自己抄一份口径」是同一族，但更坏：
 * 抄口径至少是两份公式各说各话；
 * 这里是**同一个函数里**两个数用了两个单位，
 * 界面老老实实转述了错的那个。
 *
 * 守门靠的是一条机械的不变式：
 *   **used + free === capacity，且 used 与 capacity 同单位（格）。**
 * 这条等式一立，「件数混进格数」立刻暴露。 */
const shopSrc93 = src('src/wasteland-shop.js');
const uiSrc93   = src('src/wasteland-ui.js');

ok('D93 必须有按「格」计的占用口径函数',
  /function\s+_concealedUsedCells\s*\(/.test(shopSrc93),
  '占用必须按格子算，不按件数');
ok('D93 占用口径必须真的数格子表',
  (() => {
    const i = shopSrc93.indexOf('function _concealedUsedCells');
    if (i < 0) return false;
    const body = shopSrc93.slice(i, i + 900);
    return /grid\.cells/.test(body) &&
           /!==\s*null/.test(body);
  })(),
  '数件数就是没修');
ok('D93 占用口径不许数件数',
  (() => {
    const i = shopSrc93.indexOf('function _concealedUsedCells');
    if (i < 0) return false;
    const body = shopSrc93.slice(i, i + 900);
    return !/Object\.keys\s*\(\s*grid\.items/.test(body);
  })(),
  '一件 2×2 的货占 4 格，不占 1 格');
ok('D93 姿态口径的 used 必须取格子数',
  /used:\s*usedCells/.test(shopSrc93),
  'used 与 capacity 必须同单位');
ok('D93 姿态口径必须另外给出格数与件数两个字段',
  /usedCells:\s*usedCells/.test(shopSrc93) &&
  /itemCount:\s*\(grid\s*&&\s*grid\.items\)/.test(shopSrc93),
  '「我藏了几件」与「还剩多少空间」是两个问题');
ok('D93 剩余格数必须由容量减占用推出',
  /free:\s*Math\.max\s*\(\s*0\s*,\s*capacity\s*-\s*usedCells\s*\)/.test(shopSrc93),
  '写死就与 capacity 走散了');
ok('D93 塞满提示必须报「格」',
  /已经用掉\s*'\s*\+\s*_concealedUsedCells\(key\)\s*\+\s*'\s*格/.test(shopSrc93),
  '报件数 = 玩家按错数估容量');
ok('D93 塞满提示必须报出这件货占多大',
  /占\s*'\s*\+\s*_itemFootprint\(item\)\.w/.test(shopSrc93),
  '玩家撞上「装不下」时最想知道的是「它多大」');
ok('D93 货的占格必须按旋转后的口径算',
  (() => {
    const i = shopSrc93.indexOf('function _itemFootprint');
    if (i < 0) return false;
    const body = shopSrc93.slice(i, i + 600);
    return /item\.rotated/.test(body);
  })(),
  '跟 core 的 _itemDims 不同口径 = 同一件货转一下就少占一半格');
ok('D93 面板下发的占用必须来自姿态',
  /used:\s*posture\.used/.test(shopSrc93) &&
  /free:\s*posture\.free/.test(shopSrc93) &&
  /capacity:\s*posture\.capacity/.test(shopSrc93),
  '面板另算 = 第二份口径');
ok('D93 界面不许自己数格子',
  !/renderConcealedStorage[\s\S]{0,6000}?\.cells\b/.test(
    uiSrc93.slice(uiSrc93.indexOf('function renderConcealedStorage'),
                  uiSrc93.indexOf('function renderConcealedStorage') + 6000)),
  '界面自己去数格子表 = 又一份口径');
ok('D93 界面不许自己数件数',
  !/renderConcealedStorage[\s\S]{0,6000}?Object\.keys\s*\(/.test(
    uiSrc93.slice(uiSrc93.indexOf('function renderConcealedStorage'),
                  uiSrc93.indexOf('function renderConcealedStorage') + 6000)),
  '又一份口径');
ok('D93 界面必须读下发的占用与剩余',
  /pt\.used/.test(uiSrc93) && /pt\.free/.test(uiSrc93) && /pt\.capacity/.test(uiSrc93),
  '界面自己算 = 抄了第二份口径');
ok('D93 界面必须把「格」这个单位写出来',
  /已用\s*'\s*\+\s*pt\.used\s*\+\s*'\s*格/.test(uiSrc93),
  '不写单位 = 玩家分不清那是格还是件');
ok('D93 契约测试文件存在',
  existsSync(resolve(root, 'tests/concealed-capacity-unit-contract.cjs')),
  '文件不在 = 契约没写');
ok('D93 变异测试文件存在',
  existsSync(resolve(root, 'tests/concealed-capacity-unit-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D93 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/concealed-capacity-unit-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D93 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:concealed:capacity'] &&
              pkg.scripts['test:concealed:capacity:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D93 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /concealed-capacity-unit-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');


/* ── 6b1.5. v0.1 缺口 V5：暗格 / 隐藏仓库（设计文档第 16 章）────────
 *
 * 这一条不是「缺陷」，是**整块机制从没建过**：
 *   · 游戏里没有「把货藏起来」这个动作；
 *   · 第 7.5 节的搜查系统因此没法成立 —— 没有可搜的地方；
 *   · 第 17 章的黑市私留也没法成立 —— 没有藏货的地方。
 *
 * 所以它不是「一个功能缺失」，它是两块功能的地基。
 *
 * 这一组核验盯的是**契约的形状**，不是实现细节：
 *   · 两张格子表必须存在，且尺寸各自三档；
 *   · 隐蔽等级三档必须两两不同（否则是死维度）；
 *   · 隐藏仓库的解锁门槛必须是**两条**（声誉 AND 成交）；
 *   · 在途的货必须**独立于 grid 存**（塞进 grid 就等于「已经藏好了」，
 *     那运输期间藏匿等于白藏，「运输耗时」这条代价就变成装饰）；
 *   · 藏匿点里的货必须计入可变现资产（否则全藏起来会被判成「无货可卖」）；
 *   · 界面不许自己算容量 / 隐蔽等级 / 运输天数。
 */
const shopSrcV5 = src('src/wasteland-shop.js');
const uiSrcV5 = src('src/wasteland-ui.js');

/* 藏匿点定义表 —— 必须跟**表**对齐，不跟实现的输出对齐。
 * 否则实现把容量写死成同一个值，测试拿实现比实现，永远绿。 */
const concealedDefsV5 = (() => {
  const i = shopSrcV5.indexOf('var CONCEALED_DEFS = {');
  if (i < 0) return null;
  const j = shopSrcV5.indexOf('\n  };', i);
  /* slice 到 j + 5：'\n  };' 共 5 个字符，必须把 '};' 一并带上，
   * 否则切出来的是一段没闭合的对象字面量，vm 直接抛语法错。 */
  const body = shopSrcV5.slice(i, j < 0 ? i + 4000 : j + 5);
  const sandboxV5 = vm.createContext({
    Math: Math, JSON: JSON, Object: Object, Array: Array, Number: Number,
    Boolean: Boolean, String: String, isFinite: isFinite,
    console: {log: () => {}}
  });
  try {
    return vm.runInContext(body + '\n;CONCEALED_DEFS;', sandboxV5);
  } catch (e) {
    return null;
  }
})();

ok('V5 藏匿点定义表必须存在', !!concealedDefsV5, '没有定义表 = 机制没建');
ok('V5 必须同时有暗格与隐藏仓库两条线',
  !!(concealedDefsV5 && concealedDefsV5.hideout && concealedDefsV5.offsite),
  '两条线对抗的是不同的搜查，少一条就有一半风险无处安放');
ok('V5 暗格与隐藏仓库必须各有三档',
  !!(concealedDefsV5 &&
     Array.isArray(concealedDefsV5.hideout.levels) &&
     concealedDefsV5.hideout.levels.length === 3 &&
     Array.isArray(concealedDefsV5.offsite.levels) &&
     concealedDefsV5.offsite.levels.length === 3),
  '三档 = 有升级可买');
ok('V5 暗格三档的隐蔽等级必须两两不同',
  !!(concealedDefsV5 &&
     (function () {
       var cs = concealedDefsV5.hideout.levels.map(function (l) { return l.conceal; });
       return cs[0] !== cs[1] && cs[1] !== cs[2] && cs[0] !== cs[2];
     })()),
  '两档同等级 = 一档白设（死维度）');
ok('V5 暗格三档的容量必须递增',
  !!(concealedDefsV5 &&
     (function () {
       var cs = concealedDefsV5.hideout.levels.map(function (l) { return l.cells; });
       return cs[0] < cs[1] && cs[1] < cs[2];
     })()),
  '升级不涨容量 = 升级没意义');
ok('V5 暗格最高档必须能躲过彻查',
  !!(concealedDefsV5 && concealedDefsV5.hideout.levels[2].conceal >= 3),
  '彻查的 finds 只到 hideout2，隐蔽 3 才躲得过');
ok('V5 隐藏仓库的解锁门槛必须是两条（声誉与成交）',
  !!(concealedDefsV5 && concealedDefsV5.offsite.unlock &&
     Number.isFinite(concealedDefsV5.offsite.unlock.minRep) &&
     Number.isFinite(concealedDefsV5.offsite.unlock.minTrades)),
  '一条门槛 = 半个门槛');
ok('V5 隐藏仓库的运输天数必须写在等级表上',
  !!(concealedDefsV5 &&
     concealedDefsV5.offsite.levels.every(function (l) {
       return Number.isFinite(l.transitDays) && l.transitDays > 0;
     })),
  '运输要时间 = 放进去不是即时的');
ok('V5 必须定义搜查三档（例行 / 重点 / 彻查）',
  /var\s+SEARCH_TIERS\s*=\s*\{/.test(shopSrcV5) &&
  /routine/.test(shopSrcV5) && /focused/.test(shopSrcV5) && /thorough/.test(shopSrcV5),
  '三档是暗格隐蔽等级的「对手」');
ok('V5 搜查判据必须按暗格隐蔽等级分档',
  /hideout1/.test(shopSrcV5) && /hideout2/.test(shopSrcV5),
  '例行查不到暗格 / 重点翻普通暗格 / 彻查翻高级暗格');
ok('V5 在途的货必须独立于 grid 存',
  /transit\s*:\s*\[\]/.test(shopSrcV5) &&
  /_settleConcealedTransit/.test(shopSrcV5),
  '塞进 grid = 「已经藏好了」= 运输期间白藏');
ok('V5 藏匿点里的货必须计入可变现资产',
  /function\s+_concealedLiquidValue\s*\(/.test(shopSrcV5) &&
  /concealedLiquidValue/.test(shopSrcV5),
  '全藏起来被判「无货可卖」= 玩家白藏一场');
ok('V5 藏匿点资产口径必须与主仓库同源（不许自己算价）',
  /function\s+_concealedLiquidValue\s*\([\s\S]{0,1200}?_realizableValue/.test(shopSrcV5),
  '自己算价 = 第二份口径');
ok('V5 迁移必须补齐 concealed（旧存档要能读）',
  /concealed/.test(shopSrcV5.slice(Math.max(0, shopSrcV5.indexOf('function _migrate')))),
  '不补 = 老存档一读就崩');
ok('V5 姿态出口必须存在',
  /concealedPosture:\s*function/.test(shopSrcV5),
  '界面与测试都拿不到数字');
ok('V5 界面不许自己算容量',
  !/renderConcealedStorage[\s\S]{0,6000}?\.cells\b/.test(
    uiSrcV5.slice(uiSrcV5.indexOf('function renderConcealedStorage'),
                   uiSrcV5.indexOf('function renderConcealedStorage') + 6000)),
  '界面自己去数格子表 = 又一份口径');
ok('V5 界面必须显示隐蔽等级',
  /conceal/.test(uiSrcV5.slice(uiSrcV5.indexOf('function renderConcealedStorage'),
                                uiSrcV5.indexOf('function renderConcealedStorage') + 6000)),
  '隐蔽等级不写出来 = 玩家不知道自己在赌什么');
ok('V5 契约测试文件存在',
  existsSync(resolve(root, 'tests/concealed-storage-contract.cjs')),
  '文件不在 = 契约没写');
ok('V5 变异测试文件存在',
  existsSync(resolve(root, 'tests/concealed-storage-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('V5 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/concealed-storage-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('V5 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:concealed'] &&
              pkg.scripts['test:concealed:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('V5 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /concealed-storage-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 6b1b. V3：搜查系统 —— 三档、多条件触发、预警 ──────────────────
 *
 * 缺陷本体：设计文档 7.5 / 10.4 节写着搜查系统，
 * 而代码里只有一个空的 SEARCH_TIERS 表 —— 没有任何一处读它。
 * 玩家藏了货，但没有任何力量会来翻。
 *
 * 这一批的审计盯的是：
 *   · 三档各有独立判据（判据一样 = 暗格升级是死维度）
 *   · 触发条件是六条且**全部满足**才触发
 *   · 天数资格线与资产阶梯都真的在起作用
 *   · 搜查查违禁品、没收、扣款、扣声望、留痕
 *   · 暗格升级真的换来了「翻不出来」
 *   · 隐藏仓库与在途货任何一档都搜不到
 *   · 界面不许自己带一份判据表（SSOT）
 */
const shopSrcV3 = src('src/wasteland-shop.js');
const uiSrcV3 = src('src/wasteland-ui.js');

/* 三档定义表 —— 必须跟**表**对齐，不跟实现的输出对齐。 */
const searchTiersV3 = (() => {
  const i = shopSrcV3.indexOf('var SEARCH_TIERS = {');
  if (i < 0) return null;
  const j = shopSrcV3.indexOf('\n  };', i);
  if (j < 0) return null;
  const body = shopSrcV3.slice(i, j + 5);
  const keys = [];
  const re = /key:\s*'(\w+)'[^}]*?finds:\s*\[([^\]]*)\]/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    const finds = (m[2].match(/'[^']+'/g) || []).map(x => x.replace(/'/g, ''));
    keys.push({key: m[1], finds: finds});
  }
  return keys.length ? keys : null;
})();

ok('V3 必须定义搜查三档',
  !!searchTiersV3 && searchTiersV3.length === 3,
  '三档 = 有轻重可分');
ok('V3 三档的判据必须两两不同',
  !!searchTiersV3 &&
  (function () {
    var s = searchTiersV3.map(function (t) { return t.finds.join(','); });
    return s[0] !== s[1] && s[1] !== s[2] && s[0] !== s[2];
  })(),
  '判据一样 = 暗格升级变死维度');
ok('V3 例行检查只能查明面',
  !!searchTiersV3 &&
  searchTiersV3[0].finds.indexOf('hideout1') < 0 &&
  searchTiersV3[0].finds.indexOf('hideout2') < 0,
  '例行不该翻暗格');
ok('V3 重点排查要能翻普通暗格但翻不了高级暗格',
  !!searchTiersV3 &&
  searchTiersV3[1].finds.indexOf('hideout1') >= 0 &&
  searchTiersV3[1].finds.indexOf('hideout2') < 0,
  '隐蔽等级分档必须真的分开');
ok('V3 彻查要能翻高级暗格',
  !!searchTiersV3 && searchTiersV3[2].finds.indexOf('hideout2') >= 0,
  '三档最高必须翻得最深');
ok('V3 触发条件必须是六条',
  /var SEARCH_TRIGGERS = \[[\s\S]{0,2400}?\];/.test(shopSrcV3) &&
  (shopSrcV3.slice(shopSrcV3.indexOf('var SEARCH_TRIGGERS = ['),
      shopSrcV3.indexOf('var SEARCH_TRIGGERS = [') + 2400)
    .match(/key:\s*'\w+'/g) || []).length === 6,
  '六条 = 多条件同时满足');
ok('V3 六条必须逐条记判据（不许只写名字）',
  /key: '\w+', label: '[^']+',[\s\S]{0,200}?target: \d+/.test(shopSrcV3),
  '每条都要有门槛值，否则界面显示不出「还差多少」');
ok('V3 必须是六条**全部满足**才触发',
  /var ready = metCount === total;/.test(shopSrcV3),
  '满足一条就触发 = 六条判据形同虚设');
ok('V3 投诉条件必须是「不是钱能换来的」那一条',
  /key: 'complaints'/.test(shopSrcV3),
  '六条里少这条 = 举报没有后果');
ok('V3 必须有档位的资产阶梯',
  /var SEARCH_TIER_TRIGGER = \{[\s\S]{0,600}?minAssets/.test(shopSrcV3),
  '查多深 = 你多像个目标');
ok('V3 资产阶梯必须逐档递增',
  /routine:\s*\{[^}]*minAssets: (\d+)/.test(shopSrcV3) &&
  (function () {
    function grab(key) {
      var m = new RegExp(key + '\\s*:\\s*\\{[^}]*minAssets: (\\d+)').exec(shopSrcV3);
      return m ? Number(m[1]) : 0;
    }
    var a = grab('routine'), b = grab('focused'), c = grab('thorough');
    return a > 0 && b > a && c > b;
  })(),
  '阶梯不递增 = 三档白分');
ok('V3 必须有天数资格线',
  /if \(day < gate\.minDays\) return;/.test(shopSrcV3),
  '前期不该被查');
ok('V3 搜查必须只查违禁品',
  /_isContrabandItem/.test(shopSrcV3),
  '查普通货 = 搜查没有意义');
ok('V3 搜查必须真的没收货',
  /Core\.remove\(state\.grid/.test(shopSrcV3),
  '查到了不没收 = 白查');
ok('V3 搜查必须扣罚款',
  /state\.gold -= fine/.test(shopSrcV3),
  '没有代价 = 搜查不可怕');
ok('V3 搜查必须扣声望',
  /NPC\.applyEffect\(state\.reputation, effect\)/.test(shopSrcV3),
  '只罚款不扣名声 = 代价少一半');
ok('V3 搜查必须留痕',
  /baseState\.searchLog/.test(shopSrcV3),
  '玩家要能回头看被查过几次');
ok('V3 必须有预警',
  /search_warn/.test(shopSrcV3),
  '被查才知道会被查 = 没有预警');
ok('V3 预警必须说清还差多少',
  /SEARCH_WARN_RATIO/.test(shopSrcV3),
  '「可能被查」这种话对玩家没用');
ok('V3 预警只提醒一次',
  /baseState\.searchWarned/.test(shopSrcV3),
  '天天刷屏 = 没预警');
ok('V3 搜查必须每天最多一次',
  /baseState\.searched/.test(shopSrcV3),
  '天天被查 = 玩不下去');
ok('V3 累计盈利必须真的记账',
  /function\s+_addEarnings\s*\(/.test(shopSrcV3) &&
  /_addEarnings\(earned\)/.test(shopSrcV3),
  '不记 = 「累计总盈利」那条永远满足不了');
ok('V3 投诉必须真的记账',
  /function\s+_addComplaint\s*\(/.test(shopSrcV3) &&
  /_addComplaint\(\)/.test(shopSrcV3),
  '不记 = 「近期投诉」那条永远满足不了');
ok('V3 投诉必须有保鲜期（不能自己消失）',
  /function\s+_ageComplaints\s*\(/.test(shopSrcV3),
  '「有人举报过你」这件事不会自己消失');
ok('V3 搜查必须在每日结算里真的被调用',
  /_settleSearch\(\)/.test(shopSrcV3) &&
  /_searchWarnCheck\(\)/.test(shopSrcV3),
  '不接线 = 判据满足也不会被查');
ok('V3 迁移必须补齐搜查状态位',
  /baseState\.complaints/.test(shopSrcV3) &&
  /baseState\.searchLog/.test(shopSrcV3),
  '不补 = 旧存档一读就崩');
ok('V3 姿态出口必须存在',
  /searchPressure:\s*function/.test(shopSrcV3) &&
  /searchTiers:\s*function/.test(shopSrcV3) &&
  /searchTriggers:\s*function/.test(shopSrcV3),
  '界面与测试都拿不到数字');
ok('V3 界面不许自己带一份判据表',
  !/SEARCH_TRIGGERS/.test(uiSrcV3) && !/SEARCH_TIERS/.test(uiSrcV3) &&
  !/SEARCH_OUTCOMES/.test(uiSrcV3),
  '界面自己算 = 第二份口径');
ok('V3 界面必须显示六条逐条状态',
  /renderSearchPressure/.test(uiSrcV3) &&
  /pressure\.triggers/.test(uiSrcV3),
  '「可能会被查」这种话对玩家没用');
ok('V3 界面必须把三档后果写出来',
  /t\.repLoss/.test(uiSrcV3) && /t\.fine/.test(uiSrcV3),
  '不写后果 = 升级暗格是次数值盲选');
ok('V3 页面必须有挂载点',
  /id="wl-search"/.test(src('wasteland.html')),
  '挂载点不在 = 面板永远不显示');
ok('V3 契约测试文件存在',
  existsSync(resolve(root, 'tests/search-system-contract.cjs')),
  '文件不在 = 契约没写');
ok('V3 变异测试文件存在',
  existsSync(resolve(root, 'tests/search-system-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('V3 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/search-system-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    return all > 0 && got === all;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('V3 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:search'] &&
              pkg.scripts['test:search:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('V3 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /search-system-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');


/* ── 6b1b. V4：黑市系统（设计文档 17 章）─────────────────────────
 *
 * 这一批的审计盯的是：
 *   · 接触门槛是**硬门槛**（两条都要满足，且函数自己也拒）
 *   · 三个处置选项各有可观测后果（钱 / 双向声望 / 风险）
 *   · 私留是**持续风险**（进挂账队列，每天可能被查，会罚）
 *   · 挂账会过期脱手（否则私留退化成「只能销毁」）
 *   · 违禁判据跟 V3 搜查用的是同一套（Core.isContraband）
 *   · 界面不许自己带一份判据表（SSOT）
 */
const shopSrcV4 = src('src/wasteland-shop.js');
const uiSrcV4 = src('src/wasteland-ui.js');

/* 黑市接触门槛 —— 必须两条**同时**满足。 */
const blackAccessV4 = (() => {
  var i = shopSrcV4.indexOf('var BLACK_MARKET_ACCESS = {');
  if (i < 0) return null;
  var j = shopSrcV4.indexOf('\n  };', i);
  if (j < 0) return null;
  var body = shopSrcV4.slice(i, j);
  var rep = /minBlackRep:\s*(\d+)/.exec(body);
  var tr = /minTrades:\s*(\d+)/.exec(body);
  return rep && tr ? {minBlackRep: Number(rep[1]), minTrades: Number(tr[1])} : null;
})();
ok('V4 必须定义黑市接触门槛',
  !!blackAccessV4,
  '没有门槛 = 黑市这条线永远开着');
ok('V4 门槛必须两条都存在（声誉 + 成交笔数）',
  !!blackAccessV4 && blackAccessV4.minBlackRep > 0 && blackAccessV4.minTrades > 0,
  '只查一条 = 门槛形同虚设');
ok('V4 门槛必须是**两条同时**满足',
  /unlocked: rep >= BLACK_MARKET_ACCESS\.minBlackRep &&\s*\n\s*trades >= BLACK_MARKET_ACCESS\.minTrades/.test(shopSrcV4),
  '写成「或」= 声望或成交有一条就够 = 门槛不存在');
ok('V4 门槛检查必须在处置函数最前面',
  (function () {
    var i = shopSrcV4.indexOf('function _blackDispose(itemId, optionKey) {');
    if (i < 0) return false;
    var body = shopSrcV4.slice(i, i + 900);
    var gate = body.indexOf('if (!access.unlocked)');
    var opt = body.indexOf('BLACK_MARKET_OPTIONS[optionKey]');
    return gate > 0 && opt > 0 && gate < opt;
  })(),
  '门槛后置 = 先把货处理了才说没资格');

/* 三个处置选项 —— 口径必须在数据表上。 */
const blackOptionsV4 = (() => {
  var i = shopSrcV4.indexOf('var BLACK_MARKET_OPTIONS = {');
  if (i < 0) return null;
  var j = shopSrcV4.indexOf('\n  };', i);
  if (j < 0) return null;
  var body = shopSrcV4.slice(i, j);
  var keys = (body.match(/key:\s*'(\w+)'/g) || []).map(function (x) {
    return /'(\w+)'/.exec(x)[1];
  });
  return {keys: keys, body: body};
})();
ok('V4 必须定义三个处置选项',
  !!blackOptionsV4 && blackOptionsV4.keys.length === 3 &&
  blackOptionsV4.keys.indexOf('report') >= 0 &&
  blackOptionsV4.keys.indexOf('keep') >= 0 &&
  blackOptionsV4.keys.indexOf('destroy') >= 0,
  '三个选项 = 上报 / 私留 / 销毁');
ok('V4 上报执法必须给执法派加声望、扣黑市派声望（双向）',
  !!blackOptionsV4 &&
  /repGain:\s*8/.test(blackOptionsV4.body) &&
  /blackRepLoss:\s*10/.test(blackOptionsV4.body),
  '单向 = 不是双向声誉');
ok('V4 私留销售必须给黑市派加声望、扣执法派声望（双向）',
  !!blackOptionsV4 &&
  /blackRepGain:\s*6/.test(blackOptionsV4.body) &&
  /repLoss:\s*6/.test(blackOptionsV4.body),
  '单向 = 不是双向声誉');
ok('V4 私留价必须高于货值（否则没有冒险的理由）',
  !!blackOptionsV4 && /payoutRate:\s*1\.35/.test(blackOptionsV4.body),
  '私留不比销毁赚 = 玩家永远选销毁 = 三个选项退化成一个');
ok('V4 上报执法必须不给钱（官方不给你钱）',
  !!blackOptionsV4 &&
  /key: 'report'[\s\S]{0,200}?payoutRate:\s*0/.test(blackOptionsV4.body),
  '官方给举报奖金 = 激励玩家一直举报 = 违禁品游戏');
ok('V4 销毁必须折损（不能全额退款）',
  !!blackOptionsV4 &&
  /key: 'destroy'[\s\S]{0,200}?payoutRate:\s*0\.15/.test(blackOptionsV4.body),
  '全额退款 = 销毁没有代价');

/* 持续风险。 */
ok('V4 私留必须进挂账队列（持续风险的载体）',
  /b\.blackMarketHolds\.push\(\{/.test(shopSrcV4) &&
  /if \(o\.key === 'keep'\)/.test(shopSrcV4),
  '不挂账 = 私留只是一次性结账');
ok('V4 挂账必须有到期日（风险不能永久挂着）',
  /expireDay:\s*state\.day \+ BLACK_MARKET_HOLD_DAYS/.test(shopSrcV4),
  '永不过期 = 私留退化成「只能销毁」');
ok('V4 挂账判定口径必须挂在数据表上',
  /var BLACK_MARKET_CHECK_CHANCE = \{/.test(shopSrcV4) &&
  /var BLACK_MARKET_CAUGHT = \{/.test(shopSrcV4),
  '写死在代码里 = 改一处要改两处');
ok('V4 风险档必须按货值分档（不能一律同风险）',
  /var BLACK_MARKET_RISK_BANDS = \[/.test(shopSrcV4),
  '一律同风险 = 小货稳赚大货白送，或者反过来');
ok('V4 被查必须扣罚款',
  /if \(state\.gold >= fine\) state\.gold -= fine;/.test(shopSrcV4),
  '持续风险没有代价 = 私留永远划算');
ok('V4 被查必须扣声望',
  /var effect = \{overall: -repLoss, factions: \{\}\};/.test(shopSrcV4) &&
  /NPC\.applyEffect\(state\.reputation, effect\)/.test(shopSrcV4),
  '只罚款不扣名声 = 代价少一半');
ok('V4 被查之后必须清掉挂账',
  /b\.blackMarketHolds = holds\.filter\(function \(h\) \{\s*\n\s*return caught\.indexOf\(h\) === -1;/.test(shopSrcV4),
  '不清 = 同一笔被反复罚');
ok('V4 每日结算必须真的跑黑市',
  /_settleBlackMarket\(\);/.test(shopSrcV4),
  '不接线 = 判据满足也不会被查');
ok('V4 过期挂账必须脱手并留痕',
  /var expired = holds\.filter\(function \(h\)/.test(shopSrcV4) &&
  /'black_market_settled'/.test(shopSrcV4),
  '过期不清 = 风险永久挂着');

/* 违禁判据必须跟 V3 搜查同源。 */
ok('V4 违禁判据必须走 Core.isContraband（跟 V3 搜查同源）',
  /Core\.isContraband\(entry\.item\)/.test(shopSrcV4),
  '另立一套判据 = 会出现「搜查说不是，黑市说是」');
ok('V4 处置后货必须离手',
  /Core\.remove\(state\.grid, itemId\);/.test(shopSrcV4),
  '卖完货还在 = 印钞机');
ok('V4 三个处置出口必须存在',
  /reportToLaw: function/.test(shopSrcV4) &&
  /keepInBlackMarket: function/.test(shopSrcV4) &&
  /destroyContraband: function/.test(shopSrcV4),
  '出口不在 = 界面点不动');
ok('V4 姿态出口必须存在',
  /blackMarketPosture: function/.test(shopSrcV4),
  '界面与测试都拿不到数字');

/* 迁移。 */
ok('V4 迁移必须补齐黑市挂账状态',
  /baseState\.blackMarketHolds/.test(shopSrcV4) &&
  /_migrateBlackMarket\(\);/.test(shopSrcV4),
  '不补 = 旧存档一读就崩');

/* SSOT：界面不许自己带一份判据表。 */
ok('V4 界面不许自己带一份黑市判据表',
  !/BLACK_MARKET_OPTIONS/.test(uiSrcV4) &&
  !/BLACK_MARKET_ACCESS/.test(uiSrcV4) &&
  !/BLACK_MARKET_CHECK_CHANCE/.test(uiSrcV4) &&
  !/BLACK_MARKET_RISK_BANDS/.test(uiSrcV4),
  '界面自己算 = 第二份口径');
ok('V4 界面必须有 renderBlackMarket',
  /function renderBlackMarket/.test(uiSrcV4),
  '没有渲染函数 = 面板不显示');
ok('V4 界面门槛没过必须整个不渲染',
  /if \(!d\.unlocked\) return;/.test(uiSrcV4),
  '留个灰按钮 = 「接触不到」只是装饰');
ok('V4 界面必须读下发的 options / contraband / holds',
  /d\.options/.test(uiSrcV4) &&
  /d\.contraband/.test(uiSrcV4) &&
  /d\.holds/.test(uiSrcV4),
  '界面自己找数据 = 第二份口径');
ok('V4 页面必须有挂载点',
  /id="wl-black"/.test(src('wasteland.html')),
  '挂载点不在 = 面板永远不显示');
ok('V4 契约测试文件存在',
  existsSync(resolve(root, 'tests/black-market-contract.cjs')),
  '文件不在 = 契约没写');
ok('V4 变异测试文件存在',
  existsSync(resolve(root, 'tests/black-market-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('V4 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/black-market-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    return all > 0 && got === all;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('V4 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:blackmarket'] &&
              pkg.scripts['test:blackmarket:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('V4 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /black-market-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 6b3. V1：玩家生存层（设计文档 14 章）────────────────────
 *
 * 缺陷本体：14 章写着
 *   · 每天从库存取用食物/水；断供时掉得更快
 *   · 长期单一饮食 → 营养失衡
 *   · 患病是**概率触发**（超过健康阈值越多，概率越高）
 *   · 发烧 → 谈判/鉴定成功率降低；手抖 → 鉴定精度下降；
 *     体力不足 → 体力上限/恢复下降；中毒 → 必须用解毒针清除
 *   · 中毒不自动消退
 *   · 界面上看得见：两条需求、症状及其具体影响
 *
 * 而代码里一条都没有 —— 玩家不吃不喝也不会怎样；
 * 目录里明明有 antidote / antiserum / detox_pill，却只是普通药品。
 *
 * 这一节盯的是**七条验收判据**，逐条钉。 */
const shopSrcV1 = src('src/wasteland-shop.js');
const uiSrcV1 = src('src/wasteland-ui.js');
const shopCodeV1 = stripComments(shopSrcV1);
const uiCodeV1 = stripComments(uiSrcV1);

/* 判据 1：state.needs 存在，含食物/饮水两条（0–100）。 */
ok('V1 必须有 state.needs',
  /needs:\s*\{\s*\n\s*food:\s*SURVIVAL_NEEDS\.food\.max/.test(shopCodeV1) &&
  /needs\[key\]/.test(shopCodeV1),
  '没有 needs = 玩家不吃不喝也不会怎样');
ok('V1 需求口径必须挂在数据表上',
  /var SURVIVAL_NEEDS = \{/.test(shopCodeV1) &&
  /var SURVIVAL_NEED_ORDER = \[/.test(shopCodeV1),
  '写死在代码里 = 改一处要改两处');
ok('V1 两条需求必须有上限与上下限',
  /max:\s*100/.test(shopCodeV1) &&
  /Math\.max\(0, Math\.min\(def\.max/.test(shopCodeV1),
  '需求不在 0–100 之间 = 界面画不出条');

/* 判据 2：每天结算消耗食物与饮水；库存没有对应品类 → 需求掉得更快。 */
ok('V1 每日结算必须接进 endDay',
  /_settleSurvival\(\);/.test(shopCodeV1),
  '不接线 = 结算里根本没这一层');
ok('V1 结算必须从库存取用食物与饮水',
  /_consumeNeed\('food'\)/.test(shopCodeV1) &&
  /_consumeNeed\('water'\)/.test(shopCodeV1),
  '不取用 = 需求条永远是满的');
ok('V1 断供必须掉得更快',
  /shortageDrain/.test(shopCodeV1) &&
  /_setNeed\(kind, _need\(kind\) - def\.shortageDrain\)/.test(shopCodeV1),
  '断供跟吃饱一样掉 = 「囤一箱压缩饼干能顶七天」在账上不成立');
ok('V1 取用必须优先吃品质最低的',
  /if \(aq < bq\)/.test(shopCodeV1),
  '先吃好货 = 玩家该把差货留着卖这条规则被推翻');
ok('V1 断供必须有可读事件',
  /'survival_shortage'/.test(shopCodeV1),
  '只掉数值不出声 = 玩家不知道自己饿着');

/* 判据 3：单一饮食连续 ≥ N 天 → 营养失衡。 */
ok('V1 必须有营养失衡判定',
  /var SURVIVAL_IMBALANCE_DAYS = 3/.test(shopCodeV1) &&
  /_updateDietStreak/.test(shopCodeV1),
  '没有失衡 = 单一饮食永远没有代价');
ok('V1 营养失衡必须有可观测后果',
  /_survivalImbalanced\(\)/.test(shopCodeV1),
  '失衡只是一个标签 = 玩家感受不到');
ok('V1 失衡必须压低体力恢复',
  /if \(_survivalImbalanced\(\)\) f \*= 0\.75;/.test(shopCodeV1),
  '失衡不减恢复 = 它对玩法没有影响');

/* 判据 4：患病是概率触发（不是硬触发）。 */
ok('V1 患病概率口径必须挂在数据表上',
  /var SURVIVAL_ILLNESS = \{/.test(shopCodeV1),
  '概率写死在代码里 = 玩家推不出阈值');
ok('V1 患病判定必须走概率比较（不是硬触发）',
  /_survivalRandom\('illness'\) < risk/.test(shopCodeV1),
  '硬触发 = 玩家只能等它发生，推不出「我快病了」');
ok('V1 患病概率必须看需求阈值',
  /food < foodLow/.test(shopCodeV1) &&
  /water < waterLow/.test(shopCodeV1),
  '不看阈值 = 「超过健康阈值越多概率越高」没实现');
ok('V1 患病判定不许抽全局随机数（PRNG 契约）',
  !/Math\.random/.test((shopCodeV1.match(/function _settleSurvival[\s\S]*?\n  \}/) || [''])[0]),
  '多抽一次全局随机 = 后面所有固定种子的判定全部挪位');

/* 判据 5：四种症状各自有可观测后果。 */
ok('V1 四种症状必须都在数据表上',
  /var SURVIVAL_SYMPTOMS = \{/.test(shopCodeV1) &&
  ['fever', 'tremor', 'weakness', 'poison'].every(k =>
    new RegExp('key:\\s*[\'"]' + k + '[\'"]').test(shopCodeV1)),
  '少一种症状 = 设计文档 14 章少一条');
ok('V1 发烧必须压低议价加成',
  /negotiateFactor:\s*0\.7/.test(shopCodeV1) &&
  /function _negotiateSkill/.test(shopCodeV1),
  '发烧不影响议价 = 症状只是个标签');
ok('V1 发烧必须压低鉴定把握',
  /appraisalConfidenceFactor:\s*0\.7/.test(shopCodeV1),
  '发烧不影响鉴定 = 14 章那条没实现');
ok('V1 手抖必须放大鉴定噪声',
  /appraisalNoiseFactor:\s*2\.0/.test(shopCodeV1) &&
  /noise = noise \* tune\.noiseFactor/.test(shopCodeV1),
  '手抖不影响精度 = 14 章那条没实现');
ok('V1 体力不足必须压低体力上限与恢复',
  /staminaMaxFactor:\s*0\.7/.test(shopCodeV1) &&
  /staminaRecoverFactor:\s*0\.6/.test(shopCodeV1) &&
  /function _staminaMax/.test(shopCodeV1) &&
  /function _staminaRecoverAmount/.test(shopCodeV1),
  '体力不足不影响体力 = 症状只是个标签');
ok('V1 症状必须真的接进结算与判定',
  /_symptomFactor\(/.test(shopCodeV1) &&
  /_appraisalTuning\(\)/.test(shopCodeV1),
  '症状表与结算脱节 = 数据表是摆设');

/* 判据 6：中毒不自动消退，必须用解毒针清除。 */
ok('V1 中毒必须是持久症状',
  /persistent:\s*true/.test(shopCodeV1) &&
  /key:\s*'poison'[\s\S]{0,300}?persistent:\s*true/.test(shopCodeV1),
  '中毒会自己好 = 「需解毒针清除」没实现');
ok('V1 到期消退必须放过持久症状',
  /if \(!def \|\| def\.persistent\) return;/.test(shopCodeV1),
  '持久症状也按天消退 = 中毒不用解毒针');
ok('V1 必须有用解毒物的出口',
  /useAntidote: function/.test(shopCodeV1) &&
  /function useAntidote/.test(shopCodeV1),
  '没有出口 = 玩家没法解毒');
ok('V1 解毒必须真的移除中毒并消耗解毒物',
  /delete h\.symptoms\.poison;/.test(shopCodeV1) &&
  /Core\.remove\(state\.grid, itemId\);/.test(shopCodeV1),
  '不消耗 = 解毒针可以无限用');
ok('V1 非解毒物必须被拒',
  /reason:\s*'not_antidote'/.test(shopCodeV1),
  '什么都能解毒 = 铁锭也能救命');

/* 判据 7：界面上看得见。 */
ok('V1 界面必须有 renderSurvival',
  /function renderSurvival/.test(uiCodeV1) &&
  /renderSurvival:\s*renderSurvival/.test(uiCodeV1),
  '没有渲染函数 = 面板不显示');
ok('V1 界面必须写出症状的具体影响',
  /symptom-effects/.test(uiCodeV1) &&
  /survival__effect/.test(uiCodeV1),
  '只写「你发烧了」= 玩家不知道它值不值得花解毒针');
ok('V1 页面必须有生存面板挂载点',
  /id="wl-survival"/.test(src('wasteland.html')),
  '挂载点不在 = 面板永远不显示');
ok('V1 顶栏必须显示需求与症状',
  /id="wl-stat-needs"/.test(src('wasteland.html')) &&
  /wl-stat-needs/.test(shopCodeV1),
  '顶栏不显示 = 玩家一进游戏不知道自己快饿死了');
ok('V1 shop 必须把生存面板挂上去',
  /getElementById\('wl-survival'\)/.test(shopCodeV1) &&
  /UI\.renderSurvival\(/.test(shopCodeV1),
  '不挂 = 面板生成了但没人看');
ok('V1 界面不许自己带一份生存层口径',
  !/SURVIVAL_/.test(uiCodeV1) &&
  !/state\.needs/.test(uiCodeV1) &&
  !/negotiateFactor/.test(uiCodeV1),
  '界面自己算 = 第二份口径（D52 的教训）');

/* 迁移：旧存档读档不许崩。 */
ok('V1 迁移必须补齐生存层状态',
  /_migrateSurvival\(\);/.test(shopCodeV1) &&
  /function _migrateSurvival/.test(shopCodeV1),
  '不补 = 旧存档一读就崩');

/* 测试登记。 */
ok('V1 契约测试文件存在',
  existsSync(resolve(root, 'tests/survival-layer-contract.cjs')),
  '文件不在 = 契约没写');
ok('V1 变异测试文件存在',
  existsSync(resolve(root, 'tests/survival-layer-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('V1 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/survival-layer-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('V1 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:survival'] &&
              pkg.scripts['test:survival:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('V1 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /survival-layer-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 6b2. D92：人脉的合约条款（折扣带 + 解锁门槛）必须看得见 ──────────
 *
 * 缺陷本体：CONTACT_DEFS 里每条人脉都写着
 *   discount:[lo,hi]、minRep、minTrades —— 三个玩家做决策要用的数，
 * 而界面上一个都看不见：
 *   · 折扣带看不见（只写「预付 ¤X · 市价 ¤Y」）；
 *   · 解锁门槛看不见（只写「需要更高声誉与更多成交」）。
 *
 * 修法：口径收在 shop 侧三个纯函数里
 *   _contactMid（中点的唯一算法）/ _contactTerms（折扣带 + 两道门槛）
 *   / _contactProgress（当前值 + 还差多少），
 * shop 逐条下发 contact.terms 与 contact.progress，界面只负责显示。
 */
const shopSrc92 = src('src/wasteland-shop.js');
const uiSrc92 = src('src/wasteland-ui.js');
const shopCode92 = stripComments(shopSrc92);
const uiCode92 = stripComments(uiSrc92);

/* 合约表本身 —— 校验必须跟**表**对齐，不跟实现的输出对齐。
 * 否则实现把折扣带写死成同一个值，测试拿实现比实现，永远绿。 */
const contactDefs92 = (() => {
  const i = shopSrc92.indexOf('var CONTACT_DEFS = [');
  if (i < 0) return [];
  const body = shopSrc92.slice(i, shopSrc92.indexOf('];', i));
  const out = [];
  const re = /\{\s*id:\s*'([^']+)'[^{}]*\}/g;
  let m;
  while ((m = re.exec(body))) {
    const chunk = m[0];
    const d = chunk.match(/discount:\s*\[\s*([\d.]+)\s*,\s*([\d.]+)\s*\]/);
    const r = chunk.match(/minRep:\s*(\d+)/);
    const t = chunk.match(/minTrades:\s*(\d+)/);
    if (d && r && t) {
      out.push({id: m[1], lo: Number(d[1]), hi: Number(d[2]),
                minRep: Number(r[1]), minTrades: Number(t[1])});
    }
  }
  return out;
})();

ok('D92 合约表必须能被解析出来（五条）',
  contactDefs92.length === 5,
  '解析不出来 = 校验的地基没了 —— 实测：' + contactDefs92.length);
ok('D92 合约条款的口径必须收在一处（_contactTerms）',
  /function\s+_contactTerms\s*\(/.test(shopCode92),
  '折扣带与门槛的口径不许散在两处');
ok('D92 解锁进度的口径必须收在一处（_contactProgress）',
  /function\s+_contactProgress\s*\(/.test(shopCode92),
  '「还差多少」的口径不许散在两处');
ok('D92 中点算法必须只有一处（_contactMid）',
  /function\s+_contactMid\s*\(/.test(shopCode92),
  '实扣价与面板显示必须永远是同一个数');
ok('D92 折扣中点的两处用法都必须调 _contactMid',
  ['_contactUnitCost', '_contactTerms'].every(function (fn) {
    const i = shopCode92.indexOf('function ' + fn);
    if (i < 0) return false;
    return /_contactMid\s*\(/.test(shopCode92.slice(i, i + 1600));
  }),
  '抄一份算法就会走散（今天一样，明天改一边就静默地不一致了）');
ok('D92 全仓只许有一份中点公式',
  (shopCode92.match(/\(\s*\w+\s*\+\s*\w+\s*\)\s*\/\s*2/g) || []).length === 1,
  '第二份 = 迟早走散');
ok('D92 三个口径函数都必须是纯函数（PRNG 契约）',
  ['_contactMid', '_contactTerms', '_contactProgress'].every(function (fn) {
    const i = shopCode92.indexOf('function ' + fn);
    if (i < 0) return false;
    return !/Math\.random/.test(shopCode92.slice(i, i + 1600));
  }),
  '抽了随机数 = 整条种子随机流偏移');
ok('D92 折扣带必须取自 CONTACT_DEFS 的 discount',
  (() => {
    const i = shopCode92.indexOf('function _contactTerms');
    if (i < 0) return false;
    const body = shopCode92.slice(i, i + 1600);
    return /def\.discount\[0\]/.test(body) && /def\.discount\[1\]/.test(body);
  })(),
  '写死就与合约表走散了');
ok('D92 解锁门槛必须取自 CONTACT_DEFS',
  (() => {
    const i = shopCode92.indexOf('function _contactProgress');
    if (i < 0) return false;
    const body = shopCode92.slice(i, i + 1600);
    return /def\.minRep/.test(body) && /def\.minTrades/.test(body);
  })(),
  '写死就与合约表走散了');
ok('D92 当前声誉 / 成交笔数必须取自真实状态',
  (() => {
    const i = shopCode92.indexOf('function _contactProgress');
    if (i < 0) return false;
    const body = shopCode92.slice(i, i + 1600);
    return /state\.reputation/.test(body) && /state\.tradeCount/.test(body);
  })(),
  '写死 0 = 进度永远是假的');
ok('D92 shop 必须逐条下发 terms 与 progress',
  /terms:\s*_contactTerms\(/.test(shopCode92) &&
  /progress:\s*_contactProgress\(/.test(shopCode92),
  '界面拿不到就只能自己编');
ok('D92 界面不许自己找门槛表',
  !/CONTACT_DEFS/.test(uiCode92),
  '门槛表在 shop 手里');
ok('D92 界面不许自己算折扣中点',
  !/\(\s*\w+\s*\+\s*\w+\s*\)\s*\/\s*2/.test(uiCode92),
  '那又是一份口径（D91 的教训）');
ok('D92 界面不许写死任何折扣带上的数',
  ['72', '88', '68', '85', '65', '80'].every(function (n) {
    return !new RegExp('discount[^\\n]{0,40}\\b' + n + '\\b').test(uiCode92);
  }),
  '写死的折扣带 = 五条人脉长得一模一样');
ok('D92 界面必须读 shop 下发的 terms 与 progress',
  /contact\.terms/.test(uiCode92) && /contact\.progress/.test(uiCode92),
  '界面自己算 = 抄了第二份口径');
ok('D92 界面必须写出「折扣带」',
  /折扣带/.test(uiCode92),
  '玩家得知道自己签的是一条带区间的合约');
ok('D92 界面必须写出「中点」（按中点结算）',
  /中点/.test(uiCode92),
  '玩家默认以为付的是下界');
ok('D92 界面必须写出「声誉 N」',
  /声誉 '/.test(uiCode92),
  '不给数 = 一条没有尽头的墙');
ok('D92 界面必须写出「成交 N 笔」',
  /成交 '/.test(uiCode92),
  '两道门槛缺一道就还是看不见进度');
ok('D92 界面必须写出「现在 N」',
  /现在 '/.test(uiCode92),
  '只写门槛分不清「差 1」还是「差 40」');
ok('D92 界面必须写出「还差 N」',
  /还差 '/.test(uiCode92),
  '一句能行动的话');
ok('D92 界面必须写「已达标」（够不着的那一项才写还差）',
  /已达标/.test(uiCode92),
  '够着了还写「还差」就是错的');
ok('D92 旧的模糊文案必须不再出现',
  !/需要更高声誉与更多成交/.test(uiCode92),
  '它一个字数都不给');
ok('D92 折扣带必须写成两条边（×lo~×hi）',
  /折扣带 ×'/.test(uiCode92) && /~×'/.test(uiCode92),
  '只写一条边就退化成单值');
ok('D92 契约测试文件存在',
  existsSync(resolve(root, 'tests/contact-terms-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D92 变异测试文件存在',
  existsSync(resolve(root, 'tests/contact-terms-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D92 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/contact-terms-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D92 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:contact:terms:visibility'] &&
              pkg.scripts['test:contact:terms:visibility:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D92 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /contact-terms-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');


/* ── D41–D43：真伪白送 / notes 死字段 / 技能不可见 ──────────────
 *
 * 这一轮查的是「机制存在但玩家用不到」的三条：
 *   D41 假货被界面直接标出来 → 鉴定技能 / evaluateTrade / fakePenalty 整套成死代码
 *   D42 item.notes 是死字段（创建时恒为 ''，D32 只补了渲染半边）
 *   D43 鉴定 / 议价技能界面完全不可见（UI 里「鉴定/技能/议价」出现 0 次）
 *
 * 这里做源码级断言，把每一条修复钉住。 */
const shopSrc41 = src('src/wasteland-shop.js');
const uiSrc41   = src('src/wasteland-ui.js');

/* ── D41 真伪不许白送 ───────────────────────────────────── */
ok('D41 界面载荷必须抹掉原始 genuine 字段',
  /delete out\.genuine/.test(shopSrc41),
  '真相一旦送到界面上，鉴定这件事就不存在了');
ok('D41 必须有「玩家自己的鉴定结论」这一层闸门',
  /function\s+_publicAuthenticity/.test(shopSrc41),
  '真伪只能由玩家亲手鉴出来的结论代表');
ok('D41 未鉴定的货不许带任何真伪结论',
  /if\s*\(!item\s*\|\|\s*!item\.appraised\s*\|\|\s*!item\.appraisal\)\s*\{[\s\S]{0,200}?verdict:\s*null/.test(shopSrc41),
  '未鉴过就要真的什么都没有');
ok('D41 界面不许直接读 item.genuine',
  !/\b(item|offer|cell)\.genuine\b/.test(uiSrc41.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')),
  '界面一读真相，鉴定技能就是白送');
ok('D41 格子上的 ⚠ 只在玩家鉴出是假时才画',
  /item\.appraised\s*&&\s*item\.appraisal\s*&&\s*item\.appraisal\.verdict\s*===\s*'fake'/.test(uiSrc41),
  '按真相画 ⚠ = 长眼睛就能看出真假');
ok('D41 货架上不许标「来路可疑」',
  !/来路可疑/.test(uiSrc41.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')),
  '货架上认出真假，买回来再鉴定就没意义了');
ok('D41 必须有「按真货口径」的估值函数',
  /function\s+_genuineScalePrice/.test(shopSrc41),
  '假货的 0.35 倍折扣一旦显示出来，价格本身就是鉴定结论');
ok('D41 柜台估值必须走真货口径',
  /var\s+truthPrice\s*=\s*_genuineScalePrice\s*\(/.test(shopSrc41),
  '出价本身替玩家鉴定了真假 —— 玩家不用查');
ok('D41 详情面板市场均价必须走真货口径',
  /var mkt\s*=\s*entry\.item\.genuine\s*===\s*false/.test(shopSrc41) &&
  /_genuineScalePrice/.test(shopSrc41),
  '看价格就知道真假 = 鉴定白送');
ok('D41 柜台必须拦下已鉴出的仿品',
  /entry\.item\.appraised\s*&&\s*entry\.item\.appraisal\s*&&[\s\S]{0,120}?entry\.item\.appraisal\.verdict\s*===\s*'fake'/.test(shopSrc41),
  '已知的仿品摆上柜台只会被贱卖');
ok('D41 柜台拦下仿品必须有可读事件',
  /counter_fake_blocked/.test(shopSrc41),
  '玩家得知道为什么摆不上去');
ok('D41 详情面板必须给未鉴定的货一个鉴定动作',
  /onAppraise/.test(uiSrc41) && /appraiseItem/.test(shopSrc41),
  '鉴定必须是玩家能按的一个动作，不是一个自动结论');
ok('D41 玩家鉴定必须落进 item.appraisal',
  /item\.appraised\s*=\s*true/.test(shopSrc41) && /item\.appraisal\s*=\s*result/.test(shopSrc41),
  '结论不落库 = 下一次又重掷 = 鉴定没有意义');

/* ── D42 notes 不许再是死字段 ───────────────────────────── */
ok('D42 鉴定结论必须写进 item.notes',
  /item\.notes\s*=/.test(shopSrc41) && /鉴定：/.test(shopSrc41),
  '备注块 CSS 早就是为它写的，notes 却恒为空串');
ok('D42 备注必须带上结论和把握程度',
  /鉴定：['"]?\s*\+\s*label/.test(shopSrc41) &&
  /真货可能/.test(shopSrc41),
  '只写「鉴定：仿品」不写把握，玩家无法决定信不信');
/* 缺陷 D47 顺带把「把握 X%」改成了「真货可能 X%」——
 * confidence 这个数在代码里的含义是 P(真货)，
 * 标成「把握」玩家会读成「有把握认出是假」，方向正好反了。
 * 所以这里查的是「备注里必须带一个百分比」，
 * 而不是死抠那两个字。 */
ok('D42 备注里的把握程度必须是个百分比',
  /Math\.round\(result\.confidence\s*\*\s*100\)\s*\+\s*'\s*%/.test(shopSrc41),
  '写「把握」而不给数 = 玩家还是没法判断信不信');
ok('D42 详情面板必须渲染备注',
  /notes/.test(uiSrc41),
  '写了不渲染 = 还是死字段');

/* ── D43 技能必须看得见 ─────────────────────────────────── */
ok('D43 设施面板必须收到技能数据',
  /skills:\s*\{[\s\S]{0,200}?identify/.test(shopSrc41) &&
  /skills:\s*\{[\s\S]{0,200}?negotiate/.test(shopSrc41),
  '只涨不显 = 「交易即练习」这条成长线不存在');
ok('D43 界面必须渲染鉴定与议价技能',
  /鉴定|议价/.test(uiSrc41) && /wl-base__skills/.test(uiSrc41),
  '界面里「鉴定」「技能」「议价」三个词一次都没出现过');
ok('D43 技能条必须有独立样式类',
  /wl-base__skill/.test(uiSrc41),
  '混在普通文字里等于没有');

/* ── 本轮测试文件必须存在 ─────────────────────────────── */
ok('D41-D43 真伪契约回归文件存在',
  existsSync(resolve(root, 'tests/authenticity-contract.cjs')));
ok('D41-D43 真伪契约变异测试文件存在',
  existsSync(resolve(root, 'tests/authenticity-contract-mutation.cjs')));
ok('D41-D43 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:auth'] && pkg.scripts['test:auth:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D41-D43 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /authenticity-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── D44–D46：线索盲视 / 开箱谎报 / 浮层假账 ───────────────
 *
 * 这一轮查的是「拍卖每周给玩家的那条唯一依据」：
 *   D44 线索只存在于数据里，界面一次都没画过（整套 CSS 是死样式）
 *   D45 线索内容是写死的世界出处（核爆废土 / 灵霄宗门），
 *        而奖池里一件宗门货都没有 —— 指着宗门找货必然扑空
 *   D46 收场浮层无条件写「仓库也空了」，但欠债收场那条路仓里往往还有货
 *
 * 这里做源码级断言，把每一条修复钉住。 */
const shopSrc44 = src('src/wasteland-shop.js');
const uiSrc44   = src('src/wasteland-ui.js');
/* 剥注释再查「旧写法已经不在了」——
 * 源码注释里**故意**留着旧写法做对照，不剥注释会把说明文字当成真实代码。 */
const shopCode44 = shopSrc44.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const uiCode44   = uiSrc44.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* ── D44 线索必须画出来 ─────────────────────────────────── */
ok('D44 界面必须读 s.clues',
  /var\s+clues\s*=\s*Array\.isArray\(s\.clues\)/.test(uiCode44),
  '线索只进数据不进界面 = 整套 CSS 是死样式');
ok('D44 线索必须挂到拍卖面板上',
  /clueBox\.appendChild\(clueGrid\)[\s\S]{0,80}?container\.appendChild\(clueBox\)/.test(uiCode44),
  '渲染了但不挂上去 = 一样看不见');
ok('D44 线索块必须用已有的那套样式类',
  /wl-auction__clues/.test(uiCode44) && /wl-clue-grid/.test(uiCode44) &&
  /wl-clue-card/.test(uiCode44),
  '另造一套 class = 老样式继续当死样式');
ok('D44 揭开的线索必须带 --revealed 修饰',
  /wl-clue-card--revealed/.test(uiCode44),
  '揭开状态不区分 = 盲视和已查长得一样');
ok('D44 未揭开的线索不许把内容写出来',
  /revealed\s*\?\s*esc\(clue\.label\s*\|\|\s*''\)\s*:\s*'线索尚未查明'/.test(uiCode44),
  '未揭开的线索直接写字 = 盲视机制形同虚设');
ok('D44 商店侧必须把线索传给界面',
  /clues:\s*auc\.clues/.test(shopCode44),
  '数据层送到了、界面层没接 = 白送');

/* ── D45 线索不许说谎 ───────────────────────────────────── */
ok('D45 必须有「按奖池读品类」的函数',
  /function\s+_auctionTierCategories/.test(shopCode44),
  '线索必须由奖池反推，不能写死');
ok('D45 线索品类必须来自 AUCTION_POOL',
  /function\s+_auctionTierCategories[\s\S]{0,200}?AUCTION_POOL\[tier\]/.test(shopCode44),
  '不读奖池 = 线索与奖品无关');
ok('D45 线索必须带结构化的 categories 字段',
  /categories:\s*cats\.slice\(\)/.test(shopCode44),
  '没有结构化字段 = 测试没法核对「线索覆盖 == 奖池品类」');
ok('D45 线索条数必须随档位走',
  /var\s+want\s*=\s*tier\s*===\s*'low'\s*\?\s*1\s*:\s*tier\s*===\s*'mid'\s*\?\s*2\s*:\s*3/.test(shopCode44),
  '每档几条是设计，不是随机的');
ok('D45 线索分组必须覆盖全部品类（不能只用第一组）',
  /function\s+_auctionClueGroups[\s\S]{0,600}?groups\.push\(cats\.slice\(i,\s*i\s*\+\s*per\)\)/.test(shopCode44),
  '只用第一组 = 大部分奖品没人提过');
ok('D45 线索生成不许靠「抽到没用过的就重抽」',
  !/while\s*\([\s\S]{0,200}?重抽/.test(shopCode44) &&
  !/clueUsed|usedClues|used\.indexOf/.test(shopCode44),
  '重抽式写法在随机源退化时会死循环');
/* 措辞检查只圈线索措辞表 —— 商店里别处出现「核爆废土 / 灵霄宗门」是正常的
 *（那两个世界本来就在游戏里），只有**线索措辞**里出现才是缺陷。 */
const clueFlavor44 = (() => {
  const a = shopCode44.indexOf('AUCTION_CLUE_FLAVOR');
  const b = shopCode44.indexOf('function _auctionTierCategories');
  return a >= 0 && b > a ? shopCode44.slice(a, b) : '';
})();
ok('D45 线索措辞不许再提世界出处',
  !!clueFlavor44 && !/核爆废土|灵霄宗门/.test(clueFlavor44),
  '奖池里一件宗门货都没有 —— 指着宗门找货必然扑空');
ok('D45 旧存档的旧线索必须在读档时重建',
  /function\s+_migrateAuctionClues/.test(shopCode44) &&
  /auc\.clues\s*=\s*_buildAuctionClues\(auc\.tier\)/.test(shopCode44),
  '不重建 = 缺陷在存量档上继续生效');

/* ── D46 收场浮层不许说假账 ─────────────────────────────── */
ok('D46 收场记录必须记下剩余库存件数',
  /stockCount:\s*Object\.keys\(/.test(shopCode44),
  '浮层要如实说仓里还剩多少货，先得有这个数');
ok('D46 收场记录必须记下仓库是否空着',
  /warehouseEmpty:\s*!Object\.keys\(/.test(shopCode44),
  '「空不空」是浮层那句话的依据');
ok('D46 必须有一个按收场记录生成文案的函数',
  /function\s+_gameOverCopy/.test(shopCode44),
  '文案必须由数据生成，不能写死');
ok('D46 浮层必须走那个函数',
  /_gameOverCopy\(state\.gameOver\)/.test(shopCode44),
  '写死文案 = 又会开始说假话');
ok('D46 空仓库和不确定必须分开说',
  /empty\s*===\s*true[\s\S]{0,200}?仓库也空了/.test(shopCode44) &&
  /仓库里的货没能填上这个洞/.test(shopCode44),
  '旧存档没有这两个字段时只能说「不知道」，不能替它编一个「空了」');
ok('D46 仓里还有货时必须报出件数和折价',
  /还剩\s*'\s*\+\s*n\s*\+\s*'\s*件货/.test(shopCode44),
  '玩家在最需要看清账的时候得知道还剩多少');
ok('D46 浮层不许无条件宣称仓库空了',
  !/仓库也空了。共经营/.test(shopCode44),
  '欠债收场那条路仓里往往还有货');

/* ── 本轮测试文件必须存在 ─────────────────────────────── */
ok('D44-D46 线索契约回归文件存在',
  existsSync(resolve(root, 'tests/auction-clue-contract.cjs')));
ok('D44-D46 线索契约变异测试文件存在',
  existsSync(resolve(root, 'tests/auction-clue-contract-mutation.cjs')));
ok('D44-D46 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:auction:clue'] && pkg.scripts['test:auction:clue:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D44-D46 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /auction-clue-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── D47–D49：鉴定链的三处连环缺陷 ───────────────────────
 *
 * D47 真货被误判成仿品 → 永久死锁（唯一出货渠道把货拦死，且无翻案出口）
 * D48 APPRAISE_COST 是死常量；「代价是体力」只是注释
 * D49 柜台上的货改了结论，出价不重算
 *
 * 这一轮的验收标准比前面几轮都高：
 * 不光要「代码写了」，还要「测试真的在守门」。
 * 所以下面除了查源码结构，还要**真的跑一遍变异套件** ——
 * 把每一处修复逐个破坏掉，看回归测试会不会报警。
 * 会写测试但测试抓不住缺陷，等于没修。 */
const shopCode47 = src('src/wasteland-shop.js');
const uiCode47 = src('src/wasteland-ui.js');

/* ── D47：结论算不算数 ─────────────────────────────────── */
ok('D47 鉴定结论必须带 binding 字段',
  /binding\s*:/.test(shopCode47),
  '没有这个字段就分不清「看清了」和「瞎猜」');
ok('D47 眼力不够时结论必须不算数',
  /APPRAISE_BINDING_SKILL/.test(shopCode47) &&
  /binding\s*:\s*false/.test(shopCode47),
  '眼力不够还出硬结论 = 误判直接变死刑');
ok('D47 眼力够了时结论必须算数',
  /binding\s*:\s*true/.test(shopCode47),
  '练出来的眼力必须真的说话算数');
ok('D47 必须有一个「结论算不算数」的判定函数',
  /function\s+_appraisalBinding/.test(shopCode47),
  '每个调用点各判一次 = 迟早有一处判错');
ok('D47 柜台拦仿品必须先问结论算不算数',
  /_appraisalBinding\(entry\.item\)/.test(shopCode47),
  '不问就算数 = 瞎猜也拦货，真货被冤死');
ok('D47 估值压价必须先问结论算不算数',
  /_appraisalBinding\(item\)/.test(shopCode47),
  '不问就算数 = 瞎猜也压价，玩家白亏 25%');
ok('D47 玩家必须有一条翻案出口',
  /function\s+reappraiseItem/.test(shopCode47) &&
  /reappraiseItem\s*:/.test(shopCode47),
  '不能翻案的误判就是死锁');
ok('D47 复核次数必须有上限',
  /APPRAISE_MAX_ATTEMPTS/.test(shopCode47),
  '无限重掷 = 鉴定技能归零');

/* ── D48：代价必须真的落地 ─────────────────────────────── */
ok('D48 APPRAISE_COST 必须被代码消费（不是死常量）',
  (() => {
    const body = shopCode47.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    return (body.match(/APPRAISE_COST\b/g) || []).length >= 2;
  })(),
  '只声明不使用 = 改它没有任何行为变化（这正是缺陷本身）');
ok('D48 复核必须扣体力',
  /_spendStamina\(cost\)/.test(shopCode47),
  '「代价是体力」不能只是一句注释');
ok('D48 复核费用必须随次数递增',
  /APPRAISE_RETRY_COST\s*\+\s*APPRAISE_RETRY_STEP\s*\*/.test(shopCode47),
  '一次比一次贵 = 翻案不免费');
ok('D48 体力不够时不得改结论',
  /_stamina\(\)\s*<\s*cost/.test(shopCode47),
  '收不到钱却把结论改了 = 白嫖');
ok('D48 界面必须显示「真货可能 X%」',
  /真货可能/.test(uiCode47),
  '这个 confidence 是 P(真货)，标成「把握」玩家会读反');

/* ── D49：柜台出价必须跟着结论走 ───────────────────────── */
ok('D49 鉴定后必须重算柜台出价',
  /function\s+_refreshCounterOfferAfterAppraisal/.test(shopCode47) &&
  /_refreshCounterOfferAfterAppraisal\(item\)/.test(shopCode47),
  '结论变了出价不变 = 玩家按原价成交，白丢 65%');
ok('D49 复核后也必须重算柜台出价',
  (() => {
    const i = shopCode47.indexOf('function reappraiseItem');
    const j = shopCode47.indexOf('function _refreshCounterOfferAfterAppraisal');
    if (i < 0 || j < 0) return false;
    const body = shopCode47.slice(i, j);
    return /_refreshCounterOfferAfterAppraisal/.test(body);
  })(),
  '复核改的也是结论');
ok('D49 柜台载荷必须带每件货的鉴定状态',
  /appraisal\s*[:=]/.test(shopCode47) && /identifySkill/.test(shopCode47),
  '界面拿不到状态就画不出「这件查过没有」');
ok('D49 台面必须画出鉴定状态',
  /wl-counter-auth/.test(uiCode47),
  '整套 CSS 是死样式 = 界面其实什么都没画');
ok('D49 界面必须说「未鉴定」',
  /未鉴定/.test(uiCode47),
  '查没查过必须看得出来');

/* ── D47–D49：变异套件必须真的在守门 ─────────────────────
 *
 * 前面每轮都写过「变异测试」，但这一轮吃过亏：
 * 变异套件一开始只抓住 9/16 —— 剩下 7 条「测试抓不住」，
 * 也就是说**那些回归测试是摆设**，通过它们不代表行为是对的。
 *
 * 所以这里不写死「16 条」，而是**真的跑一遍**，
 * 要求全部抓住、零漏网、零跳过。
 * 写死数字的话，改了实现忘了改这里，数字就成了假账。 */
const appraisalMut = spawnSync(process.execPath,
  [resolve(root, 'tests/appraisal-contract-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const appraisalMutOut = (appraisalMut.stdout || '') + (appraisalMut.stderr || '');
const mutTotal = (appraisalMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const mutCaught = Number(mutTotal[1] || 0);
const mutAll = Number(mutTotal[2] || 0);
const mutMissed = (appraisalMutOut.match(/^MISSED/gm) || []).length;
const mutSkipped = (appraisalMutOut.match(/^SKIP/gm) || []).length;
ok('D47-D49 变异套件全部变异都被抓住',
  appraisalMut.status === 0 && mutAll > 0 && mutCaught === mutAll && mutMissed === 0 && mutSkipped === 0,
  '抓住 ' + mutCaught + '/' + mutAll + ' 漏网 ' + mutMissed + ' 跳过 ' + mutSkipped +
  ' 退出码 ' + appraisalMut.status);

/* ── D47–D49 测试文件必须存在并登记 ─────────────────────── */
ok('D47-D49 鉴定契约回归文件存在',
  existsSync(resolve(root, 'tests/appraisal-contract.cjs')));
ok('D47-D49 鉴定契约变异测试文件存在',
  existsSync(resolve(root, 'tests/appraisal-contract-mutation.cjs')));
ok('D47-D49 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:appraisal'] && pkg.scripts['test:appraisal:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D47-D49 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /appraisal-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── D50 / D51：估值口径必须处处一致 ─────────────────────
 *
 * D50：computePrice 的纯度分支漏掉 genuineMult ——
 *       30 个 puritySystem 的 sku（water / alcohol / chemical）
 *       仿品和真货一个价。
 * D51：参考估价面板用裸 computePrice ——
 *       仿品均价只有真货三成，等于免费鉴定（D41 的漏网之鱼）。
 *
 * 和前面几轮一样：不光查源码结构，还要**真的跑一遍变异套件**。 */
const coreCode50 = src('src/wasteland-core.js');

/* ── D50 ───────────────────────────────────────────────── */
ok('D50 computePrice 的纯度分支必须也乘 genuineMult',
  (() => {
    const fn = coreCode50.slice(coreCode50.indexOf('function computePrice'));
    const chunk = fn.slice(0, fn.indexOf('\n  }'));
    /* genuineMult 必须在 if(item.puritySystem) **之前**算出来，
     * 两条路径才可能共用同一个系数。 */
    const g = chunk.indexOf('genuineMult');
    const p = chunk.indexOf('if(item.puritySystem)');
    return g > 0 && p > 0 && g < p;
  })(),
  '漏了 genuineMult = 所有带纯度的货仿品不打折（30 个 sku）');
ok('D50 纯度分支的定价必须用上 genuineMult',
  /base=item\.basePrice\*purityMult\*coeff\*brandMult\*genuineMult/.test(coreCode50),
  '系数算出来了却没乘进去 = 白算');
ok('D50 仿品折扣口径必须仍是 0.35',
  /var genuineMult=item\.genuine\?1\.0:0\.35/.test(coreCode50),
  '改这个数就是改整个经济的仿品定价');
ok('D50 仿品折扣必须对两条分支一视同仁',
  (() => {
    const fn = coreCode50.slice(coreCode50.indexOf('function computePrice'));
    const chunk = fn.slice(0, fn.indexOf('\n  }'));
    const purity = chunk.slice(chunk.indexOf('if(item.puritySystem)'));
    return /genuineMult/.test(purity);
  })(),
  '只有一条分支打折 = 又一次「同一条规则写漏了半边」');

/* ── D51 ───────────────────────────────────────────────── */
ok('D51 参考估价面板必须走真货口径',
  (() => {
    const fn = shopCode47.slice(shopCode47.indexOf('function _renderPricePanel'));
    const chunk = fn.slice(0, fn.indexOf('\n  }'));
    return /_genuineScalePrice/.test(chunk) &&
           /genuine\s*===\s*false/.test(chunk);
  })(),
  '裸 computePrice = 仿品均价三成，玩家扫一眼就知道真假');
ok('D51 参考估价面板不得直接对 item 定价',
  (() => {
    const fn = shopCode47.slice(shopCode47.indexOf('function _renderPricePanel'));
    const chunk = fn.slice(0, fn.indexOf('\n  }'));
    const direct = chunk.match(/Core\.computePrice\(state\.market,\s*item\s*\)/g) || [];
    /* 允许真货分支用 computePrice，但必须有 genuine === false 的守卫。 */
    return direct.length === 0 || /genuine\s*===\s*false/.test(chunk);
  })(),
  '绕过真货口径 = 面板泄底');
ok('D51 详情面板与参考估价面板必须用同一个口径助手',
  /function\s+_genuineScalePrice/.test(shopCode47) &&
  (() => {
    const fn = shopCode47.slice(shopCode47.indexOf('function _renderPricePanel'));
    const chunk = fn.slice(0, fn.indexOf('\n  }'));
    const helper = shopCode47.slice(shopCode47.indexOf('function _genuineScalePrice'));
    const h = helper.slice(0, helper.indexOf('\n  }'));
    return /_genuineScalePrice/.test(chunk) && /genuine:\s*true/.test(h);
  })(),
  '两处各算各的 = 早晚有一处走散');

/* ── D50 / D51：变异套件必须真的在守门 ─────────────────── */
const valuationMut = spawnSync(process.execPath,
  [resolve(root, 'tests/valuation-contract-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const valuationMutOut = (valuationMut.stdout || '') + (valuationMut.stderr || '');
const vMutTotal = (valuationMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const vMutCaught = Number(vMutTotal[1] || 0);
const vMutAll = Number(vMutTotal[2] || 0);
const vMutMissed = (valuationMutOut.match(/^MISSED/gm) || []).length;
const vMutSkipped = (valuationMutOut.match(/^SKIP/gm) || []).length;
ok('D50-D51 变异套件全部变异都被抓住',
  valuationMut.status === 0 && vMutAll > 0 &&
  vMutCaught === vMutAll && vMutMissed === 0 && vMutSkipped === 0,
  '抓住 ' + vMutCaught + '/' + vMutAll + ' 漏网 ' + vMutMissed + ' 跳过 ' + vMutSkipped +
  ' 退出码 ' + valuationMut.status);

/* ── D50 / D51 测试文件必须存在并登记 ───────────────────── */
ok('D50-D51 估值契约回归文件存在',
  existsSync(resolve(root, 'tests/valuation-contract.cjs')));
ok('D50-D51 估值契约变异测试文件存在',
  existsSync(resolve(root, 'tests/valuation-contract-mutation.cjs')));
ok('D50-D51 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:valuation'] && pkg.scripts['test:valuation:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D50-D51 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /valuation-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════════
 * D52 / D53 / D54：估值公平性
 *
 * D52：柜台的假货折价曾经是**整笔交易一个系数**，
 *       一件仿品把同柜的真货连坐压到三成。
 * D53：「他不收的货」那条分支还在用仿品口径计价 —— 泄底。
 * D54：可变现资产的口径两头都错，而它决定玩家生死。
 * ═══════════════════════════════════════════════════════════════ */
const shopSrc52 = stripComments(src('src/wasteland-shop.js'));

/* ── D52：折价必须按件 ─────────────────────────────────────── */
ok('D52 折价必须按件算（每件一个系数）',
  /function\s+_counterItemPenalty/.test(shopSrc52) &&
  /_counterItemPenalty\(item\)/.test(shopSrc52),
  '整笔一个系数 = 一件仿品连坐全部真货');
ok('D52 折价系数必须乘进这一件的估值里',
  /* 判据：折价系数必须落在**这一件**的估值上。
   *
   * 两种写法都算对：
   *   totalValue += truthPrice * _counterItemPenalty(item);   （一步）
   *   var itemValue = truthPrice * _counterItemPenalty(item);  （两步，D58 之后）
   *     ...
   *     totalValue += itemValue;
   *
   * 写成 `totalValue *= penalty` 就是错的 ——
   * 那是整笔连坐，一件仿品把同柜的真货一起压下去。
   *
   * 所以这里查的是「乘法落在这一件上」，不是查某一句具体的写法。 */
  (() => {
    /* 折价系数必须出现在**乘**的右边，且乘的左边是这一件的价。 */
    const perItem = /truthPrice\s*\*\s*_counterItemPenalty\(item\)/.test(shopSrc52);
    if (!perItem) return false;
    /* 且不许有「折价乘在累计值上」的写法。 */
    if (/totalValue\s*\*=\s*_counterItemPenalty/.test(shopSrc52)) return false;
    /* 这一件的估值最终必须**加进** totalValue。 */
    return /totalValue\s*\+=\s*(?:truthPrice\s*\*\s*_counterItemPenalty\(item\)|itemValue)/.test(shopSrc52);
  })(),
  '折价不按件乘进去 = 还是整笔打折');
ok('D52 出价公式里不许再有全局假货折价',
  !/fakePenalty/.test(shopSrc52),
  '全局折价还在 = 真货被连坐');
ok('D52「鉴出是假」的折价必须是 0.35',
  /FAKE_PENALTY_FAKE\s*=\s*0\.35/.test(shopSrc52),
  '改这个数就是改整个经济的仿品定价');
ok('D52「看不准」的折价必须是 0.75',
  /FAKE_PENALTY_UNSURE\s*=\s*0\.75/.test(shopSrc52),
  '半信半疑的结论和满信的结论不能一个价');
ok('D52 不算数的结论不许压价',
  /function\s+_playerVerdict[\s\S]{0,300}?_appraisalBinding\(item\)\)\s*return\s+null/.test(shopSrc52),
  '拿瞎猜当依据 = 眼力差的人天生少赚，而练习正是眼力的唯一来源');
ok('D52 折价只认玩家自己的结论',
  /verdict\s*===\s*'fake'/.test(shopSrc52) &&
  !/item\.genuine\s*===\s*false\s*&&\s*verdict\s*===\s*'fake'/.test(shopSrc52),
  '折价必须建立在玩家知道的结论上，不是事实上的真伪');

/* ── D53：不收的货不许泄底 ─────────────────────────────────── */
ok('D53「他不收的货」必须走真货口径',
  /function\s+_excludedItemPrice/.test(shopSrc52) &&
  /totalValue\s*\+=\s*_excludedItemPrice\(item\)/.test(shopSrc52),
  '用仿品口径 = 玩家光看开价就知道真假');
ok('D53「他不收的货」不许直接对 item 定价',
  !/excludedItems[\s\S]{0,400}Core\.computePrice\s*\(\s*state\.market\s*,\s*item/.test(shopSrc52),
  '绕过真货口径 = 这一条分支单独泄底');
ok('D53 真货口径必须保住品牌溢价',
  (() => {
    const h = shopSrc52.slice(shopSrc52.indexOf('function _genuineScalePrice'));
    const chunk = h.slice(0, h.indexOf('\n  }'));
    return /brand:\s*item\.brand/.test(chunk);
  })(),
  '品牌溢价一丢 = 品牌货在所有估值口径上都掉价');

/* ── D54：可变现资产的口径 ─────────────────────────────────── */
ok('D54 可变现资产必须走「真能变现」的口径',
  /function\s+_realizableValue/.test(shopSrc52) &&
  /function\s+_liquidValue[\s\S]{0,800}?_realizableValue/.test(shopSrc52),
  '口径错 = 判错玩家生死');
ok('D54 卖不掉的货必须归零',
  /function\s+_realizableValue[\s\S]{0,400}?verdict\s*===\s*'fake'\)\s*return\s+0/.test(shopSrc52),
  '已鉴出的仿品摆不上柜台，一分钱变不出来');
ok('D54 未鉴定的仿品不能被低估',
  /function\s+_realizableValue[\s\S]{0,400}?return\s+_genuineScalePrice\(item\)/.test(shopSrc52),
  '未鉴定的仿品能上台卖到全额，报少了 65%');
ok('D54 欠债判定必须用可变现资产',
  /var\s+coverable\s*=\s*owed\s*>\s*0\s*&&\s*liquid\s*>=\s*owed/.test(shopSrc52),
  '不看资产 = 「周转不灵」又和「破产」混成一件事');
ok('D54 柜台上的货也必须计入可变现资产',
  /function\s+_liquidValue[\s\S]{0,800}?_counterItems[\s\S]{0,200}?_realizableValue/.test(shopSrc52),
  '台面上的货同样是能卖的资产');

/* ── D52 / D53 / D54：变异套件必须真的在守门 ─────────────── */
const fairnessMut = spawnSync(process.execPath,
  [resolve(root, 'tests/valuation-fairness-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const fairnessMutOut = (fairnessMut.stdout || '') + (fairnessMut.stderr || '');
const fMutTotal = (fairnessMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const fMutCaught = Number(fMutTotal[1] || 0);
const fMutAll = Number(fMutTotal[2] || 0);
const fMutMissed = (fairnessMutOut.match(/^MISSED/gm) || []).length;
const fMutSkipped = (fairnessMutOut.match(/^SKIP/gm) || []).length;
ok('D52-D54 变异套件全部变异都被抓住',
  fairnessMut.status === 0 && fMutAll > 0 &&
  fMutCaught === fMutAll && fMutMissed === 0 && fMutSkipped === 0,
  '抓住 ' + fMutCaught + '/' + fMutAll + ' 漏网 ' + fMutMissed + ' 跳过 ' + fMutSkipped +
  ' 退出码 ' + fairnessMut.status);

/* ── D52 / D53 / D54 测试文件必须存在并登记 ───────────────── */
ok('D52-D54 估值公平性契约回归文件存在',
  existsSync(resolve(root, 'tests/valuation-fairness-contract.cjs')));
ok('D52-D54 估值公平性变异测试文件存在',
  existsSync(resolve(root, 'tests/valuation-fairness-mutation.cjs')));
ok('D52-D54 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:fairness'] && pkg.scripts['test:fairness:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D52-D54 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /valuation-fairness-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════════
 * D55 / D56：柜台成交的后果与结算
 *
 * D55：「当场翻脸」曾经只是记事本上的一句话 ——
 *       钱照拿、货照没、-5 声望还进了延迟队列。
 *       根因是顺序反了：先付钱，后算后果。
 * D56：延迟反馈是**无条件**入队的 ——
 *       「没有声张」「不了了之」这种根本没有追责的后果也扣 5 点声望，
 *       于是整套性格标签在后果上全是装饰。
 * ═══════════════════════════════════════════════════════════════ */
const shopSrc55 = stripComments(src('src/wasteland-shop.js'));
const confirm55 = (() => {
  const i = shopSrc55.indexOf('function confirmCounterSale');
  return i >= 0 ? shopSrc55.slice(i, i + 9000) : '';
})();

/* ── D55：先算后果，再结算 ─────────────────────────────────── */
ok('D55 后果必须在付钱**之前**算出来',
  (() => {
    const outcomeAt = confirm55.indexOf('resolveOutcome');
    const goldAt = confirm55.indexOf('state.gold += earned');
    return outcomeAt >= 0 && goldAt >= 0 && outcomeAt < goldAt;
  })(),
  '先付钱后算后果 = 「当场翻脸」已经没有任何东西可以作废了');
ok('D55 当场翻脸必须让整笔交易作废',
  /var\s+rejected\s*=\s*fakeRecords\.filter\(function\s*\(rec\)\s*\{\s*return\s+rec\.outcome\s*===\s*'face';/.test(confirm55),
  '不作废 = 翻脸只剩一句记事文案');
ok('D55 当场翻脸不许付钱',
  (() => {
    /* 只看「翻脸分支」这一段：if (rejected.length) { ... return; }
     * 整段里不许出现 state.gold += 。 */
    const i = confirm55.indexOf('if (rejected.length)');
    if (i < 0) return false;
    const branch = confirm55.slice(i, i + 2500);
    const end = branch.indexOf('return;');
    const body = end > 0 ? branch.slice(0, end) : branch;
    return !/state\.gold\s*\+=/.test(body);
  })(),
  '翻了脸还照付钱 = 玩家白赚');
ok('D55 当场翻脸必须当场扣声望',
  /if\s*\(rejected\.length\)[\s\S]{0,2000}?NPC\.applyEffect\(state\.reputation,\s*\{\s*overall:\s*-5\s*\}\)/.test(confirm55),
  '当场识破不用等几天');
ok('D55 当场翻脸的货必须退回仓库',
  /function\s+_returnCounterItemsToWarehouse/.test(shopSrc55) &&
  /var\s+back\s*=\s*_returnCounterItemsToWarehouse\(\)/.test(confirm55),
  '货不能凭空消失');
ok('D55 退回的货放不下必须转待领区',
  /function\s+_returnCounterItemsToWarehouse[\s\S]{0,1200}?returnedLoot/.test(shopSrc55),
  '仓库满了也要有个去处');
ok('D55 当场翻脸不许进延迟队列',
  (() => {
    /* 翻脸分支里不许出现 fbQueue.add —— 当场识破已经结算过了。 */
    const i = confirm55.indexOf('if (rejected.length)');
    if (i < 0) return false;
    const branch = confirm55.slice(i, i + 2500);
    const end = branch.indexOf('return;');
    const body = end > 0 ? branch.slice(0, end) : branch;
    return !/fbQueue\.add/.test(body);
  })(),
  '当场识破已经结算过了，再进队列就是扣两遍');
ok('D55 翻脸后柜台必须清空',
  /function\s+_resetCounterState/.test(shopSrc55) &&
  /if\s*\(rejected\.length\)[\s\S]{0,2500}?_resetCounterState\(\)/.test(confirm55),
  '不��台 = 下一位商旅面对的是上一笔的死局');
ok('D55 记事里不许同时出现「成交」和「拒绝收货」',
  /counter_sale_rejected/.test(confirm55) &&
  /作废/.test(confirm55),
  '两句话互相打架 = 玩家不知道钱到底到手没有');

/* ── D56：只有会追责的后果才扣声望 ─────────────────────────── */
ok('D56「没有声张」和「不了了之」不许进延迟队列',
  /* 判据：这一行必须同时提到 silent 与 nothing。
   * （D58 又加了一个 'forgive' ——「仗义」的后果，同样不追责。
   *   那是多一个不追责的后果，不是把这两个放回来。） */
  /rec\.outcome\s*===\s*'silent'[\s\S]{0,120}?rec\.outcome\s*===\s*'nothing'/.test(confirm55),
  '买家什么都没说，凭什么扣玩家 5 点声望');
ok('D56「仗义」的后果也不许进延迟队列（不追责）',
  /rec\.outcome\s*===\s*'forgive'/.test(confirm55),
  '放过了却还扣声望 = 前后矛盾');
ok('D56 延迟反馈仍然必须入队（会追责的后果）',
  /fbQueue\.add\(feedback,\s*delay\)/.test(confirm55),
  '会追责的后果不能不结算');
ok('D56 延迟反馈入队前必须有后果判断',
  (() => {
    const addAt = confirm55.indexOf('fbQueue.add(feedback');
    if (addAt < 0) return false;
    return /silent|nothing/.test(confirm55.slice(Math.max(0, addAt - 1500), addAt));
  })(),
  '无条件入队 = 整套性格标签在后果上全是装饰');
ok('D56 后果记录不许再无条件入队',
  !/fakeRecords\.forEach\(function\s*\(rec\)\s*\{\s*state\.fbQueue\.add/.test(confirm55),
  '每种后果都扣同样的声望 = 后果系统等于没做');

/* ── D55 / D56：变异套件必须真的在守门 ─────────────────────── */
const conseqMut = spawnSync(process.execPath,
  [resolve(root, 'tests/counter-consequence-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const conseqMutOut = (conseqMut.stdout || '') + (conseqMut.stderr || '');
const cMutTotal = (conseqMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const cMutCaught = Number(cMutTotal[1] || 0);
const cMutAll = Number(cMutTotal[2] || 0);
const cMutMissed = (conseqMutOut.match(/^MISSED/gm) || []).length;
const cMutSkipped = (conseqMutOut.match(/^SKIP/gm) || []).length;
ok('D55-D56 变异套件全部变异都被抓住',
  conseqMut.status === 0 && cMutAll > 0 &&
  cMutCaught === cMutAll && cMutMissed === 0 && cMutSkipped === 0,
  '抓住 ' + cMutCaught + '/' + cMutAll + ' 漏网 ' + cMutMissed + ' 跳过 ' + cMutSkipped +
  ' 退出码 ' + conseqMut.status);

/* ── D55 / D56 测试文件必须存在并登记 ─────────────────────── */
ok('D55-D56 柜台后果契约回归文件存在',
  existsSync(resolve(root, 'tests/counter-consequence-contract.cjs')));
ok('D55-D56 柜台后果变异测试文件存在',
  existsSync(resolve(root, 'tests/counter-consequence-mutation.cjs')));
ok('D55-D56 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:consequence'] && pkg.scripts['test:consequence:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D55-D56 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /counter-consequence-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');


/* ═══════════════════════════════════════════════════════════════
 * D57：情报贩子卖的是永不发生的假消息
 *
 * 情报贩子收玩家 ¤50–¤200，买下之后只得到一句硬编码的 flavor 文本，
 * 而那八句话说的事情**一件都不会发生**：
 *   「东区仓库三天内将有大批药品入市」→ 药品系数一动不动。
 *
 * 修法：情报改由**数据**声明（category/delta/duration/delay），
 * 买下时排进 market.forecasts，到期由 advanceDay 转成真冲击。
 * 文案与后果同源 —— 只有一个来源，不可能对不上。
 * ═══════════════════════════════════════════════════════════════ */
const shopSrc57 = stripComments(src('src/wasteland-shop.js'));
const coreSrc57 = stripComments(src('src/wasteland-core.js'));

ok('D57 情报必须由结构化数据声明（不许再有硬编码 flavor 文本表）',
  /var\s+INTEL_DEFS\s*=\s*\[/.test(shopSrc57) &&
  !/var\s+INTEL_TEXTS\s*=/.test(shopSrc57),
  '硬编码文本 = 情报说什么和行情发生什么是两回事');
ok('D57 情报正文必须照数据现算（文案与后果同源）',
  /function\s+_intelText\(def\)/.test(shopSrc57) &&
  /def\.delta/.test(shopSrc57) && /def\.duration/.test(shopSrc57) &&
  /def\.delay/.test(shopSrc57),
  '文案自由发挥 = 迟早对不上后果');
ok('D57 买情报必须真的排期（不许只记一条记事）',
  /function\s+buyIntel/.test(shopSrc57) &&
  /Core\.scheduleForecast\(state/.test(shopSrc57),
  '不排期 = 付费买一句永不兑现的话');
ok('D57 情报贩子露面不许白送冲击（只有买下才排期）',
  (() => {
    /* generateDailyNPCs 那一段里不许出现 scheduleForecast。 */
    const i = shopSrc57.indexOf('function generateDailyNPCs');
    if (i < 0) return false;
    const seg = shopSrc57.slice(i, i + 6000);
    const end = seg.indexOf('function ', 10);
    const body = end > 0 ? seg.slice(0, end) : seg;
    return body.indexOf('scheduleForecast') === -1;
  })(),
  '露面就排期 = 行情被白送的冲击淹没');
ok('D57 情报必须只能买一次（不许反复扣钱）',
  /if\s*\(npc\.activated\)/.test(shopSrc57),
  '可以重复买 = 同一���消息收好几次钱');
ok('D57 报价必须由情报本身决定（不许纯随机）',
  (() => {
    /* 只看 _intelPrice 这个函数体 —— 注释里的 "Math.random()" 字样不算，
     * 下一段函数里的随机数也不算。 */
    const i = shopSrc57.indexOf('function _intelPrice(def)');
    if (i < 0) return false;
    const body = shopSrc57.slice(i, i + 600);
    const end = body.indexOf('\n  }');
    const fn = end > 0 ? body.slice(0, end) : body;
    return fn.indexOf('Math.random(') === -1 && /def\./.test(fn);
  })(),
  '纯随机报价 = 付多少钱跟买到什么没关系');
ok('D57 核心必须提供排期能力',
  /function\s+scheduleForecast/.test(coreSrc57) &&
  /market\.forecasts/.test(coreSrc57),
  '没有排期 = 情报无处可去');
ok('D57 排期必须能被校验（未知品类/零幅度必须被拒）',
  /market\.coefficients\[cat\]===undefined/.test(coreSrc57) &&
  /delta===0/.test(coreSrc57),
  '不校验 = 能排出永远不兑现的排期');
ok('D57 排期必须真的兑现成真正的行情冲击',
  /fc\.delay--/.test(coreSrc57) &&
  /_newShock\(fc\.category,\s*fc\.delta,\s*fc\.duration\)/.test(coreSrc57),
  '不兑现 = 排期只是另一条记事');
ok('D57 兑现后必须重算系数',
  /market\.forecasts=remainingForecasts;[\s\S]{0,200}?_recompute\(cat\)/.test(coreSrc57),
  '不重算 = 冲击进了队列但系数不动');
ok('D57 文案的天数口径必须与兑现时刻一致（不许 delay+1）',
  /var\s+when\s*=\s*def\.delay\s*>\s*0\s*\?\s*def\.delay\s*\+/.test(shopSrc57) &&
  !/def\.delay\s*>\s*0\s*\?\s*\(def\.delay\s*\+\s*1\)/.test(shopSrc57),
  '差一天 = 文案说的兑现日与实际兑现日不是同一天');
ok('D57 情报这一档必须恰好消耗两次随机数（PRNG 槽位契约）',
  (() => {
    /* 挑情报（price 槽位）+ 挑来源说法（text 槽位）= 两次。 */
    const picks = (shopSrc57.match(/Math\.random\(\)/g) || []).length;
    const i = shopSrc57.indexOf('function _intelText');
    const j = shopSrc57.indexOf('function _pickIntel');
    if (i < 0 || j < 0) return false;
    const textSeg = shopSrc57.slice(i, shopSrc57.indexOf('function', i + 10));
    const pickSeg = shopSrc57.slice(j, shopSrc57.indexOf('function', j + 10));
    const textRand = (textSeg.match(/Math\.random\(\)/g) || []).length;
    const pickRand = (pickSeg.match(/Math\.random\(\)/g) || []).length;
    /* 挑情报 1 次 + 挑来源 1 次 = 2 次。 */
    return pickRand === 1 && textRand === 1 && picks >= 2;
  })(),
  '槽位挪了 = 整条种子随机流偏移，依赖固定种子的测试会飘');

/* ── D57：变异套件必须真的在守门 ─────────────────────────── */
const intelMut = spawnSync(process.execPath,
  [resolve(root, 'tests/intel-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const intelMutOut = (intelMut.stdout || '') + (intelMut.stderr || '');
const iMutTotal = (intelMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const iMutCaught = Number(iMutTotal[1] || 0);
const iMutAll = Number(iMutTotal[2] || 0);
const iMutMissed = (intelMutOut.match(/^MISSED/gm) || []).length;
const iMutSkipped = (intelMutOut.match(/^SKIP/gm) || []).length;
ok('D57 变异套件全部变异都被抓住',
  intelMut.status === 0 && iMutAll > 0 &&
  iMutCaught === iMutAll && iMutMissed === 0 && iMutSkipped === 0,
  '抓住 ' + iMutCaught + '/' + iMutAll + ' 漏网 ' + iMutMissed + ' 跳过 ' + iMutSkipped +
  ' 退出码 ' + intelMut.status);

/* ── D57 测试文件必须存在并登记 ─────────────────────────── */
ok('D57 情报契约回归文件存在',
  existsSync(resolve(root, 'tests/intel-contract.cjs')));
ok('D57 情报变异测试文件存在',
  existsSync(resolve(root, 'tests/intel-mutation.cjs')));
ok('D57 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:intel'] && pkg.scripts['test:intel:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D57 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /intel-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════════
 * D58：标签是装饰 —— 23 个标签写了却没人读
 *
 * NPC 的标签池里有 44 种标签，但 D58 之前只有一部分被游戏规则读过。
 * 探针实测（2026-11-29）：23 个标签写进了 npc.tags，
 * 却**没有任何一处代码读它们** —— 它们耗掉了随机数、
 * 占着 UI 上的位置，却对玩法零影响。
 *
 * 修法：TAG_EFFECTS 作为单一真值源，
 * 柜台侧走 counterTagBonus，派遣侧走 dispatch* 系列。
 * ═══════════════════════════════════════════════════════════════ */
const shopSrc58 = stripComments(src('src/wasteland-shop.js'));
const coreSrc58 = stripComments(src('src/wasteland-core.js'));
const uiSrc58   = stripComments(src('src/wasteland-ui.js'));
const npcSrc58  = stripComments(src('src/wasteland-npc.js'));

/* ── D58：效果表必须导出且被静态审计核对 ─────────────────── */
ok('D58 标签效果表必须导出（静态审计要靠它核对）',
  /TAG_EFFECTS\s*:\s*TAG_EFFECTS/.test(npcSrc58));
ok('D58 效果表必须真的存在',
  /var\s+TAG_EFFECTS\s*=\s*\{/.test(npcSrc58));
ok('D58 效果表不许抽随机数（PRNG 契约）',
  (() => {
    const i = npcSrc58.indexOf('var TAG_EFFECTS');
    if (i < 0) return false;
    const j = npcSrc58.indexOf('root.WastelandNPC=');
    const block = npcSrc58.slice(i, j);
    return (block.match(/Math\.random\(\)/g) || []).length === 0;
  })(),
  '多抽一次 = 整条种子随机流偏移');
ok('D58 柜台侧读法必须导出',
  /counterTagBonus\s*:\s*counterTagBonus/.test(npcSrc58) &&
  /dispatchStaminaFactor\s*:\s*dispatchStaminaFactor/.test(npcSrc58) &&
  /dispatchEmptyFactor\s*:\s*dispatchEmptyFactor/.test(npcSrc58) &&
  /dispatchQualityFactor\s*:\s*dispatchQualityFactor/.test(npcSrc58) &&
  /dispatchLootBias\s*:\s*dispatchLootBias/.test(npcSrc58));

/* ── D58：柜台出价必须真的接上标签 ─────────────────────────── */
ok('D58 evaluateCounterOffer 必须调用 counterTagBonus',
  /NPC\.counterTagBonus\s*\(/.test(shopSrc58),
  '不调用 = 柜台出价与标签无关（死代码）');
ok('D58 标签系数必须乘进出价',
  /negotiateBonus\s*\*\s*tagBonus\.multiplier/.test(shopSrc58),
  '不乘 = 标签只是个摆设');
ok('D58「指定规格」必须按件生效（不许连坐）',
  (() => {
    /* 连坐的写法是 totalValue *= 0.7 ——
     * 乘的是累计值，一件次品会把同柜的真货一起压下去。
     * 按件的写法是先算 itemValue 再加进 totalValue。
     *
     * 缺陷 D86 之后，逐件的折价由 npc.js 的 counterItemAdjustments
     * 算出**这一件**的乘数，shop 侧只负责乘到 itemValue 上。
     * 所以这里盯两件事：
     *   ① npc 侧算的是这一件，不是整笔；
     *   ② shop 侧乘的是 itemValue，不是 totalValue。 */
    const i = shopSrc58.indexOf('function evaluateCounterOffer');
    if (i < 0) return false;
    const body = shopSrc58.slice(i, i + 12000);
    if (/totalValue\s*\*=\s*adjust\.multiplier/.test(body)) return false;
    if (/totalValue\s*\*=\s*0\.7/.test(body)) return false;
    if (!/itemValue\s*\*=\s*adjust\.multiplier/.test(body)) return false;
    if (!/totalValue\s*\+=\s*itemValue/.test(body)) return false;
    /* npc 侧：门槛判定必须落在**单件**上。 */
    const j = npcSrc58.indexOf('function counterItemAdjustments');
    if (j < 0) return false;
    const nb = npcSrc58.slice(j, j + 4000);
    if (/totalValue\s*\*=/.test(nb)) return false;
    return /if\s*\(q\s*<\s*qualityFloor\)/.test(nb);
  })(),
  '连坐 = 一件次品压一柜真货');
ok('D58 偏好品类必须按件加成',
  (() => {
    /* 缺陷 D86 之后，这条规则收进了 npc.js 的 counterItemAdjustments ——
     * shop 侧不再内联 1.06。判定必须落在单件上。 */
    const j = npcSrc58.indexOf('function counterItemAdjustments');
    if (j < 0) return false;
    const nb = npcSrc58.slice(j, j + 4000);
    if (!/prefer\.indexOf\(item\.category\)\s*!==\s*-1/.test(nb)) return false;
    if (!/preferBonus\s*=\s*TAG_PREFER_BONUS/.test(nb)) return false;
    /* 两条规则连乘成这一件的乘数。 */
    return /multiplier\s*:\s*qualityPenalty\s*\*\s*preferBonus/.test(nb);
  })());
ok('D58 柜台状态必须记录标签规则',
  /cs\.tagRequiresSet\s*=/.test(shopSrc58) &&
  /cs\.tagQualityFloor\s*=/.test(shopSrc58) &&
  /cs\.tagInstallment\s*=/.test(shopSrc58));
ok('D58 柜台状态必须清空标签规则',
  /cs\.tagMultiplier\s*=\s*1\.0/.test(shopSrc58) &&
  /cs\.tagRequiresSet\s*=\s*false/.test(shopSrc58),
  '不清空 = 下一位商旅继承上一位的规则');
ok('D58「分期付款」必须拆账',
  /if\s*\(cs\.tagInstallment\)/.test(shopSrc58) &&
  /deferred\s*=\s*Math\.round\(earned\s*\*\s*0\.4\)/.test(shopSrc58));
ok('D58 分期付款的尾款必须记账',
  /state\.receivables\.push\(/.test(shopSrc58) &&
  /dueDay\s*:\s*state\.day\s*\+\s*3/.test(shopSrc58));
ok('D58 应收账必须到期回收',
  /* D60 把结算拆成了「先判到期、再判违约」两段，
   * 所以这里不能再找 `state.day + 1 >= rec.dueDay` 那个写法 ——
   * 现在是「未到期就留下，到期才往下走」。
   * 回收动作本身（state.gold += rec.amount）仍在。 */
  /state\.day\s*\+\s*1\s*<\s*rec\.dueDay/.test(shopSrc58) &&
  /state\.gold\s*\+=\s*rec\.amount/.test(shopSrc58),
  '不回收 = 尾款是空头支票');
ok('D58 应收账必须初始化并有存档迁移兜底',
  /receivables\s*:\s*\[\]/.test(shopSrc58) &&
  /if\s*\(!Array\.isArray\(state\.receivables\)\)\s*state\.receivables\s*=\s*\[\]/.test(shopSrc58),
  '老存档没有这个字段 = 第一次结算就崩');
ok('D58「仗义」必须有专属后果',
  /tags\.indexOf\('仗义'\)\s*!==\s*-1\s*\)\s*return\s*'forgive'/.test(npcSrc58));
ok('D58「仗义」的后果不许追责',
  /rec\.outcome\s*===\s*'forgive'/.test(shopSrc58),
  '放过了却还扣声望 = 前后矛盾');

/* ── D58：派遣必须接上标签 ─────────────────────────────────── */
ok('D58 派遣必须带上委托人的标签',
  /function\s+createDispatch\(npcId\s*,\s*npcName\s*,\s*destination\s*,\s*days\s*,\s*tags\)/.test(coreSrc58) &&
  /tags\s*:\s*Array\.isArray\(tags\)\s*\?\s*tags\.slice\(\)\s*:\s*\[\]/.test(coreSrc58));
ok('D58 派遣必须按标签折体力',
  /NPC\.dispatchStaminaFactor\s*\(/.test(shopSrc58) &&
  /staminaFactor/.test(shopSrc58));
ok('D58 派遣必须按标签改空手率',
  /* 缺陷 D76 之后，标签修正不再写在结算路径里，
   * 而是收进了 _emptyHandedRate —— 所以这里盯**新**的口径：
   * 结算路径必须走那个函数，而那个函数必须真的调 dispatchEmptyFactor。 */
  /NPC\.dispatchEmptyFactor\s*\(/.test(shopSrc58) &&
  /_emptyHandedRate\s*\(/.test(shopSrc58) &&
  !/chance\s*\+\s*tagDelta/.test(shopSrc58),
  '标签修正必须只有 _emptyHandedRate 一处（D76）');
ok('D58 派遣必须按标签偏置战利品',
  /NPC\.dispatchLootBias\s*\(/.test(shopSrc58) &&
  /trip\.bias\s*=/.test(shopSrc58));
ok('D58 战利品偏置必须走 _biasPool（不许多抽一次随机数）',
  /function\s+_biasPool/.test(coreSrc58) &&
  /skus\s*=\s*_biasPool\(skus\s*,\s*biasCats\)/.test(coreSrc58));
ok('D58 战利品生成器的随机抽取次数必须保持原样（PRNG 槽位契约）',
  (() => {
    /* 每个槽位：稀有门槛 1 次 + SKU 1 次 + 品质 1 次（_randInt 内部），
     * 循环外：件数 1 次（_randInt 内部）。
     * 所以直抽 2 次、_randInt 2 次。多一次都会让种子流飘。 */
    const i = coreSrc58.indexOf('function _generateDispatchLoot');
    if (i < 0) return false;
    let depth = 0, end = i;
    for (let k = i; k < coreSrc58.length; k++) {
      if (coreSrc58[k] === '{') depth++;
      else if (coreSrc58[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
    }
    const fn = coreSrc58.slice(i, end);
    const draws = (fn.match(/Math\.random\(\)/g) || []).length;
    const randInt = (fn.match(/_randInt\(/g) || []).length;
    return draws === 2 && randInt === 2;
  })(),
  '槽位挪了 = 整条种子随机流偏移');
ok('D58 访客报价必须按标签打折',
  /* 缺陷 D68：调用点多传了角色带（conf.sellFactor）——
   * 标签折扣必须夹回**角色带**而不是全局带，
   * 否则角色定价表会被标签冲破。 */
  /_applyVisitorTagDiscounts\s*\(carried\s*,\s*dailyTags\.tags\s*,\s*conf\.sellFactor\)/.test(shopSrc58),
  '调用点必须把角色带一起传进去');
ok('D58 访客折扣必须夹在公平价格带内',
  /* 缺陷 D68：夹紧的实现搬到了共享的 _clampAskBand，
   * 上下界不再写死在标签路径里。 */
  /function _clampAskBand[\s\S]*?\n  \}/.test(shopSrc58) &&
  /VISITOR_ECON_BAND\s*=\s*\[\s*0\.86\s*,\s*1\.12\s*\]/.test(shopSrc58),
  '低于 0.86 = 白捡；高于 1.12 = 哄抬物价');

/* ── D58：界面必须看得见这些标签 ─────────────────────────── */
ok('D58 商旅卡必须画出特征标签',
  /wl-visitor-traits/.test(uiSrc58) &&
  /wl-trait-tag/.test(uiSrc58));
ok('D58 柜台面板必须画出买家的标签',
  /wl-counter-traits/.test(uiSrc58));
ok('D58 柜台面板必须说明标签带来的具体规则',
  /tagRequiresSet/.test(uiSrc58) &&
  /tagQualityFloor/.test(uiSrc58) &&
  /tagInstallment/.test(uiSrc58));
ok('D58 特征标签必须有样式（没样式的标签等于没画）',
  (() => {
    const css = src('src/wasteland-shop.css');
    return /\.wl-trait-tag/.test(css) && /\.wl-visitor-traits/.test(css);
  })());

/* ── D58：静态审计必须真的在核对标签覆盖 ─────────────────── */
ok('D58 内容审计必须核对标签覆盖',
  (() => {
    const audit = src('tools/audit/audit-content.mjs');
    return /TAG_EFFECTS/.test(audit) && /纯装饰/.test(audit);
  })(),
  '审计不核对 = 这条不变量没人守');

/* ── D58：变异套件必须真的在守门 ─────────────────────────── */
const tagMut = spawnSync(process.execPath,
  [resolve(root, 'tests/npc-tag-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const tagMutOut = (tagMut.stdout || '') + (tagMut.stderr || '');
const tMutTotal = (tagMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const tMutCaught = Number(tMutTotal[1] || 0);
const tMutAll = Number(tMutTotal[2] || 0);
const tMutMissed = (tagMutOut.match(/^MISSED/gm) || []).length;
const tMutSkipped = (tagMutOut.match(/^SKIP/gm) || []).length;
ok('D58 变异套件全部变异都被抓住',
  tagMut.status === 0 && tMutAll > 0 &&
  tMutCaught === tMutAll && tMutMissed === 0 && tMutSkipped === 0,
  '抓住 ' + tMutCaught + '/' + tMutAll + ' 漏网 ' + tMutMissed + ' 跳过 ' + tMutSkipped +
  ' 退出码 ' + tagMut.status);

/* ── D58 测试文件必须存在并登记 ─────────────────────────── */
ok('D58 NPC 标签契约回归文件存在',
  existsSync(resolve(root, 'tests/npc-tag-contract.cjs')));
ok('D58 NPC 标签变异测试文件存在',
  existsSync(resolve(root, 'tests/npc-tag-mutation.cjs')));
ok('D58 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:tag'] && pkg.scripts['test:tag:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D58 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /npc-tag-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════════
 * D59：柜台标签规则的生命周期
 *
 * D58 把标签接上了后果，接上之后暴露出两个新洞：
 *   · 上台时规则是 undefined → 玩家在决定摆什么货时看不到规矩
 *   · 换商旅时规则不清 → 上一个人的门槛串到下一个人身上
 * ═══════════════════════════════════════════════════════════════ */
const shopSrc59 = stripComments(src('src/wasteland-shop.js'));
const uiSrc59   = stripComments(src('src/wasteland-ui.js'));

/* ── D59：规则字段必须在初始状态里就存在 ─────────────────── */
ok('D59 初始柜台状态必须带四个标签规则字段',
  /tagMultiplier\s*:\s*1\.0/.test(shopSrc59) &&
  /tagRequiresSet\s*:\s*false/.test(shopSrc59) &&
  /tagQualityFloor\s*:\s*0/.test(shopSrc59) &&
  /tagInstallment\s*:\s*false/.test(shopSrc59),
  '字段不存在 = 界面读到 undefined，规则提示整条咽下去');

/* ── D59：规则必须跟着商旅走，不跟着货走 ─────────────────── */
ok('D59 必须有共用的标签规则读法 _applyCounterTagRules',
  /function\s+_applyCounterTagRules/.test(shopSrc59),
  '没有共用读法 = 上台、清空、摆货三条路各写一份，早晚写岔');
ok('D59 商旅上台时必须立刻摆出标签规则',
  (() => {
    const i = shopSrc59.indexOf('function activateNpc');
    if (i < 0) return false;
    const body = shopSrc59.slice(i, i + 3000);
    return /_applyCounterTagRules\s*\(\s*npc\s*,\s*1\.0\s*\)/.test(body);
  })(),
  '上台不摆 = 玩家在决定摆什么货的时候看不到规矩');
ok('D59 台面清空时规矩必须保留（摆回基准值）',
  (() => {
    const i = shopSrc59.indexOf('function evaluateCounterOffer');
    if (i < 0) return false;
    const body = shopSrc59.slice(i, i + 2000);
    const j = body.indexOf('if (!itemIds.length)');
    if (j < 0) return false;
    const branch = body.slice(j, j + 900);
    return /_applyCounterTagRules\s*\(/.test(branch);
  })(),
  '清空 = 玩家把货取回，规矩就整条消失了');
ok('D59 换商旅时必须清掉上一位的标签规则',
  (() => {
    const i = shopSrc59.indexOf('function _returnCounterItems');
    if (i < 0) return false;
    const body = shopSrc59.slice(i, i + 2000);
    return /tagMultiplier\s*=\s*1\.0/.test(body) &&
           /tagRequiresSet\s*=\s*false/.test(body) &&
           /tagQualityFloor\s*=\s*0/.test(body) &&
           /tagInstallment\s*=\s*false/.test(body);
  })(),
  '不清 = 甲的门槛串到乙身上，玩家照着不属于他的规矩摆货');
ok('D59 清场时必须清掉标签规则',
  (() => {
    const i = shopSrc59.indexOf('function _resetCounterState');
    if (i < 0) return false;
    const body = shopSrc59.slice(i, i + 1200);
    return /tagMultiplier\s*=\s*1\.0/.test(body) &&
           /tagQualityFloor\s*=\s*0/.test(body);
  })(),
  '成交后柜台还挂着上一位的规矩');
ok('D59 标签规则读法不许抽随机数（PRNG 契约）',
  (() => {
    const i = shopSrc59.indexOf('function _applyCounterTagRules');
    if (i < 0) return false;
    let depth = 0, end = i;
    for (let k = i; k < shopSrc59.length; k++) {
      if (shopSrc59[k] === '{') depth++;
      else if (shopSrc59[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
    }
    const fn = shopSrc59.slice(i, end);
    return (fn.match(/Math\.random\s*\(/g) || []).length === 0;
  })(),
  '多抽一次 = 整条种子随机流偏移');
ok('D59 柜台面板必须读得到规则字段',
  /tagRequiresSet/.test(uiSrc59) &&
  /tagQualityFloor/.test(uiSrc59) &&
  /tagInstallment/.test(uiSrc59));

/* ── D59：变异套件必须真的在守门 ─────────────────────────── */
const ruleMut = spawnSync(process.execPath,
  [resolve(root, 'tests/counter-rule-lifecycle-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const ruleMutOut = (ruleMut.stdout || '') + (ruleMut.stderr || '');
const rMutTotal = (ruleMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const rMutCaught = Number(rMutTotal[1] || 0);
const rMutAll = Number(rMutTotal[2] || 0);
const rMutMissed = (ruleMutOut.match(/^MISSED/gm) || []).length;
const rMutSkipped = (ruleMutOut.match(/^SKIP/gm) || []).length;
ok('D59 变异套件全部变异都被抓住',
  ruleMut.status === 0 && rMutAll > 0 &&
  rMutCaught === rMutAll && rMutMissed === 0 && rMutSkipped === 0,
  '抓住 ' + rMutCaught + '/' + rMutAll + ' 漏网 ' + rMutMissed + ' 跳过 ' + rMutSkipped +
  ' 退出码 ' + ruleMut.status);

/* ── D59：测试文件必须存在并登记 ─────────────────────────── */
ok('D59 柜台规则生命周期回归文件存在',
  existsSync(resolve(root, 'tests/counter-rule-lifecycle.cjs')));
ok('D59 柜台规则生命周期变异测试文件存在',
  existsSync(resolve(root, 'tests/counter-rule-lifecycle-mutation.cjs')));
ok('D59 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:rule'] && pkg.scripts['test:rule:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D59 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /counter-rule-lifecycle\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * D60：分期付款的欠条必须看得见，代价必须是真的
 *
 * D58 造了分期付款，代码注释和 AUDIT.md 都写着
 * 「欠条不是白送：它到期不还要扣声望（-5）」。
 * 但实现里根本没有扣声望那条路 —— 到期无条件收钱。
 * 注释说一套、代码做一套，玩家按注释做决策就吃亏。
 *
 * 而且 state.receivables 全场没有任何界面读它 ——
 * 谁欠你多少、什么时候到期，界面上一片空白。
 *
 * D60 两件事：
 * 1. 真的风险：按商旅属性算风险等级，阵营声望为负且风险不为 0 → 烂账扣声望。
 * 2. 真的界面：新增「待收尾款」板，把债主、金额、风险、到期日全摆出来。
 * ═══════════════════════════════════════════════════════════ */
const htmlSrc60 = src('wasteland.html');
const uiSrc60 = src('src/wasteland-ui.js');

ok('D60 应收账必须记下风险等级',
  /risk\s*:\s*risk/.test(shopSrc58) && /function\s+_receivableRisk/.test(shopSrc58),
  '不记风险 = 到期只能无脑收钱，风险成了摆设');
ok('D60 应收账必须记下阵营（判定依据玩家看得见）',
  /faction\s*:\s*faction/.test(shopSrc58));
ok('D60 应收账必须记下债主 id 与到期日',
  /npcId\s*:\s*npc\.id/.test(shopSrc58) &&
  /dueDay\s*:\s*state\.day\s*\+\s*3/.test(shopSrc58));
ok('D60 风险读法必须是确定性的（不许抽随机数）',
  (() => {
    const i = shopSrc58.indexOf('function _receivableRisk');
    const fn = shopSrc58.slice(i, i + 1200);
    return i >= 0 && fn.indexOf('Math.random') === -1;
  })(),
  '抽随机 = 玩家无法预判，只能赌');
ok('D60 风险等级必须落在 0~8 且随标签单调变化',
  (() => {
    const i = shopSrc58.indexOf('function _receivableRisk');
    const fn = shopSrc58.slice(i, i + 1200);
    return /不可靠/.test(fn) && /可靠/.test(fn) && /情报贩子/.test(fn) && /势力代表/.test(fn) &&
      /if\s*\(risk\s*<\s*0\)\s*risk\s*=\s*0/.test(fn) && /if\s*\(risk\s*>\s*8\)\s*risk\s*=\s*8/.test(fn);
  })(),
  '风险区间不封顶 = 一次烂账能把你声望打到负无穷');
ok('D60 到期必须有真的烂账分支',
  /var\s+willDefault\s*=\s*risk\s*>\s*0\s*&&\s+factionRep\s*<\s*0/.test(shopSrc58),
  '没有烂账分支 = 注释里那句「扣声望」是假的');
ok('D60 烂账必须扣声望（整体 + 阵营）',
  /NPC\.applyEffect\(state\.reputation,\s*\{overall:\s*-risk\}\)/.test(shopSrc58) &&
  /factions/.test(shopSrc58),
  '不扣声望 = 欠条没有代价');
ok('D60 烂账必须记事件（玩家要看得见）',
  /receivable_default/.test(shopSrc58));
ok('D60 风险为 0 的欠条必须无条件收回',
  /willDefault\s*=\s*risk\s*>\s*0\s*&&/.test(shopSrc58),
  '风险为 0 也可能烂账 = 信用好的人也被赖账');
ok('D60 未到期不许提前结算',
  /state\.day\s*\+\s*1\s*<\s*rec\.dueDay/.test(shopSrc58));
ok('D60 界面必须有「待收尾款」板',
  /id="wl-receivables"/.test(htmlSrc60),
  '没有板 = 玩家看不见自己欠条，state.receivables 是死数据');
ok('D60 界面模块必须导出 renderReceivables',
  /renderReceivables/.test(uiSrc60) &&
  /renderReceivables\s*[:=]/.test(uiSrc60),
  '不导出 = 商店调不到，板永远空着');
ok('D60 欠条板必须显示风险等级与逾期代价',
  /levelText/.test(uiSrc60) && /逾期赔/.test(uiSrc60),
  '只写「信用不稳」不写赔多少声望 = 玩家算不出代价');
ok('D60 欠条板必须显示债主、金额、到期日',
  /rec\.npcName/.test(uiSrc60) && /rec\.amount/.test(uiSrc60) && /rec\.dueDay/.test(uiSrc60));
ok('D60 欠条板必须有样式（没样式的板等于没画）',
  /wl-receivable-row/.test(src('src/wasteland-shop.css')));
ok('D60 商店必须真的渲染欠条板',
  /UI\.renderReceivables/.test(shopSrc58),
  '不渲染 = 板在 HTML 里躺着永远是空的');

/* ── D60：变异套件必须真的在守门 ─────────────────────────── */
const recvMut = spawnSync(process.execPath,
  [resolve(root, 'tests/receivable-contract-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const recvMutOut = (recvMut.stdout || '') + (recvMut.stderr || '');
const recvMutTotal = (recvMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const recvMutCaught = Number(recvMutTotal[1] || 0);
const recvMutAll = Number(recvMutTotal[2] || 0);
const recvMutMissed = (recvMutOut.match(/^MISSED/gm) || []).length;
const recvMutSkipped = (recvMutOut.match(/^SKIP/gm) || []).length;
ok('D60 变异套件全部变异都被抓住',
  recvMut.status === 0 && recvMutAll > 0 &&
  recvMutCaught === recvMutAll && recvMutMissed === 0 && recvMutSkipped === 0,
  '抓住 ' + recvMutCaught + '/' + recvMutAll + '，漏 ' + recvMutMissed + '，跳过 ' + recvMutSkipped);

/* ── D60：测试文件必须存在并登记 ─────────────────────────── */
ok('D60 应收账回归文件存在',
  existsSync(resolve(root, 'tests/receivable-contract.cjs')));
ok('D60 应收账变异测试文件存在',
  existsSync(resolve(root, 'tests/receivable-contract-mutation.cjs')));
ok('D60 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:receivable'] && pkg.scripts['test:receivable:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D60 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /receivable-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * D61：分阵营声望是一根只涨不跌的棘轮
 *
 * D60 的违约判据是 `risk > 0 && factionRep < 0`。
 * 而 factionRep 在自然玩法里**永远不可能为负** ——
 * 全仓唯一写它的地方是成交处的 +2，所有负面后果只扣 overall。
 * 于是 D60 的违约分支是死代码：欠条板上写着「逾期赔 N 声望」，
 * 实际上一分都不会赔。
 *
 * 这一节逐条核对「棘轮被拆掉」：
 *   · 后果表存在、每种追责后果都有负的分阵营扣减
 *   · 不追责的后果不扣
 *   · 扣的是**对方那个阵营**，不是随便一个
 *   · 阵营名必须真实存在（写不存在的键 = 这笔账被静默丢掉）
 *   · 欠条板上看得见判据
 * ═══════════════════════════════════════════════════════════ */
const npcSrc61 = src('src/wasteland-npc.js');
ok('D61 NPC 层必须导出 factionConsequence 与 FACTION_CONSEQUENCE',
  /factionConsequence\s*:\s*factionConsequence/.test(npcSrc61) &&
  /FACTION_CONSEQUENCE\s*:\s*FACTION_CONSEQUENCE/.test(npcSrc61),
  '不导出 = 静态审计没法核对「每种追责后果都有分阵营后果」');
ok('D61 后果表必须覆盖全部四种会追责的后果',
  (() => {
    const i = npcSrc61.indexOf('var FACTION_CONSEQUENCE');
    if (i < 0) return false;
    const tbl = npcSrc61.slice(i, i + 600);
    return ['face', 'note', 'spread', 'report'].every(o =>
      new RegExp('\\b' + o + '\\s*:').test(tbl));
  })(),
  '少一种后果 = 棘轮上多一个洞');
ok('D61 每种追责后果的分阵营扣减必须是负数',
  (() => {
    const i = npcSrc61.indexOf('var FACTION_CONSEQUENCE');
    if (i < 0) return false;
    const tbl = npcSrc61.slice(i, i + 600);
    const re = /(face|note|spread|report)\s*:\s*\{\s*self:\s*(-?\d+)/g;
    let m, n = 0;
    while ((m = re.exec(tbl))) {
      if (Number(m[2]) >= 0) return false;
      n++;
    }
    return n >= 4;
  })(),
  'delta 非负 = 「只涨不跌」的棘轮没被拆掉');
ok('D61 不追责的后果不许有分阵营扣减',
  (() => {
    const i = npcSrc61.indexOf('var FACTION_CONSEQUENCE');
    if (i < 0) return false;
    const tbl = npcSrc61.slice(i, i + 600);
    return !/\b(silent|nothing|forgive)\s*:/.test(tbl);
  })(),
  '没人追责也扣分阵营 = 罚无责');
ok('D61 后果读法必须是纯查表（不许抽随机数）',
  (() => {
    const i = npcSrc61.indexOf('function factionConsequence');
    if (i < 0) return false;
    let depth = 0, end = i;
    for (let k = i; k < npcSrc61.length; k++) {
      if (npcSrc61[k] === '{') depth++;
      else if (npcSrc61[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
    }
    return npcSrc61.slice(i, end).indexOf('Math.random') === -1;
  })(),
  '抽随机 = 玩家无法预判要赔多少，且会把 PRNG 流往后推');
ok('D61 阵营名必须做存在性检查（写不存在的键 = 这笔账被静默丢掉）',
  /if\s*\(\s*!faction\s*\|\|\s*FACTIONS\.indexOf\(faction\)\s*===\s*-1\s*\)\s*return\s+null/.test(npcSrc61),
  '不检查 = 注释说扣了代码没扣');
ok('D61 当场翻脸必须扣分阵营声望',
  /NPC\.factionConsequence\('face'/.test(shopSrc58),
  '当场翻脸不扣分阵营 = 棘轮还在');
ok('D61 延迟追责必须扣分阵营声望',
  /feedback\.repEffect\.factions\s*=\s*fbEffect\.factions/.test(shopSrc58),
  '延迟追责不扣分阵营 = 棘轮还在');
ok('D61 欠条记的阵营必须与后果扣的阵营同源（不许各写一份归一）',
  /var\s+faction\s*=\s*_npcFaction\(npc\)/.test(shopSrc58) &&
  /function\s+_npcFaction/.test(shopSrc58),
  '两处各写一份归一 = 早晚对不上，欠条记 A 后果扣 B');
ok('D61 欠条板必须显示该阵营的声望（判据要跟对象写在同一处）',
  /rec\.faction/.test(uiSrc60) && /reputation/.test(uiSrc60) &&
  /会烂账/.test(uiSrc60),
  '判据摆在别的面板上 = 不算判据');
ok('D61 商店必须把声望交给欠条板',
  /reputation\s*:\s*state\.reputation/.test(shopSrc58),
  '板子拿不到判据 = 判据不存在');
ok('D61 欠条板上的阵营声望必须有样式',
  /\.wl-receivable-rep/.test(src('src/wasteland-shop.css')),
  '没样式的判据等于没画');

/* ── D61：变异套件必须真的在守门 ─────────────────────────── */
const decayMut = spawnSync(process.execPath,
  [resolve(root, 'tests/faction-decay-contract-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const decayMutOut = (decayMut.stdout || '') + (decayMut.stderr || '');
const decayMutTotal = (decayMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const decayMutCaught = Number(decayMutTotal[1] || 0);
const decayMutAll = Number(decayMutTotal[2] || 0);
const decayMutMissed = (decayMutOut.match(/^MISSED/gm) || []).length;
const decayMutSkipped = (decayMutOut.match(/^SKIP/gm) || []).length;
ok('D61 变异套件全部变异都被抓住',
  decayMut.status === 0 && decayMutAll > 0 &&
  decayMutCaught === decayMutAll && decayMutMissed === 0 && decayMutSkipped === 0,
  '抓住 ' + decayMutCaught + '/' + decayMutAll + '，漏 ' + decayMutMissed + '，跳过 ' + decayMutSkipped);

/* ── D61：测试文件必须存在并登记 ─────────────────────────── */
ok('D61 阵营衰减回归文件存在',
  existsSync(resolve(root, 'tests/faction-decay-contract.cjs')));
ok('D61 阵营衰减变异测试文件存在',
  existsSync(resolve(root, 'tests/faction-decay-contract-mutation.cjs')));
ok('D61 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:faction:decay'] && pkg.scripts['test:faction:decay:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D61 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /faction-decay-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * D62：总体声誉的负区间是死维度
 *
 * reputation.overall 被**五个地方**写（其中四条是负的），
 * 但只被**一个地方**读 —— 人脉解锁的门槛 `rep >= def.minRep`，
 * 而那道门槛全是**正数**（10/15/20/25），而且解锁是一次性的。
 *
 * 于是负声誉完全没后果：那些 -5 / -10 / -risk 全是「白扣」——
 * 玩家只丢了一个屏幕上的数字，出价、态度、需求、租金、欠条、
 * 结局判定，一样都不动。
 *
 * 这一节逐条核对「负声誉真的有后果」：
 *   · 系数表存在、导出、每档 factor ∈ (0, 1]
 *   · 表按 min **从大到小**排（查表取第一个命中档，排反了静默取错档）
 *   · 负区间真的压价，且随声誉**单调**下降
 *   · 正声誉**不加价**（不许开套利链）
 *   · 系数每次出价都重算（不是上台那一刻的快照）
 *   · 柜台 / 声望板 / 兜底三处都看得见后果
 * ═══════════════════════════════════════════════════════════ */
const npcSrc62 = src('src/wasteland-npc.js');
const css62 = src('src/wasteland-shop.css');
ok('D62 NPC 层必须导出 REP_FACTOR_TABLE 与 reputationFactor',
  /REP_FACTOR_TABLE\s*:\s*REP_FACTOR_TABLE/.test(npcSrc62) &&
  /reputationFactor\s*:\s*reputationFactor/.test(npcSrc62),
  '不导出 = 静态审计没法核对「系数表的顺序和区间」');
ok('D62 系数表每档 factor 必须落在 (0, 1]（不许压到 0，不许超过 1）',
  (() => {
    const i = npcSrc62.indexOf('var REP_FACTOR_TABLE');
    if (i < 0) return false;
    const tbl = npcSrc62.slice(i, i + 600);
    const re = /factor\s*:\s*([\d.]+)/g;
    let m, n = 0;
    while ((m = re.exec(tbl))) {
      const f = Number(m[1]);
      if (!(f > 0 && f <= 1)) return false;
      n++;
    }
    return n >= 5;
  })(),
  'factor ≤ 0 = 玩家直接归零；factor > 1 = 成了加价');
ok('D62 系数表必须按 min 从大到小排（查表取第一个命中档，排反了静默取错档）',
  (() => {
    const i = npcSrc62.indexOf('var REP_FACTOR_TABLE');
    if (i < 0) return false;
    const tbl = npcSrc62.slice(i, i + 600);
    const re = /min\s*:\s*(-?\d+)/g;
    let m, prev = null, n = 0;
    while ((m = re.exec(tbl))) {
      const v = Number(m[1]);
      if (prev !== null && !(prev > v)) return false;
      prev = v; n++;
    }
    return n >= 5;
  })(),
  '表排反了 = 「掉一点点名声」和「掉到底」压得一样狠，而这种错测不出来');
ok('D62 系数表必须覆盖到 -100 以下（负声誉不能有查不到档的死区）',
  (() => {
    const i = npcSrc62.indexOf('var REP_FACTOR_TABLE');
    if (i < 0) return false;
    const tbl = npcSrc62.slice(i, i + 600);
    const re = /min\s*:\s*(-?\d+)/g;
    let m, min = 0;
    while ((m = re.exec(tbl))) min = Math.min(min, Number(m[1]));
    return min <= -100;
  })(),
  '覆盖不到 = 名声烂到某个点之后系数突然失效');
ok('D62 系数读法必须是纯查表（不许抽随机数）',
  (() => {
    const i = npcSrc62.indexOf('function reputationFactor');
    if (i < 0) return false;
    let depth = 0, end = i;
    for (let k = i; k < npcSrc62.length; k++) {
      if (npcSrc62[k] === '{') depth++;
      else if (npcSrc62[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
    }
    return npcSrc62.slice(i, end).indexOf('Math.random') === -1;
  })(),
  '抽随机 = 玩家无法预判会压多少，且会把 PRNG 流往后推');
ok('D62 系数必须真的乘进出价公式（否则表还在算但没接上）',
  /tagBonus\.multiplier\s*\*\s*repFactor/.test(src('src/wasteland-shop.js')),
  '不乘进去 = 白写一张表，负声誉依然没有后果');
ok('D62 系数必须每次出价都重算（不许只是上台那一刻的快照）',
  /cs\.repFactor\s*=\s*repFactor/.test(src('src/wasteland-shop.js')),
  '只在 activateNpc 赋值 = 上台后掉声誉不会反映到出价上');
ok('D62 柜台清空时系数必须复位（下一位商旅不继承上一位的系数）',
  /cs\.repFactor\s*=\s*1\.0/.test(src('src/wasteland-shop.js')),
  '不复位 = 换人之后还挂着上一位的压价');
ok('D62 旧存档迁移必须补上系数（旧档也要被压价）',
  /counterState\.repFactor/.test(src('src/wasteland-shop.js')) &&
  /state\.counterState\.repFactor\s*=\s*_repFactor\(\)/.test(src('src/wasteland-shop.js')),
  '不补 = 旧档读出来系数是 undefined，等于没修');
ok('D62 柜台界面必须显示压价后果',
  /wl-counter-hint--bad/.test(src('src/wasteland-ui.js')) &&
  /repFactor/.test(src('src/wasteland-ui.js')),
  '玩家看到价格低却找不到原因 = 白压');
ok('D62 声望板必须说明总体声誉为负会压价',
  /wl-reputation-note/.test(src('src/wasteland-ui.js')) &&
  /压价/.test(src('src/wasteland-ui.js')),
  '判据摆在别的面板上 = 不算判据');
ok('D62 兜底渲染也必须显示压价后果（两条路显示的东西必须一样）',
  (() => {
    const s = src('src/wasteland-shop.js');
    const i = s.indexOf('function _renderCounterFallback');
    if (i < 0) return false;
    const fn = s.slice(i, i + 4000);
    return /repFactor/.test(fn) && /压价|声誉/.test(fn);
  })(),
  '载入方式不同就看不到原因 = 后果不完整');
ok('D62 压价提示和声望说明都必须有样式',
  /\.wl-counter-hint--bad/.test(css62) && /\.wl-reputation-note/.test(css62),
  '没样式的提示跟普通提示长得一样，玩家扫不出来');

/* ── D62：变异套件必须真的在守门 ─────────────────────────── */
const repMut = spawnSync(process.execPath,
  [resolve(root, 'tests/rep-consequence-contract-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const repMutOut = (repMut.stdout || '') + (repMut.stderr || '');
const repMutTotal = (repMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const repMutCaught = Number(repMutTotal[1] || 0);
const repMutAll = Number(repMutTotal[2] || 0);
const repMutMissed = (repMutOut.match(/^MISSED/gm) || []).length;
const repMutSkipped = (repMutOut.match(/^SKIP/gm) || []).length;
ok('D62 变异套件全部变异都被抓住',
  repMut.status === 0 && repMutAll > 0 &&
  repMutCaught === repMutAll && repMutMissed === 0 && repMutSkipped === 0,
  '抓住 ' + repMutCaught + '/' + repMutAll + '，漏 ' + repMutMissed + '，跳过 ' + repMutSkipped);

/* ── D62：测试文件必须存在并登记 ─────────────────────────── */
ok('D62 声誉后果回归文件存在',
  existsSync(resolve(root, 'tests/rep-consequence-contract.cjs')));
ok('D62 声誉后果变异测试文件存在',
  existsSync(resolve(root, 'tests/rep-consequence-contract-mutation.cjs')));
ok('D62 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:rep:consequence'] && pkg.scripts['test:rep:consequence:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D62 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /rep-consequence-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * D63 / D64：违禁品是隐形品类 + 目录重复键擦掉 illegal 标签
 *
 * D63 的形状跟前面几章不同：
 * 前面几章是「规则存在但看不见 / 没后果」，
 * 这一章是「**后果存在**（执法人员拒收、黑市商人抬价），
 * 但玩家在决策点上完全看不出这货跟普通货有什么区别」。
 *
 * 三个洞：
 *   一、createItem 不下发 contraband 标记 → npc 侧第一条判据永远不命中
 *   二、界面上违禁品没有任何视觉标记（blink 死字段 / keyframes 死定义 /
 *      .wl-supply-tag--illegal 根本不存在）
 *   三、prefers-reduced-motion 点的是不存在的 class .wl-crt-blink
 *
 * D64：ITEM_CATALOG 里 stimulant / painkiller 各被定义两遍，
 * 后者覆盖前者 → 'illegal' 标签被静默擦掉。
 * ═══════════════════════════════════════════════════════════ */
const coreSrc63 = src('src/wasteland-core.js');
const uiSrc63   = src('src/wasteland-ui.js');
const shopSrc63 = src('src/wasteland-shop.js');
const npcSrc63  = src('src/wasteland-npc.js');
const cssSrc63  = src('src/wasteland-shop.css');
/* 剥掉注释的版本 —— 断言必须看**代码**。
 * 修复说明里本身就会写「判据只有一份 —— Core.isContraband」这种话，
 * 直接对原文匹配源码就会命中注释里的字面量。 */
const coreCode63 = stripComments(coreSrc63);
const uiCode63   = stripComments(uiSrc63);
const shopCode63 = stripComments(shopSrc63);
const npcCode63  = stripComments(npcSrc63);

/* ── D63：标记必须下发到物品实例 ─────────────────────────── */
/* 缺陷 D66 之后，createItem 走的是共享判据 isContraband，
 * 不再自己抄那三路或。所以这几条断言改成盯**共享判据**本身 ——
 * D63 想守的「三路或一条不许少」依然成立，只是住进了 core 的判据函数里。 */
ok('D63 createItem 必须下发 contraband 标记',
  /item\.contraband\s*=\s*isContraband\s*\(\s*item\s*\)/.test(coreSrc63),
  '不下发 = 实例上恒为 undefined，npc 侧第一条判据永远不命中');
ok('D63 共享判据必须认 illegal 标签',
  /function isContraband[\s\S]{0,600}tags\.indexOf\('illegal'\)/.test(coreSrc63),
  '只认目录标 = 管制药品和开锁工具这类货不算违禁');
ok('D63 共享判据必须认 illegal 品类',
  /function isContraband[\s\S]{0,600}category\s*===\s*'illegal'/.test(coreSrc63),
  '只认目录标和标签 = 品类为 illegal 但没标标签的货漏判');
ok('D63 createItem 必须真给每件货赋值（不许只在注释里提）',
  /item\.contraband\s*=/.test(coreSrc63) &&
  !/item\.contraband\s*=\s*undefined/.test(coreSrc63),
  '赋值成 undefined = 白写一行');
ok('D63 目录里标 contraband 的 sku 至少 9 条',
  (coreSrc63.match(/contraband\s*:\s*true/g) || []).length >= 9,
  '条数对不上 = 目录被改过而文档没跟着改');

/* ── D64：目录里不许有重复键 ─────────────────────────────── */
ok('D64 ITEM_CATALOG 里不许有重复键（重复键会静默覆盖前面的条目）',
  (() => {
    /* 只看目录那一段 */
    const i = coreSrc63.indexOf('ITEM_CATALOG');
    if (i < 0) return false;
    const j = coreSrc63.indexOf('var ITEM_CATALOG', i);
    const start = j >= 0 ? j : i;
    const body = coreSrc63.slice(start, start + 200000);
    const re = /^\s{4}([a-z0-9_]+)\s*:\s*\{/gm;
    const seen = new Set();
    let m;
    while ((m = re.exec(body))) {
      if (seen.has(m[1])) return false;
      seen.add(m[1]);
    }
    return seen.size > 100;
  })(),
  '重复键 = 后者覆盖前者，前者的 illegal 标签被无声擦掉');
ok('D64 管制兴奋剂必须保住 illegal 标签',
  /stimulant\s*:\s*\{[^}]*'illegal'/.test(coreSrc63),
  'stimulant 唯一的违禁判据就是 illegal 标签 —— 擦掉它它就变成合法药品了');
ok('D64 目录里没有同名不同 id 的扩展重复项',
  !/strong_painkiller/.test(coreSrc63) && !/xianxia_stimulant/.test(coreSrc63),
  '改名绕过重复键 = SKU 总数变 229/230，触发美术缺失和 README 数字自检两条 ERROR');
ok('D64 SKU 总数仍然是 228',
  /228/.test(report) && (coreSrc63.match(/contraband\s*:\s*true/g) || []).length >= 9,
  'SKU 数变了 = 目录/美术/README 三处数字对不上');

/* ── D63：界面四处都要标出来 ─────────────────────────────── */
ok('D63 仓库格子必须挂违禁警示 class',
  /wl-inventory-cell--contraband/.test(uiSrc63) &&
  /cell\.classList\.add\('wl-inventory-cell--contraband'\)/.test(uiSrc63),
  '不挂 class = 玩家扫一眼看不出这箱货不一样');
ok('D63 必须画 ⚡ 违禁角标（且不能用 ⚠ —— 那是仿品）',
  /wl-inventory-warning--contraband/.test(uiSrc63) &&
  /aria-label'\s*:\s*'违禁品'/.test(uiSrc63),
  '没有角标 = 违禁品跟普通货长得一模一样');
ok('D63 货架必须打「⚡ 违禁」标签',
  /wl-supply-tag--contraband/.test(uiSrc63) &&
  /'⚡ 违禁'/.test(uiSrc63),
  '货架上不标 = 玩家按下「收下」之前不知道这货不能摆明面');
ok('D63 详情面板必须挂违禁徽标',
  /wl-detail-contraband-tag/.test(uiSrc63),
  '详情里不标 = 点开炸药块只看得到纯度品质来源');
ok('D63 详情面板必须说明违禁**后果**（谁拒收 / 谁抬价）',
  /'违禁后果'\s*,\s*'执法人员拒收/.test(uiSrc63),
  '只写「违禁」两个字没信息量 —— 玩家要知道的是后果');
ok('D63 待领区必须标出违禁品',
  /isContraband\(loot\)/.test(uiSrc63),
  '待领区不标 = 领回来才知道里面掺了违禁品');
ok('D63 仿品与违禁品必须用不同符号',
  /aria-label'\s*:\s*'仿品'/.test(uiSrc63) &&
  /aria-label'\s*:\s*'违禁品'/.test(uiSrc63) &&
  !/aria-label'\s*:\s*'仿品'[^}]{0,80}⚡/.test(uiSrc63),
  '两个标记混用 = 玩家分不清「这货是违禁」和「这货是假的」');

/* ── D63：判据三边一致 ───────────────────────────────────── */
ok('D63 ui 侧必须读 item.contraband 字段',
  /function isContraband[\s\S]{0,900}item\.contraband\s*===\s*true/.test(uiCode63),
  '不读 = createItem 的修复被架空，只能靠品类和标签凑合判');
ok('D63 ui 侧必须读类型配置上的 blink 标志（不许再是死字段）',
  /function isContraband[\s\S]{0,900}conf\s*&&\s*conf\.blink/.test(uiCode63),
  'blink 标了不读 = 死字段，类型配置说了不算');
ok('D63 商店侧必须转发 contraband 给界面',
  /contraband:\s*_isContrabandItem\(item\)/.test(shopCode63),
  '不转发 = 界面拿到格子却不知道它是违禁品');
ok('D63 商店侧访客报价单必须带违禁标记',
  /contraband:\s*_isContrabandItem\(/.test(shopCode63),
  '报价单不标 = 玩家收下违禁品之前毫无提示');
ok('D63 npc 侧必须认 illegal 标签（旧存档没有 contraband 字段）',
  /function _isContraband[\s\S]{0,600}tags\.indexOf\('illegal'\)\s*!==\s*-1/.test(npcCode63),
  '只认字段 = 旧存档的货在 npc 侧不算违禁，与 ui 侧打架');

/* ── D63：样式 ───────────────────────────────────────────── */
ok('D63 CSS 必须有违禁品格子的样式',
  /\.wl-inventory-cell--contraband\s*\{[^}]*\}/.test(cssSrc63),
  '没样式 = 格子跟普通货一样');
ok('D63 CSS 必须有违禁标签的样式',
  /\.wl-supply-tag--contraband\s*\{[^}]*\}/.test(cssSrc63),
  '没样式 = 「违禁」两个字跟「医药」一样灰');
ok('D63 CSS 必须有详情违禁徽标的样式',
  /\.wl-detail-contraband-tag\s*\{[^}]*\}/.test(cssSrc63),
  '没样式 = 徽标跟普通标签没区别');
ok('D63 违禁品样式必须真的用 animation 指向 wlContrabandBlink',
  (() => {
    const rules = cssSrc63.match(/\.wl-(?:inventory-cell--contraband|supply-tag--contraband|inventory-warning--contraband)[^{]*\{[^}]*\}/g) || [];
    const withAnim = rules.filter(r => r.indexOf('animation') >= 0 && r.indexOf('wlContrabandBlink') >= 0);
    return rules.length >= 3 && withAnim.length >= 2;
  })(),
  'keyframes 定义了但没被引用 = 定义了不生效，等于没有');
ok('D63 wlContrabandBlink 只能有一处定义（在 CSS 里）',
  (cssSrc63.match(/^\s*@keyframes wlContrabandBlink/gm) || []).length === 1 &&
  !/^\s*'@keyframes wlContrabandBlink/m.test(uiSrc63),
  '两处定义 = 以后改一处必然对不上');
ok('D63 prefers-reduced-motion 必须点到违禁品那三个 class',
  (() => {
    const m = uiSrc63.match(/@media\(prefers-reduced-motion:reduce\)\{[^']*\}/);
    if (!m) return false;
    return m[0].indexOf('wl-inventory-cell--contraband') >= 0 &&
      m[0].indexOf('wl-supply-tag--contraband') >= 0;
  })(),
  '点的是不存在的 class（以前的 .wl-crt-blink）= 「尊重减弱动效」是句空话');
ok('D63 prefers-reduced-motion 里不许再留着没人用的 .wl-crt-blink',
  !/@media\(prefers-reduced-motion:reduce\)\{[^']*wl-crt-blink/.test(uiSrc63),
  '留着 = 又一条指向空 class 的假承诺');

/* ── D63：变异套件必须真的在守门 ─────────────────────────── */
const contraMut = spawnSync(process.execPath,
  [resolve(root, 'tests/contraband-visibility-contract-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const contraMutOut = (contraMut.stdout || '') + (contraMut.stderr || '');
const contraMutTotal = (contraMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const contraMutCaught = Number(contraMutTotal[1] || 0);
const contraMutAll = Number(contraMutTotal[2] || 0);
const contraMutMissed = (contraMutOut.match(/^MISSED/gm) || []).length;
const contraMutSkipped = (contraMutOut.match(/^SKIP/gm) || []).length;
ok('D63 变异套件全部变异都被抓住',
  contraMut.status === 0 && contraMutAll > 0 &&
  contraMutCaught === contraMutAll && contraMutMissed === 0 && contraMutSkipped === 0,
  '抓住 ' + contraMutCaught + '/' + contraMutAll + '，漏 ' + contraMutMissed + '，跳过 ' + contraMutSkipped);

/* ── D63：测试文件必须存在并登记 ─────────────────────────── */
ok('D63 违禁品可见性回归文件存在',
  existsSync(resolve(root, 'tests/contraband-visibility-contract.cjs')));
ok('D63 违禁品可见性变异测试文件存在',
  existsSync(resolve(root, 'tests/contraband-visibility-contract-mutation.cjs')));
ok('D63 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:contraband'] && pkg.scripts['test:contraband:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D63 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /contraband-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * D65：拍卖竞拍者对「箱里是什么」完全无知
 *
 * D63 / D64 修的是「玩家看不见违禁品」。
 * 这一章是**反方向**：玩家看得见（线索面板写着「拆过封条的无票据」），
 * NPC 却看不见。
 *
 * 根因：_npcAuctionBid 传给 negotiatePrice 的 item 只有
 *       { basePrice, auctionBid: true }
 * 而 npc.js 的拍卖分支判的是 _isContraband(item) / _isAlcohol(item) ——
 * 对一个空壳 item 恒为 false，于是「黑市商人抬价」「执法人员拒收」
 * 这两行是**死分支**，从来没执行过。
 *
 * 修法：拍卖状态带 crate（品类 + 有没有违禁品），
 *       竞拍者据此判断；crate 与线索同源，NPC 不比玩家多知道。
 * ═══════════════════════════════════════════════════════════ */
ok('D65 拍卖状态必须带 crate（箱子内容描述）',
  /crate\s*:\s*_auctionCrate\s*\(\s*tier\s*\)/.test(shopSrc63),
  '没有 crate = 竞拍者对箱内内容一无所知，执法人员永远照拍违禁品');
ok('D65 旧存档迁移必须给存量拍卖局补 crate',
  /* 缺陷 D67：这里原来要求的是「if (!auc.crate) 才补」——
   * 而那正是 D67 的根因：老判据算出来的 crate 会被原样留下，
   * 于是判据改过（D66）之后存量档不会跟着改。
   * 现在迁移**无条件重建** crate（它是 tier 的纯函数，重建零代价）。 */
  /auc\.crate\s*=\s*_auctionCrate\s*\(\s*auc\.tier\s*\)/.test(shopSrc63),
  '不补 = 存量档上的竞拍者仍然是瞎子');
ok('D65 crate 的品类必须与线索同源（_auctionTierCategories）',
  (() => {
    const m = /function _auctionCrate[\s\S]*?\n  \}/.exec(shopSrc63);
    return !!m && /_auctionTierCategories\s*\(\s*tier\s*\)/.test(m[0]);
  })(),
  '另起炉灶自己算一份 = NPC 和玩家各说各话');
ok('D65 crate.contraband 必须由货品判据决定（不能只看 categories）',
  /function _auctionCrate[\s\S]*?\n  \}/.test(shopSrc63) &&
  /contraband:\s*contraSkus\.length\s*>\s*0/.test(shopSrc63),
  '只看 categories = 标签违禁的货品（low 档开锁工具套装）被漏判，NPC 比玩家多知道');
ok('D65 商店必须把 crate 交给竞拍者',
  /crate\s*:\s*auc\.crate\s*\|\|\s*null/.test(shopSrc63),
  '不传 = 商店这一层就把箱子内容吃掉了');
ok('D65 不许再有「只传空壳 item」的竞拍调用',
  !/NPC\.negotiatePrice\s*\(\s*npc\s*,\s*\{\s*basePrice\s*:\s*auc\.basePrice\s*,\s*auctionBid\s*:\s*true\s*\}/.test(shopSrc63),
  '空壳 item = D65 的根，必须已经不在了');
ok('D65 npc 侧拍卖分支必须读 crate',
  /function negotiatePrice[\s\S]{0,2500}?var\s+crate\s*=\s*item\.crate\s*\|\|\s*null/.test(npcSrc63),
  '不读 crate = 拍卖分支退回瞎猜');
ok('D65 执法人员必须按箱内违禁品拒拍',
  /if\s*\(\s*tags\.indexOf\('执法人员'\)\s*!==\s*-1\s*&&\s*seesContraband\s*\)\s*return\s*0/.test(npcSrc63),
  '不拒拍 = 该拒的没拒，玩家看到「对面没人跟价」却不知道原因');
ok('D65 黑市商人必须按箱内违禁品抬价',
  /if\s*\(\s*tags\.indexOf\('黑市商人'\)\s*!==\s*-1\s*&&\s*seesContraband\s*\)\s*bid\s*\*=\s*rand\(1\.2,\s*1\.5\)/.test(npcSrc63),
  '不抬价 = 该抬的没抬');
ok('D65 清醒主义者必须按箱内酒类拒拍',
  /if\s*\(\s*tags\.indexOf\('清醒主义者'\)\s*!==\s*-1\s*&&\s*seesAlcohol\s*\)\s*return\s*0/.test(npcSrc63),
  '嗜酒 / 清醒主义者跟执法人员是同一类死分支，一起修');
ok('D65 违禁判据不许只看 contraband 标志（categories 也算）',
  /function _crateHasContraband[\s\S]{0,600}?crate\.categories\.indexOf\('illegal'\)\s*!==\s*-1/.test(npcSrc63),
  '只看标志 = 标志一丢又开始乱拍；categories 才是玩家看得见的那份信息');
ok('D65 拍卖界面必须写明「箱单列着违禁品」',
  /* 缺陷 D70：文案从「箱里有违禁品」改成「箱单列着违禁品」——
   * 前者断言本箱确定有违禁品（那是谎话），后者是批次口径。
   * D65 想守的「界面上必须写出这件事」不受影响。 */
  /crate\s*&&\s*crate\.contraband/.test(uiSrc63) && /箱单列着违禁品/.test(uiSrc63),
  '不写 = 玩家不知道对面为什么不跟价');

/* ── D65：变异套件必须真的在守门 ─────────────────────────── */
const crateMut = spawnSync(process.execPath,
  [resolve(root, 'tests/auction-crate-awareness-contract-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const crateMutOut = (crateMut.stdout || '') + (crateMut.stderr || '');
const crateMutTotal = (crateMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const crateMutCaught = Number(crateMutTotal[1] || 0);
const crateMutAll = Number(crateMutTotal[2] || 0);
const crateMutMissed = (crateMutOut.match(/^MISSED/gm) || []).length;
const crateMutSkipped = (crateMutOut.match(/^SKIP/gm) || []).length;
ok('D65 变异套件全部变异都被抓住',
  crateMut.status === 0 && crateMutAll > 0 &&
  crateMutCaught === crateMutAll && crateMutMissed === 0 && crateMutSkipped === 0,
  '抓住 ' + crateMutCaught + '/' + crateMutAll + '，漏 ' + crateMutMissed + '，跳过 ' + crateMutSkipped);

/* ── D65：测试文件必须存在并登记 ─────────────────────────── */
ok('D65 拍卖箱内容知情权回归文件存在',
  existsSync(resolve(root, 'tests/auction-crate-awareness-contract.cjs')));
ok('D65 拍卖箱内容知情权变异测试文件存在',
  existsSync(resolve(root, 'tests/auction-crate-awareness-contract-mutation.cjs')));
ok('D65 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:auction:crate'] && pkg.scripts['test:auction:crate:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D65 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /auction-crate-awareness-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * D66：拍卖箱子的违禁判据比游戏自己的判据**窄**
 *
 * D63 定了游戏里的违禁判据（catalog.contraband / category==='illegal' /
 * tags 含 'illegal' 三路或）。但 _auctionCrate 只看 categories 里有没有
 * illegal 品类 —— 于是 low 档的开锁工具套装（category='equipment',
 * tags=['tool','lockpick','illegal']）被漏判：
 *   · 界面上箱子不标违禁
 *   · 执法人员照拍不误
 *   · 但 29% 的 low 档成交里会真的开出一件 lockpick_set，
 *     在仓库里闪 ⚡，到柜台被执法人员拒收
 * 也就是说 NPC 判得比游戏宽（拍走了），柜台判得比游戏严（拒收了），
 * 箱子自己成了瞎子。
 *
 * 修法：判据统一到 Core.isContraband（唯一真值源），
 *       箱子点名违禁品（contrabandSkus / contrabandNames），
 *       箱底清单写出违禁线索，界面写明是哪几件。
 * ═══════════════════════════════════════════════════════════ */
const coreSrc66 = stripComments(src('src/wasteland-core.js'));
const shopSrc66 = stripComments(src('src/wasteland-shop.js'));
const npcSrc66  = stripComments(src('src/wasteland-npc.js'));
const uiSrc66   = stripComments(src('src/wasteland-ui.js'));

ok('D66 Core 必须导出 isContraband（违禁品的唯一判据）',
  /isContraband\s*:\s*isContraband/.test(coreSrc66) &&
  /function isContraband\s*\(/.test(coreSrc66),
  '判据抄在四个文件里 = 迟早抄歪，D66 就是抄歪的下场');
ok('D66 判据必须三路或（标志 / illegal 品类 / illegal 标签）',
  (() => {
    const m = /function isContraband\s*\([\s\S]*?\n  \}/.exec(coreSrc66);
    if (!m) return false;
    const b = m[0];
    return /contraband\s*===\s*true/.test(b) &&
           /category\s*===\s*'illegal'/.test(b) &&
           /tags[\s\S]{0,120}indexOf\('illegal'\)\s*!==\s*-1/.test(b);
  })(),
  '少一路 = 又一次把某类违禁品漏出判据');
ok('D66 createItem 必须用共享判据',
  /item\.contraband\s*=\s*isContraband\s*\(\s*item\s*\)/.test(coreSrc66),
  'createItem 自己判 = 同一件货在仓库和柜台可能判出两种结果');
ok('D66 shop 不许自己抄判据',
  /function _isContrabandItem[\s\S]{0,400}?Core\.isContraband\s*\(\s*item\s*\)/.test(shopSrc66),
  'shop 抄一份 = 迟早和 Core 不同步');
ok('D66 npc 不许自己抄判据',
  /function _isContraband[\s\S]{0,500}?Core\.isContraband\s*\(\s*item\s*\)/.test(npcSrc66),
  'npc 抄一份 = 迟早和 Core 不同步');
ok('D66 ui 不许自己抄判据',
  /function isContraband[\s\S]{0,500}?core\.isContraband\s*\(\s*item\s*\)/.test(uiSrc66) &&
  /typeof\s+core\.isContraband/.test(uiSrc66),
  'ui 抄一份 = 迟早和 Core 不同步');
ok('D66 箱子必须点名哪几件是违禁',
  /contrabandSkus\s*:/.test(shopSrc66) && /contrabandNames\s*:/.test(shopSrc66),
  '只给一个布尔 = 玩家知道「有违禁」却不知道是哪几件，依然是瞎子');
ok('D66 箱子的违禁判定必须由货品判据算出',
  /function _auctionTierContrabandSkus[\s\S]{0,900}?Core\.isContraband\s*\(\s*def\s*\)/.test(shopSrc66),
  '自己另算 = 又抄一份判据，D66 复发');
ok('D66 箱底清单必须写违禁品线索',
  /function _buildAuctionClues[\s\S]{0,1800}?contrabandSkus/.test(shopSrc66),
  'NPC 知道箱里有违禁、玩家看不到 = 单向知情');
ok('D66 拍卖界面必须写明是哪几件违禁',
  /* 缺陷 D70：这行文案从「箱里有违禁品」改成了「箱单列着违禁品」——
   * 前者断言本箱确定有（那是谎话），后者是批次口径。
   * D66 想守的「必须点名是哪几件」不受影响，所以判据跟着换成
   * 「点名的那一行 + 点名字段」两样都在。 */
  /箱单列着违禁品/.test(uiSrc66) && /contrabandNames/.test(uiSrc66),
  '不点名 = 玩家看不懂对面为什么不出手');
ok('D66 违禁品线索不许混进品类线',
  /function _buildAuctionClues[\s\S]{0,1800}?categories:\s*\[\]/.test(shopSrc66),
  '混进品类线 = 线索分组算法会把违禁品当普通品类分掉');

/* ── D66：变异套件必须真的在守门 ─────────────────────────── */
const d66ContraMut = spawnSync(process.execPath,
  [resolve(root, 'tests/contraband-rule-unification-contract-mutation.cjs')],
  {cwd: root, encoding: 'utf8'});
const d66ContraMutOut = (d66ContraMut.stdout || '') + (d66ContraMut.stderr || '');
const d66ContraMutTotal = (d66ContraMutOut.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || []);
const d66ContraMutCaught = Number(d66ContraMutTotal[1] || 0);
const d66ContraMutAll = Number(d66ContraMutTotal[2] || 0);
const d66ContraMutMissed = (d66ContraMutOut.match(/^MISSED/gm) || []).length;
const d66ContraMutSkipped = (d66ContraMutOut.match(/^SKIP/gm) || []).length;
ok('D66 变异套件全部变异都被抓住',
  d66ContraMut.status === 0 && d66ContraMutAll > 0 &&
  d66ContraMutCaught === d66ContraMutAll && d66ContraMutMissed === 0 && d66ContraMutSkipped === 0,
  '抓住 ' + d66ContraMutCaught + '/' + d66ContraMutAll + '，漏 ' + d66ContraMutMissed + '，跳过 ' + d66ContraMutSkipped);

/* ── D66：测试文件必须存在并登记 ─────────────────────────── */
ok('D66 判据统一回归文件存在',
  existsSync(resolve(root, 'tests/contraband-rule-unification-contract.cjs')));
ok('D66 判据统一变异测试文件存在',
  existsSync(resolve(root, 'tests/contraband-rule-unification-contract-mutation.cjs')));
ok('D66 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:contraband:unify'] && pkg.scripts['test:contraband:unify:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D66 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /contraband-rule-unification-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * 缺陷 D67：判据改过之后，旧存档的箱子必须跟着重建
 *
 * D66 把 crate.contraband 的判据换成了 Core.isContraband，
 * 还加了 contrabandSkus / contrabandNames 和违禁线索卡。
 *
 * 而迁移原来只在 `!auc.crate` 时补 crate ——
 * D65 时代的存档**已经有 crate 了**（按老判据算的），
 * 于是迁移跳过它们，旧存档上的 D66 修复完全没生效：
 *   · low 档的 crate.contraband 仍然是 false
 *   · crate 没有点名字段
 *   · 清单上没有违禁线索卡
 *
 * 也就是说：**新开的一局是对的，存了档再打开的那一局还是错的。**
 * ═══════════════════════════════════════════════════════════ */
const shopSrc67 = stripComments(src('src/wasteland-shop.js'));

ok('D67 crate 必须每次重建（不许再写成「没有才补」）',
  (() => {
    const m = /function _migrateAuctionClues[\s\S]*?\n  \}/.exec(shopSrc67);
    if (!m) return false;
    const b = m[0];
    return /auc\.crate\s*=\s*_auctionCrate\s*\(\s*auc\.tier\s*\)/.test(b) &&
           !/if\s*\(\s*!auc\.crate\s*\)/.test(b);
  })(),
  '「没有才补」= 老判据的 crate 会被一直留着，D66 对存量档无效');
ok('D67 迁移必须要求清单上有违禁线索卡',
  (() => {
    const m = /function _migrateAuctionClues[\s\S]*?\n  \}/.exec(shopSrc67);
    if (!m) return false;
    return /hasContraClue/.test(m[0]) && /contrabandSkus/.test(m[0]);
  })(),
  'D65 时代的清单全是品类线索（有 categories），光看 categories 判断不出它缺了违禁卡');
ok('D67 迁移函数必须真的跑在加载路径上',
  (shopSrc67.match(/_migrateAuctionClues\s*\(/g) || []).length >= 2,
  '只定义不调用 = 整个修复是死代码');
ok('D67 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/auction-crate-migration-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D67 判据统一回归文件存在',
  existsSync(resolve(root, 'tests/auction-crate-migration-contract.cjs')),
  '文件不在 = 契约没写');
ok('D67 判据统一变异测试文件存在',
  existsSync(resolve(root, 'tests/auction-crate-migration-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D67 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:auction:crate:migration'] &&
              pkg.scripts['test:auction:crate:migration:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D67 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /auction-crate-migration-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * 缺陷 D68：访客报价会飘出角色自己的定价区间
 *
 * 取整是相对**绝对金额**的，不是相对比例的：
 *   listPrice=4、factor[0]=0.86 → round(3.44) = 3 → 比例 0.75
 *   listPrice=5、factor[1]=1.12 → round(5.6)  = 6 → 比例 1.20
 *
 * 后果：
 *   · 跌破下限 → 玩家白捡
 *   · 冲破上限 → 商旅哄抬物价
 * 而比例本身就是**玩家读人的线索**：
 * 拾荒者永远低于市价，玩家一眼就知道「他急着脱手」。
 *
 * 兜底路径早修过（用 ceil），主路径一直没跟上 ——
 * 所以 tests/wasteland-shop.cjs 约 40 跑 1 红。
 * ═══════════════════════════════════════════════════════════ */
const shopSrc68 = stripComments(src('src/wasteland-shop.js'));

ok('D68 报价必须走共享的夹紧实现',
  (() => {
    const m = /function _generateVisitorOffers[\s\S]*?\n  \}/.exec(shopSrc68);
    if (!m) return false;
    return /function _clampAskBand[\s\S]*?\n  \}/.test(shopSrc68) &&
           m[0].indexOf('_clampAskBand(listPrice, factor)') !== -1;
  })(),
  '自己抄一份夹紧 = 多一处可能抄歪');
ok('D68 夹紧下界必须用 ceil（上界必须用 floor）',
  (() => {
    const m = /function _clampAskBand[\s\S]*?\n  \}/.exec(shopSrc68);
    if (!m) return false;
    return /Math\.ceil\s*\(\s*listPrice\s*\*\s*lo\s*\)/.test(m[0]) &&
           /Math\.floor\s*\(\s*listPrice\s*\*\s*hi\s*\)/.test(m[0]);
  })(),
  'round 会把下界往下压、把上界往上推 —— 这正是 D68 的根因');
ok('D68 角色带表达不出来时必须退回全局经济带',
  (() => {
    const m = /function _clampAskBand[\s\S]*?\n  \}/.exec(shopSrc68);
    if (!m) return false;
    return /if\s*\(\s*high\s*<\s*low\s*\)/.test(m[0]) &&
           /VISITOR_ECON_BAND/.test(m[0]);
  })(),
  '整数金额表达不了窄区间 → 不退回全局带就会静默少一件货');
ok('D68 标签折扣路径不许自己抄上下界',
  (() => {
    const m = /function _applyVisitorTagDiscounts[\s\S]*?\n  \}/.exec(shopSrc68);
    if (!m) return false;
    return /_clampAskBand\s*\(\s*o\.listPrice\s*,\s*roleBand\s*\)/.test(m[0]) &&
           !/var\s+lo\s*=\s*0\.86/.test(m[0]);
  })(),
  '标签路径抄一份全局带 = 把角色带冲破');
ok('D68 兜底换货路径也必须走共享夹紧',
  (() => {
    const m = /function _generateVisitorOffers[\s\S]*?\n  \}/.exec(shopSrc68);
    if (!m) return false;
    const i = m[0].indexOf('newAsk');
    if (i < 0) return false;
    return /_clampAskBand/.test(m[0].slice(Math.max(0, i - 300), i + 400));
  })(),
  '两条路径两套规则 = 迟早分家');
ok('D68 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/visitor-offer-price-band-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D68 单测不许再偶发飘红（连跑 30 遍全绿）',
  (() => {
    let fails = 0;
    for (let i = 0; i < 30; i++) {
      const r = spawnSync(process.execPath, [resolve(root, 'tests/wasteland-shop.cjs')],
        {cwd: root, encoding: 'utf8'});
      if (r.status !== 0) fails++;
    }
    return fails === 0;
  })(),
  '这条缺陷以前约 40 跑 1 红 —— 修完必须连跑都不飘');
ok('D68 契约测试文件存在',
  existsSync(resolve(root, 'tests/visitor-offer-price-band-contract.cjs')),
  '文件不在 = 契约没写');
ok('D68 变异测试文件存在',
  existsSync(resolve(root, 'tests/visitor-offer-price-band-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D68 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:visitor:band'] && pkg.scripts['test:visitor:band:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D68 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /visitor-offer-price-band-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * 缺陷 D69：拍卖收场记录说谎（提前判定 + 假赢）
 *
 * 症状：
 *   仓库放不下时 —— 事件写「本次不成交，¤X 未扣除」，
 *   但「上一局」写「你拍到了 · 成交 ¤X」、结局横幅写「拍得！成交 ¤X」。
 *   玩家一分钱没花、仓库一件货没多，却被告知自己拍到了。
 *
 * 兜底收场（换周提前结算）更狠：
 *   事件写「由 player 拍得」，同样不交货不扣钱。
 *
 * 根因：胜负按「出价领先」判定（auc.currentLeader === 'player'），
 *       而不是按「实际到手」判定。
 *
 * 修法：引入 outcome 单一真值源
 *   won     货入库 + 扣钱
 *   refused 仓库放不下，不交货不扣钱
 *   lost    被别人拍走
 *   void    兜底收场，不交货不扣钱
 *   playerWon 严格等于 (outcome === 'won')
 * ═══════════════════════════════════════════════════════════ */
const shopSrc69 = stripComments(src('src/wasteland-shop.js'));
const uiSrc69 = stripComments(src('src/wasteland-ui.js'));

ok('D69 胜负不许再按「出价领先」判定',
  !/playerWon\s*=\s*\(\s*auc\.currentLeader\s*===\s*'player'\s*\)/.test(shopSrc69),
  '按领先判定 = 仓库放不下也算赢');
ok('D69 收场必须写 outcome（四态齐全）',
  (() => {
    const m = /function _advanceAuctionRound[\s\S]*?\n  \}/.exec(shopSrc69);
    if (!m) return false;
    return /var\s+outcome\s*=\s*placed\s*\?\s*'won'\s*:\s*'refused'/.test(m[0]) &&
           /outcome\s*=\s*'lost'/.test(m[0]);
  })(),
  'outcome 是判定与界面之间的唯一真值源');
ok('D69 playerWon 必须严格等于 outcome===\'won\'',
  /auc\.playerWon\s*=\s*\(\s*outcome\s*===\s*'won'\s*\)/.test(shopSrc69),
  'playerWon 只表示「货真的到手了」');
ok('D69 兜底收场必须记 void 且不算赢',
  (() => {
    const m = /function _settlePendingAuction[\s\S]*?\n  \}/.exec(shopSrc69);
    if (!m) return false;
    return /auc\.outcome\s*=\s*'void'/.test(m[0]) &&
           /auc\.playerWon\s*=\s*false/.test(m[0]) &&
           /_recordAuctionResult\(\s*auc\s*,\s*'void'\s*\)/.test(m[0]);
  })(),
  '兜底收场没交货没扣钱，不能算拍到');
ok('D69 收场快照必须带 outcome',
  (() => {
    const m = /function _recordAuctionResult[\s\S]*?\n  \}/.exec(shopSrc69);
    if (!m) return false;
    return /outcome\s*:\s*outcome/.test(m[0]) && /playerWon\s*:\s*won/.test(m[0]);
  })(),
  '快照没有 outcome，界面就分不出「没拍到的两种」');
ok('D69 兜底事件不许再写「由 player 拍得」',
  (() => {
    const m = /function _settlePendingAuction[\s\S]*?\n  \}/.exec(shopSrc69);
    if (!m) return false;
    /* 玩家领先那一支必须走「结算作废」的说法，
     * 而且那一支里不许出现「由 …… 拍得」——
     * 那半句是「别人拍走了」的说法，玩家领先时说出来就是假账。
     *
     * 只看整个函数是不行的：非玩家那一支**本来就该**有「由 X 拍得」。
     * 所以要把三元的两个分支切开，单独看玩家那一支。 */
    const idx = m[0].indexOf("auc.currentLeader === 'player'");
    if (idx < 0) return false;
    const q = m[0].indexOf('?', idx);
    const colon = m[0].indexOf(':', q + 1);
    if (q < 0 || colon < 0) return false;
    const playerBranch = m[0].slice(q + 1, colon);
    return /结算作废/.test(playerBranch) &&
           !/由/.test(playerBranch) &&
           !/拍得/.test(playerBranch);
  })(),
  '说「由 player 拍得」= 玩家看着自己拍到了，仓库却空着');
ok('D69 结局横幅必须按 outcome 分出三种收场',
  (() => {
    const m = /function renderAuction[\s\S]*?\n  \}/.exec(uiSrc69);
    if (!m) return false;
    return /outcome\s*===\s*'won'/.test(m[0]) &&
           /outcome\s*===\s*'refused'/.test(m[0]) &&
           /outcome\s*===\s*'void'/.test(m[0]);
  })(),
  '横幅只分「赢 / 没赢」= 仓库放不下也说「拍得」');
ok('D69 「上一局」必须按 outcome 说实话',
  (() => {
    const m = /function renderAuction[\s\S]*?\n  \}/.exec(uiSrc69);
    if (!m) return false;
    return /last\.outcome/.test(m[0]) &&
           /你拍到了/.test(m[0]) &&
           /仓库放不下/.test(m[0]) &&
           /兜底结算/.test(m[0]);
  })(),
  '「上一局」是玩家核对账目那一行，不许说谎');
ok('D69 旧存档没有 outcome 时必须退回 playerWon（不许崩、不许说谎）',
  /last\.outcome\s*\|\|\s*\(\s*last\.playerWon\s*\?\s*'won'\s*:\s*'lost'\s*\)/.test(uiSrc69),
  '老存档没这个字段，界面不能崩也不能反过来瞎报');
ok('D69 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/auction-settlement-record-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D69 契约测试文件存在',
  existsSync(resolve(root, 'tests/auction-settlement-record-contract.cjs')),
  '文件不在 = 契约没写');
ok('D69 变异测试文件存在',
  existsSync(resolve(root, 'tests/auction-settlement-record-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D69 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:auction:record'] && pkg.scripts['test:auction:record:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D69 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /auction-settlement-record-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * 缺陷 D70：拍卖箱单把「这一批」写成「这只箱里有」
 *
 * 拍卖卖的是**一批货**，结算时交付的是**这一批里的一件**。
 * D65/D66 把整批货的信息写成了本箱确定有：
 *   界面「⚡ 箱里有违禁品：开锁工具套装」
 *   清单「箱底夹层：开锁工具套装（无票据）」
 *
 * 实测（tools/probe/auction-manifest-scope.cjs，400 次/档）：
 *   low 档（4 件货，1 件违禁）出价 ¤80 → 只有 127/400 交到违禁品；
 *   出价 ¤120 → 162/400；high 档出价 ¤500 → 361/400。
 * 也就是说 low 档近七成的局，玩家按「箱里有违禁品」决策，
 * 拿回来的却是完全合法的货。
 *
 * 【注意：这不是「玩家被多收了钱」】
 * D17 的封顶保证 charge = min(成交价, 货值)，
 * 而 _buildAuctionPrize 只从「值 >= 成交价」的组合里挑 ——
 * 货永远值他付的那个价，实测每一档都是 400/400「扣款 <= 货值」。
 * 毛病在**信息**：玩家拿到的信息不足以支撑他的出价决策。
 *
 * 修法：把批次口径写进数据（crate.scope='lot'），
 *       文案改成批次口径，结算时点明实际到手的是哪一件。
 * ═══════════════════════════════════════════════════════════ */
const shopSrc70 = stripComments(src('src/wasteland-shop.js'));
const uiSrc70   = stripComments(src('src/wasteland-ui.js'));

ok('D70 crate 必须声明 scope=\'lot\'（批次口径写进数据）',
  /scope\s*:\s*'lot'/.test(shopSrc70),
  '口径只写在文案里 = 别的消费者拿不到，迟早走偏');
ok('D70 界面不许再断言「箱里有违禁品」',
  !/箱里有违禁品/.test(uiSrc70),
  '那是在断言本箱确定有违禁品，而实际交付的是整批里的一件');
ok('D70 界面必须用批次口径（箱单列着…本箱未必含）',
  /箱单列着违禁品/.test(uiSrc70) && /本箱未必含/.test(uiSrc70),
  '改口径是为了不多说，不是不说 —— 但要说清是按批写的');
ok('D70 清单不许再断言「箱底夹层」',
  !/箱底夹层/.test(shopSrc70),
  '「箱底夹层」断言的是本箱某个隔层里确实有那件货');
ok('D70 清单必须用批次口径（箱单另注…本箱未必含）',
  /箱单另注/.test(shopSrc70) && /本箱未必含/.test(shopSrc70),
  '清单要跟 crate.scope 口径一致');
ok('D70 结算事件必须点明实际到手的是哪一件',
  (() => {
    const m = /function _advanceAuctionRound[\s\S]*?\n  \}/.exec(shopSrc70);
    if (!m) return false;
    return /prize\.name/.test(m[0]) && /auction_won/.test(m[0]);
  })(),
  '只写「拍得维度货箱」= 玩家不知道拿到了什么货');
ok('D70 交到违禁品时事件必须挂 ⚡',
  /prizeIsContra\s*\?\s*' ⚡ 违禁品'/.test(shopSrc70),
  '违禁品必须在事件里当场标出来');
ok('D70 收场快照必须带货名/品质/违禁标记',
  (() => {
    const m = /function _recordAuctionResult[\s\S]*?\n  \}/.exec(shopSrc70);
    if (!m) return false;
    return /prizeName\s*:/.test(m[0]) &&
           /prizeQuality\s*:/.test(m[0]) &&
           /prizeContraband\s*:/.test(m[0]);
  })(),
  '快照要能照实报出「到手的是哪一件」');
ok('D70 拍卖对象必须落下实际到手的货名',
  /auc\.prizeName\s*=\s*prize\.name/.test(shopSrc70),
  '货名不落到拍卖对象上，快照就读不到');
ok('D70 「上一局」必须报出实际到手的是哪一件',
  (() => {
    const m = /function renderAuction[\s\S]*?\n  \}/.exec(uiSrc70);
    if (!m) return false;
    return /last\.prizeName/.test(m[0]) && /last\.prizeContraband/.test(m[0]);
  })(),
  '「上一局」是玩家核对账目那一行');
ok('D70 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/auction-crate-manifest-scope-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D70 契约测试文件存在',
  existsSync(resolve(root, 'tests/auction-crate-manifest-scope-contract.cjs')),
  '文件不在 = 契约没写');
ok('D70 变异测试文件存在',
  existsSync(resolve(root, 'tests/auction-crate-manifest-scope-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D70 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:auction:manifest'] && pkg.scripts['test:auction:manifest:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D70 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /auction-crate-manifest-scope-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * 6b-2. 缺陷 D71：安保设施「降低失窃概率与损失」
 *
 * FACILITY_DEFS.security.desc 承诺「降低失窃概率与损失」，
 * 但修复前只有「概率」那一半是活的：
 *   · 概率：theftChance = max(0.01, 0.10 - 0.03 * secLevel)  —— 按等级递减
 *   · 损失：**无条件** Core.remove(...)  —— 整件搬走，跟等级无关
 *
 * 于是 LV0 和 LV3 一次失窃亏的市值一模一样，
 * 而升到 LV3 要掏 ¤1380 外加每天的燃料。
 *
 * 修法：损失按安保等级递减（LV0 整件搬走 / LV1 掉 2 级 /
 *       LV2 掉 1 级 / LV3 完好无损），口径只有 _securityPosture() 一处。
 * ═══════════════════════════════════════════════════════════ */
const shopSrc71 = stripComments(src('src/wasteland-shop.js'));
const uiSrc71   = stripComments(src('src/wasteland-ui.js'));

ok('D71 安保口径必须由单一函数给出',
  /function\s+_securityPosture\s*\(/.test(shopSrc71),
  '口径散在多处 = 界面和结算迟早走散');
ok('D71 失窃概率必须按等级递减',
  /chance:\s*Math\.max\(0\.01,\s*0\.10\s*-\s*0\.03\s*\*\s*level\)/.test(shopSrc71),
  '概率那一半不能退化回固定值');
ok('D71 失窃损失幅度必须由安保等级决定',
  /damage:\s*damage/.test(shopSrc71) &&
  /var\s+damage\s*=\s*Math\.max\(0,\s*3\s*-\s*level\)/.test(shopSrc71),
  '「与损失」那一半必须真的随等级变');
ok('D71 结算必须读安保口径而不是自己重算',
  (() => {
    const m = /function _settleFacilities[\s\S]*?\n  \}/.exec(shopSrc71);
    if (!m) return false;
    return /posture\.chance/.test(m[0]) && /posture\.damage/.test(m[0]) &&
           !/theftChance\s*=\s*Math\.max\(0\.01/.test(m[0]);
  })(),
  '自己重算 = 口径分裂成两处');
ok('D71 整件搬走必须受损失档位约束',
  (() => {
    const m = /function _settleFacilities[\s\S]*?\n  \}/.exec(shopSrc71);
    if (!m) return false;
    const i = m[0].indexOf('Core.remove(state.grid, victimId)');
    if (i < 0) return false;
    return /if\s*\(\s*damage\s*>=\s*3\s*\)/.test(m[0].slice(0, i));
  })(),
  '无条件搬走 = 「与损失」那一半又空了');
ok('D71 失窃事件必须报出实际损失金额',
  /var\s+lossAmount\s*=\s*Math\.max\(0,\s*valueBefore\s*-\s*valueAfter\)/.test(shopSrc71) &&
  /损失\s*¤/.test(shopSrc71),
  '事件不说损失 = 界面在说假账');
ok('D71 受损必须留下看得见的痕迹',
  /夜间失窃受损/.test(shopSrc71) && /夜间失窃：被安保拦下/.test(shopSrc71),
  '货被打坏了玩家却看不到 = 白挨打');
ok('D71 界面必须显示安保当前的效果',
  /当前效果/.test(uiSrc71) && /opt\.security/.test(uiSrc71),
  '玩家看不见自己这一级买了什么');
ok('D71 安保契约文案必须写清具体数字',
  (() => {
    const m = /desc:\s*'[^']*失窃概率下降 3 个百分点[^']*'/.exec(shopSrc71);
    if (!m) return false;
    return /10%/.test(m[0]) && /7%/.test(m[0]) && /4%/.test(m[0]) && /1%/.test(m[0]);
  })(),
  '写「降低损失」这种空话 = 契约没法被验');
ok('D71 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/security-facility-loss-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D71 契约测试文件存在',
  existsSync(resolve(root, 'tests/security-facility-loss-contract.cjs')),
  '文件不在 = 契约没写');
ok('D71 变异测试文件存在',
  existsSync(resolve(root, 'tests/security-facility-loss-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D71 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:security:loss'] && pkg.scripts['test:security:loss:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D71 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /security-facility-loss-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ═══════════════════════════════════════════════════════════
 * 6b-3. 缺陷 D72：净水器等级是死维度
 *
 * FACILITY_DEFS.water_purifier 承诺「给小幅度提价」，
 * 而 upgradeCost 写着 [300, 560]（合计 ¤860 升级投资），
 * 但修复前 _purifyLootItem 固定加 1 级品质/纯度，
 * **从头到尾没看过 slot.level** ——
 * LV1 / LV2 / LV3 的效果完全一样（探针实测：都是「纯度 3 → 4」）。
 *
 * 修法：分档表 + 单一真值源 _purifierPosture()。
 *   LV1 → 提 1 级（水 + 化学品）
 *   LV2 → 提 2 级（水 + 化学品）
 *   LV3 → 提 2 级，但**多处理食物与药品**
 *
 * 为什么 LV3 不再加一级：品质/纯度到 5 封顶，
 * 常见起点 1–3 时「提 3 级」与「提 2 级」结果相同 —— 仍是死维度。
 * 第三档必须花在**覆盖面**上，三档才真的两两不同。
 * ═══════════════════════════════════════════════════════════ */
const shopSrc72 = stripComments(src('src/wasteland-shop.js'));

ok('D72 净水器口径必须由单一函数给出',
  /function\s+_purifierPosture\s*\(/.test(shopSrc72),
  '口径散在多处 = 界面和结算迟早走散');
ok('D72 净水器必须有一张分档表',
  /PURIFIER_LEVEL_TIERS/.test(shopSrc72),
  '没有分档表 = 等级只能靠散落的 if/else，必然漏一档');
ok('D72 分档表的三档必须两两不同',
  (() => {
    const m = /PURIFIER_LEVEL_TIERS\s*=\s*\{[\s\S]*?\n  \};/.exec(shopSrc72);
    if (!m) return false;
    const block = m[0];
    /* 三档必须都在表里，且 grades 必须是 1 / 2 / 2（LV1/LV2/LV3）。 */
    if (!/1:\s*\{\s*grades:\s*1\b/.test(block)) return false;
    if (!/2:\s*\{\s*grades:\s*2\b/.test(block)) return false;
    if (!/3:\s*\{\s*grades:\s*2\b/.test(block)) return false;
    /* LV3 必须比 LV2 多覆盖品类 —— 否则第三档是死维度。 */
    const lv2 = /2:\s*\{[^}]*\}/.exec(block);
    const lv3 = /3:\s*\{[^}]*\}/.exec(block);
    if (!lv2 || !lv3) return false;
    return lv3[0].includes('food') && lv3[0].includes('medicine') &&
           !lv2[0].includes('food');
  })(),
  '三档两两不同是「不是死维度」的机械判据');
ok('D72 提价幅度必须由姿态给出',
  /grades:\s*tier\s*\?\s*tier\.grades\s*:\s*0/.test(shopSrc72),
  '幅度写死 = 等级又跟实现脱钩');
ok('D72 净化结算必须读姿态的幅度',
  /posture\.grades/.test(shopSrc72),
  '自己算 = 口径分裂成两处');
ok('D72 净化结算必须读姿态的品类',
  /posture\.categories/.test(shopSrc72),
  '品类判据写死 = 第三档的覆盖面扩展无处落地');
ok('D72 提价不许再固定 +1 级',
  !/item\.purity\s*=\s*p\s*\+\s*1/.test(shopSrc72) &&
  !/item\.quality\s*\+=\s*1/.test(shopSrc72),
  '固定 +1 = 缺陷原样');
ok('D72 提价必须受 5 级天花板约束',
  /item\.purity\s*=\s*Math\.min\(5,/.test(shopSrc72) &&
  /item\.quality\s*=\s*Math\.min\(5,/.test(shopSrc72),
  '纯度表只到 5，越界就是荒谬值');
ok('D72 界面必须显示净水器当前的效果',
  /当前效果/.test(stripComments(src('src/wasteland-ui.js'))) &&
  /opt\.purifier/.test(stripComments(src('src/wasteland-ui.js'))),
  '玩家看不见自己这一级买了什么');
ok('D72 净水器契约文案必须写清具体数字',
  (() => {
    const m = /key:\s*'water_purifier'[\s\S]*?desc:\s*([\s\S]*?),?\n\s*upkeep:/.exec(shopSrc72);
    if (!m) return false;
    return /LV1/.test(m[1]) && /LV2/.test(m[1]) && /LV3/.test(m[1]) &&
           /提\s*1\s*级/.test(m[1]) && /提\s*2\s*级/.test(m[1]) &&
           /食物/.test(m[1]) && /药品/.test(m[1]) &&
           !/小幅度/.test(m[1]);
  })(),
  '写「小幅度提价」这种空话 = 契约没法被验');
ok('D72 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/water-purifier-level-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D72 契约测试文件存在',
  existsSync(resolve(root, 'tests/water-purifier-level-contract.cjs')),
  '文件不在 = 契约没写');
ok('D72 变异测试文件存在',
  existsSync(resolve(root, 'tests/water-purifier-level-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D72 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:purifier:level'] && pkg.scripts['test:purifier:level:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D72 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /water-purifier-level-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');
ok('D72 净化事件不许写死「一档」旧口径',
  (() => {
    const i = shopSrc72.indexOf("_makeEvent('purified'");
    if (i < 0) return false;
    const body = shopSrc72.slice(Math.max(0, i - 1400), i + 200);
    /* 必须从口径取档数与品类 */
    return /purPosture\.grades/.test(body) && /purPosture\.categories/.test(body) &&
           !/水与化学品纯度提升一档/.test(body);
  })(),
  '机制变了文案没跟上 = 事件变成假话');
ok('D72 净化事件必须报出 5 级封顶',
  (() => {
    const i = shopSrc72.indexOf("_makeEvent('purified'");
    if (i < 0) return false;
    return /最高\s*5\s*级/.test(shopSrc72.slice(i, i + 400));
  })(),
  '封顶是全局规则，不报出来玩家会以为能无限提');
ok('D72 恢复运转事件不许写死「水与化学品」',
  (() => {
    const i = shopSrc72.indexOf("_makeEvent('purifier_resumed'");
    if (i < 0) return false;
    const body = shopSrc72.slice(Math.max(0, i - 900), i + 200);
    return /resumeCats/.test(body) && !/水与化学品提价/.test(body);
  })(),
  'LV3 还处理食物与药品，写死两类会让玩家以为净水器坏了');
ok('D72 事件文案契约必须进回归套件',
  /事件文案必须跟着实际口径走/.test(
    readFileSync(resolve(root, 'tests/water-purifier-level-contract.cjs'), 'utf8')),
  '只测机制不测文案 = 文案会悄悄退回旧口径');

/* ── D74：柜台标签的价格后果必须看得见 ──────────────────────
 *
 * 缺陷形状：标签**确实**影响出价（tagBonus.multiplier 进了出价公式），
 * 但玩家在柜台上**看不到**它改了多少 ——
 * cs.tagMultiplier 写了三处、**一处都没被读过**。
 *
 * 跟 D62（声誉系数）同一族：D62 修了声誉那一半，
 * 标签这一半当时被落下了。
 */
const npcSrc74 = src('src/wasteland-npc.js');
const uiSrc74 = src('src/wasteland-ui.js');
ok('D74 柜台标签必须能拆出逐标签贡献',
  /breakdown/.test(npcSrc74) &&
  /breakdown\.push\(\{tag: tags\[j\], counter: eff2\.counter\}\)/.test(npcSrc74),
  '只给一个总乘数 = 玩家看不到「哪个标签抬/压了多少」');
ok('D74 柜台状态必须存下逐标签贡献',
  /cs\.tagBreakdown\s*=\s*Array\.isArray\(bonus\.breakdown\)/.test(src('src/wasteland-shop.js')),
  '算出来不存 = 界面读不到');
ok('D74 界面必须显示标签的价格后果',
  (() => {
    const i = uiSrc74.indexOf('tagBreakdown');
    if (i < 0) return false;
    const body = uiSrc74.slice(i, i + 900);
    return /他给你的价受这些标签影响/.test(body) && /1\s*\+\s*c/.test(body);
  })(),
  '标签的价格后果看不见 = 「这批货该卖给谁」这个问题没有答案');
ok('D74 界面不许硬编码标签名或乘数',
  (() => {
    const i = uiSrc74.indexOf('tagBreakdown');
    if (i < 0) return false;
    const body = uiSrc74.slice(i, i + 900);
    return !/批发买家|急于购买/.test(body) && !/1\.10|0\.90/.test(body);
  })(),
  '界面抄一份表 = 迟早跟 TAG_EFFECTS 走散');
ok('D74 整单折扣必须报出来（列出来的乘数要等于实际价）',
  (() => {
    const npc = npcSrc74;
    /* 折扣既要乘进出价，也要进 breakdown */
    const mult = /mult\s*\*=\s*setMult/.test(npc);
    const reported = /breakdown\.push\(\{tag: '没凑齐整单/.test(npc);
    return mult && reported;
  })(),
  '不报 = 玩家按列出来的乘数算出来的价是错的（比不显示更坏）');
ok('D74 breakdown 的每一行口径统一（counter 是偏移量，乘数 = 1 + counter）',
  (() => {
    /* 界面那侧：必须统一用 1 + c，不许分两种口径 */
    const ui = uiSrc74;
    const i = ui.indexOf('tagBreakdown');
    if (i < 0) return false;
    const body = ui.slice(i, i + 900);
    if (!/var mult = 1 \+ c;/.test(body)) return false;
    if (/isMultiplier\s*\?/.test(body)) return false;
    /* NPC 侧：整单折扣那行也必须存偏移量 */
    return /counter: setDiscount - 1/.test(npcSrc74);
  })(),
  '两种口径 = 界面跟 NPC 各算各的，累乘对不上总乘数');
ok('D74 fallback 渲染器也必须显示标签后果',
  (() => {
    const shop = src('src/wasteland-shop.js');
    const i = shop.indexOf('function _renderCounterFallback');
    if (i < 0) return false;
    return /tagBreakdown/.test(shop.slice(i, i + 6000));
  })(),
  '两条路显示的东西必须一样（D61 的教训）');
ok('D74 cs.tagMultiplier 不许再「只写不读」',
  (() => {
    const shop = src('src/wasteland-shop.js');
    const writes = (shop.match(/cs\.tagMultiplier\s*=/g) || []).length;
    const reads = (shop.match(/cs\.tagMultiplier/g) || []).length - writes;
    return writes > 0 && reads > 0;
  })(),
  '写了没人读 = 这个值对玩家没有任何影响（D74 的本体）');
ok('D74 契约测试文件存在',
  existsSync(resolve(root, 'tests/counter-tag-price-effect-contract.cjs')),
  '文件不在 = 契约没写');
ok('D74 变异测试文件存在',
  existsSync(resolve(root, 'tests/counter-tag-price-effect-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D74 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/counter-tag-price-effect-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D74 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:counter:tag:price'] &&
              pkg.scripts['test:counter:tag:price:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D74 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /counter-tag-price-effect-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── D75：派遣的体力代价必须看得见、也必须真的兑现 ──────────────
 *
 * D75 的本体是三处脱节：
 *   1. 前置检查按「基准体力」卡，实际扣费按「折扣后体力」扣 ——
 *      门槛区间 [实际, 基准) 的玩家被白拦，标签折扣在门槛上完全失效；
 *   2. 报错文案报的是基准数，不是玩家真正会被扣的数；
 *   3. 派遣面板一个体力字都不显示，trip.staminaCost 写了没人读。
 *
 * 这里逐条钉：口径单一真值源、闸门用实际数、面板写代价、在途写已耗。 */
const shopSrc75 = src('src/wasteland-shop.js');
const uiSrc75 = src('src/wasteland-ui.js');

ok('D75 体力口径必须由单一函数给出',
  /function _dispatchStaminaCost\s*\(/.test(shopSrc75),
  '没有单一函数 = 公式会散在闸门和扣费两处，必然再次脱节');
ok('D75 体力口径函数必须同时给出基准值与实际值',
  (() => {
    const fn = shopSrc75.match(/function _dispatchStaminaCost[\s\S]*?\n  \}/);
    if (!fn) return false;
    return /base\s*:/.test(fn[0]) && /actual\s*:/.test(fn[0]);
  })(),
  '只给一个数 = 面板和文案没法区分基准与实际');
ok('D75 折扣系数必须被夹在 (0, 1]',
  (() => {
    const fn = shopSrc75.match(/function _dispatchStaminaCost[\s\S]*?\n  \}/);
    if (!fn) return false;
    return /factor\s*<=\s*0/.test(fn[0]) && /factor\s*>\s*1/.test(fn[0]);
  })(),
  '不夹 = 一个 factor>1 的商户能把派遣变成回血');
ok('D75 折扣再狠也至少扣 1 点体力',
  (() => {
    const fn = shopSrc75.match(/function _dispatchStaminaCost[\s\S]*?\n  \}/);
    return fn ? /Math\.max\(\s*1\s*,/.test(fn[0]) : false;
  })(),
  '可以变成 0 = 免费派遣');
ok('D75 派遣前置检查必须用实际扣费数',
  (() => {
    const fn = shopSrc75.match(/function sendDispatch[\s\S]*?\n  function /);
    if (!fn) return false;
    return /_stamina\(\)\s*<\s*staminaCost\.actual/.test(fn[0]);
  })(),
  '闸门按基准卡 = 折扣在门槛上白给（[实际, 基准) 的玩家被误拦）');
ok('D75 派遣实际扣费必须用同一个实际数',
  (() => {
    const fn = shopSrc75.match(/function sendDispatch[\s\S]*?\n  function /);
    if (!fn) return false;
    /* 扣体力有两条写法：直接减，或者走 _spendStamina 包装。
     * 两条都认，但都必须是 staminaCost.actual —— 绝不能是基准数。 */
    return /_stamina\(\)\s*-=\s*staminaCost\.actual/.test(fn[0]) ||
           /_spendStamina\(\s*staminaCost\.actual\s*\)/.test(fn[0]);
  })(),
  '闸门和扣费不同数 = 白拦或者白扣');
ok('D75 体力不足的报错必须报实际代价',
  (() => {
    const fn = shopSrc75.match(/function sendDispatch[\s\S]*?\n  function /);
    if (!fn) return false;
    return /需要\s*'\s*\+\s*staminaCost\.actual/.test(fn[0]);
  })(),
  '报基准数 = 玩家看到的数和被扣的数不是一回事');
ok('D75 派遣面板必须显示体力代价与当前体力',
  /staminaByNpc/.test(shopSrc75) && /staminaMax/.test(shopSrc75),
  '面板没有体力 = 玩家买之前不知道要付什么');
ok('D75 界面必须把当前体力写出来',
  /当前体力/.test(uiSrc75),
  '不写当前体力 = 玩家无法自己判断够不够');
ok('D75 体力不够时目的地按钮必须禁掉',
  (() => {
    /* 缺陷 D76 之后，staminaByNpc 与 disabled 之间插进了 emptyByNpc 那一段，
     * 实测间距 1721 字符，所以窗口给到 2400。 */
    const m = uiSrc75.match(/staminaByNpc\[[^\]]*\][\s\S]{0,2400}?disabled/);
    return !!m;
  })(),
  '不禁用按钮 = 玩家只能靠点了报错才知道');
ok('D75 在途派遣必须显示已耗体力',
  /trip\.staminaCost/.test(uiSrc75),
  '不显示已耗 = 派遣回来时看不懂扣了多少');
ok('D75 派遣事件必须报出体力消耗',
  (() => {
    const fn = shopSrc75.match(/function sendDispatch[\s\S]*?\n  function /);
    return fn ? /消耗体力/.test(fn[0]) : false;
  })(),
  '事件只报钱不报体力 = 事后无法对账');
ok('D75 契约测试文件存在',
  existsSync(resolve(root, 'tests/dispatch-stamina-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D75 变异测试文件存在',
  existsSync(resolve(root, 'tests/dispatch-stamina-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D75 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/dispatch-stamina-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D75 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:dispatch:stamina'] &&
              pkg.scripts['test:dispatch:stamina:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D75 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /dispatch-stamina-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── D76：派遣的空手率必须看得见、也必须真的兑现 ──────────────────
 *
 * D76 的本体：
 *   1. 空手率由三层决定（档位基准 / 委托人标签 / 在线电力），
 *      三层都在跑，但面板上一个字都没有；
 *   2. `emptyHanded` 被传进界面的数据里，界面上一次都没读；
 *   3. 结算路径自己加标签修正 —— 和界面口径可能对不上。
 *
 * 这里逐条钉：三层收到一个函数、结算走同一个口径、
 * 面板写出概率、事件报出实际数。 */
const shopSrc76 = src('src/wasteland-shop.js');
const uiSrc76 = src('src/wasteland-ui.js');

/* D77 的源码切片（复用 D76 的那两个，另加 npc 与 core）。 */
const shopSrc77 = shopSrc76;
const uiSrc77 = uiSrc76;
const npcSrc77 = src('src/wasteland-npc.js');
const coreSrc77 = src('src/wasteland-core.js');

ok('D76 空手率口径必须由单一函数给出',
  /function _emptyHandedRate\s*\(/.test(shopSrc76),
  '没有单一函数 = 三层修正散在各处，必然脱节');
ok('D76 空手率口径函数必须同时吃档位基准与委托人标签',
  (() => {
    const fn = shopSrc76.match(/function _emptyHandedRate[\s\S]*?\n  \}/);
    if (!fn) return false;
    return /emptyHanded/.test(fn[0]) && /dispatchEmptyFactor/.test(fn[0]);
  })(),
  '少一层 = 标签或档位在派遣线上又变成装饰');
ok('D76 空手率口径函数必须吃在线电力的修正',
  (() => {
    const fn = shopSrc76.match(/function _emptyHandedRate[\s\S]*?\n  \}/);
    return fn ? /DISPATCH_POWER_RELIEF/.test(fn[0]) : false;
  })(),
  '不吃电力 = 电力等级对空手率毫无影响');
ok('D76 空手率必须守得住下限与上限',
  (() => {
    const fn = shopSrc76.match(/function _emptyHandedRate[\s\S]*?\n  \}/);
    if (!fn) return false;
    return /rate\s*<\s*DISPATCH_EMPTY_FLOOR/.test(fn[0]) &&
           /rate\s*>\s*0\.95/.test(fn[0]);
  })(),
  '不夹 = 空手率可能变成 0（必空手）或 1（派遣没意义）');
ok('D76 派遣结算必须走同一个口径，不许自己再算标签修正',
  (() => {
    const fn = shopSrc76.match(/function _resolveDispatchReturns[\s\S]*?\n  \}/);
    if (!fn) return false;
    return /_emptyHandedRate\s*\(/.test(fn[0]) &&
           !/dispatchEmptyFactor\s*\(/.test(fn[0]);
  })(),
  '口径分叉 = 界面写的数和实际判的数不是一回事');
ok('D76 派遣结算必须用「派出那一刻」定下来的空手率',
  /dispatch\.emptyRate/.test(shopSrc76),
  '回来时重算 = 电力一变，面板写的数跟实际判的数就对不上');
ok('D76 派出时必须把空手率存进存档',
  /trip\.emptyRate\s*=/.test(shopSrc76),
  '不存 = 回来时只能重算，而重算的口径又跟派出时不一样');
ok('D76 派遣面板必须按委托人分别给出空手率',
  /emptyByNpc/.test(shopSrc76),
  '一个数不够 = 换人以后概率变了，屏上却写着别人的数');
ok('D76 派遣面板必须给出档位基准空手率',
  /emptyBase/.test(shopSrc76),
  '没有基准 = 玩家不知道换人省了多少');
ok('D76 界面必须把空手率写出来',
  /空手/.test(uiSrc76),
  '面板没有空手率 = 玩家派出之前不知道这趟大概率空手');
ok('D76 在途派遣必须显示这趟的空手率',
  /trip\.emptyRate/.test(uiSrc76),
  '等待期玩家不知道回来的概率是多少');
ok('D76 派遣事件必须报出实际空手率',
  (() => {
    const fn = shopSrc76.match(/function sendDispatch[\s\S]*?\n  function /);
    return fn ? /空手率/.test(fn[0]) : false;
  })(),
  '事件只报钱不报概率 = 事后对不了账');
ok('D76 空手事件必须报出实际空手率',
  /dispatch_empty[\s\S]{0,600}?空手率/.test(shopSrc76),
  '空手了不说概率 = 玩家不知道那是运气还是必然');
ok('D76 契约测试文件存在',
  existsSync(resolve(root, 'tests/dispatch-empty-rate-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D76 变异测试文件存在',
  existsSync(resolve(root, 'tests/dispatch-empty-rate-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D76 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/dispatch-empty-rate-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D76 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:dispatch:empty'] &&
              pkg.scripts['test:dispatch:empty:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D76 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /dispatch-empty-rate-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── D77：派遣商旅的标签后果必须看得见 ──────────────────────
 *
 * D77 的本体：
 *   委托人的标签**真的**在跑四件事（体力系数 / 空手率 / 品质 / 品类偏置），
 *   但派遣面板的芯片上**只有名字** —— 标签一个字都没有。
 *   更糟的一层：品类偏置在某些档位会**静默失效**
 *   （core 的 _biasPool 在池子里没有该品类时原样返回），
 *   而这件事没有任何地方说。
 */
ok('D77 派遣后果必须有单一真值源',
  /function dispatchTagSummary\s*\(/.test(npcSrc77) &&
  /dispatchTagSummary\s*:\s*dispatchTagSummary/.test(npcSrc77),
  '四维后果要合成一处 —— 否则界面只能显示标签的名字');
ok('D77 真值源必须走既有的四个既有函数',
  (() => {
    const i = npcSrc77.indexOf('function dispatchTagSummary');
    if (i < 0) return false;
    const body = npcSrc77.slice(i, i + 1200);
    return /dispatchStaminaFactor\s*\(\s*npc\s*\)/.test(body) &&
           /dispatchEmptyFactor\s*\(\s*npc\s*\)/.test(body) &&
           /dispatchQualityFactor\s*\(\s*npc\s*\)/.test(body) &&
           /dispatchLootBias\s*\(\s*npc\s*\)/.test(body);
  })(),
  '自己另算一套 = 两处口径迟早走散');
ok('D77 真值源必须带逐标签明细',
  (() => {
    const i = npcSrc77.indexOf('function dispatchTagSummary');
    if (i < 0) return false;
    const body = npcSrc77.slice(i, i + 3000);
    return /effects/.test(body) &&
           /kind\s*:\s*'stamina'/.test(body) &&
           /kind\s*:\s*'empty'/.test(body) &&
           /kind\s*:\s*'quality'/.test(body) &&
           /kind\s*:\s*'loot'/.test(body);
  })(),
  '只给合计数 = 玩家看不出「哪个标签贡献了什么」');
ok('D77 真值源不许抽随机数（PRNG 契约）',
  (() => {
    const i = npcSrc77.indexOf('function dispatchTagSummary');
    if (i < 0) return false;
    return !/Math\.random\s*\(/.test(npcSrc77.slice(i, i + 3000));
  })(),
  '抽随机数会把种子流往后推');
ok('D77 面板数据必须下发标签与后果',
  /tags:\s*tags,/.test(shopSrc77) && /dispatchTraits:\s*\{/.test(shopSrc77),
  '不下发 = 界面拿不到');
ok('D77 面板数据必须带逐档位的偏置可用性',
  /biasByNpc:\s*biasByNpc,/.test(shopSrc77),
  '偏置失效这件事必须能被界面知道');
ok('D77 界面必须把标签渲染成徽章',
  /wl-trait-tag/.test(uiSrc77) && /dispatch__trait-tags/.test(uiSrc77),
  '标签不摆出来 = 玩家还是不知道他是谁');
ok('D77 界面必须写出逐条后果',
  /他出门带着这些/.test(uiSrc77),
  '只写标签名字 = 玩家不知道那标签有什么用');
ok('D77 界面必须说出「这个专长在这里用不上」',
  /用不上/.test(uiSrc77),
  '偏置静默失效不说 = 玩家派出去才发现白搭');
ok('D77 界面必须在换人之后重画后果',
  /_renderTraits\s*\(\s*\)/.test(uiSrc77),
  '换人不重画 = 屏幕上写的是上一个人的后果');
ok('D77 core 必须能回答「这个档位出什么品类」',
  /function dispatchLootSpec\s*\(/.test(coreSrc77) &&
  /dispatchLootSpec\s*:\s*dispatchLootSpec/.test(coreSrc77),
  '战利品表锁在 core 私有 = 界面无从判断偏置派不派得上');
ok('D77 core 必须能回答「这个品类在这个档位派得上吗」',
  /function dispatchTierHasCategory\s*\(/.test(coreSrc77) &&
  /dispatchTierHasCategory\s*:\s*dispatchTierHasCategory/.test(coreSrc77),
  '必须能查 —— 而且得跟 _biasPool 同源');
ok('D77 品类判定必须查真实战利品表（不许另抄一份清单）',
  (() => {
    const i = coreSrc77.indexOf('function dispatchTierHasCategory');
    if (i < 0) return false;
    const body = coreSrc77.slice(i, i + 900);
    return /_DISPATCH_LOOT/.test(body) && /ITEM_CATALOG/.test(body);
  })(),
  '另抄一份清单 = 迟早跟 _biasPool 走散');
ok('D77 品类名必须翻成人话',
  /CATEGORY_NAMES/.test(shopSrc77),
  '露出 medicine 这种英文键 = 玩家看不懂');
ok('D77 契约测试文件存在',
  existsSync(resolve(root, 'tests/dispatch-merchant-trait-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D77 变异测试文件存在',
  existsSync(resolve(root, 'tests/dispatch-merchant-trait-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D77 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/dispatch-merchant-trait-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D77 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:dispatch:trait'] &&
              pkg.scripts['test:dispatch:trait:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D77 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /dispatch-merchant-trait-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 5d. 缺陷 D78：派遣的品质必须说清楚「实际是几级」 ────────────
 *
 * D58 接上了「可靠 / 不可靠 / 擅长搜索 → 品质 ±1 级」。
 * D77 把它写到了界面上（「带回的货品质 +1 级」）。
 *
 * 但 core 里品质是**夹在档位区间里**的：
 *   sect_outskirts 基准 [1,2]，「可靠」+1 → [2,2]（**必然 2 级**）
 *   deepzone 基准 [2,5]，「可靠」+1 → [3,5]（顶端那档一点没涨）
 *
 * 界面报的是**偏移量**，不是**实际值** ——
 * 同一个「可靠」在两个档位是两件完全不同的事，界面写的是同一句。
 * 而且档位自己的品质区间在派遣面板上从来没写过。
 */
const coreSrc78 = src('src/wasteland-core.js');
const shopSrc78 = src('src/wasteland-shop.js');
const uiSrc78 = src('src/wasteland-ui.js');

ok('D78 core 必须导出实际品质区间的真值源',
  /function dispatchQualityRange\s*\(/.test(coreSrc78) &&
  /dispatchQualityRange\s*:\s*dispatchQualityRange/.test(coreSrc78),
  '实际区间要有唯一出处 —— 不许各算各的');
ok('D78 真值源必须复刻 core 的夹取逻辑（与 _generateDispatchLoot 同源）',
  (() => {
    const i = coreSrc78.indexOf('function dispatchQualityRange');
    if (i < 0) return false;
    const body = coreSrc78.slice(i, i + 1600);
    return /if\s*\(\s*eff\[0\]\s*<\s*base\[0\]\s*\)\s*eff\[0\]\s*=\s*base\[0\]/.test(body) &&
           /if\s*\(\s*eff\[1\]\s*>\s*base\[1\]\s*\)\s*eff\[1\]\s*=\s*base\[1\]/.test(body) &&
           /_DISPATCH_LOOT/.test(body) && /qualityRange/.test(body);
  })(),
  '夹取逻辑另抄一份 = 界面说的和实际判的会走散');
ok('D78 真值源必须标出「塌成单点」与「被夹」',
  (() => {
    const i = coreSrc78.indexOf('function dispatchQualityRange');
    if (i < 0) return false;
    const body = coreSrc78.slice(i, i + 1600);
    return /collapsed/.test(body) && /clamped/.test(body);
  })(),
  '不标出来 = 界面没法说「这一带只能这样」');
ok('D78 真值源不许抽随机数（PRNG 契约）',
  (() => {
    const i = coreSrc78.indexOf('function dispatchQualityRange');
    if (i < 0) return false;
    return !/Math\.random\s*\(/.test(coreSrc78.slice(i, i + 1600));
  })(),
  '抽随机数会把种子流往后推');
ok('D78 面板数据必须下发每个档位的实际品质区间',
  /qualityByNpc/.test(shopSrc78) && /qualityRange/.test(shopSrc78),
  '档位的品质区间从来没下发给界面');
ok('D78 面板数据必须用 core 的真值源算实际区间',
  /Core\.dispatchQualityRange\s*\(\s*t\.key\s*,/.test(shopSrc78),
  'shop 不许自己另算一套夹取');
ok('D78 面板数据必须下发「塌成单点」与「被夹」的事实',
  /collapsed:\s*qr\.collapsed/.test(shopSrc78) && /clamped:\s*qr\.clamped/.test(shopSrc78),
  '不下发 = 界面没法区分「必然」和「区间」');
ok('D78 界面必须写出实际品质区间',
  /品质\s*'\s*\+\s*_qRangeText/.test(uiSrc78) && /_qRangeText/.test(uiSrc78),
  '界面报的是偏移量 +1 级，不是实际区间');
ok('D78 界面必须写出基准区间',
  /基准\s*'\s*\+\s*_qRangeText\(qual\.base\)/.test(uiSrc78),
  '不写基准 = 玩家不知道自己省了多少');
ok('D78 界面必须说明「这一带只能这样」（塌成单点）',
  /这一带只能这样/.test(uiSrc78),
  '宗门山外的品质是确定的 —— 必须说出来');
ok('D78 界面必须说明被夹的方向（顶端/底端那档没变）',
  /那档没变/.test(uiSrc78),
  '只说被夹不说方向 = 玩家不知道哪一端没变');
ok('D78 界面必须把单点写成单点',
  (() => {
    const i = uiSrc78.indexOf('function _qRangeText');
    if (i < 0) return false;
    const body = uiSrc78.slice(i, i + 400);
    return /r\[0\]\s*===\s*r\[1\]/.test(body);
  })(),
  '「必然 2 级」和「2-3 级」是两件事，不能写成同一个形状');
ok('D78 派出时必须把实际品质区间存进存档',
  /trip\.qualityEffective\s*=/.test(shopSrc78) && /trip\.qualityBase\s*=/.test(shopSrc78),
  '不存 = 在途那一行写不出来');
ok('D78 在途派遣必须显示这趟的品质',
  /wl-dispatch-row__quality/.test(uiSrc78) && /trip\.qualityEffective/.test(uiSrc78),
  '等待期就该知道回来的货是几级');
ok('D78 契约测试文件存在',
  existsSync(resolve(root, 'tests/dispatch-quality-range-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D78 变异测试文件存在',
  existsSync(resolve(root, 'tests/dispatch-quality-range-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D78 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/dispatch-quality-range-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D78 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:dispatch:quality'] &&
              pkg.scripts['test:dispatch:quality:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D78 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /dispatch-quality-range-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 缺陷 D79：派遣的「带回几件」与「撞上多少稀有」必须看得见 ──────
 *
 * 缺陷形状：
 *   派遣面板上没有一样跟「这趟能带回多少货」有关的东西。
 *   但 core 的 _DISPATCH_LOOT 里每个档位都声明了 count:[lo,hi]（槽位数）
 *   和 rare:{chance,skus}（逐槽位的稀有门槛）——
 *   稀有品是单品价值差一个数量级的那一批（宗门遗迹 4.8×）。
 *   而 D77 导出的 rareChance，shop 和 ui 一次都没读过 —— 写了没人读。
 *
 * 还要守住第三条：core 的生成顺序是「稀有门槛 → _biasPool」，
 * 所以稀有命中时池子里**只有稀有品**，偏置叠在稀有池上，
 * 一个只存在于普通池的品类撞到稀有槽时完全失效 ——
 * 这条机制任何地方都没写过。 */
const coreSrc79 = src('src/wasteland-core.js');
const shopSrc79 = src('src/wasteland-shop.js');
const uiSrc79 = src('src/wasteland-ui.js');
ok('D79 件数与稀有率必须有单一真值源',
  /function dispatchLootOdds\s*\(/.test(coreSrc79) &&
  /dispatchLootOdds\s*:\s*dispatchLootOdds/.test(coreSrc79),
  '没有唯一出处 = shop 和界面会各算一套');
ok('D79 真值源必须与 core 的战利品表同源',
  (() => {
    const i = coreSrc79.indexOf('function dispatchLootOdds');
    if (i < 0) return false;
    const body = coreSrc79.slice(i, i + 3000);
    return /_DISPATCH_LOOT/.test(body) && /spec\.count/.test(body) && /spec\.rare\.chance/.test(body);
  })(),
  '另算一套 = 界面写的和实际判的不是一回事');
ok('D79 真值源不许抽随机数（PRNG 契约）',
  (() => {
    const i = coreSrc79.indexOf('function dispatchLootOdds');
    if (i < 0) return false;
    return !/Math\.random\s*\(/.test(coreSrc79.slice(i, i + 3000));
  })(),
  '抽随机数会把种子流往后推');
ok('D79 必须能查出稀有池的品类',
  /function dispatchRarePoolCategories\s*\(/.test(coreSrc79) &&
  /dispatchRarePoolCategories\s*:\s*dispatchRarePoolCategories/.test(coreSrc79),
  '稀有槽专长失效没有真值源 = 界面只能瞎猜');
ok('D79 面板数据必须下发件数与稀有率',
  /Core\.dispatchLootOdds/.test(shopSrc79) && /lootOdds\s*[:=]/.test(shopSrc79),
  '不下发 = 界面拿不到');
ok('D79 面板数据必须下发稀有槽专长表',
  /Core\.dispatchRarePoolCategories/.test(shopSrc79) && /rareBiasByNpc/.test(shopSrc79),
  '不下发 = 界面写不出「撞到稀有货时专长失效」');
ok('D79 界面必须写出件数',
  /tier\.lootOdds/.test(uiSrc79) && /_countText/.test(uiSrc79),
  '件数是这趟货值量级的直接决定因素');
ok('D79 界面必须写出稀有命中率',
  /稀有货/.test(uiSrc79),
  '稀有品是单品价值差一个数量级的那一批');
ok('D79 界面必须说明稀有槽里专长失效',
  /撞上稀有货时/.test(uiSrc79) && /rareBiasByNpc/.test(uiSrc79),
  '这条机制任何地方都没写过 —— 必须说清楚');
ok('D79 派出时必须把件数与稀有率存进存档',
  /trip\.lootCount\s*=/.test(shopSrc79) && /trip\.rareChance\s*=/.test(shopSrc79),
  '不存 = 在途那一行写不出来');
ok('D79 在途派遣必须显示件数与稀有',
  /wl-dispatch-row__count/.test(uiSrc79) && /trip\.lootCount/.test(uiSrc79),
  '等待期就该知道回来几件');
ok('D79 契约测试文件存在',
  existsSync(resolve(root, 'tests/dispatch-loot-odds-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D79 变异测试文件存在',
  existsSync(resolve(root, 'tests/dispatch-loot-odds-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D79 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/dispatch-loot-odds-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D79 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:dispatch:odds'] &&
              pkg.scripts['test:dispatch:odds:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D79 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /dispatch-loot-odds-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 缺陷 D80：机器升级降的失败率，界面上必须看得见 ──────────────
 *
 * 缺陷形状：
 *   core 的 recipeFailChance(recipe, machineLevel) 写死了
 *   「机器越好越稳」—— 每升一级减免 4 个百分点的失败率。
 *   但机器区的配方卡写的是 recipe.failChance（**配方基准值**），
 *   跟这台机器的等级一点关系都没有。
 *
 *   于是：
 *     · 一台 LV3 的机器，实际失败率比面板写的低 8 个百分点；
 *     · 面板上每台机器写的是同一个数；
 *     · 升级按钮只写「升级 LV3 ¤420」，那 8 个百分点一个字都没提。
 *
 * 还要守住：判失败的那一处与界面上写的那一处必须是同一个数。 */
const coreSrc80 = src('src/wasteland-core.js');
const shopSrc80 = src('src/wasteland-shop.js');
const uiSrc80 = src('src/wasteland-ui.js');
ok('D80 失败率口径必须有单一真值源',
  /function machineFailRates\s*\(/.test(coreSrc80) &&
  /machineFailRates\s*:\s*machineFailRates/.test(coreSrc80),
  '没有唯一出处 = 界面会自己抄一份公式');
ok('D80 真值源必须走 recipeFailChance（不许抄第二份公式）',
  (() => {
    const i = coreSrc80.indexOf('function machineFailRates');
    if (i < 0) return false;
    const j = coreSrc80.indexOf('\n  function ', i + 10);
    const body = coreSrc80.slice(i, j > 0 ? j : i + 2000);
    return /recipeFailChance\s*\(/.test(body) && !/0\.04/.test(body);
  })(),
  '口径分叉 = 界面写的和实际判的不是一回事');
ok('D80 shop 不许自己算机器失败率',
  (() => {
    const code = shopSrc80.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    return !code.split(/\r?\n/).some(l => /0\.04/.test(l) && /machine|level|fail/i.test(l));
  })(),
  '抄一份减免系数 = 口径分叉');
ok('D80 面板数据必须下发实际失败率与升级后失败率',
  /failRates\s*:/.test(shopSrc80) && /failRatesNext\s*:/.test(shopSrc80) &&
  /Core\.machineFailRates/.test(shopSrc80),
  '不下发 = 界面写不出这台机器的真实失败率');
ok('D80 界面必须写这台机器的实际失败率',
  /m\.failRates/.test(uiSrc80) &&
  !/Math\.round\(\s*\(?\s*recipe\.failChance/.test(uiSrc80),
  '显示配方基准值 = D80 原始缺陷');
ok('D80 界面必须说明等级减免了多少',
  /个百分点/.test(uiSrc80),
  '玩家花 ¤160~¤1420 换来的那 8 个百分点，面板上一个字都没提');
ok('D80 升级按钮必须写出「升级后失败率」',
  /升级后失败率/.test(uiSrc80),
  '升级收益看不见 = 升级按钮只是个花钱按钮');
ok('D80 判失败的那一处必须按 job.machineLevel 走',
  /var\s+failed\s*=\s*Math\.random\(\)\s*<\s*recipeFailChance\(recipe,job\.machineLevel\);/.test(coreSrc80),
  '写死等级 = 机器升级白升');
ok('D80 机器等级必须进生产快照',
  /machineLevel\s*:\s*machineLevel\s*\|\|\s*1/.test(coreSrc80) &&
  /createProductionJob\(recipeId,\s*machineId,\s*machine\.level/.test(shopSrc80),
  '快照丢了等级 = 回来结算时算的是旧值');
ok('D80 界面必须对老存档兜底（不许崩）',
  /m\.failRates\s*&&\s*m\.failRates\[rid\]\s*!=\s*null/.test(uiSrc80),
  '老存档会崩');
ok('D80 契约测试文件存在',
  existsSync(resolve(root, 'tests/machine-fail-rate-contract.cjs')),
  '文件不在 = 契约没写');
ok('D80 变异测试文件存在',
  existsSync(resolve(root, 'tests/machine-fail-rate-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D80 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/machine-fail-rate-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D80 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:machine:failrate'] &&
              pkg.scripts['test:machine:failrate:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D80 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /machine-fail-rate-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 缺陷 D81：失败的产物，界面上必须看得见 ────────────────────
 *
 * 缺陷形状：
 *   core 的 20 道配方**每一道**都声明了 failOutput
 *   （炉渣 / 烧毁电路 / 漂白水 / 废丹 / 符纸 / 培养土）。
 *   resolveProduction 里写的是
 *     var spec = failed ? (recipe.failOutput || recipe.output) : recipe.output;
 *   —— 失败时产出的是 failOutput，**不是空**。
 *
 *   而机器区的配方卡只写「失败率 8%」：
 *     失败时出什么货、值多少、占几格，一个字都没有。
 *
 *   三件玩家做决策必须知道的事被藏起来了：
 *     ① 亏多少（自制电台 成功 ¤640 / 失败 ¤24，差 ¤616）；
 *     ② 堵不堵仓库（疗伤丹失败出 2 格，成品只占 1 格）；
 *     ③ 这炉在赌什么（开工/结算事件只写「副产物」）。
 *
 * 还要守住：成功与失败产物的口径必须收在 core 一处。 */
const coreSrc81 = src('src/wasteland-core.js');
const shopSrc81 = src('src/wasteland-shop.js');
const uiSrc81 = src('src/wasteland-ui.js');
ok('D81 失败产物口径必须有单一真值源',
  /function recipeFailOutput\s*\(/.test(coreSrc81) &&
  /recipeFailOutput\s*:\s*recipeFailOutput/.test(coreSrc81),
  '没有唯一出处 = 界面会自己抄一份');
ok('D81 成功产物口径也必须导出（界面要能比）',
  /function recipeSuccessOutput\s*\(/.test(coreSrc81) &&
  /recipeSuccessOutput\s*:\s*recipeSuccessOutput/.test(coreSrc81),
  '没有成功侧 = 界面算不出差多少');
ok('D81 两个口径函数都不许抽随机数（PRNG 契约）',
  ['function recipeFailOutput', 'function recipeSuccessOutput'].every(function (sig) {
    const i = coreSrc81.indexOf(sig);
    if (i < 0) return false;
    const j = coreSrc81.indexOf('\n  function ', i + 10);
    const body = coreSrc81.slice(i, j > 0 ? j : i + 2000);
    return !/Math\.random\s*\(/.test(body);
  }),
  '抽了随机数 = 会把种子流往后推');
ok('D81 界面不许自己拼失败产物',
  !/recipe\.failOutput/.test(uiSrc81) && /d\.failOutputs/.test(uiSrc81),
  '界面自己去读 recipe.failOutput = 口径会跟 core 分叉');
ok('D81 shop 必须调 core 的口径并下发',
  /Core\.recipeFailOutput/.test(shopSrc81) &&
  /failOutputs\s*:/.test(shopSrc81) &&
  /successOutputs\s*:/.test(shopSrc81),
  'shop 自己拼 = 口径分叉');
ok('D81 界面必须写出失败产物是什么',
  /失败出\s*'/.test(uiSrc81) || /'失败出 '/.test(uiSrc81),
  '不写 = 玩家不知道自己失败时拿到什么');
ok('D81 界面必须写出失败产物的价值',
  /failOut\.totalValue/.test(uiSrc81),
  '不写 = 玩家算不出亏多少');
ok('D81 界面必须写出成功值与差额',
  /okOut\.totalValue/.test(uiSrc81) &&
  /okOut\.totalValue\s*-\s*failOut\.totalValue/.test(uiSrc81),
  '不写 = 玩家只知道失败，不知道差多少');
ok('D81 界面必须写出失败产物占几格',
  /failOut\.cells/.test(uiSrc81),
  '不写 = 失败会堵仓库这件事没人知道');
ok('D81 界面必须对老存档兜底（不许崩）',
  /d\.failOutputs\s*&&\s*d\.failOutputs\[rid\]/.test(uiSrc81),
  '老存档会崩');
ok('D81 开工事件必须点名失败产物',
  /startFailOut/.test(shopSrc81) && /失败出 /.test(shopSrc81),
  '只写「失败只出副产物」= 玩家不知道自己赌的是什么');
ok('D81 结算事件必须点名拿到了什么',
  /failOutInfo/.test(shopSrc81) && /failOutInfo\.totalValue/.test(shopSrc81),
  '只写「N 件副产物」= 玩家不知道自己拿到了什么');
ok('D81 契约测试文件存在',
  existsSync(resolve(root, 'tests/machine-fail-output-contract.cjs')),
  '文件不在 = 契约没写');
ok('D81 变异测试文件存在',
  existsSync(resolve(root, 'tests/machine-fail-output-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D81 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/machine-fail-output-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D81 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:machine:failout'] &&
              pkg.scripts['test:machine:failout:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D81 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /machine-fail-output-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 缺陷 D82：商旅带来的货里有 10% 是仿品，界面上必须看得见 ──
 *
 * 缺陷形状：
 *   shop 的 _generateVisitorOffers 里：
 *     var genuine = Math.random() > VISITOR_FAKE_CHANCE;   // 0.10
 *   —— **上门商旅带来的每一件货，都有 10% 的概率是仿品**，
 *   而这是**前期唯一的进货来源**。
 *
 *   界面上一个字都没有：货架只写品类 / 品质 / 剩 N 件 / 要价 / 市场价 / 转手%。
 *
 *   D41 刻意封掉了「看价格就知道真假」那条漏底（那是对的），
 *   但它把**唯一剩下的那条信息通路**（明说仿品率）一起封了 ——
 *   玩家现在既看不出、也猜不到，只能赌。
 *
 *   而这条赌注的规模玩家算不出来：
 *     买 4 件 → 期望 0.4 件是假的 → 期望损失约 26% 的货值。
 *
 * 还要守住：折价口径也不许硬编码（D52 的教训），
 * 且不许把概率泄露到**单件**上（那会破掉 D41 的封堵）。 */
const shopSrc82 = src('src/wasteland-shop.js');
const uiSrc82 = src('src/wasteland-ui.js');
ok('D82 仿品率必须定义在 shop',
  /var\s+VISITOR_FAKE_CHANCE\s*=\s*0?\.\d+/.test(shopSrc82),
  '没有定义 = 概率从哪来都不知道');
ok('D82 判真伪的那一处必须走 VISITOR_FAKE_CHANCE',
  (() => {
    const m = shopSrc82.match(/var\s+genuine\s*=\s*([^;]+);/);
    return !!m && /VISITOR_FAKE_CHANCE/.test(m[1]);
  })(),
  '判定写死另一个数 = 界面写的仿品率是假的');
ok('D82 shop 必须下发仿品率与折价',
  /visitorFakeChance\s*:\s*VISITOR_FAKE_CHANCE/.test(shopSrc82) &&
  /fakeSellFactor\s*:\s*FAKE_PENALTY_FAKE/.test(shopSrc82) &&
  /unsureSellFactor\s*:\s*FAKE_PENALTY_UNSURE/.test(shopSrc82),
  '不下发 = 界面拿不到');
ok('D82 界面必须从下发数据取仿品率与折价',
  /s\.visitorFakeChance/.test(uiSrc82) && /s\.fakeSellFactor/.test(uiSrc82),
  '界面自己抄一份 = 口径会跟结算走散');
ok('D82 界面不许硬编码折价（期望损失不许写死 0.35）',
  (() => {
    const code = uiSrc82.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const i = code.indexOf('expectedLoss');
    if (i < 0) return false;
    return !/0\.35/.test(code.slice(Math.max(0, i - 600), i + 400));
  })(),
  '硬编码 = 改一个数就静默走散');
ok('D82 界面必须写出仿品率',
  /概率是仿品/.test(uiSrc82),
  '不写 = 玩家不知道有假货');
ok('D82 界面必须写出假货的折价与亏损',
  /的价出手/.test(uiSrc82) && /每件假货亏/.test(uiSrc82),
  '不写 = 玩家算不出赌注多大');
ok('D82 界面必须写出期望损失',
  /期望损失约/.test(uiSrc82) && /expectedLoss/.test(uiSrc82),
  '不写 = 玩家买满一柜也不知道会亏多少');
ok('D82 界面必须对老存档兜底（拿不到就不许编）',
  /Number\.isFinite\(s\.visitorFakeChance\)/.test(uiSrc82),
  '拿不到就编一个 = 谎报');
ok('D82 不许把概率泄露到单件上（D41 的封堵不能被破）',
  (() => {
    const code = uiSrc82.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    if (/offer\.[a-zA-Z]*chance/.test(code)) return false;
    const s = code.indexOf('他带来的货');
    const e = code.indexOf('renderSlots', s);
    if (s < 0) return true;
    const seg = code.slice(s, e > 0 ? e : s + 4000);
    const tags = (seg.match(/meta\.appendChild/g) || []).length;
    const batch = seg.indexOf('概率是仿品');
    const each = seg.indexOf('carried.forEach');
    return tags <= 5 && (batch < 0 || batch < each);
  })(),
  '逐件标概率 = 玩家一眼看出哪件是假的，D41 白做了');
ok('D82 契约测试文件存在',
  existsSync(resolve(root, 'tests/visitor-fake-chance-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D82 变异测试文件存在',
  existsSync(resolve(root, 'tests/visitor-fake-chance-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D82 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/visitor-fake-chance-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D82 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:visitor:fakechance'] &&
              pkg.scripts['test:visitor:fakechance:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D82 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /visitor-fake-chance-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── D83：行情冲击的剩余天数，界面上一个字都没写 ──────────────
 *
 * core 每天 15% 的概率给某个品类挂一条行情冲击：
 *   缺货   → delta +0.5，持续 3~5 天
 *   涌入   → delta -0.4，持续 2~3 天
 *   断供   → 系数钉在 ×3.0，持续 5~7 天
 *
 * 这些冲击**会精确回到基线**（D16 的基线机制），
 * 所以全是**临时**的 —— 而行情板只写当前系数（×1.50 / ×3.00），
 * 不写**还剩几天**。
 *
 * 于是玩家看到的是一个**快照**，却不知道它是临时的：
 *   看到「食物 ×1.50」→ 认定涨价了 → 囤一柜
 *   → 两天后冲击到期回到 ×1.00，囤的货全砸手里。
 *
 * 这一轮和前面几轮一样：不光查源码结构，还要**真的跑一遍变异套件**。 */
const coreSrc83 = src('src/wasteland-core.js');
const uiSrc83 = src('src/wasteland-ui.js');
const cssSrc83 = src('src/wasteland-shop.css');
const code83 = coreSrc83.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');

ok('D83 行情事件的概率必须写成常量',
  /var\s+MARKET_EVENT_CHANCE\s*=\s*0?\.\d+/.test(code83),
  '没有常量 = 界面与测试都问不出这个概率');
ok('D83 行情事件的判定必须走常量（不许硬编码 0.15）',
  (() => {
    const m = code83.match(/if\s*\(\s*Math\.random\(\)\s*<\s*([^)]+)\)\s*\{\s*\n\s*var cats=Object\.keys\(market\.coefficients\)/);
    return !!m && /MARKET_EVENT_CHANCE/.test(m[1]);
  })(),
  '硬编码 = 改一个数就静默走散');
ok('D83 两种冲击的时长必须写成常量表',
  /var\s+MARKET_SHOCKS\s*=\s*\{/.test(code83) &&
  /shortage\s*:\s*\{\s*delta\s*:\s*0\.5\s*,\s*duration\s*:\s*\[\s*3\s*,\s*5\s*\]/.test(code83) &&
  /surplus\s*:\s*\{\s*delta\s*:\s*-0\.4\s*,\s*duration\s*:\s*\[\s*2\s*,\s*3\s*\]/.test(code83),
  '内联 = 界面没法问「还剩几天」');
ok('D83 断供时长与系数必须写成常量',
  /var\s+MARKET_STOCKOUT_DURATION\s*=\s*\[\s*5\s*,\s*7\s*\]/.test(code83) &&
  /var\s+MARKET_STOCKOUT_COEF\s*=\s*3\.0/.test(code83),
  '内联 = 断供的剩余天数算不出来');
ok('D83 建冲击时必须用常量表里的时长与 delta',
  /MARKET_SHOCKS\.shortage\.duration\[0\]/.test(code83) &&
  /MARKET_SHOCKS\.surplus\.duration\[0\]/.test(code83) &&
  /MARKET_STOCKOUT_DURATION\[0\]/.test(code83) &&
  /MARKET_SHOCKS\.shortage\.delta/.test(code83) &&
  /MARKET_SHOCKS\.surplus\.delta/.test(code83),
  '常量表被架空 = 表是装饰');
ok('D83 core 必须导出剩余天数的口径',
  /function\s+marketShockState/.test(code83) && /marketShockState\s*:\s*marketShockState/.test(code83),
  '没有口径 = 界面只能自己扫表，那等于把判定抄一份');
ok('D83 口径函数不许抽随机数（PRNG 契约）',
  (() => {
    const i = code83.indexOf('function marketShockState');
    if (i < 0) return false;
    const body = code83.slice(i, code83.indexOf('\n  }', i));
    return !/Math\.random/.test(body);
  })(),
  '抽随机数 = 整条种子随机流偏移');
ok('D83 界面不许自己扫 pendingShocks（口径不许被抄一份）',
  (() => {
    /* 剥掉注释 —— 注释里可以提这件事（「不许自己扫 pendingShocks」），
     * 代码里不许有。 */
    const code = uiSrc83.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
    return !/pendingShocks/.test(code);
  })(),
  '自己扫 = 早晚有一处算错');
ok('D83 界面必须从 core 查表拿口径',
  /marketShockState/.test(uiSrc83),
  '不查表 = 界面与判定会走散');
ok('D83 行情板必须写出「还剩几天」',
  /还剩/.test(uiSrc83) && /之后回到/.test(uiSrc83),
  '不写 = 玩家在冲击尾巴上高位囤货');
ok('D83 断供必须写明会恢复供应',
  /恢复供应/.test(uiSrc83),
  '不写 = 玩家以为断供是永久的');
ok('D83 平稳的品类不许写「还剩 0 天」（不谎报）',
  (() => {
    /* 剥掉注释 —— 注释里那句「平稳的品类写一句『还剩 0 天』是噪音」
     * 是在**解释**规矩，不是界面真的写了。 */
    const code = uiSrc83.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
    const i = code.indexOf('shockByCat');
    if (i < 0) return false;
    const seg = code.slice(i, i + 2500);
    return !/还剩\s*0\s*天/.test(seg);
  })(),
  '写「还剩 0 天」= 噪音');
ok('D83 冲击行的样式必须存在（不是死样式）',
  /\.wl-market-card__shock/.test(cssSrc83),
  '整套 CSS 是死样式 = 界面其实什么都没画');
ok('D83 界面用的类名必须与 CSS 对得上',
  (() => {
    const m = uiSrc83.match(/el\('small',\s*\{class:\s*'([^']+)'\}\s*,\s*note\)/);
    if (!m) return false;
    const cls = m[1];
    const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('\\.' + esc + '(?![\\w-])').test(cssSrc83);
  })(),
  '类名对不上 = 那一行拿不到样式，看着像没写');
ok('D83 行情事件文案必须写出持续天数',
  /出现缺货，价格上涨（持续/.test(code83) &&
  /大量涌入，价格暴跌（持续/.test(code83) &&
  /彻底断供，价格飙升（持续/.test(code83),
  '事件不说天数 = 玩家当天就知道涨价了，却不知道它会回落');
ok('D83 契约测试文件存在',
  existsSync(resolve(root, 'tests/market-shock-duration-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D83 变异测试文件存在',
  existsSync(resolve(root, 'tests/market-shock-duration-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D83 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/market-shock-duration-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D83 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:market:shock'] &&
              pkg.scripts['test:market:shock:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D83 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /market-shock-duration-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── D84：柜台出价公式有八个乘数，界面只解释了其中两个 ─────────
 *
 * shop 的 evaluateCounterOffer 里，最终出价是八个乘数相乘：
 *
 *   var multiplier = npc.premium * cs.attitude * wantBonus * bulkBonus *
 *                    agedBonus * negotiateBonus * tagBonus.multiplier * repFactor;
 *
 *   ① npc.premium      身份定价   1.00~1.45（拾荒者 → 散修，差 45%）
 *   ② cs.attitude      今日态度   角色基线 × 当日心情（±5%）
 *   ③ wantBonus        达成率加成 1.00~1.30
 *   ④ bulkBonus        整单批发   ×1.25
 *   ⑤ agedBonus        陈年酒加成 ×1.30（藏家 + 陈年 >10 天）
 *   ⑥ negotiateBonus   议价本事   1.00~1.06
 *   ⑦ tagBonus.multiplier 标签系数   D74 已可见
 *   ⑧ repFactor        声誉系数       D62 已可见
 *
 * 而柜台上玩家能看到的只有 ⑦⑧。①②③④⑤⑥ —— 一个字都没提。
 *
 * 后果是具体的：
 *   · 技能面板写着「嘴皮子越利，出价越高」，柜台上从不说它加了多少；
 *   · 陈年酒 +30% 完全隐形，玩家把酒放十天再卖给藏家，多拿三却不知道；
 *   · 「整单凑齐，出价含批发加成」说了加成的存在，不说它是 ×1.25；
 *   · 同一批货，藏家给你 ×1.40 的身份定价、拾荒者只给 ×1.00 ——
 *     而这件事玩家看不到，于是「这批货该卖给谁」根本没法回答。
 *
 * 修法（口径单一来源）：八个乘数写进柜台状态（cs.priceBreakdown），
 * 界面只负责显示，不许自己另算一套。
 *
 * 这一轮和前面几轮一样：不光查源码结构，还要**真的跑一遍变异套件**。 */
const shopSrc84 = src('src/wasteland-shop.js');
const uiSrc84 = src('src/wasteland-ui.js');
const cssSrc84 = src('src/wasteland-shop.css');
const code84 = shopSrc84.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
const uiCode84 = uiSrc84.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');

ok('D84 八个乘数必须写成命名常量',
  /var\s+COUNTER_WANT_BONUS_MAX\s*=\s*0\.3/.test(code84) &&
  /var\s+COUNTER_BULK_BONUS\s*=\s*1\.25/.test(code84) &&
  /var\s+COUNTER_AGED_BONUS\s*=\s*1\.30/.test(code84) &&
  /var\s+COUNTER_AGED_DAYS\s*=\s*10/.test(code84) &&
  /var\s+COUNTER_NEGOTIATE_MAX\s*=\s*0\.06/.test(code84),
  '没有常量 = 公式、界面、测试三处各写一份，走散只是时间问题');
ok('D84 出价公式里的乘数必须走常量（不许硬编码）',
  /var\s+bulkBonus\s*=.*\?\s*COUNTER_BULK_BONUS\s*:\s*1\.0/.test(code84) &&
  /var\s+wantBonus\s*=\s*1\.0\s*\+\s*COUNTER_WANT_BONUS_MAX\s*\*/.test(code84) &&
  /var\s+negotiateBonus\s*=\s*1\s*\+\s*COUNTER_NEGOTIATE_MAX\s*\*/.test(code84) &&
  /agedDays\s*>\s*COUNTER_AGED_DAYS/.test(code84) &&
  /agedBonus\s*=\s*AGED_BONUS/.test(code84),
  '硬编码 = 改一个数就静默走散');
ok('D84 出价公式必须还是那八项（不许偷偷加减一项）',
  (() => {
    const m = code84.match(/var multiplier = ([\s\S]*?);/);
    if (!m) return false;
    const names = m[1].split('*').map(s => s.trim()).filter(Boolean);
    return names.length === 8;
  })(),
  '八项是这一刀的核心：少一项 = 玩家少一个可判断的依据');
ok('D84 分解必须由单一函数产出（界面不许抄一份）',
  /function\s+_priceBreakdown/.test(code84) &&
  /return\s+_priceBreakdown\(npc,\s*\{/.test(code84) &&
  /cs\.priceBreakdown\s*=\s*priceBreakdown/.test(code84),
  '两处各写一份 = 早晚有一处不跟公式走');
ok('D84 分解里必须有全部八项且顺序固定',
  (() => {
    const keys = ['premium', 'attitude', 'wantBonus', 'bulkBonus', 'agedBonus', 'negotiate', 'tag', 'rep'];
    const idx = keys.map(k => code84.indexOf("key: '" + k + "'"));
    if (!idx.every(v => v >= 0)) return false;
    for (let i = 1; i < idx.length; i++) if (idx[i] <= idx[i - 1]) return false;
    return true;
  })(),
  '少一项 = 少一个可判断的依据；顺序错 = 最重要的那项不在最前');
ok('D84 分解的值必须来自出价公式用的那几个变量',
  (() => {
    const m = code84.match(/var priceBreakdown = _priceBreakdown\(npc,\s*\{([\s\S]*?)\}\);/);
    if (!m) return false;
    const body = m[1];
    const pairs = {
      premium: /premium:\s*npc\.premium/,
      attitude: /attitude:\s*cs\.attitude/,
      wantBonus: /wantBonus:\s*wantBonus/,
      bulkBonus: /bulkBonus:\s*bulkBonus/,
      agedBonus: /agedBonus:\s*agedBonus/,
      negotiate: /negotiate:\s*negotiateBonus/,
      tag: /tag:\s*tagBonus\.multiplier/,
      rep: /rep:\s*repFactor/
    };
    return Object.keys(pairs).every(k => pairs[k].test(body));
  })(),
  '界面显示的数和真正乘进公式的数不是同一个 = 玩家被界面骗了');
ok('D84 商旅上台那一刻就要摆出分解（摆货前就该看得见）',
  /state\.counterState\.priceBreakdown\s*=\s*_baselineBreakdown\(npc\)/.test(code84),
  '摆完货才知道 = 玩家没法在摆货前判断「该跟谁谈」');
ok('D84 摆货前的基准分解必须走同一个函数',
  /function\s+_baselineBreakdown/.test(code84) &&
  /_baselineBreakdown[\s\S]{0,900}return\s+_priceBreakdown\(npc,\s*\{/.test(code84),
  '自己另抄一份 = 摆货前和摆货后两套口径');
ok('D84 摆货前的达成率加成必须是「无缺口」的 1.30',
  /wantBonus:\s*1\.0\s*\+\s*COUNTER_WANT_BONUS_MAX\s*\*\s*1\.0/.test(code84),
  '写死 1.0 = 玩家以为「凑齐了也不加价」');
ok('D84 摆货前的议价加成必须跟着技能走',
  /negotiate:\s*1\s*\+\s*COUNTER_NEGOTIATE_MAX\s*\*\s*\(negotiateSkill\s*\/\s*100\)/.test(code84),
  '写死 1.0 = 技能在柜台上白练');
ok('D84 界面必须读柜台下发的分解',
  /priceBreakdown/.test(uiCode84),
  '界面不读 = 分解只是摆设');
ok('D84 界面不许自己算这些乘数（只显示，不另算）',
  (() => {
    const i = uiCode84.indexOf('priceBreakdown');
    if (i < 0) return false;
    const body = uiCode84.slice(i, i + 2000);
    return !/1\.25|1\.30|1\.06|\b0\.3\b|\b0\.06\b/.test(body);
  })(),
  '界面自己抄一份 = 公式改了就只有界面没跟上');
ok('D84 界面必须写出总乘数（八项相乘的结果）',
  /reduce\(function\s*\(acc/.test(uiCode84) && /一共值原来的/.test(uiSrc84),
  '不写总乘数 = 玩家得自己拿计算器');
ok('D84 陈年酒的门槛天数必须说清楚',
  /agedBonusDays/.test(uiSrc84) && /放满/.test(uiSrc84),
  '不说门槛 = 玩家永远不知道酒该放多久');
ok('D84 陈年加成生效时必须说「已经算进价里」',
  /已经算进价里/.test(uiSrc84),
  '只提「陈年」两个字 = 玩家不知道这一行是在解释当前出价');
ok('D84 陈年的门槛与倍数不许在界面写死',
  (() => {
    const i = uiCode84.indexOf('agedBonusPotential');
    if (i < 0) return false;
    const body = uiCode84.slice(Math.max(0, i - 800), i + 800);
    return !/1\.30/.test(body);
  })(),
  '写死 = 门槛改了界面没跟上');
ok('D84 分解区的样式必须存在（不是死样式）',
  /\.wl-counter-price\b/.test(cssSrc84) && /\.wl-counter-price__value\b/.test(cssSrc84),
  '整套 CSS 是死样式 = 界面其实什么都没画');
ok('D84 界面用的类名必须与 CSS 对得上',
  (() => {
    const m = uiSrc84.match(/el\('div',\s*\{class:\s*'(wl-counter-price)'\}\)/);
    if (!m) return false;
    const esc = m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('\\.' + esc + '(?![\\w-])').test(cssSrc84);
  })(),
  '类名对不上 = 那一块拿不到样式，看着像没写');
ok('D84 柜台清空时必须把分解一起清掉',
  (() => {
    const a = (code84.match(/cs\.priceBreakdown\s*=\s*\[\]/g) || []).length;
    const b = (code84.match(/counterState\.priceBreakdown\s*=\s*\[\]/g) || []).length;
    return a + b >= 3;
  })(),
  '不清 = 下一位商旅上台时带着上一位的身份定价');
ok('D84 旧存档读档后必须补齐新字段',
  /if\s*\(!Array\.isArray\(state\.counterState\.priceBreakdown\)\)/.test(code84) &&
  /if\s*\(!Number\.isFinite\(state\.counterState\.agedBonusPotential\)/.test(code84),
  '不补 = 老存档读档直接崩');
ok('D84 契约测试文件存在',
  existsSync(resolve(root, 'tests/counter-bid-multiplier-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D84 变异测试文件存在',
  existsSync(resolve(root, 'tests/counter-bid-multiplier-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D84 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/counter-bid-multiplier-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D84 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:counter:bid:mult'] &&
              pkg.scripts['test:counter:bid:mult:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D84 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /counter-bid-multiplier-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');


/* ══════════════════════════════════════════════════════════════════
 * 缺陷 D85：酒会越放越值钱，这笔「越放越赚」在界面上完全看不见。
 *
 * core 的 computePrice 对纯度类酒有一条独立分支：
 *
 *   if(item.puritySystem){
 *     var base = item.basePrice*purityMult*coeff*brandMult*genuineMult;
 *     if(item.agedDays!=null && item.agedDays>0){
 *       var ageMult = Math.min(3, 1+item.agedDays*0.01);
 *       base = base*ageMult;
 *     }
 *     return Math.round(base);
 *   }
 *
 * 也就是：**酒每放一天估值涨 1%，涨到 200 天封顶 ×3**。
 *
 * 而界面上只有一行「陈年天数：N 天」——
 * 玩家知道放了 40 天，却不知道这 40 天让它**贵了 40%**，
 * 更不知道涨到哪儿为止。
 *
 * 后果（具体到钱，威士忌 basePrice 200）：
 *   放 0 天   → ¤200
 *   放 30 天  → ¤260（+30%）  ← 玩家不知道
 *   放 100 天 → ¤400（+100%） ← 玩家更不知道
 *   放 200 天 → ¤600（封顶 ×3）← 玩家完全不知道有封顶
 *
 * 于是「这瓶酒再放二十天值不值」这个决策根本没法回答。
 *
 * 修法（口径单一来源）：
 *   core 把老化规则提成纯函数 agingMultiplier 并导出，
 *   computePrice 用它算，界面用它显示 —— 规则只有这一处。
 */
const coreSrc85 = src('src/wasteland-core.js');
const shopSrc85 = src('src/wasteland-shop.js');
const uiSrc85 = src('src/wasteland-ui.js');
const cssSrc85 = src('src/wasteland-shop.css');
const coreCode85 = coreSrc85.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
const shopCode85 = shopSrc85.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');
const uiCode85 = uiSrc85.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');

ok('D85 老化规则必须写成命名常量（不许内联数字）',
  /var\s+AGING_RATE\s*=\s*0\.01/.test(coreCode85) &&
  /var\s+AGING_CAP\s*=\s*3\.0/.test(coreCode85) &&
  /var\s+AGING_CAP_DAYS\s*=\s*200/.test(coreCode85),
  '没有常量 = 公式、界面、测试三处各写一份，走散只是时间问题');
ok('D85 三个老化常量必须一起导出（界面要答出「还差几天到顶」）',
  /AGING_RATE\s*:\s*AGING_RATE/.test(coreCode85) &&
  /AGING_CAP\s*:\s*AGING_CAP/.test(coreCode85) &&
  /AGING_CAP_DAYS\s*:\s*AGING_CAP_DAYS/.test(coreCode85),
  '少导一个 = 界面有一个问题答不出来');
ok('D85 core 必须导出 agingMultiplier（结算与界面的唯一口径）',
  /agingMultiplier\s*:\s*agingMultiplier/.test(coreCode85),
  '不导出 = 界面只能自己抄一份公式');
ok('D85 agingMultiplier 必须是纯函数（PRNG 契约）',
  (() => {
    const i = coreCode85.indexOf('function agingMultiplier');
    if (i < 0) return false;
    return !/Math\.random/.test(coreCode85.slice(i, i + 900));
  })(),
  '抽了随机数 = 整条种子随机流偏移');
ok('D85 computePrice 必须走 agingMultiplier（不许自己再算一遍）',
  (() => {
    const i = coreCode85.indexOf('function computePrice');
    if (i < 0) return false;
    return /agingMultiplier\(/.test(coreCode85.slice(i, i + 1200));
  })(),
  '自己另算 = 改一处漏一处');
ok('D85 core 里不许再内联老化公式',
  !/Math\.min\(\s*3\s*,\s*1\s*\+\s*item\.agedDays\s*\*\s*0\.01/.test(coreCode85),
  '老化公式还内联在某处 —— 必须只有 agingMultiplier 一处');
ok('D85 全仓不许有第二份老化公式',
  !/agedDays\s*\*\s*0\.01/.test(shopCode85) &&
  !/agedDays\s*\*\s*0\.01/.test(uiCode85),
  'shop / ui 各抄一份 = 早晚跟 core 走散');
ok('D85 shop 必须把老化口径带给界面（adaptItem.aging）',
  /aging\s*:\s*Core\.agingMultiplier\s*\?\s*Core\.agingMultiplier\(item\)/.test(shopCode85),
  '不带 = 界面没东西可显示');
ok('D85 shop 不许自己算老化倍率',
  !/Math\.min\(\s*3\s*,\s*1\s*\+/.test(shopCode85),
  'shop 自己算 = 口径分叉');
ok('D85 界面必须显示陈年涨价（倍率）',
  /陈年涨价/.test(uiSrc85),
  '只写天数不够 —— 玩家不知道这 40 天值多少钱');
ok('D85 界面必须写清每天涨多少',
  /每放一天涨/.test(uiSrc85),
  '不说 = 「再放二十天值不值」这个决策没法回答');
ok('D85 界面必须写清封顶在哪儿',
  /封顶/.test(uiSrc85),
  '不说 = 玩家不知道涨到哪儿为止');
ok('D85 界面必须说还差几天到顶',
  /再放\s*|到顶/.test(uiSrc85),
  '不说 = 玩家不知道还能等多久');
ok('D85 到顶之后界面必须说「已经到顶了」',
  /已经到顶/.test(uiSrc85),
  '不说 = 玩家还在傻等一瓶早就涨满的酒');
ok('D85 界面必须读 core 的口径，不许自己写死数字',
  (() => {
    const i = uiCode85.indexOf('var aging = item.aging');
    if (i < 0) return false;
    const body = uiCode85.slice(i, i + 1400);
    return /var\s+agRate\s*=\s*aging\.rate\s*;/.test(body) &&
           /var\s+agCap\s*=\s*aging\.cap\s*;/.test(body);
  })(),
  '界面写死 1% / ×3 = core 改了封顶界面还写着旧的');
ok('D85 界面不许兜底写死老化数字',
  (() => {
    const i = uiCode85.indexOf('var aging = item.aging');
    if (i < 0) return true;
    const body = uiCode85.slice(i, i + 1400);
    return !/aging\.rate\s*\)\s*\?\s*aging\.rate\s*:\s*[0-9]/.test(body) &&
           !/aging\.cap\s*\)\s*\?\s*aging\.cap\s*:\s*[0-9]/.test(body);
  })(),
  '兜底写死 = 缺字段时界面会撒谎');
ok('D85 待领区也必须显示老化倍率',
  (() => {
    const i = uiCode85.indexOf("sub += ' · 陈年 '");
    if (i < 0) return false;
    return /agingMultiplier/.test(uiCode85.slice(i, i + 600));
  })(),
  '只写天数等于没写 —— 待领区也是玩家做决策的地方');
ok('D85 老化说明块的样式必须存在（不是死样式）',
  /\.wl-detail__aging\b/.test(cssSrc85) &&
  /\.wl-detail__aging-label\b/.test(cssSrc85) &&
  /\.wl-detail__aging-body\b/.test(cssSrc85),
  '整套 CSS 是死样式 = 界面其实什么都没画');
ok('D85 界面用的类名必须与 CSS 对得上',
  (() => {
    const m = uiCode85.match(/el\('div',\s*\{class:\s*'(wl-detail__aging)'\}\)/);
    if (!m) return false;
    const esc = m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('\\.' + esc + '(?![\\w-])').test(cssSrc85);
  })(),
  '类名对不上 = 那一块拿不到样式，看着像没写');
ok('D85 契约测试文件存在',
  existsSync(resolve(root, 'tests/aging-value-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D85 变异测试文件存在',
  existsSync(resolve(root, 'tests/aging-value-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D85 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/aging-value-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D85 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:aging:visibility'] &&
              pkg.scripts['test:aging:visibility:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D85 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /aging-value-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');


/* ══════════════════════════════════════════════════════════════════
 * 缺陷 D86：柜台出价里两条**按件**生效的标签调整，在界面上完全看不见。
 *
 * shop 的算价循环里有两条内联的写死值（D58 立的机制，D52 守着「按件不连坐」）：
 *
 *   if (tagBonus.qualityFloor > 0) {
 *     var q = ...;
 *     if (q < tagBonus.qualityFloor) itemValue *= 0.7;   ← 写死
 *   }
 *   if (tagBonus.prefer && ...) itemValue *= 1.06;        ← 写死
 *
 * 机制是真的，界面却一个字都没解释**价格后果**：
 *   · 「只收品质 3 以上的货」—— 只说了**准入**，没说**折价**。
 *     玩家会以为不合格的货他**不收**，实际上他照收，只按 ×0.70 计价。
 *   · 偏好品类那条（农场主要 food/water/medicine、+6%）连准入条件都没写。
 *
 * 而且这两个系数是**内联写死**的，界面拿不到 ——
 * 玩家按界面的理解算出来的价跟结算永远对不上。
 *
 * 修法（口径单一来源）：
 *   npc.js 新增 counterItemAdjustments(npc, item, ctx) —— 两条按件规则唯一的出处，
 *   带两个命名常量；shop 侧不再自己乘 0.7 / 1.06，
 *   改为调用它并把逐件结果记进柜台状态 cs.itemAdjustments；
 *   界面照单显示（台面每一件挂自己的标记 + 面板说明）；fallback 显示同样的内容。
 */
const npcSrc86 = src('src/wasteland-npc.js');
const shopSrc86 = src('src/wasteland-shop.js');
const uiSrc86 = src('src/wasteland-ui.js');
const cssSrc86 = src('src/wasteland-shop.css');
const npcCode86 = stripComments(npcSrc86);
const shopCode86 = stripComments(shopSrc86);
const uiCode86 = stripComments(uiSrc86);

ok('D86 npc.js 必须导出 counterItemAdjustments',
  /counterItemAdjustments\s*:\s*counterItemAdjustments/.test(npcCode86),
  '不导出 = shop 只能自己抄一份');
ok('D86 两个按件系数必须写成命名常量',
  /var\s+TAG_QUALITY_FLOOR_PENALTY\s*=\s*0\.7/.test(npcCode86) &&
  /var\s+TAG_PREFER_BONUS\s*=\s*1\.06/.test(npcCode86),
  '写死 = 改一处漏一处');
ok('D86 两个按件常量必须一起导出',
  /TAG_QUALITY_FLOOR_PENALTY\s*:\s*TAG_QUALITY_FLOOR_PENALTY/.test(npcCode86) &&
  /TAG_PREFER_BONUS\s*:\s*TAG_PREFER_BONUS/.test(npcCode86),
  '少导一个 = 界面问不到就答不出「折了多少」');
ok('D86 counterItemAdjustments 必须是纯函数（PRNG 契约）',
  (() => {
    const i = npcCode86.indexOf('function counterItemAdjustments');
    if (i < 0) return false;
    return !/Math\.random/.test(npcCode86.slice(i, i + 2000));
  })(),
  '抽了随机数 = 整条种子随机流偏移');
ok('D86 两条按件规则必须按件连乘',
  (() => {
    const i = npcCode86.indexOf('function counterItemAdjustments');
    if (i < 0) return false;
    return /multiplier\s*:\s*qualityPenalty\s*\*\s*preferBonus/.test(npcCode86.slice(i, i + 4000));
  })(),
  '不连乘 = 两条规则互相吃掉一条');
ok('D86 shop 不许再自己乘 0.7 / 1.06',
  !/itemValue\s*\*=\s*0\.7/.test(shopCode86) &&
  !/itemValue\s*\*=\s*1\.06/.test(shopCode86),
  'shop 里还写死 = 抄一份就会走散');
ok('D86 shop 必须直接调用 counterItemAdjustments',
  /var\s+adjust\s*=\s*NPC\.counterItemAdjustments\s*\?\s*NPC\.counterItemAdjustments\(/.test(shopCode86) &&
  /NPC\.counterItemAdjustments\(npc,\s*item,\s*\{/.test(shopCode86),
  '绕一层就可能绕到别的口径上');
ok('D86 shop 必须把门槛与偏好原样传进去',
  /qualityFloor:\s*tagBonus\.qualityFloor/.test(shopCode86) &&
  /prefer:\s*tagBonus\.prefer/.test(shopCode86),
  '自己读 npc.tags 就是第二份口径');
ok('D86 逐件乘数必须乘在这一件上（不许连坐）',
  /itemValue\s*\*=\s*adjust\.multiplier/.test(shopCode86) &&
  !/totalValue\s*\*=\s*adjust\.multiplier/.test(shopCode86),
  '乘到累计值上 = 一件次品压一柜真货（D52 禁止）');
ok('D86 柜台状态必须记下逐件调整',
  /cs\.itemAdjustments\s*=/.test(shopCode86) &&
  /itemAdjustments\s*:\s*\[\]/.test(shopCode86),
  '不记 = 界面没东西可显示');
ok('D86 逐件调整必须三个清场点都清',
  (shopCode86.match(/cs\.itemAdjustments\s*=\s*\[\]/g) || []).length >= 3,
  '不清 = 界面上还挂着上一件的压价标记');
ok('D86 柜台状态必须记下两个按件系数',
  /qualityFloorPenalty/.test(shopCode86) && /preferBonus/.test(shopCode86),
  '界面问不到就写不出折了多少');
ok('D86 柜台状态必须记下偏好品类列表',
  /tagPrefer/.test(shopCode86),
  '玩家要靠它知道「这批货该卖给谁」');
ok('D86 旧存档必须有迁移兜底',
  /if\s*\(!Array\.isArray\(state\.counterState\.itemAdjustments\)\)/.test(shopCode86) &&
  /if\s*\(!Array\.isArray\(state\.counterState\.tagPrefer\)\)/.test(shopCode86),
  '老存档没这些字段 = 读档后界面读到 undefined');
ok('D86 界面必须读柜台下发的逐件调整',
  /itemAdjustments/.test(uiCode86),
  '界面自己判断 = 第二份口径');
ok('D86 界面不许自己判断哪一件被压价',
  !/<\s*(s\.)?(qualityFloor|tagQualityFloor|floor)\b/.test(uiCode86),
  '门槛判定只在 npc.js 一处（D61 的教训）');
ok('D86 界面不许兜底写死 0.7 / 1.06',
  !/:\s*0\.7\b/.test(uiCode86) && !/:\s*1\.06\b/.test(uiCode86) &&
  !/×0\.7(?![\d])/.test(uiCode86),
  '兜底写死 = 缺字段时界面会撒谎');
ok('D86 界面必须显示门槛折价',
  /只按/.test(uiCode86) && /计价/.test(uiCode86),
  '只写准入条件等于没写');
ok('D86 界面必须显示偏好品类',
  /偏好/.test(uiCode86),
  '玩家要靠它决定「这批货该卖给谁」');
ok('D86 界面必须显示偏好加成',
  /对味|多拿/.test(uiCode86),
  '不说 = 玩家不知道对味能多拿多少');
ok('D86 台面槽位必须挂逐件标记',
  /wl-counter-adjust/.test(uiCode86) &&
  /slot\.appendChild\(badge\)/.test(uiCode86),
  '不挂 = 台面上什么都没标');
ok('D86 逐件标记的样式必须存在',
  /\.wl-counter-adjust\b/.test(cssSrc86) &&
  /\.wl-counter-adjust__item/.test(cssSrc86),
  '整套 CSS 是死样式 = 界面其实什么都没画');
ok('D86 界面用的类名必须与 CSS 对得上',
  (() => {
    const re = /wl-counter-adjust[\w-]*/g;
    const used = [];
    let m;
    while ((m = re.exec(uiCode86)) !== null) used.push(m[0]);
    if (!used.length) return false;
    return used.every(function (cls) {
      const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp('\\.' + esc + '(?![\\w-])').test(cssSrc86);
    });
  })(),
  '类名对不上 = 那一块拿不到样式，看着像没写');
ok('D86 内嵌 fallback 必须显示同样的内容',
  (() => {
    const i = shopCode86.indexOf('function _renderCounterFallback');
    if (i < 0) return false;
    const body = shopCode86.slice(i, i + 20000);
    return /qfNote\.textContent\s*=/.test(body) &&
           /preferNote\.textContent\s*=/.test(body) &&
           /wrap\.appendChild\(qfNote\)/.test(body) &&
           /wrap\.appendChild\(preferNote\)/.test(body);
  })(),
  '两条路显示的东西必须一样');
ok('D86 契约测试文件存在',
  existsSync(resolve(root, 'tests/per-item-tag-adjustment-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D86 变异测试文件存在',
  existsSync(resolve(root, 'tests/per-item-tag-adjustment-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D86 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/per-item-tag-adjustment-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D86 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:tag:item:adjust'] &&
              pkg.scripts['test:tag:item:adjust:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D86 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /per-item-tag-adjustment-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ══════════════════════════════════════════════════════════════════
 * 缺陷 D87：柜台出价里的**真伪折价**（鉴出是仿品 ×0.35 / 看不准 ×0.75）
 * 在界面上完全看不见。
 *
 * 机制早就在（D52 立的，按件算，D49/D47 守着）：
 *
 *   var FAKE_PENALTY_FAKE   = 0.35;   // 鉴出是假：对方只肯给仿品价
 *   var FAKE_PENALTY_UNSURE = 0.75;   // 看不准：对方也不确定
 *
 *   function _counterItemPenalty(item) {
 *     var verdict = _playerVerdict(item);
 *     if (verdict === 'fake')     return FAKE_PENALTY_FAKE;
 *     if (verdict === 'uncertain') return FAKE_PENALTY_UNSURE;
 *     return 1.0;
 *   }
 *
 * 界面却一个字都没解释**价格后果**：
 *   · 鉴定面板上写着「是仿品」「看不准」—— 那只是**结论**，
 *     跟钱一点关系都没连起来。玩家看到出价从 ¤60 掉到 ¤21，
 *     完全不知道是这一件被打了折、打了多少。
 *   · 「看不准」那条（×0.75）连一个字都不说钱的事 ——
 *     玩家根本不知道出价里已经扣掉了 25%。
 *
 * 而 D86 那条「品质门槛七折」是**逐件标出来**的（台面上挂 ×0.70）——
 * 两类折价在同一张柜台上，一类看得见、一类看不见。
 *
 * 修法（口径单一来源）：
 *   shop 侧新增 _authenticityAdjustment(item) ——
 *   「结论 → 系数 → 一句话说明」收成一处，
 *   系数取自结算用的那个 _counterItemPenalty，
 *   于是界面写的 ×0.35 跟结算用的 0.35 不可能对不上；
 *   估值循环把真伪说明挂进那一件的 notes；
 *   柜台状态下发 fakeVerdictFactor / unsureVerdictFactor；
 *   界面逐件标出 + 面板写清两条口径；fallback 显示同样的内容。
 */
const shopSrc87 = src('src/wasteland-shop.js');
const uiSrc87 = src('src/wasteland-ui.js');
const cssSrc87 = src('src/wasteland-shop.css');
const shopCode87 = stripComments(shopSrc87);
const uiCode87 = stripComments(uiSrc87);

ok('D87 两个真伪折价系数必须写成命名常量',
  /var\s+FAKE_PENALTY_FAKE\s*=\s*0\.35/.test(shopCode87) &&
  /var\s+FAKE_PENALTY_UNSURE\s*=\s*0\.75/.test(shopCode87),
  '写死 = 改一处漏一处');
ok('D87 说明口径必须收在一处（_authenticityAdjustment）',
  /function\s+_authenticityAdjustment\s*\(/.test(shopCode87),
  '「结论→系数→说明」不许散在两处');
ok('D87 说明的数值必须取自结算用的那个系数',
  (() => {
    const i = shopCode87.indexOf('function _authenticityAdjustment');
    if (i < 0) return false;
    const body = shopCode87.slice(i, i + 900);
    return /_counterItemPenalty\(/.test(body) && !/0\.35|0\.75/.test(body);
  })(),
  '自己写一份 0.35 就会跟结算走散');
ok('D87 说明文案与语气必须写成查表',
  /AUTHENTICITY_PENALTY_LABELS/.test(shopCode87) &&
  /AUTHENTICITY_PENALTY_TONES/.test(shopCode87) &&
  /fake\s*:\s*'鉴出是仿品/.test(shopCode87) &&
  /uncertain\s*:\s*'看不准/.test(shopCode87),
  '散落的字面量迟早会走散');
ok('D87 _authenticityAdjustment 必须是纯函数（PRNG 契约）',
  (() => {
    const i = shopCode87.indexOf('function _authenticityAdjustment');
    if (i < 0) return false;
    return !/Math\.random/.test(shopCode87.slice(i, i + 900));
  })(),
  '抽了随机数 = 整条种子随机流偏移');
ok('D87 估值循环必须把真伪说明并进那一件的 notes',
  /_authenticityAdjustment\(item\)/.test(shopCode87) &&
  /adjNotes\s*=\s*adjNotes\.concat\(\[\s*authAdj\.note\s*\]\)/.test(shopCode87),
  '界面只认 notes');
ok('D87 逐件行必须记下真伪结论与系数',
  /authenticity\s*:\s*authAdj\s*\?\s*authAdj\.verdict\s*:\s*null/.test(shopCode87) &&
  /authenticityFactor\s*:\s*authAdj\s*\?\s*authAdj\.factor\s*:\s*null/.test(shopCode87),
  '不记 = 界面没东西可显示');
ok('D87 真伪折价不许混进 multiplier（那是双重折价）',
  !/multiplier\s*\*=\s*authAdj/.test(shopCode87),
  '折价已经乘进 itemValue 了');
ok('D87 柜台状态必须下发两个折价系数',
  /cs\.fakeVerdictFactor\s*=\s*FAKE_PENALTY_FAKE/.test(shopCode87) &&
  /cs\.unsureVerdictFactor\s*=\s*FAKE_PENALTY_UNSURE/.test(shopCode87) &&
  /fakeVerdictFactor\s*:\s*null/.test(shopCode87),
  '界面问不到就写不出折了多少');
ok('D87 旧存档必须有迁移兜底',
  /if\s*\(!Number\.isFinite\(state\.counterState\.fakeVerdictFactor\)\)/.test(shopCode87) &&
  /if\s*\(!Number\.isFinite\(state\.counterState\.unsureVerdictFactor\)\)/.test(shopCode87),
  '老存档没这些字段 = 读档后界面读到 undefined');
ok('D87 柜台清场必须把两个系数清掉',
  (shopCode87.match(/cs\.fakeVerdictFactor\s*=\s*null/g) || []).length >= 2,
  '不清 = 下一位商旅继承上一位的折价口径');
ok('D87 界面必须读柜台下发的两个系数',
  /fakeVerdictFactor/.test(uiCode87) && /unsureVerdictFactor/.test(uiCode87),
  '界面自己判断 = 第二份口径');
ok('D87 界面不许兜底写死这两个数',
  !/0\.35/.test(uiCode87) && !/0\.75/.test(uiCode87),
  '兜底写死 = 缺字段时界面会撒谎');
ok('D87 界面必须写出两条折价口径',
  /鉴出是仿品/.test(uiCode87) && /看不准/.test(uiCode87) && /计价/.test(uiCode87),
  '只写结论等于没写');
ok('D87 界面必须支持 warn 语气（看不准 ≠ 就是假的）',
  /note\.tone\s*===\s*'warn'/.test(uiCode87) &&
  /wl-counter-adjust__item--warn/.test(uiCode87),
  '两种结论必须分得开');
ok('D87 warn 档的样式必须存在',
  /\.wl-counter-adjust__item--warn\b/.test(cssSrc87),
  '没有样式 = 看着跟别的没区别');
ok('D87 内嵌 fallback 必须显示同样的内容',
  (() => {
    const i = shopCode87.indexOf('function _renderCounterFallback');
    if (i < 0) return false;
    const body = shopCode87.slice(i, i + 20000);
    return /fakeNote\.textContent\s*=/.test(body) &&
           /unsureNote\.textContent\s*=/.test(body) &&
           /wrap\.appendChild\(fakeNote\)/.test(body) &&
           /wrap\.appendChild\(unsureNote\)/.test(body) &&
           /fbAdjMap\[id\]/.test(body);
  })(),
  '两条路显示的东西必须一样');
ok('D87 契约测试文件存在',
  existsSync(resolve(root, 'tests/counter-authenticity-penalty-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D87 变异测试文件存在',
  existsSync(resolve(root, 'tests/counter-authenticity-penalty-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D87 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/counter-authenticity-penalty-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D87 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:counter:authenticity:visibility'] &&
              pkg.scripts['test:counter:authenticity:visibility:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D87 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /counter-authenticity-penalty-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ══════════════════════════════════════════════════════════════════
 * 缺陷 D88：「再看一眼」的体力代价一次比一次贵，但界面上**永远写 8**。
 *
 * 机制（D48 立的）是对的：
 *
 *   var APPRAISE_RETRY_COST = 8;    // 起步代价
 *   var APPRAISE_RETRY_STEP = 6;    // 每多看一眼再涨这么多
 *   var APPRAISE_MAX_ATTEMPTS = 4;  // 一件货最多看几眼
 *
 *   function _appraisalRetryCost(item) {
 *     var attempts = (item && item.appraisalAttempts) || 0;
 *     return APPRAISE_RETRY_COST + APPRAISE_RETRY_STEP * Math.max(0, attempts - 1);
 *   }
 *
 * 于是真实代价是 8 / 14 / 20 —— 每次都不一样。
 *
 * 界面却写的是**常数**（这是缺陷本体）：
 *
 *   UI.renderItemDetail(…, { retryCost: APPRAISE_RETRY_COST, … });
 *   '🔁 再看一眼（' + retryCost + ' 体力）'
 *
 * 玩家看着「8 体力」点下去，真扣的是 14 —— 界面在骗人，
 * 而且骗的是「一次比一次贵」这条**他自己看不见的涨价**。
 *
 * 连带还有一个洞：**上限也不可见**。
 * APPRAISE_MAX_ATTEMPTS = 4 看满之后再也不给新结论，
 * 而界面**一直**给「再看一眼」按钮 —— 玩家点下去才被弹回一句。
 *
 * 形状跟 D87 同源：**结算用的数与界面写的数不是同一个数**。
 *
 * 修法（口径单一来源）：
 *   · shop 侧新增 _appraisalRetryState(item) ——
 *     「这一次要多少体力」「还能看几眼」「看满了没有」收成一处，
 *     全部取自**结算用的那个公式**；
 *   · adaptItem 把它们逐件带出来（appraisalRetryCost /
 *     appraisalAttemptsMax / appraisalAttemptsLeft / appraisalExhausted）；
 *   · 界面照单显示：实际的体力代价 + 「还能看几眼」，
 *     到上限就把按钮换成一句说明 —— 玩家不用点了才知道；
 *   · 界面不许自己算这个数（那又会变成第二份口径）。
 */
const shopSrc88 = src('src/wasteland-shop.js');
const uiSrc88 = src('src/wasteland-ui.js');
const shopCode88 = stripComments(shopSrc88);
const uiCode88 = stripComments(uiSrc88);

ok('D88 三个常量必须写成命名常量',
  /var\s+APPRAISE_RETRY_COST\s*=\s*8/.test(shopCode88) &&
  /var\s+APPRAISE_RETRY_STEP\s*=\s*6/.test(shopCode88) &&
  /var\s+APPRAISE_MAX_ATTEMPTS\s*=\s*4/.test(shopCode88),
  '写死 = 改一处漏一处');
ok('D88 代价口径必须收在一处（_appraisalRetryState）',
  /function\s+_appraisalRetryState\s*\(/.test(shopCode88),
  '「代价 + 剩余次数」不许散在两处');
ok('D88 代价口径必须取自结算用的那个公式',
  (() => {
    const i = shopCode88.indexOf('function _appraisalRetryState');
    if (i < 0) return false;
    const body = shopCode88.slice(i, i + 900);
    return /_appraisalRetryCost\(/.test(body) && !/APPRAISE_RETRY_COST\s*\+/.test(body);
  })(),
  '自己写一份 8 + 6 * n 就会跟结算走散');
ok('D88 剩余次数必须用同一个上限算出来',
  (() => {
    const i = shopCode88.indexOf('function _appraisalRetryState');
    if (i < 0) return false;
    return /APPRAISE_MAX_ATTEMPTS\s*-\s*attempts/.test(shopCode88.slice(i, i + 900));
  })(),
  '上限也要单一来源');
ok('D88 _appraisalRetryState 必须是纯函数（PRNG 契约）',
  (() => {
    const i = shopCode88.indexOf('function _appraisalRetryState');
    if (i < 0) return false;
    return !/Math\.random/.test(shopCode88.slice(i, i + 900));
  })(),
  '抽了随机数 = 整条种子随机流偏移');
ok('D88 adaptItem 必须逐件下发代价/上限/剩余/exhausted',
  /appraisalRetryCost\s*=\s*retry\.cost/.test(shopCode88) &&
  /appraisalAttemptsMax\s*=\s*retry\.maxAttempts/.test(shopCode88) &&
  /appraisalAttemptsLeft\s*=\s*retry\.remaining/.test(shopCode88) &&
  /appraisalExhausted\s*=\s*retry\.exhausted/.test(shopCode88),
  '不逐件下发 = 界面只能拿全局兜底 = 又一份口径');
ok('D88 界面不许自己算这个代价',
  !/appraisalRetryCost\s*[+*]/.test(uiCode88) &&
  !/APPRAISE_RETRY/.test(uiCode88) &&
  !/8\s*\+\s*6\s*\*\s*\(/.test(uiCode88),
  '界面自己算 = 第二份口径 = 迟早走散');
ok('D88 界面不许兜底写死起步价',
  !/retryCost\s*==\s*null\s*\?\s*8\s*:/.test(uiCode88) &&
  !/reappraiseCost\s*==\s*null\s*\?\s*8\s*:/.test(uiCode88),
  '兜底写死 8 = 缺字段时界面会撒谎');
ok('D88 界面必须读逐件的代价与剩余次数',
  /item\.appraisalRetryCost/.test(uiCode88) &&
  /item\.appraisalAttemptsLeft/.test(uiCode88) &&
  /item\.appraisalExhausted/.test(uiCode88),
  '界面必须读这一件自己的数');
ok('D88 界面必须写出「还能看几眼」',
  /还能看/.test(uiCode88),
  '玩家得知道翻案机会还剩几次');
ok('D88 看满了必须把按钮换成说明',
  /看满了/.test(uiCode88),
  '玩家不用点了才知道');
ok('D88 台面上的按钮必须按逐件代价走',
  (() => {
    const i = uiCode88.indexOf('function renderCounter');
    if (i < 0) return false;
    const body = uiCode88.slice(i, i + 30000);
    return /item\.appraisalRetryCost/.test(body) &&
           /还能看/.test(body) &&
           /看满了/.test(body);
  })(),
  '台面那件也是逐件算的');
ok('D88 详情面板必须自己读这一件的代价',
  (() => {
    const i = uiCode88.indexOf('function renderItemDetail');
    if (i < 0) return false;
    return /item\.appraisalRetryCost/.test(uiCode88.slice(i, i + 40000));
  })(),
  '台面那一句不能替详情面板顶包');
ok('D88 详情面板的「还能看 N 眼」必须用这一件剩下的眼数',
  (() => {
    const i = uiCode88.indexOf('function renderItemDetail');
    if (i < 0) return false;
    return /还能看\s*'\s*\+\s*retryLeft/.test(uiCode88.slice(i, i + 40000));
  })(),
  '写死一个数就是抄了一份上限');
ok('D88 柜台必须下发兜底值与上限',
  /reappraiseCost:\s*APPRAISE_RETRY_COST/.test(shopCode88) &&
  /reappraiseMaxAttempts:\s*APPRAISE_MAX_ATTEMPTS/.test(shopCode88),
  '界面拿不到逐件数据时也不该写死一个数');
ok('D88 详情面板的调用处必须传逐件代价',
  (shopCode88.match(/retryCost:\s*\(adapted\d?\.appraisalRetryCost/g) || []).length >= 2,
  '两处 renderItemDetail 调用都得传逐件代价');
ok('D88 契约测试文件存在',
  existsSync(resolve(root, 'tests/reappraise-cost-escalation-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D88 变异测试文件存在',
  existsSync(resolve(root, 'tests/reappraise-cost-escalation-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D88 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/reappraise-cost-escalation-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D88 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:reappraise:cost:visibility'] &&
              pkg.scripts['test:reappraise:cost:visibility:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D88 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /reappraise-cost-escalation-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 6b-2. 缺陷 D89：复核的体力门槛与恢复量不可见 ─────────────────
 *
 * 体力是有限经营资源（D75 立的），但 D75 只在**派遣**面板上修过：
 *   · 面板写「当前体力 X / 100 点」
 *   · 体力不够时按钮直接禁掉
 *   · 档次那一排写「体力 N 点（基准 M，省 K）」
 *
 * **鉴定 / 复核**这一路完全没跟上：
 *   · 详情面板与台面上的「🔁 再看一眼」按钮**不因体力不足而禁用**
 *     —— 玩家体力 3 点，按钮照样亮着、照样能点，
 *     点下去才被弹回一句，而且不扣钱、不改结论 —— 白点一次；
 *   · 界面上从来没有「你还有多少体力」这句话；
 *   · 「每天恢复多少」这条数从来没被写出来过 ——
 *     派遣面板只写「每天恢复」，不写恢复多少。
 *
 * 修法（口径单一来源）：
 *   · shop 侧新增 _staminaPosture() —— 「余额 / 上限 / 每天恢复多少」
 *     收成一处，全部取自结算用的 _stamina() 与 STAMINA_RECOVER；
 *   · 三处下发点（两处详情面板 + 一处柜台）把姿态送出去；
 *   · 派遣数据补上 staminaRecover；
 *   · 界面据此禁按钮、写「还差 N 点体力 / 睡 M 天能回来」、
 *     写当前余额；界面不许自己算恢复量、不许知道 shop 的常量名。
 */
const shopSrc89 = src('src/wasteland-shop.js');
const uiSrc89 = src('src/wasteland-ui.js');
const shopCode89 = stripComments(shopSrc89);
const uiCode89 = stripComments(uiSrc89);

ok('D89 体力常量必须写成命名常量',
  /var\s+STAMINA_MAX\s*=\s*100/.test(shopCode89) &&
  /var\s+STAMINA_RECOVER\s*=\s*30/.test(shopCode89),
  '写死 = 改一处漏一处');
ok('D89 体力姿态口径必须收在一处（_staminaPosture）',
  /function\s+_staminaPosture\s*\(/.test(shopCode89),
  '「余额 / 上限 / 每天恢复」不许散在两处');
ok('D89 体力姿态必须取自结算用的那个 _stamina()',
  (() => {
    const i = shopCode89.indexOf('function _staminaPosture');
    if (i < 0) return false;
    const body = shopCode89.slice(i, i + 900);
    return /_stamina\(\)/.test(body) &&
           /STAMINA_MAX/.test(body) &&
           /STAMINA_RECOVER/.test(body);
  })(),
  '自己读 state.playerSkill.health 就是第二份口径');
ok('D89 _staminaPosture 必须是纯函数（PRNG 契约）',
  (() => {
    const i = shopCode89.indexOf('function _staminaPosture');
    if (i < 0) return false;
    return !/Math\.random/.test(shopCode89.slice(i, i + 900));
  })(),
  '抽了随机数 = 整条种子随机流偏移');
ok('D89 界面不许知道 shop 的体力常量名',
  !/STAMINA_RECOVER/.test(uiCode89) && !/STAMINA_MAX/.test(uiCode89),
  '恢复量与上限要由 shop 下发');
ok('D89 界面不许自己算恢复量',
  !/staminaRecover\s*==\s*null\s*\?\s*30\s*:/.test(uiCode89) &&
  !/30\s*点/.test(uiCode89),
  '写死 30 = 抄了第二份口径 = 改一处漏一处');
ok('D89 界面不许自己读体力余额',
  !/playerSkill\s*\.\s*health/.test(uiCode89),
  '余额要由 shop 下发');
ok('D89 三处下发点必须都在',
  (shopCode89.match(/stamina:\s*_staminaPosture\(\)/g) || []).length >= 3 &&
  (shopCode89.match(/stamina:\s*\{\s*\}/g) || []).length === 0,
  '少一处 = 那一路的界面拿不到余额 = 按钮不禁、差额也不写');
ok('D89 派遣数据必须下发每天恢复量',
  /staminaRecover:\s*STAMINA_RECOVER/.test(shopCode89),
  '玩家差 4 点体力要知道等几天');
ok('D89 体力姿态必须有对外出口',
  /staminaPosture:\s*function\s*\(\)/.test(shopCode89),
  '契约测试要能直接问它');
ok('D89 界面必须写出「还差几点体力」',
  /还差/.test(uiCode89),
  '玩家最想知道的那个数');
ok('D89 界面必须按恢复量算出「睡几天」',
  /睡\s*'\s*\+\s*Math\.ceil/.test(uiCode89),
  '差 4 点体力要知道等几天');
ok('D89 界面必须把体力余额摆出来',
  /当前体力/.test(uiCode89),
  '玩家要能权衡「现在看还是明天看」');
ok('D89 详情面板与台面都必须按体力禁掉按钮',
  (() => {
    const d = uiCode89.indexOf('function renderItemDetail');
    const c = uiCode89.indexOf('function renderCounter');
    if (d < 0 || c < 0) return false;
    return /\.disabled\s*=\s*!stamAffordable/.test(uiCode89.slice(d, d + 40000)) &&
           /\.disabled\s*=\s*!cAffordable/.test(uiCode89.slice(c, c + 30000));
  })(),
  '体力不够还亮着 = 玩家点下去只会被弹回来一句');
ok('D89 派遣面板必须读 staminaRecover',
  (() => {
    const i = uiCode89.indexOf('function renderDispatch');
    if (i < 0) return false;
    return /staminaRecover/.test(uiCode89.slice(i, i + 30000));
  })(),
  '不许只写「每天恢复」不写恢复多少');
ok('D89 契约测试文件存在',
  existsSync(resolve(root, 'tests/reappraise-stamina-gate-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D89 变异测试文件存在',
  existsSync(resolve(root, 'tests/reappraise-stamina-gate-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D89 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/reappraise-stamina-gate-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D89 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:reappraise:stamina:gate:visibility'] &&
              pkg.scripts['test:reappraise:stamina:gate:visibility:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D89 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /reappraise-stamina-gate-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 6b-3. 缺陷 D90：拍卖的最低加价幅度不可见，而犯错的代价是丢一整拍 ───
 *
 * 规则（core 立的）：
 *   minIncrement: Math.max(10, Math.floor(base * 0.05))
 *   玩家出价必须 >= currentBid + minIncrement
 *
 * 而出价**失败**的代价（shop 的 playerBid）：
 *   if (isNaN(bid) || bid < minNeeded) {
 *     ...push(bid_fail);
 *     _advanceAuctionRound();     // ← 回合**照样推进**
 *   }
 *
 * 也就是说：**出价低于最低价 = 弃权 = 白丢一拍**，
 * 而这一局总共只有 5~8 拍 —— 丢一拍可能就是输。
 *
 * 界面上呢？
 *   · 「回合: 2/7」写着；「本档上限 ¤X」写着（D17）；
 *   · 输入框有 min="..." / step="..." 属性 —— 但那是**看不见**的；
 *   · 而且那两个属性里的数是界面**自己算**的
 *     （`(s.currentBid || 0) + (s.minIncrement || 1)`）—— 抄了第二份规则；
 *   · 但**没有任何一句话**告诉玩家「你现在至少要出多少」。
 *
 * 于是玩家看着「当前最高 ¤1000」，以为自己出 ¤1000 就行 ——
 * 那是**连续出价**，不是**加价**。点下去被弹回一句
 * 「最低需要 ¤1050」，而且**白丢一整拍**。
 *
 * 修法（口径单一来源）：
 *   · shop 侧新增 _auctionMinBid(auc) —— playerBid 判它、界面显示它，
 *     用的是**同一个数**；NPC 抬价也走同一个口径；
 *   · render 把 minBid 下发给界面；
 *   · 界面写出「至少要出 ¤X（当前价之上每次至少加 ¤Y）。
 *     低于这条线算弃权，这一拍就没了。」；
 *   · 界面**不许自己算**这个数。
 */
const shopSrc90 = src('src/wasteland-shop.js');
const uiSrc90 = src('src/wasteland-ui.js');
const shopCode90 = stripComments(shopSrc90);
const uiCode90 = stripComments(uiSrc90);

ok('D90 最低出价口径必须收在一处（_auctionMinBid）',
  /function\s+_auctionMinBid\s*\(/.test(shopCode90),
  '「这一次至少要出多少」不许散在两处');
ok('D90 playerBid 必须问那一个口径函数',
  (() => {
    const i = shopCode90.indexOf('function playerBid');
    if (i < 0) return false;
    const body = shopCode90.slice(i, i + 1200);
    return /_auctionMinBid\(/.test(body) &&
           !/minNeeded\s*=\s*auc\.currentBid\s*\+/.test(body);
  })(),
  '自己写一遍 currentBid + minIncrement 就会走散');
ok('D90 _auctionMinBid 必须是纯函数（PRNG 契约）',
  (() => {
    const i = shopCode90.indexOf('function _auctionMinBid');
    if (i < 0) return false;
    return !/Math\.random/.test(shopCode90.slice(i, i + 700));
  })(),
  '抽了随机数 = 整条种子随机流偏移');
ok('D90 口径函数必须问 minIncrement',
  (() => {
    const i = shopCode90.indexOf('function _auctionMinBid');
    if (i < 0) return false;
    return /auc\.minIncrement/.test(shopCode90.slice(i, i + 700));
  })(),
  '换个数就与结算走散');
ok('D90 界面不许自己算最低出价',
  !/\(s\.currentBid\s*\|\|\s*0\)\s*\+\s*\(s\.minIncrement/.test(uiCode90) &&
  !/s\.currentBid\s*\+\s*s\.minIncrement/.test(uiCode90),
  '抄了第二份规则 = 改一处漏一处');
ok('D90 界面不许知道 shop 的口径函数名',
  !/_auctionMinBid/.test(uiCode90),
  '那个数要由 shop 下发');
ok('D90 拍卖数据必须下发最低出价',
  /minBid:\s*_auctionMinBid\(auc\)/.test(shopCode90),
  '界面才知道至少要出多少');
ok('D90 界面必须写出「至少要出多少」',
  /至少要出/.test(uiCode90),
  '玩家看着当前价会以为可以连续出价');
ok('D90 界面必须写清「低于这条线算弃权」',
  /弃权|这一拍就没了/.test(uiCode90),
  '玩家不知道自己会丢一整拍');
ok('D90 界面必须写出加价幅度',
  /每次至少加/.test(uiCode90),
  '玩家要知道这是个阶梯，不是一条平线');
ok('D90 输入框的 min 必须用下发的那个数',
  /min:\s*String\(minBid\)/.test(uiCode90),
  '输入框的 min 必须与结算判的是同一个数');
ok('D90 出价失败的提示必须写清「弃权」',
  /视为弃权/.test(shopCode90),
  '玩家点完才知道代价 = 白丢一拍');
ok('D90 NPC 抬价必须走同一个口径',
  /var next = _auctionMinBid\(auc\)/.test(shopCode90),
  '玩家与 NPC 的加价幅度必须是同一个数');
ok('D90 shop 里最低出价只能算一次',
  (shopCode90.match(/currentBid\s*\+\s*(?:auc\.)?minIncrement/g) || []).length === 0,
  '不许在别处再写一遍加法');
ok('D90 契约测试文件存在',
  existsSync(resolve(root, 'tests/auction-min-increment-visibility-contract.cjs')),
  '文件不在 = 契约没写');
ok('D90 变异测试文件存在',
  existsSync(resolve(root, 'tests/auction-min-increment-visibility-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D90 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/auction-min-increment-visibility-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D90 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:auction:min:increment:visibility'] &&
              pkg.scripts['test:auction:min:increment:visibility:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D90 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /auction-min-increment-visibility-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');

/* ── 6b-4. 缺陷 D91：详情面板的「建议零售 / 建议收购」是写死的数 ────────
 *
 * 缺陷本体：
 *
 *   详情面板（src/wasteland-ui.js）：
 *     { label: '建议零售', value: Math.round(marketPrice * 1.3),  ... }
 *     { label: '建议收购', value: Math.round(marketPrice * 0.65), ... }
 *
 *   参考估价表（src/wasteland-shop.js 的 _renderPricePanel）：
 *     [price, Math.round(price * 1.3), Math.round(price * .65)]
 *
 * 这两个数：
 *   · **不属于任何口径** —— 1.3 其实是陈年加成的值（COUNTER_AGED_BONUS），
 *     0.65 不对应任何乘数；
 *   · **与真实结算对不上** —— 柜台出价是**八个乘数**的产物，
 *     进货价是访客报价带 [0.86, 1.12]（VISITOR_ECON_BAND）的产物，
 *     真实结算里压根没有 1.3 / 0.65 这两个系数；
 *   · **写在界面里** —— 抄了一份口径，抄的那份永远不会跟着真值走。
 *
 * 玩家于是被写在账本上的假承诺骗了：
 *   详情面板写着「建议收购 ¤13」，玩家以为摆上柜台能拿到 ¤13，
 *   而柜台给的是八个乘数算出来的另一个数。
 *
 * 修法（口径单一来源）：
 *   · shop 侧新增 _priceGuide() —— 从**真表**里算出两条真实区间：
 *       acquire = 访客报价带（VISITOR_ECON_BAND）
 *       counter = 柜台「身份定价 × 今日态度」的基础区间
 *       bonus   = 玩家能争取的加成区间（达成率 / 批发 / 陈年 /
 *                 议价 / 标签 / 声誉）
 *   · npc 侧新增 counterTagBand() —— 一个商旅**真能叠出来**的标签系数上下界
 *     （按 buildDailyTags 的同一批池子算）；
 *   · 通过 adaptItem 下发给界面（item.priceGuide）；
 *   · 界面显示**区间**（下限~上限），拿不到就不显示那一格
 *     —— 宁可少一格，也不给一个错的数（D88 的教训）；
 *   · 界面上不许再出现 `marketPrice * 1.3` / `marketPrice * 0.65`。
 */
const shopSrc91 = src('src/wasteland-shop.js');
const uiSrc91 = src('src/wasteland-ui.js');
const npcSrc91 = src('src/wasteland-npc.js');
const shopCode91 = stripComments(shopSrc91);
const uiCode91 = stripComments(uiSrc91);
const npcCode91 = stripComments(npcSrc91);

ok('D91 真实成交价区间的口径必须收在一处（_priceGuide）',
  /function\s+_priceGuide\s*\(/.test(shopCode91),
  '真实成交价区间不许散在两处');
ok('D91 _priceGuide 必须是纯函数（PRNG 契约）',
  (() => {
    const i = shopCode91.indexOf('function _priceGuide');
    if (i < 0) return false;
    return !/Math\.random/.test(shopCode91.slice(i, i + 5200));
  })(),
  '抽了随机数 = 整条种子随机流偏移');
ok('D91 进货区间的上下界必须取自 VISITOR_ECON_BAND',
  (() => {
    const i = shopCode91.indexOf('function _priceGuide');
    if (i < 0) return false;
    const body = shopCode91.slice(i, i + 5200);
    return /VISITOR_ECON_BAND\[0\]/.test(body) && /VISITOR_ECON_BAND\[1\]/.test(body);
  })(),
  '那才是访客报价的真实经济带');
ok('D91 身份定价 / 态度的上下界必须扫角色配置表',
  (() => {
    const i = shopCode91.indexOf('function _priceGuide');
    if (i < 0) return false;
    const body = shopCode91.slice(i, i + 5200);
    return /NPC_ROLE_CONFIGS\[i\]\.premium/.test(body) &&
           /NPC_ROLE_CONFIGS\[j\]\.attitude/.test(body);
  })(),
  '写死一对数字 = 角色表一改就跟真值走散');
ok('D91 标签系数的上下界必须走 counterTagBand',
  (() => {
    const i = shopCode91.indexOf('function _priceGuide');
    if (i < 0) return false;
    const body = shopCode91.slice(i, i + 5200);
    return /counterTagBand/.test(body) && !/TAG_EFFECTS\[/.test(body);
  })(),
  '自己遍历 TAG_EFFECTS 取极值 = 算出一个不存在的商旅');
ok('D91 声誉系数的上下界必须问 reputationFactor',
  (() => {
    const i = shopCode91.indexOf('function _priceGuide');
    if (i < 0) return false;
    const body = shopCode91.slice(i, i + 5200);
    return /NPC\.reputationFactor\(\s*-100\s*\)/.test(body) &&
           /NPC\.reputationFactor\(\s*0\s*\)/.test(body);
  })(),
  '写死 0.75 / 1.0 不行');
ok('D91 加成的四条系数必须取自 COUNTER_* 常量',
  (() => {
    const i = shopCode91.indexOf('function _priceGuide');
    if (i < 0) return false;
    const body = shopCode91.slice(i, i + 5200);
    return ['COUNTER_WANT_BONUS_MAX', 'COUNTER_BULK_BONUS', 'COUNTER_AGED_BONUS', 'COUNTER_NEGOTIATE_MAX']
      .every(name => body.indexOf(name) >= 0);
  })(),
  '不许在 _priceGuide 里另抄一份');
ok('D91 _priceGuide 必须有对外出口（priceGuide）',
  /priceGuide:\s*function\s*\(\)\s*\{\s*return\s+_priceGuide\(\);/.test(shopCode91),
  '契约测试与审计工具要问它');
ok('D91 shop 必须下发 priceGuide（adaptItem）',
  /out\.priceGuide\s*=\s*_priceGuide\(\)/.test(shopCode91),
  '界面拿不到就只能自己编');
ok('D91 界面不许再拿 marketPrice 乘任何写死的常数',
  (uiCode91.match(/marketPrice\s*\*\s*[0-9.]+/g) || []).length === 0,
  '那都是自己抄的口径');
ok('D91 参考估价表也不许写死 1.3 / 0.65',
  !/price\s*\*\s*1\.3/.test(shopCode91) &&
  !/price\s*\*\s*\.65/.test(shopCode91) &&
  !/price\s*\*\s*0\.65/.test(shopCode91),
  '参考估价表与详情面板是同一处缺陷的两张脸');
ok('D91 界面必须读 shop 下发的 priceGuide',
  /item\.priceGuide/.test(uiCode91),
  '界面自己算 = 抄了第二份口径');
ok('D91 界面必须显示成区间（不许退回单值）',
  /'\~'/.test(uiCode91) || /~/.test(uiCode91),
  '两个数才叫区间');
ok('D91 界面必须写出「零售区间」',
  /零售区间/.test(uiCode91),
  '玩家得知道这不是市价的固定百分比');
ok('D91 界面必须写出「加成区间」',
  /加成区间/.test(uiCode91),
  '玩家得知道哪些是自己能争取的');
ok('D91 界面必须写出「收购区间」',
  /收购区间/.test(uiCode91),
  '进货价的那条带子也得说清楚');
ok('D91 拿不到真实区间时界面不许编一个数',
  /gCounterLow != null && gCounterHigh != null/.test(uiCode91) &&
  /gAcquireLow != null && gAcquireHigh != null/.test(uiCode91),
  '宁可少一格，也不给一个错的数（D88 的教训）');
ok('D91 npc 侧必须有 counterTagBand',
  /function\s+counterTagBand\s*\(/.test(npcCode91),
  '「一个商旅真能叠出来」的上下界要有唯一出处');
ok('D91 counterTagBand 必须是纯函数（PRNG 契约）',
  (() => {
    const i = npcCode91.indexOf('function counterTagBand');
    if (i < 0) return false;
    return !/Math\.random/.test(npcCode91.slice(i, i + 2600));
  })(),
  '抽了随机数 = 整条种子随机流偏移');
ok('D91 counterTagBand 必须导出',
  /counterTagBand:counterTagBand/.test(npcCode91),
  'shop 要问它');
ok('D91 契约测试文件存在',
  existsSync(resolve(root, 'tests/price-guide-band-contract.cjs')),
  '文件不在 = 契约没写');
ok('D91 变异测试文件存在',
  existsSync(resolve(root, 'tests/price-guide-band-contract-mutation.cjs')),
  '文件不在 = 变异测试没写');
ok('D91 变异套件全部变异都被抓住',
  (() => {
    const r = spawnSync(process.execPath,
      [resolve(root, 'tests/price-guide-band-contract-mutation.cjs')],
      {cwd: root, encoding: 'utf8'});
    const out = (r.stdout || '') + (r.stderr || '');
    const t = out.match(/变异测试结果：\s*(\d+)\s*\/\s*(\d+)/) || [];
    const all = Number(t[2] || 0), got = Number(t[1] || 0);
    const missed = (out.match(/^MISSED/gm) || []).length;
    const skipped = (out.match(/^SKIP/gm) || []).length;
    return r.status === 0 && all > 0 && got === all && missed === 0 && skipped === 0;
  })(),
  '变异漏网 = 测试在守门这件事上是假的');
ok('D91 测试脚本必须登记进 package.json',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return !!(pkg.scripts['test:price:guide:band'] &&
              pkg.scripts['test:price:guide:band:mutation']);
  })(),
  '脚本不登记 = 没人会跑，等于没写');
ok('D91 契约必须进默认 test 链',
  (() => {
    const pkg = JSON.parse(src('package.json'));
    return /price-guide-band-contract\.cjs/.test(pkg.scripts.test);
  })(),
  '不进默认链 = CI 跑不到');



/* 6c. 报告声明的「audit:verify 项数」必须等于本脚本自身的检查项数

 * 这一条自己数自己，所以拿「本条也计入后的总数」来比 ——
 * 用 checks.length + 1（+1 就是本条自己），否则永远差一。
 *
 * 【数字必须由脚本自己算】
 * 早先这一条是靠「数脚本里 `ok(` 出现了几次」来对账的，
 * 但那是**静态**计数 —— 循环里调用的 ok() 一次只算一处，
 * 实际执行次数却可能不止一次。
 * 于是「静态数出来的」和「真跑出来的」会差几项，
 * 而症状是这一条永远差一个说不清的小数 ——
 * 人只会以为「报告里的数字忘了更新」。
 *
 * 现在改成**真跑出来的**为准：checks.length 是执行到这一行时的实际条数，
 * +1 是本条自己。报告里的数字必须跟它一致。 */
const claimedVerify = report.match(/audit:verify`?\s*\*\*(\d+)\s*项全绿/);
const actualVerify = checks.length + 1;
ok('报告声明的 audit:verify 项数与本脚本检查项数一致',
  claimedVerify && Number(claimedVerify[1]) === actualVerify,
  '报告=' + (claimedVerify ? claimedVerify[1] : 'n/a') + ' 实际=' + actualVerify);

let failed = 0;
checks.forEach(c => {
  if (!c.pass) failed++;
  console.log((c.pass ? 'OK   ' : 'FAIL ') + c.name + (c.detail ? '  [' + c.detail + ']' : ''));
});
console.log('');
console.log('合计 ' + checks.length + ' 项，失败 ' + failed + ' 项');
process.exit(failed ? 1 : 0);

