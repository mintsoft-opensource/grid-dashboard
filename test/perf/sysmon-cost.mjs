// 시스템 상태 수집 비용: 창 없이 수집기의 읽기 함수만 실제 컴퓨터에서 돌려, 항목마다
// '읽기 1회의 CPU 시간 × 분당 횟수'를 잰다. 앱 화면·다른 프로그램의 부하와 섞이지 않는다.
// 자식 프로세스(PowerShell·netsh·nvidia-smi)의 CPU 시간은 Node 가 알 수 없으므로 Windows 에서는
// sysmon-cost.ps1 이 이 스크립트를 작업 개체 안에서 돌리며 '@MARK' 구간마다 잰다.
// 앱과 같은 조건이 되게 Electron 메인 프로세스(창 없음, ready 뒤)로 돌린다: 콘솔이 없는 프로세스가 띄운
// 명령은 저마다 콘솔 호스트(conhost)를 새로 띄우는데, Node 로 돌리면 이 비용이 빠진다.
// 재는 쪽과는 127.0.0.1 소켓(COST_PORT)으로 주고받는다: Electron 메인 프로세스의 표준 입력은 처음부터 닫혀 있다.
// 맨 위에서 await 하지 않는다: ESM 진입점의 top-level await 가 끝나기 전에는 ready 가 오지 않고, 그동안
// 타이머가 일찍 끝나며 CPU 를 헛되이 써서 측정이 틀어진다.
// 실행: npm run perf:sysmon   (Windows, 2분 안팎)
import si from 'systeminformation';
import os from 'node:os';
import net from 'node:net';
import { once } from 'node:events';
import readline from 'node:readline';
import { makeReaders } from '../../src/main/sysmon.js';
import { METRICS } from '../../src/shared/sysmon.js';

// 항목마다 이 시간 동안 붙여서 읽는다(구간마다 생기는 고정 잡음을 묽히려고). 최소 횟수는 지킨다.
const SEGMENT_MS = Number(process.env.SEGMENT_MS || 8000);
const MIN_READS = 5;
// 읽기 사이 간격: si.processes 는 0.5초 안에 다시 부르면 지난 결과를 그대로 돌려주므로 그 항목만 띄운다.
const GAP_MS = { proc: 600 };
const only = process.env.METRICS ? process.env.METRICS.split(',') : METRICS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let sock;
let acks;
const send = (s) => sock.write(`${s}\n`);
// 표시를 보내고, 재는 쪽이 값을 기록했다는 답('ok')을 받은 뒤에 진행한다(읽기가 다음 구간으로 새지 않게).
// 답이 끊기면 구간이 어긋나 결과가 틀리므로 멈춘다.
const mark = async (s) => {
  send(`@MARK ${s}`);
  const r = await acks.next();
  if (r.done || r.value.trim() !== 'ok') throw new Error(`재는 쪽의 답이 없음(${s})`);
};

// 측정하는 동안 이 컴퓨터가 얼마나 바빴는지(읽기 1회 비용은 바쁠수록 커진다)
const cpuTimes = () => os.cpus().reduce((a, c) => {
  for (const v of Object.values(c.times)) a.total += v;
  a.idle += c.times.idle;
  return a;
}, { total: 0, idle: 0 });

async function main() {
  if (!process.env.COST_PORT) throw new Error('sysmon-cost.ps1 로 실행하세요(COST_PORT 없음)');
  sock = net.connect(Number(process.env.COST_PORT), '127.0.0.1');
  await once(sock, 'connect');
  acks = readline.createInterface({ input: sock })[Symbol.asyncIterator]();
  const readers = makeReaders({ si, os, platform: process.platform });
  const busy0 = cpuTimes();
  await sleep(3000); // 시작 직후의 준비 작업이 섞이지 않게

  // 바탕값: 빈 구간(표시만) = 구간마다의 고정 비용(재는 쪽의 WMI 질의 등),
  // 쉬는 구간 = 여기에 시간에 비례하는 비용(다른 프로그램의 WMI 사용 등)이 더해진 것.
  for (let i = 0; i < 4; i++) {
    await mark(`empty${i}:start`);
    await mark(`empty${i}:end`);
  }
  await mark('idle:start');
  await sleep(6000);
  await mark('idle:end');

  // 실패한 읽기는 비용이 거의 없어 결과를 거짓으로 낮추므로 세어서 알린다.
  const fails = {};
  const last = {};
  const read = (m) => readers[m].read().then((v) => {
    last[m] = v;
  }, (e) => {
    fails[m] = fails[m] ?? { n: 0, first: `${e.code ?? ''} ${String(e.message).split('\n')[0]}`.trim() };
    fails[m].n++;
  });

  for (const m of only) {
    // 준비: 한 번뿐인 비용(GPU 목록·인터페이스 목록)과 기준값 읽기는 따로 잰다.
    await mark(`${m}@warm:start`);
    readers[m].reset?.();
    await read(m);
    await mark(`${m}@warm:end`);
    await mark(`${m}:start`);
    let n = 0;
    for (const t0 = Date.now(); n < MIN_READS || Date.now() - t0 < SEGMENT_MS; n++) {
      await read(m);
      if (GAP_MS[m]) await sleep(GAP_MS[m]);
    }
    await mark(`${m}:end`);
    send(`@READS ${m} ${n}`);
    if (fails[m]) send(`@FAIL ${m} ${fails[m].n} ${fails[m].first}`);
    send(`@SAMPLE ${m} ${JSON.stringify(last[m] ?? null).slice(0, 140)}`); // 읽은 값이 진짜인지 눈으로 확인
  }
  const busy1 = cpuTimes();
  send(`@BUSY ${(100 * (1 - (busy1.idle - busy0.idle) / (busy1.total - busy0.total))).toFixed(0)}`);
  await new Promise((r) => sock.end(r)); // 다 보낸 뒤 닫는다
}

const start = () => main().then(() => process.exit(0), (e) => {
  console.error(e);
  process.exit(1);
});
if (process.versions.electron) import('electron').then(({ app }) => app.whenReady()).then(start);
else start();
