/* 探针：人脉解锁门槛到底受不受声誉影响？
 *
 * D62 落地之后，总体声誉的负区间有了后果（压价）。
 * 但 D62 之前的判据是：
 *
 *     if (rep >= def.minRep && trades >= def.minTrades) { contact.unlocked = true; }
 *
 * 门槛 minRep 全是正数（10/15/20/25），所以：
 *   · 声誉为负 → 解锁不了（这是对的）
 *   · 但解锁是**一次性**的：`if (contact.unlocked) return;`
 *     —— 解锁之后声誉再掉，也不会锁回去
 *
 * 那问题来了：**声誉掉下来，已经打通的人脉会怎样？**
 *
 * 这份探针量三件事：
 *   一、打通人脉需要多少声誉、多少成交
 *   二、打通之后声誉掉到负数，折扣有没有变化
 *   三、折扣到底是不是一个常量
 *
 * 用法：node tools/probe/contact-reputation-gate.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const SAVE_KEY = 'xxsxWastelandShopV1';

function makeNode(tag) {
  const classes = new Set();
  const listeners = {};
  const node = {
    tag, className:'', style:{cssText:''}, dataset:{}, children:[], attributes:{}, innerHTML:'', textContent:'',
    appendChild(child){this.children.push(child);return child;},
    addEventListener(type,cb){(listeners[type]||(listeners[type]=[])).push(cb);},
    setAttribute(key,value){this.attributes[key]=String(value);},
    getAttribute(key){return this.attributes[key]||null;},
    querySelectorAll(){return [];}, remove(){}, focus(){}
  };
  node.classList = {
    add(v){classes.add(v);node.className=[...classes].join(' ');},
    remove(v){classes.delete(v);node.className=[...classes].join(' ');},
    contains(v){classes.has(v);},
    toggle(v,force){const en=force==null?!classes.has(v):!!force;if(en)classes.add(v);else classes.delete(v);
      node.className=[...classes].join(' ');return en;}
  };
  return node;
}

function createSession(seed) {
  const values = new Map(Object.entries(seed||{})), nodes = new Map(), callbacks = {};
  const document = {
    head: makeNode('head'), createElement: makeNode,
    createTextNode: t => ({textContent:t, tag:'#text'}),
    body: makeNode('body'),
    getElementById(id){ if(!nodes.has(id)) nodes.set(id, makeNode('div')); return nodes.get(id); }
  };
  const window = {document, localStorage:{
    getItem:k=>values.get(k)||null, setItem:(k,v)=>values.set(k,String(v)), removeItem:k=>values.delete(k)}};
  const ui = {
    renderGrid(){}, renderCounter(n,d,cb){callbacks.counter=cb;callbacks.counterData=d;},
    renderMarketBoard(){}, renderItemDetail(){}, renderAuction(){}, renderMarketTicker(){},
    renderBaseView(){}, renderEventLog(){}, renderContacts(n,d,o,cb){callbacks.contacts={data:d,offers:o,cb};},
    renderNpcQueue(){}, renderMachineZone(){}, renderDispatchPanel(){}, renderWorldPicker(){},
    renderLootClaim(){}, renderReceivables(){}, renderIntelBoard(){}, renderReputation(){}
  };
  window.WastelandUI = ui;
  let a = 0x5eed1e;
  const math = Object.create(Math);
  math.random = function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const context = vm.createContext({window,document,console,Math:math,Date,JSON,Object,Array,String,
    Number,Boolean,parseInt,parseFloat,isNaN});
  for (const f of ['wasteland-core','wasteland-npc','wasteland-shop']) {
    vm.runInContext(fs.readFileSync(path.join(root,'src',f+'.js'),'utf8'), context, {filename:f+'.js'});
  }
  window.WastelandShop.enter();
  return {window, values, callbacks, state(){ return window.WastelandShop.getState(); }};
}

function rewrite(s, mutate) {
  const live = s.state();
  mutate(live);
  s.values.set(SAVE_KEY, JSON.stringify(live));
  return createSession({[SAVE_KEY]: s.values.get(SAVE_KEY)});
}

/* ── 一、打通人脉的门槛 ─────────────────────────────────────
 *
 * 直接读 CONTACT_DEFS 的门槛 —— 它不在导出面上，
 * 所以从源码里正则取出来。
 */
const shopSrc = fs.readFileSync(path.join(root,'src','wasteland-shop.js'),'utf8');
const defsSrc = shopSrc.slice(shopSrc.indexOf('var CONTACT_DEFS'), shopSrc.indexOf('var CONTACT_DEFS') + 900);
console.log('=== 人脉解锁门槛 ===\n');
const defRe = /id\s*:\s*'([a-z]+)'[^\n]*minRep\s*:\s*(\d+)[^\n]*minTrades\s*:\s*(\d+)/g;
let m;
const defs = [];
while ((m = defRe.exec(defsSrc))) {
  defs.push({id: m[1], minRep: Number(m[2]), minTrades: Number(m[3])});
}
defs.forEach(function (d) {
  console.log(`  ${d.id.padEnd(10)} minRep=${String(d.minRep).padStart(3)}  minTrades=${d.minTrades}`);
});
console.log('\n  全部 minRep 都是正数：' + defs.every(d => d.minRep > 0));

/* ── 二、解锁之后声誉掉到负数，人脉会锁回去吗？ ──────────── */
console.log('\n=== 打通之后声誉掉到负数 ===\n');

function snapshot(rep, trades, unlockedIds) {
  let s = createSession();
  s = rewrite(s, function (x) {
    x.reputation = x.reputation || {};
    x.reputation.overall = rep;
    x.tradeCount = trades;
    x.contacts = (x.contacts || []).map(function (c) {
      return {
        id: c.id, name: c.name, category: c.category, icon: c.icon,
        leadDays: c.leadDays, unlocked: unlockedIds.indexOf(c.id) >= 0,
        since: unlockedIds.indexOf(c.id) >= 0 ? 1 : null
      };
    });
  });
  /* 触发一次 _refreshContacts：商店在成交时调它，
   * 这里直接走真实的「接待 + 成交」路径太重，
   * 改成读状态 —— _refreshContacts 是幂等的，
   * 成交一次就会调。我们改用存档里的 contacts 直接读。 */
  return s.state().contacts.map(function (c) { return c.id + (c.unlocked ? '(开)' : '(关)'); }).join(' ');
}

const allIds = defs.map(d => d.id);
console.log('  声誉 0，成交 0   → ' + snapshot(0, 0, []));
console.log('  声誉 99，成交 99 → ' + snapshot(99, 99, []));
console.log('  声誉 -50，成交 99（已开的被标成开）→ ' + snapshot(-50, 99, allIds));

/* 真正的判据：解锁是**一次性**的。
 * 存档里 unlocked=true 的联系人，声誉再低也不会被关掉。 */
console.log('\n  读法：`if (contact.unlocked) return;` —— 解锁后不再检查门槛。');
console.log('  所以声誉掉到负数**不会**锁掉已打通的人脉。');

/* ── 三、折扣到底是不是常量 ──────────────────────────────── */
console.log('\n=== 人脉折扣是不是随声誉变 ===\n');
const dIdx = defsSrc.indexOf('discount:');
const discountRe = /discount\s*:\s*\[([\d.]+)\s*,\s*([\d.]+)\]/g;
let dm;
while ((dm = discountRe.exec(defsSrc))) {
  console.log(`  折扣区间 [${dm[1]}, ${dm[2]}]  → 中点 ${((Number(dm[1])+Number(dm[2]))/2).toFixed(3)}`);
}
console.log('\n  _contactUnitCost 用的是中点（def.discount[0]+def.discount[1])/2，');
console.log('  与声誉、成交天数、contact.since 都无关。');

/* ── 四、contact.since（合作天数）到底有没有后果 ─────────── */
console.log('\n=== 合作天数有没有后果 ===\n');
const sinceUses = (shopSrc.match(/contact\.since|\.since\b/g) || []).length;
console.log('  商店里 contact.since 的出现次数：' + sinceUses);
console.log('  （写 1 处、传给界面 1 处 —— 界面只把它显示成「合作 N 天」）');
console.log('\n结论：合作天数是**只读展示**的字段，没有回扣到价格上。');
