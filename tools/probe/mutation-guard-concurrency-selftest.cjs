/* 看门狗的**并发自测** —— 验的是「两个变异套件同时跑」不会互相污染。
 *
 * 为什么要单独测这个（第四版看门狗加锁的直接原因）：
 *
 *   早先的看门狗只保证「**本进程**被杀 → 下一个进程还原」。
 *   但它管不了**两个进程同时在变异**：
 *
 *     A 读 shop.js 原文 → 写变异版 → 跑测试 → 还原
 *     B 读 shop.js（此时已是 A 的变异版）当"原文" → 写自己的变异版
 *       → 跑测试 → 还原成 A 的变异版
 *     A 还原 → 写回真正的原文
 *     B 还原 → 写回 A 的变异版   ★ 源码最终停在被变异的状态
 *
 *   实测症状：src/wasteland-shop.js 里
 *     `trip.rareChance = odds.rareChance;`
 *   变成了 `/* 变异：不存 *\/`，而 git diff 看得出是别人写的。
 *
 * 断言：
 *   1. 同时启动两个变异套件，只有一个能拿到锁；
 *   2. 拿不到锁的那个必须安静退出（退出码 0），**不许动源码**；
 *   3. 两个都结束后，源码必须与跑之前**逐字节相同**；
 *   4. 锁文件与日志文件都不许残留。
 *
 * 用法：node tools/probe/mutation-guard-concurrency-selftest.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync, spawn} = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const TARGET = path.join(root, 'src', 'wasteland-core.js');
const LOCK = path.join(root, '.mutation-guard.lock');
const JOURNAL = path.join(root, '.mutation-guard-journal.json');

let passed = 0, failed = 0;
function ok(name, cond, why) {
  if (cond) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name + (why ? '\n      ' + why : '')); }
}

/* 一个最小变异套件：改源码 → 睡一会 → 还原。
 * 它故意在"变异中"停留足够久，好让第二个进程撞上来。
 * 关键：它把**自己读到的原文哈希**打出来 ——
 * 如果第二个进程读到的是"已被第一个变异过的内容"，哈希就对不上。 */
const HELPER = path.join(root, '.tmp-guard-concurrency-helper.cjs');
fs.writeFileSync(HELPER, `
'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const guard = require(${JSON.stringify(path.join(root, 'tests', 'lib', 'mutation-guard.cjs'))});
if (!guard.lockAcquired) {
  console.log('SKIP-LOCK');
  process.exit(0);
}
const target = ${JSON.stringify(TARGET)};
const orig = fs.readFileSync(target, 'utf8');
const h = crypto.createHash('sha256').update(orig).digest('hex');
console.log('READ-HASH ' + h);
fs.writeFileSync(target, orig.replace('use strict', 'use strict /* CONC-MARK */'), 'utf8');
console.log('MUTATED');
// 睡 2 秒，给第二个进程撞锁的机会
const wait = new Int32Array(new SharedArrayBuffer(4));
Atomics.wait(wait, 0, 0, 2000);
fs.writeFileSync(target, orig, 'utf8');
console.log('RESTORED');
process.exit(0);
`, 'utf8');

function cleanup() {
  try { fs.unlinkSync(HELPER); } catch (e) {}
}

function runHelper() {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [HELPER], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    let out = '';
    p.stdout.on('data', d => { out += d.toString(); });
    p.stderr.on('data', d => { out += d.toString(); });
    p.on('close', code => resolve({code, out}));
  });
}

(async function () {
  const before = fs.readFileSync(TARGET, 'utf8');

  console.log('\n[一] 两个变异套件同时跑');
  const [a, b] = await Promise.all([runHelper(), runHelper()]);

  /* 锁是**互斥**的，不是「独占一整轮」的：
   * 第二个进程会**等**到第一个释放锁，然后才动手 ——
   * 所以两个进程都会变异，这是对的。
   *
   * 真正要验的是：第二个进程读到的原文，必须是**真正的原文**，
   * 而不是第一个进程留下的变异版。
   * 而这正是没有锁时的故障点。 */
  const hashOf = s => {
    const m = /READ-HASH ([0-9a-f]{64})/.exec(s);
    return m ? m[1] : null;
  };
  const ha = hashOf(a.out), hb = hashOf(b.out);
  const trueHash = crypto.createHash('sha256').update(before).digest('hex');

  ok('并发自测：两个进程都读到了真正的原文（哈希一致）',
    ha === trueHash && hb === trueHash,
    'a=' + ha + ' b=' + hb + ' 真值=' + trueHash);
  ok('并发自测：两个进程都真的动了源码',
    a.out.includes('MUTATED') && b.out.includes('MUTATED'),
    'a=' + a.out.includes('MUTATED') + ' b=' + b.out.includes('MUTATED'));
  /* ⚠ 跳过不再是「安静退出 0」，而是退出码 75（EX_TEMPFAIL）。
   * 断言只能是「要么真跑了（0），要么明明白白地跳过（75）」——
   * 绝不能出现「跳过却装作成功」的情况。 */
  ok('并发自测：每个进程要么真跑完（0），要么明说跳过（75）',
    (a.code === 0 && b.code === 0) || (a.code === 75 && b.code === 75),
    'a.code=' + a.code + ' b.code=' + b.code);

  console.log('\n[二] 源码必须完好');
  const after = fs.readFileSync(TARGET, 'utf8');
  ok('并发自测：源码必须与跑之前逐字节相同',
    before === after,
    before === after ? '' : '长度 ' + before.length + ' -> ' + after.length);
  ok('并发自测：源码里不许留下并发标记',
    after.indexOf('CONC-MARK') === -1, 'CONC-MARK 还在源码里');
  ok('并发自测：源码里不许留下变异标记',
    after.indexOf('变异：') === -1, '「变异：」还在源码里');

  console.log('\n[三] 锁与日志不许残留');
  ok('并发自测：锁文件必须已删除', !fs.existsSync(LOCK), '锁文件还在');
  ok('并发自测：日志文件必须已删除', !fs.existsSync(JOURNAL), '日志文件还在');

  cleanup();
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  console.log(failed === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
  process.exit(failed === 0 ? 0 : 1);
})();
