/* 变异测试的**看门狗** —— 保证源码一定会被还原。
 *
 * 为什么要这个：
 *
 *   变异测试的做法是「改源码 → 跑回归 → 还原源码」。
 *   几乎所有套件都把「还原」写成两行之间的直线代码：
 *
 *     fs.writeFileSync(m.file, patched);
 *     const r = runTests();
 *     fs.writeFileSync(m.file, backups[m.file]);   ← 还原
 *
 *   只要在这两行之间**进程被杀**，还原那一行就永远不会执行 ——
 *   源码就**留在被变异的状态**。
 *
 *   症状非常难认：
 *     · 下一次跑测试，会冒出几处莫名其妙的红，
 *       而且红的地方跟上一轮测的完全无关；
 *     · `git diff` 里混着几处不是本次改动的行；
 *     · 更糟的是：如果有人不检查就 `git commit`，变异就进了主干。
 *
 *   这一族缺陷（D71–D79 那一轮）里我已经栽了**三次**：
 *     · `damage: 3`、`identifySkill = 0`（D71/D72 的变异漏在 src/ 里）
 *     · `btn.disabled` 少了 `|| !haveStamina`（D75 的变异漏在 src/ 里）
 *     · `item.quality` 少了 `Math.min(5, ...)`（D24 的变异漏在 src/ 里）
 *
 * 修法（**不改任何套件的逻辑**）：
 *
 *   关键约束：**进程被硬杀时，进程内的任何钩子都救不了。**
 *   （实测：Windows 上 `child.kill('SIGTERM')` 直接 TerminateProcess，
 *     `process.on('SIGTERM')` 根本不触发 —— 第一版看门狗就栽在这。）
 *
 *   所以还原必须落在**磁盘上**，靠**下一个进程**来收尸：
 *
 *     1. 猴补 `fs.writeFileSync` —— 一旦有人往被看的文件里写，
 *        **写之前**先把原文存进一份「日志」（journal）文件；
 *     2. 写日志是**同步**的，落盘后才允许写；
 *     3. 下一次任何变异套件启动时，先读日志，把文件还原，删日志；
 *     4. 正常退出时也还原并删日志（进程内钩子，快路径）。
 *
 *   于是「被杀」的后果从「源码永久被污染」变成
 *   「源码被污染到下一次变异套件启动为止」。
 *
 * ⚠ 顺序上的坑（第一版就栽在这）：
 *   收尸**必须在猴补之前**做完，而且收尸本身必须用**原始的**
 *   writeFileSync。
 *   否则：收尸写回原文 → 猴补把「污染版本」当成新原文记进日志 →
 *   退出钩子再把污染版本写回去。日志被删了，源码却还是脏的。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
/* 日志放在仓库根 —— 它是「现在有文件处于被变异状态」的记录。 */
const JOURNAL = path.join(root, '.mutation-guard-journal.json');
/* 跨进程锁 —— 同一时刻只许一个变异套件动源码。 */
const LOCK = path.join(root, '.mutation-guard.lock');

/* 要盯住的目录（相对仓库根）。src/ 是被变异的主场；tools/ 下偶尔也会被改。 */
const WATCH = ['src', 'tools'];
/* 只盯这些扩展名 —— 二进制（图片、字体）没必要管。 */
const EXT = new Set(['.js', '.mjs', '.cjs', '.css', '.json', '.html', '.md']);

/* 原始的 writeFileSync —— 收尸必须用它，不能用猴补过的。 */
const realWriteFileSync = fs.writeFileSync;

function realReadUtf8(f) {
  try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; }
}

function isWatched(f) {
  const rel = path.relative(root, path.resolve(f));
  if (rel.startsWith('..')) return false;
  const parts = rel.split(path.sep);
  if (!WATCH.includes(parts[0])) return false;
  if (parts.indexOf('node_modules') >= 0) return false;
  return EXT.has(path.extname(rel).toLowerCase());
}

/* ══ 一、收尸：把上一次被杀留下的变异还原掉 ══════════════════
 *
 * 必须用 realWriteFileSync —— 用猴补过的会把自己记进日志，
 * 退出钩子又会把污染版本写回去（第一版的坑）。 */
function restoreFromJournal() {
  let journal;
  try { journal = JSON.parse(fs.readFileSync(JOURNAL, 'utf8')); }
  catch (e) { return 0; }   /* 没有日志 = 没人动过 */
  let n = 0;
  Object.keys(journal).forEach(key => {
    const orig = journal[key];
    let cur;
    try { cur = fs.readFileSync(key, 'utf8'); } catch (e) { return; }
    if (cur === orig) return;
    try { realWriteFileSync(key, orig, 'utf8'); n++; } catch (e) {}
  });
  try { fs.unlinkSync(JOURNAL); } catch (e) {}
  return n;
}

/* ══ 一之半、跨进程互斥锁 ══════════════════════════════════
 *
 * 为什么需要锁（第四版看门狗才补上的）：
 *
 *   看门狗保证的是「**这个进程**被杀了，源码会被下一个进程还原」。
 *   但它管不了**两个进程同时在变异**：
 *
 *     进程 A（我后台跑的「全量变异套件扫描」）
 *       读 shop.js 原文 → 写入变异版 → 跑测试 → 准备还原
 *     进程 B（audit:verify spawn 出来的 D79 变异套件）
 *       读 shop.js **已被 A 变异过**的内容当"原文" → 写入自己的变异版
 *       → 跑测试 → 还原成**A 的变异版**
 *     进程 A 还原 → 写回真正的原文（这次是对的）
 *     进程 B 还原 → 写回 A 的变异版   ★ 源码最终停在被变异的状态
 *
 *   实测症状：`src/wasteland-shop.js` 里 `trip.rareChance = ...`
 *   变成了 `/* 变异：不存 *\/`，而 `git diff` 看得出这是别人写的。
 *
 *   锁的语义：**拿到锁的进程独占源码的写权限**。
 *   拿不到锁的进程不报错，只是安静地跳过变异（退出码 0，提示 SKIP-LOCK）。
 *
 *   锁的释放不能只靠进程钩子（进程被硬杀时钩子不触发），
 *   所以锁文件里写**持有者的 pid**，别人拿锁时先看 pid 还在不在：
 *     · pid 还活着 → 锁有效，等一会儿再试
 *     · pid 已经不在（被杀了）→ 锁是残骸，抢过来
 */
function _pidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);           /* 信号 0 = 只检查，不真发 */
    return true;
  } catch (e) {
    /* ESRCH = 进程不存在；EPERM = 进程存在但没权限 —— 都算活着 */
    return e.code === 'EPERM';
  }
}

function _readLock() {
  try {
    const t = realReadUtf8(LOCK);
    if (!t) return null;
    const s = String(t).trim();
    /* 空文件 = 没有持有者。必须当成 null，
     * 否则 Number('') = 0，pid 0 在 Windows 上指「当前进程组」，
     * _pidAlive(0) 永远为 true —— 锁就永远解不开。 */
    if (!s) return null;
    const pid = Number(s);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch (e) { return null; }
}

let lockHeld = false;

function _tryCreateLock() {
  /* 用 'wx' 独占创建 —— 这是**原子**的：
   * 两个进程同时抢，只有一个能创建成功，另一个拿到 EEXIST。
   *
   * 早先的写法是「先 writeFileSync 再读回来确认」，
   * 那不是原子的：两个进程可能都写完、都读到自己（互相覆盖后
   * 最后写的那次仍是自己），结果两边都以为拿到了锁。 */
  try {
    realWriteFileSync(LOCK, String(process.pid), {encoding: 'utf8', flag: 'wx'});
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    /* 别的错误（比如权限）—— 读回来看看是不是已经有人了 */
    return _readLock() === process.pid;
  }
}

function acquireLock(timeoutMs) {
  const limit = timeoutMs || 600000;
  const started = Date.now();
  while (Date.now() - started < limit) {
    const holder = _readLock();
    if (holder === null) {
      /* 没有锁（或锁是空残骸）—— 试着原子地创建 */
      if (_tryCreateLock()) { lockHeld = true; return true; }
    } else if (holder === process.pid) {
      lockHeld = true; return true;
    } else if (!_pidAlive(holder)) {
      /* 持有者已经死了 —— 锁是残骸。先删再抢。
       * 删之前再确认一次 holder 没变（避免删掉别人的新锁）。 */
      if (_readLock() === holder) {
        try { fs.unlinkSync(LOCK); } catch (e) {}
      }
      if (_tryCreateLock()) { lockHeld = true; return true; }
    }
    /* 让出 CPU，50ms 后重试 */
    const wait = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(wait, 0, 0, 50);
  }
  return false;
}

/* ══ 一之三之二、读者登记清零后才开改 ══════════════════════
 *
 * 读者闸门（tests/lib/test-read-gate.cjs）让**读 src/ 的进程**先登记自己，
 * 再检查独占锁。独占锁在这儿，所以顺序是：
 *
 *   变异者：拿独占锁 → 等读者登记清零 → 才动手改源码
 *   读者：  登记自己   → 检查独占锁 → 读
 *
 * 为什么必须等：
 *   读者登记的那一刻检查不到独占锁，说明**当时**没人改；
 *   但它接着就要读文件 —— 如果变异者这中间抢到锁并开改，
 *   读者读到的就是半路改坏的源码。
 *   所以变异者要等所有已登记的读者把这一轮读完。
 *
 * 等待窗口里读者会自己把登记撤掉（读完就撤），
 * 所以这里最多等 MAX_READER_WAIT_MS。
 *
 * 死锁分析：
 *   读者等的是「独占锁消失」，而本进程正持有独占锁；
 *   读者在等的时候会**撤销登记**再睡，所以它不会把登记挂在那里；
 *   读者撤销登记后，变异者的等待就能满足 → 变异者开改 → 读者醒来重试。
 *   环不存在。 */
const READERS_LOCK = path.join(root, '.mutation-guard-read.lock');
const MAX_READER_WAIT_MS = 600000;

function _liveReaders() {
  let t;
  try { t = realReadUtf8(READERS_LOCK); } catch (e) { return []; }
  return String(t || '').split(',').map(s => s.trim()).filter(Boolean)
    .map(s => Number(s)).filter(n => Number.isFinite(n) && n > 0)
    .filter(pid => {
      try { process.kill(pid, 0); return true; }
      catch (e) { return e.code === 'EPERM'; }
    });
}

function waitForReaders(timeoutMs) {
  const limit = timeoutMs || MAX_READER_WAIT_MS;
  const started = Date.now();
  for (;;) {
    if (!_liveReaders().length) return true;
    if (Date.now() - started > limit) return false;
    const wait = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(wait, 0, 0, 50);
  }
}

function releaseLock() {
  if (!lockHeld) return;
  try {
    /* 删掉锁文件，而不是写空串 ——
     * 写成空串的话，下一个进程读到 '' → Number('') = 0，
     * 而 pid 0 在 Windows 上指的是「当前进程组」，
     * _pidAlive(0) 永远返回 true —— 锁就永远解不开了。 */
    if (_readLock() === process.pid) {
      try { fs.unlinkSync(LOCK); } catch (e) {}
    }
  } catch (e) {}
  lockHeld = false;
}

/* ══ 一之三、收尸：在拿到锁之后做 ═══════════════════════════
 *
 * 顺序反了会闯祸：
 *
 *   进程 A 正拿着锁跑变异，journal 里记着 shop.js 的原文；
 *   进程 B 此时启动，如果它先收尸，就会把 shop.js 还原成原文 ——
 *   A 的变异当场消失，A 的测试于是「通过」，变异被误判成漏网。
 *
 * 所以顺序必须是：抢锁 → 收尸 → 猴补 → 干活。
 * 抢锁本身会处理「持有者已死」的残骸锁（见 acquireLock）。 */
const lockAcquired = acquireLock();
if (!lockAcquired) {
  /* 没拿到锁 = 别人正在动源码。
   * 这个进程不该收尸（会把别人的变异提前还原），
   * 更不该猴补（会把别人的写入记进自己的日志）。
   * 安静退出，让上层知道「本套件这次没跑」。 */
  console.error('SKIP-LOCK 另一个变异套件正在动源码，本套件跳过（不改源码）');
  module.exports = {restoreFromJournal: () => 0, restoreAll: () => 0,
    withMutation: (f, p, fn) => fn(),
    journalPath: JOURNAL, flushedAtStartup: 0,
    lockAcquired: false, lockHeld: false};
  /* ⚠ 必须**以非 0 退出**，不能安静退出 0。
   *
   *   上层（verify-claims）会读本套件的输出，判「变异测试结果：N/M」。
   *   安静跳过的话，输出里没有这行，上层拿到的是「没跑」而不是「跳过了」。
   *   而 verify 里有一批检查形如 `mutAll > 0 && mutCaught === mutAll`，
   *   mutAll = 0 时恒为假，会如实报错；
   *   但另一些只数 MISSED/SKIP 前缀的检查会蒙混过去。
   *
   *   跳过 = 失败。宁可报红，也不要假绿。
   *   75 = EX_TEMPFAIL：临时失败（等会儿重跑就好），不是逻辑失败。 */
  process.exit(75);
}

const flushedAtStartup = restoreFromJournal();

/* ══ 一之四、等读者读完，才开改 ═══════════════════════════
 *
 * 拿到了独占锁还不够 —— 可能还有读者正在读源码。
 * 等它们读完（登记清零）再动手。 */
const readersClear = waitForReaders();
if (!readersClear) {
  console.error('另一个进程一直占着源码不放，等超时，本套件跳过');
  try { fs.unlinkSync(LOCK); } catch (e) {}
  module.exports = {restoreFromJournal: () => 0, restoreAll: () => 0,
    withMutation: (f, p, fn) => fn(),
    journalPath: JOURNAL, flushedAtStartup: flushedAtStartup,
    lockAcquired: false, lockHeld: false};
  process.exit(75);
}

/* ══ 一之四、宣告「本进程正在变异」 ══════════════════════════
 *
 * 读者闸门（tests/lib/test-read-gate.cjs）会让「正在读 src/」的进程
 * 等到独占锁消失为止。
 *
 * 但**本进程自己**正拿着独占锁，而且它派出去的子进程
 * （变异套件用 execFileSync 跑回归）**必须能读到变异版源码** ——
 * 那正是变异测试要干的事。
 *
 * 所以这里设一个环境变量：
 *   · 本进程读 src/ 时跳过等待（它就是变异者）；
 *   · 子进程**继承**这个变量，同样跳过等待。
 *
 * 环境变量随子进程继承是这里的关键：
 * 变异套件派出去的回归进程读到的**就是变异版**，
 * 这正是「变异版能不能被回归抓住」的判定现场。
 *
 * 别的进程树（audit:verify 派出的变异套件）不会带这个变量，
 * 它们仍然是普通读者，会正确地等待。 */
process.env.WASTELAND_MUTATOR_ACTIVE = '1';

/* ══ 二、猴补 writeFileSync：写之前先把原文存进日志 ══════════ */
let journal = {};
let journalDirty = false;

function _writeJournal() {
  if (!journalDirty) return;
  try {
    realWriteFileSync(JOURNAL, JSON.stringify(journal), 'utf8');
    journalDirty = false;
  } catch (e) { /* 写不了日志就放弃 —— 至少退出钩子还能救 */ }
}

fs.writeFileSync = function (file, data, opts) {
  try {
    const key = path.resolve(file);
    if (isWatched(key) && !Object.prototype.hasOwnProperty.call(journal, key)) {
      const orig = realReadUtf8(key);
      if (orig !== null) {
        journal[key] = orig;
        journalDirty = true;
        /* 同步落盘 —— 必须先落盘，才允许写被看的文件。
         * 顺序反了的话，「写完被杀」就会既没日志也没还原。 */
        _writeJournal();
      }
    }
  } catch (e) { /* 记账失败也要把真正的写做完 */ }
  return realWriteFileSync.apply(fs, arguments);
};

/* ══ 三、退出钩子（快路径） ═══════════════════════════════ */
function restoreAll() {
  let n = 0;
  Object.keys(journal).forEach(key => {
    const orig = journal[key];
    let cur;
    try { cur = fs.readFileSync(key, 'utf8'); } catch (e) { return; }
    if (cur === orig) return;
    try { realWriteFileSync(key, orig, 'utf8'); n++; } catch (e) {}
  });
  try { fs.unlinkSync(JOURNAL); } catch (e) {}
  journal = {};
  journalDirty = false;
  return n;
}

process.on('exit', () => { try { restoreAll(); } catch (e) {} try { releaseLock(); } catch (e) {} });
['SIGINT', 'SIGTERM', 'SIGHUP'].forEach(sig => {
  process.on(sig, () => {
    try { restoreAll(); } catch (e) {}
    try { releaseLock(); } catch (e) {}
    process.exit(1);
  });
});
process.on('uncaughtException', err => {
  try { restoreAll(); } catch (e) {}
  try { releaseLock(); } catch (e) {}
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});

/* 给想用显式包裹的套件 */
function withMutation(file, patched, fn) {
  const key = path.resolve(file);
  const orig = realReadUtf8(key);
  if (orig !== null && isWatched(key)) {
    journal[key] = orig; journalDirty = true; _writeJournal();
  }
  fs.writeFileSync(file, patched, 'utf8');
  try {
    return fn();
  } finally {
    if (orig !== null) { try { realWriteFileSync(key, orig, 'utf8'); } catch (e) {} }
    delete journal[key];
    journalDirty = true;
    _writeJournal();
    try { fs.unlinkSync(JOURNAL); } catch (e) {}
  }
}

module.exports = {restoreFromJournal, restoreAll, withMutation,
  journalPath: JOURNAL, flushedAtStartup: flushedAtStartup,
  lockAcquired: lockAcquired, lockHeld: () => lockHeld};
