/* 测试的**只读闸门** —— 保证读者永远读不到正在被变异的源码。
 *
 * 为什么需要这个（看门狗 v5 补上的）：
 *
 *   看门狗（tests/lib/mutation-guard.cjs）解决的是
 *   「变异者 vs 变异者」：两个变异套件不能同时改 src/。
 *
 *   但它**没有**解决「读者 vs 变异者」：
 *
 *     进程 A（变异套件）：把 src/wasteland-shop.js 改成变异版
 *     进程 B（普通回归套件）：同一时刻读 src/wasteland-shop.js
 *       → 读到的是**变异版**
 *       → 整片套件红，看起来像 21 个套件同时坏了
 *       → 实际上源码根本没坏，只是读到了中间态
 *
 *   实测症状（本轮真的踩了）：
 *     `npm run audit:verify` 报「fail=21」，21 个互不相关的套件全红；
 *     而把这 21 个套件单独一个一个跑，**全是绿的**。
 *     差别只在于：verify 跑的时候，别的进程正在原地改 src/。
 *
 *   这种假失败比真失败更坏：
 *     · 真失败会逼你去看代码，假失败只会逼你怀疑人生；
 *     · 它还顺带把「源码被污染」这件事**掩盖**了 ——
 *       读者拿到的就是变异版，于是变异测试可能「通过」，
 *       变异被误判成漏网。
 *
 * ══ 闸门的设计：独占锁 + 读者登记 ═══════════════════════
 *
 *   两个文件：
 *     .mutation-guard.lock       独占锁（持有者的 pid）—— 变异者持有
 *     .mutation-guard-read.lock  读者登记（读者 pid 列表）—— 读者持有
 *
 *   读者进入（读 src/ 或 tools/ 下的文件时）：
 *     1. 登记自己（读者 pid 写进登记文件）；
 *     2. 检查独占锁：有 → 说明有人在改源码 → 撤销登记、等 50ms、重来；
 *        没有 → 登记成功，开始读；
 *     3. 读完 → 撤销登记。
 *
 *   变异者进入（在 mutation-guard.cjs 里）：
 *     1. 拿独占锁（原子 'wx'）；
 *     2. **等读者登记清空**（正在读源码的读者先跑完）；
 *     3. 才动手改源码。
 *
 *   为什么不会死锁：
 *     · 读者等的是「独占锁消失」；
 *     · 变异者等的是「读者登记清空」；
 *     · 两者等的是**对方先做完当前动作**，而不是互相持有对方要的资源。
 *     · 读者在等独占锁时**没有持有登记**，所以变异者的「等登记清空」
 *       不会被一个正在等待的读者挡住。
 *     · 变异者持有独占锁期间到达的读者会先撤销登记再等待，
 *       不会把登记挂在那里挡住别人。
 *
 *   变异者自己派出去的子进程（变异套件用 execFileSync 跑回归）
 *   **必须**能读到变异版 —— 那正是判定现场。
 *   所以 mutation-guard.cjs 会设 WASTELAND_MUTATOR_ACTIVE=1，
 *   子进程继承它，于是跳过闸门。
 *
 * 用法：
 *   在**普通**测试套件顶部加一行：
 *     require('./lib/test-read-gate.cjs');
 *   变异套件**不要**加 —— 它们由 mutation-guard.cjs 负责。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const EXCLUSIVE = path.join(root, '.mutation-guard.lock');
const READERS = path.join(root, '.mutation-guard-read.lock');

const realReadFileSync = fs.readFileSync;
const realWriteFileSync = fs.writeFileSync;

/* 只对被变异的主场加闸 —— 别的文件（存档、日志）读起来不受影响。 */
const WATCH_ROOTS = ['src', 'tools', 'scripts'];

/* 等待窗口上限：超过就放弃等待，让这轮测试**如实失败**。
 * 宁可报红，也不能让它永远卡在这儿。 */
const MAX_WAIT_MS = 600000;

function _sleep(ms) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(wait, 0, 0, ms);
}

function _exclusiveHolder() {
  let t;
  try { t = realReadFileSync(EXCLUSIVE, 'utf8'); } catch (e) { return null; }
  const s = String(t || '').trim();
  if (!s) return null;
  const pid = Number(s);
  return Number.isFinite(pid) && pid > 0 ? pid : null;
}

function _pidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; }
}

/* 独占锁是否有效（持有者还活着）。 */
function _exclusiveActive() {
  const holder = _exclusiveHolder();
  if (holder === null) {
    /* 空文件 / 坏内容 = 残骸锁。清理掉，免得永远挡住读者。 */
    try { fs.unlinkSync(EXCLUSIVE); } catch (e) {}
    return false;
  }
  if (_pidAlive(holder)) return true;
  /* 持有者已经死了 —— 残骸锁，清掉。 */
  try { if (_exclusiveHolder() === holder) fs.unlinkSync(EXCLUSIVE); } catch (e) {}
  return false;
}

function _isWatched(file) {
  if (typeof file !== 'string') return false;
  if (file.indexOf('://') >= 0) return false;
  const rel = path.relative(root, path.resolve(file));
  if (rel.startsWith('..')) return false;
  const parts = rel.split(path.sep);
  if (WATCH_ROOTS.indexOf(parts[0]) < 0) return false;
  if (parts.indexOf('node_modules') >= 0) return false;
  return true;
}

/* ── 读者登记 ─────────────────────────────────────────────── */

function _readers() {
  let t;
  try { t = realReadFileSync(READERS, 'utf8'); } catch (e) { return []; }
  return String(t || '').split(',').map(s => s.trim()).filter(Boolean)
    .map(s => Number(s)).filter(n => Number.isFinite(n) && n > 0);
}

/* 清掉已经死掉的读者残留登记。 */
function _liveReaders() {
  return _readers().filter(_pidAlive);
}

function _registerReader() {
  const cur = _liveReaders();
  if (cur.indexOf(process.pid) < 0) cur.push(process.pid);
  try {
    realWriteFileSync(READERS, cur.join(','), {encoding: 'utf8', flag: 'w'});
  } catch (e) { /* 登记失败：按没登记处理 */ }
}

function _unregisterReader() {
  const cur = _liveReaders().filter(p => p !== process.pid);
  if (!cur.length) {
    try { fs.unlinkSync(READERS); } catch (e) {}
  } else {
    try { realWriteFileSync(READERS, cur.join(','), {encoding: 'utf8', flag: 'w'}); }
    catch (e) {}
  }
}

/* 当前登记里的**活着的**读者数。变异者用它决定「能不能开改」。 */
function liveReaderCount() {
  return _liveReaders().length;
}

/* ── 闸门本体 ─────────────────────────────────────────────── */

/**
 * 等到「没有变异者在改源码」为止。
 * 返回 true = 可以安全读源码；false = 等超时了。
 */
function waitForQuiet(timeoutMs) {
  const limit = timeoutMs || MAX_WAIT_MS;
  const started = Date.now();
  while (_exclusiveActive()) {
    if (Date.now() - started > limit) return false;
    _sleep(50);
  }
  return true;
}

/**
 * 读者进入点：登记 → 检查独占锁 → 读 → 撤销登记。
 *
 * 顺序细节：
 *   · 先登记再检查独占锁。若此时有变异者，**立刻撤销登记**再等 ——
 *     否则这个正在等待的读者会把变异者的「等登记清空」永远挡住。
 *   · 登记之后若独占锁消失了，说明刚走；重新登记再读。
 */
function withReadGate(fn) {
  if (process.env.WASTELAND_MUTATOR_ACTIVE === '1') {
    /* 变异者自己（或它的子进程）—— 直接读，读到的就是变异版。 */
    return fn();
  }
  const started = Date.now();
  for (;;) {
    _registerReader();
    if (!_exclusiveActive()) {
      /* 登记期间没有变异者 → 安全。 */
      try { return fn(); }
      finally { _unregisterReader(); }
    }
    /* 有变异者 —— 撤销登记，等它做完。 */
    _unregisterReader();
    if (Date.now() - started > MAX_WAIT_MS) {
      /* 等超时：如实失败，不无限等。 */
      throw new Error('test-read-gate: 等待源码稳定超时（另一个变异套件占着锁）');
    }
    _sleep(50);
  }
}

/* 猴补 fs.readFileSync：读到 src/ 或 tools/ 下的文件时自动过闸。 */
const realRead = fs.readFileSync;
fs.readFileSync = function (file, ...rest) {
  if (_isWatched(file)) {
    return withReadGate(() => realRead.apply(fs, [file, ...rest]));
  }
  return realRead.apply(fs, [file, ...rest]);
};

module.exports = {
  waitForQuiet,
  withReadGate,
  liveReaderCount,
  exclusiveLockPath: EXCLUSIVE,
  readersLockPath: READERS,
  _exclusiveActive
};
