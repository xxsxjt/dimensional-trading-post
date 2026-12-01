/* 探针 D75：派遣的体力代价，界面看得见吗？雇主在账上吗？
 *
 * 怀疑的毛病（先说清楚，不是「感觉」）：
 *
 *   1. 派遣要扣体力，扣的量 = 15 + 2×天数，标签「高体力」打 0.7 折。
 *      这套数字**只存在于 shop.js 的局部变量里**，
 *      派遣面板上写的是「¤fee · N天」—— **一个体力字都没有**。
 *      玩家在面板上看到一个按钮，点下去有可能被弹回来一句
 *      「体力不足，需要 21 点体力，当前只剩 8 点」——
 *      而他从来没被告知过这要 21 点体力。
 *
 *   2. `trip.staminaCost = actualStamina` 把实际消耗**存进存档**，
 *      但全仓读它的地方 = 0。
 *      于是「这次派遣花了多少体力」这个信息**记下来了，没人看**。
 *
 *   3. 更要命的是**前置检查用基准值，扣费用折扣后的值**：
 *      前置检查 `_stamina() < staminaCost`（21 点）
 *      实际扣 `_spendStamina(actualStamina)`（21×0.7=15 点）
 *      高体力的人**永远不会**因为体力不够被拦住，
 *      但他会**看到**那句「需要 21 点体力」的错误提示。
 *      —— 报错说 21，扣的 15，中间那 6 点差额在哪儿？说不清。
 *
 * 这把探针要量的就三件事：
 *   A. 面板上有没有「体力」这两个字
 *   B. 存档里有没有 staminaCost，玩家看不看得见
 *   C. 高体力的人的报错文案里的数，跟他实际被扣的数，是不是同一个数
 *
 * 用法：node tools/probe/dispatch-stamina-visibility-probe.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');

/* ── 迷你 DOM ───────────────────────────────────────────── */
function makeNode(tag) {
  const L = {};
  const n = {
    tag: tag, className: '', style: {cssText: ''}, dataset: {}, children: [],
    attributes: {}, innerHTML: '', textContent: '', hidden: false,
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, cb) { (L[t] || (L[t] = [])).push(cb); },
    setAttribute(k, v) { n.attributes[k] = String(v); },
    getAttribute(k) { return n.attributes[k] || null; },
    querySelectorAll() { return []; },
    remove() {}, focus() {}, click() { (L.click || []).forEach(function (f) { f({target: n}); }); },
    get text() {
      if (this.children.length) {
        return this.children.map(function (c) {
          return c && c.text != null ? c.text : '';
        }).join('');
      }
      return this._tc || '';
    }
  };
  Object.defineProperty(n, 'textContent', {
    get() { return this.text; },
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
  realUI.renderGrid = function (n, d) { callbacks.gridData = d; };
  realUI.renderItemDetail = function () {};
  realUI.renderCounter = function () {};
  realUI.renderLootClaim = function () {};
  realUI.renderBaseView = function (n, d, cb, opt) { callbacks.baseOpts = opt; };
  realUI.renderDispatchPanel = function (n, d, cb) {
    callbacks.dispatchData = d;
    callbacks.dispatchCb = cb;
  };
  window.WastelandShop.enter();
  return {
    window: window, values: values, nodes: nodes, callbacks: callbacks,
    state: function () { return window.WastelandShop.getState(); },
    npc: function () { return window.WastelandNPC; }
  };
}

/* ── 造场景：一天，有一个 NPC，指定标签，体力给定 ────────── */
function scene(tags, health, gold) {
  const s = createSession();
  const live = s.state();
  live.baseState = live.baseState || {};
  live.baseState.fixedSlots = live.baseState.fixedSlots || {};
  live.baseState.fixedSlots.power = {installed: true, level: 1, fuel: 999};
  live.playerSkill = live.playerSkill || {identify: {}, negotiate: 0};
  live.playerSkill.health = health;
  /* 派遣面板住在**基地视图**里（_renderBaseView），
   * 默认视图是柜台，所以必须切过去面板才会被渲染。 */
  live.activeView = 'base';
  live.todayNPCs = [];
  live.dispatches = [];
  live.gameOver = null;
  live.gold = gold == null ? 100000 : gold;

  const npc = s.npc().generateNPC('merchant');
  npc.name = '测试商旅';
  npc.tags = tags.slice();
  npc.dispatched = false;
  npc.activated = false;
  /* generateNPC 造的 NPC 没有 wants / budget ——
   * 柜台那一侧会读 npc.wants.length，直接崩。
   * 这里补一个最小可用的档案。 */
  if (!Array.isArray(npc.wants)) npc.wants = [{category: 'material', qty: 1}];
  if (typeof npc.budget !== 'number') npc.budget = 500;
  if (!Array.isArray(npc.offers)) npc.offers = [];
  live.todayNPCs = [npc];

  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
}

console.log('══ 探针 D75：派遣的体力代价，界面看得见吗？══');
console.log('');

/* 【A】面板上有没有「体力」 */
console.log('【A】派遣面板的数据与渲染里，有没有「体力」');
{
  const s = scene(['可靠'], 100, 100000);
  const d = s.callbacks.dispatchData || {};
  console.log('   面板收到的字段: ' + Object.keys(d).join(', '));
  console.log('   有没有 stamina 字段: ' + (('stamina' in d) ? '有' : '**没有**'));

  /* 把 UI 的真实渲染跑一遍，看文字里有没有「体力」 */
  const ui = s.window.WastelandUI;
  const host = makeNode('div');
  ui.renderDispatchPanel(host, d, s.callbacks.dispatchCb);
  const dump = JSON.stringify(host, function (k, v) {
    if (k === 'children') return v.map(function (c) { return c._tc || c.text || ''; });
    return v;
  });
  console.log('   面板文字含「体力」: ' + (dump.indexOf('体力') >= 0 ? '有' : '**没有**'));
  console.log('   面板文字: ' + dump.replace(/\\?"[^"]{0,40}\\?"/g, function (m) { return m; }).slice(0, 600));
}
console.log('');

/* 【B】存档里的 staminaCost 有没有出口 */
console.log('【B】存档里的 trip.staminaCost 有没有出口');
{
  const shopSrc = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(root, 'src', 'wasteland-ui.js'), 'utf8');
  const npcSrc = fs.readFileSync(path.join(root, 'src', 'wasteland-npc.js'), 'utf8');
  const coreSrc = fs.readFileSync(path.join(root, 'src', 'wasteland-core.js'), 'utf8');
  const all = shopSrc + uiSrc + npcSrc + coreSrc;
  const writes = all.split(/\r?\n/).filter(function (l) {
    return /\.staminaCost\s*=/.test(l);
  });
  const reads = all.split(/\r?\n/).filter(function (l) {
    return /\.staminaCost/.test(l) && !/\.staminaCost\s*=/.test(l);
  });
  console.log('   写 staminaCost 的地方: ' + writes.length);
  writes.forEach(function (l) { console.log('      ' + l.trim().slice(0, 100)); });
  console.log('   读 staminaCost 的地方: ' + reads.length);
  reads.forEach(function (l) { console.log('      ' + l.trim().slice(0, 100)); });
}
console.log('');

/* 【C】前置检查的数 vs 实际扣的数 vs 界面说的数 */
console.log('【C】基准成本 / 实际扣费 / 报错文案 —— 三个数对不对得上');
{
  /* 找一个能派出去的档位：近郊 1 天 → 15 + 2×1 = 17 */
  const s = scene(['可靠'], 100, 100000);
  const shop = s.window.WastelandShop;
  const st = s.state();

  /* 通过 UI 的派遣按钮走真实路径 */
  const d = s.callbacks.dispatchData;
  const tiers = d.tiers || {};
  const keys = Object.keys(tiers).sort();
  console.log('   可用档位: ' + keys.join(', '));

  const key = 'suburb';
  const tier = tiers[key];
  console.log('   目标档位: ' + key + '  ' + (tier ? tier.label : '') +
    '  天数=' + (tier ? tier.days : '?') + '  补给费=' + (tier ? tier.fee : '?'));

  if (s.callbacks.dispatchCb && s.callbacks.dispatchCb.onSend) {
    s.callbacks.dispatchCb.onSend(key, d.visitors[0].id);
  }
  const after = s.state();
  const trip = (after.dispatches || [])[0];
  console.log('   派遣后 staminaCost(存档里) = ' + (trip ? trip.staminaCost : '（没派出去）'));
  console.log('   派遣后体力 = ' + (after.playerSkill ? after.playerSkill.health : '?'));
  console.log('   事件: ' + JSON.stringify((after.todayEvents || []).slice(-2)).slice(0, 400));
}
console.log('');

/* 【D】高体力的人：报错文案里的数 vs 实际被扣的数 */
console.log('【D】「高体力」标签的人，体力不足提示里的数与他被扣的数');
{
  function trySend(tags, health) {
    const s = scene(tags, health, 100000);
    const d = s.callbacks.dispatchData;
    const tiers = d.tiers || {};
    const key = 'deepzone';   /* 7 天 → 15 + 2×7 = 29 */
    if (!tiers[key]) return null;
    if (s.callbacks.dispatchCb && s.callbacks.dispatchCb.onSend) {
      s.callbacks.dispatchCb.onSend(key, d.visitors[0].id);
    }
    const after = s.state();
    return {
      st: after,
      trip: (after.dispatches || [])[0],
      events: after.todayEvents || []
    };
  }

  [['无标签', []], ['高体力', ['高体力']]].forEach(function (pair) {
    const label = pair[0], tags = pair[1];
    /* 体力给 25：基准 29 → 不足；高体力 29×0.7=20.3→20 → 够 */
    const r = trySend(tags, 25);
    if (!r) { console.log('   ' + label + '：场景失败'); return; }
    const fail = r.events.filter(function (e) {
      return e && (e.label === '体力不足' || /体力/.test(e.desc || ''));
    });
    console.log('');
    console.log('   ── ' + label + '（体力 25，派 7 天档位）──');
    if (fail.length) {
      console.log('      提示: ' + (fail[fail.length - 1].label + ' / ' + fail[fail.length - 1].desc));
    } else {
      console.log('      提示: （没有体力相关提示）');
    }
    if (r.trip) {
      console.log('      派出了: staminaCost=' + r.trip.staminaCost +
        '  剩余体力=' + (r.st.playerSkill ? r.st.playerSkill.health : '?'));
    } else {
      console.log('      没派出去（体力不足被拦下）');
    }
  });
}
