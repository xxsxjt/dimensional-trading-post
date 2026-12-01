/* 探针 D75：派遣体力 —— 「高体力」折扣到底能不能兑现
 *
 * 先把毛病说死（不是「感觉不对」）：
 *
 *   前置检查：if (_stamina() < staminaCost)   ← staminaCost = 15 + 2×天数（**基准**）
 *   实际扣费：actualStamina = round(staminaCost × 标签系数)  ← 系数 0.7 = 「高体力」
 *
 * 于是「高体力」这个标签的折扣**用不上**：
 *   体力 20，深禁区基准 29：
 *     前置检查 20 < 29 → 拦下
 *     而实际只要扣 round(29×0.7) = 20 —— **扣得起**
 *   → 折扣最大的那个人，被基准值挡住了。
 *
 * 而且报错文案说「需要 29 点体力」，
 * 他真要是派成了，扣的只有 20 —— 文案也在说谎。
 *
 * 这把探针量三件事：
 *   A. 高体力的人在各档位上，**实际能派出的体力下限**是多少
 *      （理论上应该是 round(基准×0.7)，实际是基准）
 *   B. 文案里说的数 vs 实际会扣的数
 *   C. 派遣面板上有没有「体力」两个字
 *
 * 用法：node tools/probe/dispatch-stamina-precheck-probe.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');

function makeNode(tag) {
  const L = {};
  const n = {
    tag: tag, className: '', style: {cssText: ''}, dataset: {}, children: [],
    attributes: {}, innerHTML: '', _tc: '', hidden: false,
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, cb) { (L[t] || (L[t] = [])).push(cb); },
    setAttribute(k, v) { n.attributes[k] = String(v); },
    getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; },
    remove() {}, focus() {},
    click() { (L.click || []).forEach(function (f) { f({target: n}); }); }
  };
  Object.defineProperty(n, 'textContent', {
    get() {
      if (this.children.length) {
        return this.children.map(function (c) { return c && c._tc ? c._tc : (c.textContent || ''); }).join('');
      }
      return this._tc;
    },
    set(v) { this._tc = String(v); this.children = []; }
  });
  n.classList = {add() {}, remove() {}, contains() { return false; }, toggle() {}};
  return n;
}

function makeRnd(seed0) {
  let a = (seed0 >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SAVE_KEY = 'xxsxWastelandShopV1';

function createSession(seed) {
  const values = new Map(Object.entries(seed || {}));
  const nodes = new Map();
  const callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: function (t) { return {textContent: t, tag: '#text'}; },
    body: makeNode('body'),
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode('div'));
      return nodes.get(id);
    }
  };
  const window = {
    document: document,
    localStorage: {
      getItem: function (k) { return values.has(k) ? values.get(k) : null; },
      setItem: function (k, v) { values.set(k, String(v)); },
      removeItem: function (k) { values.delete(k); }
    }
  };
  const math = Object.create(Math);
  math.random = makeRnd(0x5eed77);
  const context = vm.createContext({
    window: window, document: document, console: console, Math: math, Date: Date, JSON: JSON,
    Object: Object, Array: Array, String: String, Number: Number, Boolean: Boolean,
    parseInt: parseInt, parseFloat: parseFloat, isNaN: isNaN
  });
  for (const f of ['wasteland-core', 'wasteland-npc', 'wasteland-ui', 'wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src', f + '.js'), 'utf8'), context, {filename: f + '.js'});
  }
  const realUI = window.WastelandUI;
  /* 保留**原版**渲染器 —— 探针要真的把面板画出来看文字。 */
  const origDispatchPanel = realUI.renderDispatchPanel;
  realUI.renderGrid = function () {};
  realUI.renderItemDetail = function () {};
  realUI.renderCounter = function () {};
  realUI.renderLootClaim = function () {};
  realUI.renderBaseView = function () {};
  realUI.renderDispatchPanel = function (n, d, cb) {
    callbacks.dispatchData = d;
    callbacks.dispatchCb = cb;
    origDispatchPanel.call(realUI, n, d, cb);
  };
  window.WastelandShop.enter();
  return {
    window: window, values: values, nodes: nodes, callbacks: callbacks,
    state: function () { return window.WastelandShop.getState(); },
    npc: function () { return window.WastelandNPC; }
  };
}

function scene(tags, health) {
  const s = createSession();
  const live = s.state();
  live.baseState = live.baseState || {};
  live.baseState.fixedSlots = live.baseState.fixedSlots || {};
  live.baseState.fixedSlots.power = {installed: true, level: 1, fuel: 999};
  live.playerSkill = live.playerSkill || {identify: {}, negotiate: 0};
  live.playerSkill.health = health;
  live.activeView = 'base';
  live.todayNPCs = [];
  live.dispatches = [];
  live.gameOver = null;
  live.gold = 100000;

  const npc = s.npc().generateNPC('merchant');
  npc.name = '测试商旅';
  npc.tags = tags.slice();
  npc.dispatched = false;
  npc.activated = false;
  if (!Array.isArray(npc.wants)) npc.wants = [{category: 'material', qty: 1}];
  if (typeof npc.budget !== 'number') npc.budget = 500;
  if (!Array.isArray(npc.offers)) npc.offers = [];
  live.todayNPCs = [npc];

  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
}

/* 派一次，返回结果 */
function attempt(tags, health, tierKey) {
  const s = scene(tags, health);
  const d = s.callbacks.dispatchData;
  const tiers = d.tiers || {};
  if (!tiers[tierKey]) return {err: '没有档位 ' + tierKey};
  if (!s.callbacks.dispatchCb || !s.callbacks.dispatchCb.onSend) return {err: '没有 onSend 回调'};
  s.callbacks.dispatchCb.onSend(tierKey, d.visitors[0].id);
  const after = s.state();
  const trip = (after.dispatches || [])[0];
  const evs = after.todayEvents || [];
  const failEv = evs.filter(function (e) { return e && /体力/.test(e.label || '') || (e && /体力/.test(e.desc || '')); });
  return {
    ok: !!trip,
    trip: trip,
    staminaLeft: after.playerSkill ? after.playerSkill.health : null,
    failMsg: failEv.length ? (failEv[failEv.length - 1].label + ' / ' + failEv[failEv.length - 1].desc) : null,
    tier: tiers[tierKey]
  };
}

console.log('══ 探针 D75：派遣体力 —— 「高体力」折扣能不能兑现 ══');
console.log('');
console.log('基准公式：体力 = 15 + 2 × 天数；「高体力」系数 0.7');
console.log('');

const TIERS = ['suburb', 'midrange', 'deepzone'];

console.log('【A】各档位：无标签 vs 高体力 —— 实际能派出的体力下限');
console.log('');
console.log('   档位      天数  基准  高体力应扣  无标签下限  高体力下限  差额');
TIERS.forEach(function (k) {
  const base = 15 + 2 * (k === 'suburb' ? 1 : k === 'midrange' ? 3 : 7);
  const discounted = Math.max(1, Math.round(base * 0.7));

  /* 实测下限：二分找最小能派出的体力 */
  function minStamina(tags) {
    let lo = 0, hi = 120;
    /* 先确认 120 体力能派出去 */
    const ok = attempt(tags, hi, k);
    if (!ok.ok) return null;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (attempt(tags, mid, k).ok) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  const plainMin = minStamina([]);
  const highMin = minStamina(['高体力']);
  console.log('   ' + k.padEnd(10) +
    String(base).padStart(4) +
    String(discounted).padStart(11) +
    String(plainMin).padStart(11) +
    String(highMin).padStart(11) +
    String(highMin - plainMin).padStart(7));
});
console.log('');
console.log('   期望：「高体力下限」应该 = 「高体力应扣」（折扣要兑现）');
console.log('');

console.log('【B】报错文案里的数 vs 真会扣的数（高体力，深禁区）');
{
  const base = 29;
  const r = attempt(['高体力'], 25, 'deepzone');
  console.log('   体力 25，档位深禁区（基准 29，高体力实际应扣 ' + Math.round(29 * 0.7) + '）');
  console.log('   提示: ' + (r.failMsg || '（无）'));
  console.log('   派出去了: ' + (r.ok ? '是' : '否'));
  console.log('   → 文案说 29，实际只要 20 就够。他被基准值挡住了，折扣白拿。');
}
console.log('');

console.log('【C】派遣面板的文字里，有没有「体力」');
{
  const s = scene(['可靠'], 100);
  const d = s.callbacks.dispatchData;
  const ui = s.window.WastelandUI;
  const host = makeNode('div');
  ui.renderDispatchPanel(host, d, s.callbacks.dispatchCb);
  const texts = [];
  (function walk(node) {
    if (!node) return;
    /* 文本节点（createTextNode 造出来的）没有 _tc，只有 textContent */
    if (node.tag === '#text') { texts.push(node.textContent || ''); return; }
    if (node._tc) texts.push(node._tc);
    (node.children || []).forEach(walk);
  })(host);
  const all = texts.join(' | ');
  console.log('   面板文字: ' + all);
  console.log('   含「体力」: ' + (all.indexOf('体力') >= 0 ? '有' : '**没有**'));
}
console.log('');

console.log('【D】存档里的 trip.staminaCost 有没有出口');
{
  const files = ['src/wasteland-shop.js', 'src/wasteland-ui.js', 'src/wasteland-npc.js', 'src/wasteland-core.js'];
  let w = 0, r = 0;
  files.forEach(function (f) {
    fs.readFileSync(path.join(root, f), 'utf8').split(/\r?\n/).forEach(function (l) {
      if (/\.staminaCost\s*=/.test(l)) w++;
      else if (/\.staminaCost/.test(l)) r++;
    });
  });
  console.log('   写: ' + w + '   读: ' + r + (r === 0 ? '   ← 记下来了，没人看' : ''));
}
