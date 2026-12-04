require('./lib/test-read-gate.cjs');
/* 访客报价区间契约（缺陷 D68）
 *
 * 访客的报价必须夹在**角色自己的定价区间**里 ——
 * 那是 `sellFactor` 在角色配置表里写死的：
 *   拾荒者 0.86~0.96（急着脱手）· 采药人 0.88~1.00 · 游医 0.95~1.05
 *   工地采购 0.94~1.04 · 行商 0.98~1.08 · 丹师 1.00~1.12（惜售）
 *
 * 这不只是个「定价好看」的问题 —— 比例本身就是**玩家读人的线索**：
 * 拾荒者的报价永远低于市价，玩家一眼就知道「他急着脱手」。
 * 比例一旦飘出区间，这条读法就失效了。
 *
 * ── 缺陷 D68 的根因 ──────────────────────────────────────
 *
 * 取整是相对**绝对金额**的，不是相对比例的：
 *   listPrice=4、factor[0]=0.86 → 4*0.86 = 3.44 → round = 3 → 比例 0.75
 *   listPrice=5、factor[1]=1.12 → 5*1.12 = 5.6  → round = 6 → 比例 1.20
 *
 * **市价越小的货，比例偏得越狠。**
 *
 * 兜底路径（挑不到买得起的货时换货）早就用 Math.ceil 修过这个问题，
 * 注释里还写明了「round 可能把 ask 压到市价 80% 以下」——
 * 但主路径一直没跟上。
 *
 * 后果：tests/wasteland-shop.cjs 的「收货价锚定市场均价」**约 40 跑 1 红**
 * （实测比例最低 0.75、最高 1.20）。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

function makeNode(tag) {
  const listeners = {};
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'',
    appendChild(child){this.children.push(child);return child;},
    addEventListener(type,cb){(listeners[type]||(listeners[type]=[])).push(cb);},
    setAttribute(key,value){this.attributes[key]=String(value);},
    getAttribute(key){return this.attributes[key]||null;},
    querySelectorAll(){return [];}, remove(){}, focus(){}
  };
  Object.defineProperty(node, 'textContent', {
    get: function () { return node.children.map(c => c && c.textContent != null ? c.textContent : '').join(''); },
    set: function (v) { node.children = (v === '' ? [] : [{textContent: String(v), tag:'#text'}]); }
  });
  node.classList = { add(){}, remove(){}, contains(){return false;}, toggle(){return false;} };
  return node;
}
function createSession(seed) {
  const values = new Map(Object.entries(seed||{})), nodes = new Map();
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    body: makeNode('body'),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage:{
    getItem:k=>values.get(k)||null, setItem:(k,v)=>values.set(k,String(v)), removeItem:k=>values.delete(k)}};
  const context = vm.createContext({window,document,console,Math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of ['wasteland-core','wasteland-npc','wasteland-ui','wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  window.WastelandUI.renderGrid = function (){};
  window.WastelandUI.renderItemDetail = function (){};
  window.WastelandUI.renderCounter = function (){};
  window.WastelandUI.renderLootClaim = function (){};
  if (!window.WastelandShop.enter()) throw new Error('enter failed');
  return {window, values, nodes, state(){ return window.WastelandShop.getState(); }};
}

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log('PASS ' + name); passed++; }
  catch (e) { console.log('FAIL ' + name + '  —— ' + (e && e.message)); failed++; }
}

const shopSrc = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');

/* 从角色配置表里把 sellFactor 抠出来 —— 不自己抄一份。 */
function roleBands() {
  const block = /var NPC_ROLE_CONFIGS\s*=\s*\[([\s\S]*?)\n  \];/.exec(shopSrc);
  assert.ok(block, 'NPC_ROLE_CONFIGS 必须存在');
  const roles = [];
  const re = /role:\s*'([^']+)'[\s\S]*?sellFactor:\s*\[\s*([\d.]+)\s*,\s*([\d.]+)\s*\]/g;
  let m;
  while ((m = re.exec(block[1])) !== null) {
    roles.push({role: m[1], lo: Number(m[2]), hi: Number(m[3])});
  }
  assert.ok(roles.length >= 6, '角色配置表里至少要有 6 个带 sellFactor 的角色，实际 ' + roles.length);
  return roles;
}

/* ══════════════════════════════════════════════════════════
 * 一、报价比例必须落在角色区间里
 *
 * 注意这是**软约束**：
 * 报价是整数金额（¤4 就是 ¤4），而角色带比全局经济带窄得多，
 * 所以小市价的货上角色带在整数上可能是空集。
 * 这时候允许退回全局经济带 —— 那是硬约束。
 * 见 src/wasteland-shop.js 的 _clampAskBand 注释。
 * ══════════════════════════════════════════════════════════ */
test('D68 访客报价比例必须落在角色 sellFactor 区间内', function () {
  const bands = roleBands();
  let checked = 0, relaxed = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const s = createSession();
    const st = s.state();
    for (const npc of (st.todayNPCs || [])) {
      const band = bands.find(b => b.role === npc.role);
      if (!band) continue;
      for (const o of (npc.offers || [])) {
        if (!(o.listPrice > 0)) continue;
        const ratio = o.unitCost / o.listPrice;
        /* 角色带在整数金额上能不能表达出来？ */
        const lo = Math.ceil(o.listPrice * band.lo);
        const hi = Math.floor(o.listPrice * band.hi);
        const representable = hi >= lo;
        if (representable) {
          assert.ok(ratio >= band.lo - 1e-9 && ratio <= band.hi + 1e-9,
            '角色 ' + band.role + ' 的报价比例 ' + ratio.toFixed(4) +
            ' 越出区间 [' + band.lo + ', ' + band.hi + ']（sku=' + o.skuId + '）');
        } else {
          /* 表达不出来 → 退回全局经济带（硬约束） */
          relaxed++;
          assert.ok(ratio >= 0.86 - 1e-9 && ratio <= 1.12 + 1e-9,
            '角色 ' + band.role + ' 的报价比例 ' + ratio.toFixed(4) +
            ' 连全局经济带都越出了（sku=' + o.skuId + '）');
        }
        checked++;
      }
    }
  }
  assert.ok(checked > 100, '报价样本太少，测不出问题 —— 只有 ' + checked + ' 条');
});

test('D68 角色带必须真的被用上（不许全程退回全局带）', function () {
  const bands = roleBands();
  let inBand = 0, total = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const s = createSession();
    const st = s.state();
    for (const npc of (st.todayNPCs || [])) {
      const band = bands.find(b => b.role === npc.role);
      if (!band) continue;
      for (const o of (npc.offers || [])) {
        if (!(o.listPrice > 0)) continue;
        total++;
        const ratio = o.unitCost / o.listPrice;
        if (ratio >= band.lo - 1e-9 && ratio <= band.hi + 1e-9) inBand++;
      }
    }
  }
  /* 绝大多数报价必须在角色带内 ——
   * 全部退回全局带就等于「角色定价表没生效」。 */
  assert.ok(inBand / total > 0.9,
    '只有 ' + inBand + '/' + total + ' 条落在角色带内 —— 角色定价表基本没生效');
});

test('D68 报价比例不许跌破市价 80%（那是白捡）', function () {
  let min = Infinity;
  for (let seed = 1; seed <= 40; seed++) {
    const s = createSession();
    for (const npc of (s.state().todayNPCs || [])) {
      for (const o of (npc.offers || [])) {
        if (!(o.listPrice > 0)) continue;
        const ratio = o.unitCost / o.listPrice;
        if (ratio < min) min = ratio;
      }
    }
  }
  assert.ok(min > 0.8, '最低比例 ' + min.toFixed(4) + ' —— 跌破 0.8 就是白捡');
});

test('D68 报价比例不许冲破市价 112%（那是哄抬物价）', function () {
  let max = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const s = createSession();
    for (const npc of (s.state().todayNPCs || [])) {
      for (const o of (npc.offers || [])) {
        if (!(o.listPrice > 0)) continue;
        const ratio = o.unitCost / o.listPrice;
        if (ratio > max) max = ratio;
      }
    }
  }
  assert.ok(max <= 1.12 + 1e-9, '最高比例 ' + max.toFixed(4) + ' —— 冲破 1.12 就是哄抬物价');
});

test('D68 拾荒者（急着脱手）永远不高于市价', function () {
  const bands = roleBands();
  const scav = bands.find(b => b.role === 'scavenger');
  assert.ok(scav, '配置表里必须有 scavenger');
  let peak = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const s = createSession();
    for (const npc of (s.state().todayNPCs || [])) {
      if (npc.role !== 'scavenger') continue;
      for (const o of (npc.offers || [])) {
        if (!(o.listPrice > 0)) continue;
        const ratio = o.unitCost / o.listPrice;
        if (ratio > peak) peak = ratio;
      }
    }
  }
  assert.ok(peak <= 1.0 + 1e-9,
    '拾荒者最高报到了 ' + peak.toFixed(4) + ' 倍市价 —— 他是急着脱手的那个');
});

/* ══════════════════════════════════════════════════════════
 * 二、取整方式必须夹住区间（不许再裸用 Math.round）
 * ══════════════════════════════════════════════════════════ */
test('D68 主路径必须走共享的夹紧实现', function () {
  const fn = /function _generateVisitorOffers[\s\S]*?\n  \}/.exec(shopSrc);
  assert.ok(fn, '_generateVisitorOffers 必须存在');
  const b = fn[0];
  assert.ok(/_clampAskBand\s*\(\s*listPrice\s*,\s*factor\s*\)/.test(b),
    '主路径必须用 _clampAskBand 夹紧 —— 自己抄一份就等于多一处可能抄歪');
  assert.ok(/if\s*\(\s*ask\s*<\s*band\.lo\s*\)\s*ask\s*=\s*band\.lo/.test(b),
    '报价低于下界必须被抬回下界');
  assert.ok(/if\s*\(\s*ask\s*>\s*band\.hi\s*\)\s*ask\s*=\s*band\.hi/.test(b),
    '报价高于上界必须被压回上界');
});

test('D68 夹紧实现必须用 ceil 取下界、floor 取上界', function () {
  const fn = /function _clampAskBand[\s\S]*?\n  \}/.exec(shopSrc);
  assert.ok(fn, '_clampAskBand 必须存在');
  const b = fn[0];
  assert.ok(/Math\.ceil\s*\(\s*listPrice\s*\*\s*lo\s*\)/.test(b),
    '下界必须用 ceil —— round 会把下限往下压');
  assert.ok(/Math\.floor\s*\(\s*listPrice\s*\*\s*hi\s*\)/.test(b),
    '上界必须用 floor —— round 会把上限往上推');
  assert.ok(/if\s*\(\s*high\s*<\s*low\s*\)/.test(b),
    '角色带在整数上表达不出来时必须退回全局带 —— 不能返回一个空区间');
});

test('D68 标签折扣路径不许自己抄上下界（必须共用夹紧实现）', function () {
  const fn = /function _applyVisitorTagDiscounts[\s\S]*?\n  \}/.exec(shopSrc);
  assert.ok(fn, '_applyVisitorTagDiscounts 必须存在');
  const b = fn[0];
  assert.ok(/_clampAskBand\s*\(\s*o\.listPrice\s*,\s*roleBand\s*\)/.test(b),
    '标签折扣必须走 _clampAskBand —— 自己抄一份全局带会把角色带冲破');
  assert.ok(!/var\s+lo\s*=\s*0\.86/.test(b),
    '标签路径不许再自己写死 0.86/1.12 —— 那正是把角色带冲破的原因');
  assert.ok(/roleBand/.test(b),
    '标签路径必须拿到角色带');
});

test('D68 角色带表达不出来时必须退回全局带（不许悄悄少一件货）', function () {
  /* listPrice=3、拾荒者 [0.86,0.96] → 下界 ceil(2.58)=3、上界 floor(2.88)=2 → 空集。
   * 空集的时候只有两条路：
   *   a. 退回全局带 → 报价还是 3，比例 1.0（玩家看到「这一件没打折」）
   *   b. 什么都不做 → 这一件**从货架上消失**
   *
   * b 看着像「小钱不值得卖」，实际上是**静默改变游戏内容**：
   * 玩家今天看到的商旅和昨天不是同一个人。
   * 而且全局带是硬约束 —— 落到全局带里既不是白捡也不是哄抬物价。
   *
   * 所以这里守的是：空集时必须**照样有货**，且比例落在全局带内。 */
  const bands = roleBands();
  const scav = bands.find(b => b.role === 'scavenger');
  assert.ok(scav, '配置表里必须有 scavenger');
  let unrepresentable = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const s = createSession();
    for (const npc of (s.state().todayNPCs || [])) {
      if (npc.role !== 'scavenger') continue;
      for (const o of (npc.offers || [])) {
        if (!(o.listPrice > 0)) continue;
        const lo = Math.ceil(o.listPrice * scav.lo);
        const hi = Math.floor(o.listPrice * scav.hi);
        if (hi >= lo) continue;
        unrepresentable++;
        const ratio = o.unitCost / o.listPrice;
        assert.ok(ratio >= 0.86 - 1e-9 && ratio <= 1.12 + 1e-9,
          '角色带表达不出来时，报价比例 ' + ratio.toFixed(4) + ' 越出全局经济带');
      }
    }
  }
  /* 必须真的撞上过这种情形，否则这一条是空转。 */
  assert.ok(unrepresentable > 0,
    '一个都没撞上 —— 说明测试样本没覆盖到小市价的货，这条断言是空转');
});

test('D68 兜底换货路径的报价也必须夹紧', function () {
  /* 「今天所有商旅的货一件都买不起」时，会走兜底换货路径：
   * 挑一件买得起的替换掉最贵的那一件。
   *
   * 那一件以前用 Math.ceil 夹过（注释里写着「round 可能把 ask 压到
   * 市价 80% 以下」）—— D68 把它也统一到共享夹紧实现，
   * 免得两条路径的规则又分家。 */
  const fn = /function _generateVisitorOffers[\s\S]*?\n  \}/.exec(shopSrc);
  assert.ok(fn, '_generateVisitorOffers 必须存在');
  const b = fn[0];
  const idx = b.indexOf('newAsk');
  assert.ok(idx > 0, '找不到兜底换货那一段');
  const seg = b.slice(idx - 200, idx + 400);
  assert.ok(/_clampAskBand/.test(seg),
    '兜底换货路径必须走共享夹紧实现 —— 自己抄一份就等于多一处可能抄歪');
  assert.ok(!/Math\.round\s*\(\s*pick\.listPrice\s*\*\s*factor\[0\]\s*\)/.test(seg),
    '兜底路径不许用 round —— 它会把 ask 压到市价 80% 以下（白捡）');
});

/* ══════════════════════════════════════════════════════════
 * 三、这条缺陷以前会飘红 —— 守住「不飘」
 * ══════════════════════════════════════════════════════════ */
test('D68 单测的市价锚定断言不许再偶发飘红（连跑 25 遍全绿）', function () {
  const {spawnSync} = require('node:child_process');
  let fails = 0, firstFail = '';
  for (let i = 0; i < 25; i++) {
    const r = spawnSync(process.execPath, [path.join(root, 'tests', 'wasteland-shop.cjs')],
      {cwd: root, encoding: 'utf8'});
    if (r.status !== 0) {
      fails++;
      if (!firstFail) {
        const out = (r.stdout || '') + (r.stderr || '');
        const m = out.match(/AssertionError[^\n]*/);
        firstFail = m ? m[0] : 'unknown';
      }
    }
  }
  assert.strictEqual(fails, 0,
    '单测飘红 ' + fails + '/25 次：' + firstFail);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
