/* 读者闸门的并发自测。
 *
 * 验证两件事：
 *   1. 变异者改源码时，读者**不会**读到变异版（读到的一定是原文）；
 *   2. 源码改完必须还原。
 *
 * ★ 鉴别力自检（这一步不能省）：
 *
 *   同一个场景跑**两轮**：
 *     A 轮：读者带闸门 → 污染次数必须 = 0
 *     B 轮：读者**不带**闸门 → 污染次数必须 > 0
 *
 *   B 轮是整个自测的**支点**。
 *   只跑 A 轮的话，这个自测是假绿 ——
 *   实测踩过一次：闸门的 require 路径写错时，
 *   读者读到的文件根本不是那个文件，于是 A 轮「0 污染」，
 *   自测照样 PASS，闸门却一点用没有。
 *
 *   B 轮把「读者确实能撞上污染版」这件事钉死：
 *   撞得上（B > 0）且被闸门挡住（A = 0），
 *   才说明闸门既有效、场景又真的成立。
 *
 * 做法：
 *   · 起一个「变异者」进程，它会：
 *       - 拿独占锁
 *       - 把 src/wasteland-shop.js 前面加一个标记
 *       - 停 1500ms
 *       - 还原
 *   · 同时起一个「读者」进程，不断读 src/wasteland-shop.js，
 *     记录读到的内容里有没有那个标记。
 *
 * 用法：node tools/probe/read-gate-concurrency-selftest.cjs
 */
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const root = path.join(__dirname, '..', '..');

const TARGET = path.join(root, 'src', 'wasteland-shop.js');
const MARK = 'READ-GATE-SELFTEST-MARKER';
const GATE = path.join(root, 'tests', 'lib', 'test-read-gate.cjs');
const MUTATOR = path.join(__dirname, 'mutator-selftest.cjs');

const ORIGINAL = fs.readFileSync(TARGET, 'utf8');

const READER_BODY = `
const fs=require('fs');
const path=require('path');
const root=${JSON.stringify(root)};
const TARGET=path.join(root,'src','wasteland-shop.js');
const MARK=${JSON.stringify(MARK)};
let reads=0,contaminated=0;
const deadline=Date.now()+2500;
while(Date.now()<deadline){
  const t=fs.readFileSync(TARGET,'utf8');
  reads++;
  if(String(t).indexOf(MARK)>=0) contaminated++;
}
console.log('READS='+reads+' CONTAMINATED='+contaminated);
`;

/* 带闸门的读者 */
const READER_WITH_GATE = 'require(' + JSON.stringify(GATE) + ');\n' + READER_BODY;
/* 不带闸门的读者 —— 用来证明场景真的成立 */
const READER_NO_GATE = READER_BODY;

function run(script, args, body) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, script === null ? ['-e', body] : [script, ...args], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('close', code => resolve({code, out, err}));
  });
}

/* 跑一轮：起变异者 + 起读者，等两边都结束。 */
async function round(label, readerBody) {
  /* ⚠ close 监听必须在 spawn 之后**立刻**挂上。
   * 等它退出后才注册的话，close 事件永远不会再触发，
   * await 永远挂起，事件循环空掉后 Node 会**静默退出 0**，
   * 自测看起来「通过」，其实根本没跑。 */
  const mut = spawn(process.execPath, [MUTATOR], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let mutOut = '';
  mut.stdout.on('data', d => { mutOut += d; });
  const mutDone = new Promise(r => mut.on('close', r));

  /* 等它把锁拿到手并开始改 */
  await new Promise(r => setTimeout(r, 400));

  const rd = await run(null, [], readerBody);
  await mutDone;

  const m = /READS=(\d+) CONTAMINATED=(\d+)/.exec(rd.out);
  const reads = m ? Number(m[1]) : 0;
  const contaminated = m ? Number(m[2]) : -1;

  /* 源码必须回到原样 */
  let restored = false;
  try { restored = fs.readFileSync(TARGET, 'utf8') === ORIGINAL; } catch (e) {}
  try { fs.writeFileSync(TARGET, ORIGINAL, 'utf8'); } catch (e) {}

  console.log(label + ': 读源 ' + reads + ' 次，污染 ' + contaminated + ' 次，源码已还原 ' + (restored ? '是' : '否'));
  return {reads, contaminated, restored, mutOut, rd};
}

(async function () {
  let failed = 0;
  const say = s => console.log(s);

  /* A 轮：带闸门 —— 必须是 0 污染 */
  const A = await round('A 带闸门', READER_WITH_GATE);

  /* B 轮：不带闸门 —— 必须撞上污染版 */
  const B = await round('B 不带闸门', READER_NO_GATE);

  if (!A.restored || !B.restored) {
    say('FAIL 源码没有还原 —— 变异者出问题了');
    failed++;
  }
  if (A.contaminated !== 0) {
    say('FAIL 带闸门时读者读到了 ' + A.contaminated + ' 次污染版 —— 闸门没起作用');
    failed++;
  }
  if (B.contaminated <= 0) {
    say('FAIL 不带闸门时读者一次污染都没撞上 —— 场景不成立，这个自测没有鉴别力');
    failed++;
  }
  if (A.reads <= 0) {
    say('FAIL 读者根本没读到源码');
    failed++;
  }

  if (failed) {
    say('RESULT: FAIL');
    process.exit(1);
  }
  say('PASS 带闸门 0 污染，不带闸门 ' + B.contaminated + ' 次污染 —— 闸门确实在起作用，源码也已还原');
})();
