/* 探针：v0.1 九块缺口的现状与挂载点
 *
 * 目的不是「找 bug」，而是把「哪些是 0、哪些是 0.5、挂载点在哪」摸清楚，
 * 好按依赖顺序把这九块从 0 填成 1。
 *
 * 每一块问三件事：
 *   ① 代码里有没有这个词（有没有这回事）
 *   ② state 里有没有对应的数据位（有没有地方存）
 *   ③ 结算路径（endDay）里有没有处理它（有没有真的参与玩法）
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', '..');

function makeNode(tag) {
  const listeners = {}, classes = new Set();
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'', textContent:'',
    appendChild(child) { this.children.push(child); return child; },
    addEventListener(type, cb) { (listeners[type] || (listeners[type] = [])).push(cb); },
    setAttribute(key, value) { node.attributes[key] = String(value); },
    getAttribute(key) { return node.attributes[key] || null; },
    querySelectorAll() { return []; }, remove() {}, focus() {},
    fire(type, event) {
      (listeners[type] || []).forEach(cb => cb(Object.assign(
        {preventDefault(){}, stopPropagation(){}, key:'', dataTransfer:{setData(){}, getData(){return '';}}},
        event || {})));
    }
  };
  node.classList = {
    add(v){classes.add(v); node.className=[...classes].join(' ');},
    remove(v){classes.delete(v); node.className=[...classes].join(' ');},
    contains(v){return classes.has(v);},
    toggle(v,f){const e=f==null?!classes.has(v):!!f; e?classes.add(v):classes.delete(v); node.className=[...classes].join(' '); return e;}
  };
  return node;
}

function createSession(seed, random) {
  const values = new Map(Object.entries(seed||{})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {
    document,
    localStorage: {
      getItem: k => values.get(k) || null,
      setItem: (k,v) => values.set(k, String(v)),
      removeItem: k => values.delete(k)
    }
  };
  const ui = {
    renderGrid(n,d,cb){callbacks.grid=cb; callbacks.gridData=d;},
    renderCounter(n,d,cb){callbacks.counter=cb; callbacks.counterData=d;},
    renderMarketBoard(n,d){callbacks.market=d;},
    renderItemDetail(n,d){callbacks.detail=d;},
    renderAuction(n,d,cb){callbacks.auction={data:d,cb};},
    renderMarketTicker(){},
    renderBaseView(n,d){callbacks.base=d;},
    renderEventLog(n,d){callbacks.events=d;},
    renderContacts(n,d,o,cb){callbacks.contacts={data:d,offers:o,cb};},
    renderNpcQueue(n,d,cb){callbacks.queue={data:d,cb};},
    renderMachineZone(n,d){callbacks.machines=d;},
    renderWorldPicker(n,d,cb){callbacks.worlds={data:d,cb};},
    renderLootClaim(n,i,cb){callbacks.loot={items:i,cb};}
  };
  window.WastelandUI = ui;
  const math = Object.create(Math);
  if (random) math.random = random;
  const context = vm.createContext({
    window, document, console, Math:math, Date, JSON, Object, Array,
    String, Number, Boolean, parseInt, parseFloat, isNaN
  });
  for (const f of ['wasteland-core','wasteland-npc','wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  window.WastelandShop.enter();
  return {
    window, values, nodes, callbacks, _rnd: random,
    state(){ return window.WastelandShop.getState(); }
  };
}

function makeRnd(seed0){
  let seed = seed0>>>0;
  return function(){ seed^=seed<<13; seed^=seed>>>17; seed^=seed<<5; return ((seed>>>0)%1000000)/1000000; };
}

const s = createSession(undefined, makeRnd(0x931));
const st = s.state();

console.log('═══ 0. state 顶层键 ═══');
console.log(Object.keys(st).sort().join(', '));

console.log('\n═══ 1. 玩家生存层（14 章）═══');
const healthKeys = ['health','needs','nutrition','fatigue','illness','diseases','symptoms','hunger','thirst'];
for (const k of healthKeys) console.log('  state.' + k + ' =', JSON.stringify(st[k]));
console.log('  playerSkill =', JSON.stringify(st.playerSkill));

console.log('\n═══ 2. 派遣结果（5.3 节：平安/空手/受伤/失联/阵亡）═══');
const dispatchKeys = ['dispatches','returnedLoot'];
for (const k of dispatchKeys) console.log('  state.' + k + ' =', JSON.stringify(st[k]));
const tripSample = (st.dispatches||[])[0];
console.log('  在途样本 =', JSON.stringify(tripSample));

console.log('\n═══ 3. 搜查系统（7.5 / 10.4 节）═══');
for (const k of ['searches','inspections','raids','pendingSearch','theftEvent']) {
  console.log('  state.' + k + ' =', JSON.stringify(st[k]));
}

console.log('\n═══ 4. 黑市系统（17 章）═══');
for (const k of ['blackmarket','blackMarket','contrabandHoldings','confiscated']) {
  console.log('  state.' + k + ' =', JSON.stringify(st[k]));
}
console.log('  reputation.factions =', JSON.stringify(st.reputation && st.reputation.factions));

console.log('\n═══ 5. 暗格 / 隐藏仓库（16 章）═══');
console.log('  facilities =', JSON.stringify(st.facilities));
console.log('  grid keys =', Object.keys(st.grid||{}).join(', '));
console.log('  baseState keys =', Object.keys(st.baseState||{}).join(', '));
console.log('  freeGrid =', JSON.stringify(st.baseState && st.baseState.freeGrid));

console.log('\n═══ 6. 针剂系统（15 章）═══');
for (const k of ['injections','injectables','addiction','withdrawal','stims']) {
  console.log('  state.' + k + ' =', JSON.stringify(st[k]));
}

console.log('\n═══ 7. 固定职能 NPC（12 章：博士 / 信息中间人 / 情报贩子）═══');
console.log('  todayNPCs roles =', JSON.stringify((st.todayNPCs||[]).map(n=>n.role)));
console.log('  今天商旅数 =', (st.todayNPCs||[]).length);

console.log('\n═══ 8. 角色记忆（11.4 节：关系值 + 关键事件）═══');
console.log('  npc 样本字段 =', JSON.stringify(Object.keys((st.todayNPCs||[])[0]||{})));
console.log('  有 relation？', 'relation' in ((st.todayNPCs||[])[0]||{}));
console.log('  有 memory？', 'memory' in ((st.todayNPCs||[])[0]||{}));

console.log('\n═══ 9. 买下店铺（7.4 节）═══');
console.log('  state.ownedShop =', JSON.stringify(st.ownedShop));
console.log('  state.rent =', JSON.stringify(st.rent));
console.log('  state.rentDue =', JSON.stringify(st.rentDue));

console.log('\n═══ 10. 设施表（已有设施是什么形态 —— 暗格要照它的样子做）═══');
const shopSrc = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
const facM = shopSrc.match(/_FACILITY_DEFS\s*=\s*\{[\s\S]*?\n  \}/);
if (facM) console.log(facM[0].slice(0, 2000));
else {
  const m2 = shopSrc.match(/function _facilityDef[\s\S]{0,1500}/);
  console.log(m2 ? m2[0] : '（没找到设施表）');
}
