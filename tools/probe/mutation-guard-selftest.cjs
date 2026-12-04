/* 看门狗的自检：验证「进程被硬杀 → 下一次启动仍能还原源码」。
 *
 * 用法：node tools/probe/mutation-guard-selftest.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const TARGET = path.join(root, 'src/wasteland-core.js');
const JOURNAL = path.join(root, '.mutation-guard-journal.json');

/* 子进程：require 看门狗 → 改文件 → 挂住。
 * 父进程用 taskkill /F 硬杀它（Windows 上不投递 JS 信号）。 */
const childScript = `
require(${JSON.stringify(path.join(root, 'tests/lib/mutation-guard.cjs'))});
const fs = require('node:fs');
const f = ${JSON.stringify(TARGET)};
const orig = fs.readFileSync(f, 'utf8');
fs.writeFileSync(f, '/* 被变异了 */\\n' + orig, 'utf8');
console.log('CHILD_MUTATED');
setInterval(() => {}, 1000);
`;
const childPath = path.join(root, '.mutation-guard-child.cjs');
fs.writeFileSync(childPath, childScript, 'utf8');

const before = fs.readFileSync(TARGET, 'utf8');
console.log('基线已记录');

const child = spawn(process.execPath, [childPath], {cwd: root, stdio: 'pipe'});
let sawMutated = false;
child.stdout.on('data', d => {
  if (String(d).indexOf('CHILD_MUTATED') >= 0) sawMutated = true;
});

setTimeout(() => {
  const mid = fs.readFileSync(TARGET, 'utf8');
  console.log('子进程报告已变异: ' + sawMutated);
  console.log('变异确实落盘了: ' + (mid !== before));
  console.log('日志已建立: ' + fs.existsSync(JOURNAL));
  /* 硬杀 —— Windows 上不给 JS 信号 */
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/F', '/T'], {stdio: 'ignore'});
  } else {
    child.kill('SIGKILL');
  }
}, 1200);

child.on('exit', () => {
  setTimeout(() => {
    const afterKill = fs.readFileSync(TARGET, 'utf8');
    console.log('硬杀后源码仍被污染: ' + (afterKill !== before));
    console.log('硬杀后日志仍在: ' + fs.existsSync(JOURNAL));

    /* 现在启动一个「下一个进程」—— 看门狗启动时应该收尸 */
    const r = spawnSync(process.execPath, ['-e',
      `const g=require(${JSON.stringify(path.join(root, 'tests/lib/mutation-guard.cjs'))});` +
      `console.log('FLUSHED=' + g.flushedAtStartup);`],
      {cwd: root, encoding: 'utf8'});
    console.log((r.stdout || '').trim());
    console.log((r.stderr || '').trim());

    const afterFlush = fs.readFileSync(TARGET, 'utf8');
    const restored = (afterFlush === before);
    console.log('下一个进程收尸后源码已还原: ' + restored);
    console.log('日志已清除: ' + !fs.existsSync(JOURNAL));

    try { fs.unlinkSync(childPath); } catch (e) {}

    if (!sawMutated) { console.log('FAIL 子进程没报告变异，自检无效'); process.exit(1); }
    if (!restored) { console.log('FAIL 源码没被还原 —— 看门狗失效了'); process.exit(1); }
    console.log('PASS 进程被硬杀后，看门狗仍在下一个进程里还原了源码');
    process.exit(0);
  }, 600);
});
