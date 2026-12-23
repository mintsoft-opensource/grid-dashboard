import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpuUsage, memUsage, pickNet, pickDisks, pickProcs, pickGpus, pickTemp } from '../src/main/logic/sysmon-pick.js';
import { createSystemMonitor } from '../src/main/sysmon.js';

const GB = 2 ** 30;
const MB = 2 ** 20;
const core = (busy, idle) => ({ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } });

test('cpuUsage: 코어별·전체 사용률, 이전 값이 없거나 코어 수가 다르면 null', () => {
  const a = [core(100, 100), core(100, 100)];
  const b = [core(150, 150), core(200, 100)]; // 1번 코어 50%, 2번 코어 100%
  assert.deepEqual(cpuUsage(a, b), { total: 75, cores: [50, 100] });
  assert.equal(cpuUsage(null, b), null);
  assert.equal(cpuUsage(a, [core(1, 1)]), null);
  assert.deepEqual(cpuUsage(a, a), { total: 0, cores: [0, 0] }); // 시간이 안 흘렀으면 0
});

test('memUsage: 사용 = 전체 − 사용 가능', () => {
  assert.deepEqual(memUsage(32 * GB, 8 * GB), { used: 24 * GB, total: 32 * GB, pct: 75 });
});

test('pickNet: 내부·가상 인터페이스 빼고 합계, 이름의 공백 차이는 무시, 못 읽은 속도는 0', () => {
  const ifaces = [
    { iface: 'Wi-Fi', internal: false, virtual: false },
    { iface: 'Loopback Pseudo-Interface 1', internal: true, virtual: false },
    { iface: '로컬 영역 연결', internal: false, virtual: true },
    { iface: '이더넷 3', internal: false, virtual: false },
  ];
  const stats = [
    { iface: 'Wi-Fi', rx_sec: 1000, tx_sec: 200 },
    { iface: 'LoopbackPseudo-Interface1', rx_sec: 5000, tx_sec: 5000 },
    { iface: '로컬영역연결', rx_sec: 7000, tx_sec: 7000 },
    { iface: '이더넷3', rx_sec: null, tx_sec: -1 },
  ];
  assert.deepEqual(pickNet(stats, ifaces), { rx: 1000, tx: 200 });
  assert.equal(pickNet([], ifaces), null);
  // 인터페이스 정보를 못 읽었으면 이름으로 loopback 만 뺀다
  assert.deepEqual(pickNet(stats, null), { rx: 8000, tx: 7200 });
});

test('pickDisks: 작은·가상 파일시스템 제외, 중복 mount 제거, mount 순', () => {
  const list = [
    { fs: 'D:', type: 'NTFS', mount: 'D:', size: 500 * GB, used: 100 * GB },
    { fs: 'C:', type: 'NTFS', mount: 'C:', size: 400 * GB, used: 300 * GB },
    { fs: 'C:', type: 'NTFS', mount: 'C:', size: 400 * GB, used: 300 * GB },
    { fs: 'tmpfs', type: 'tmpfs', mount: '/run', size: 8 * GB, used: 0 },
    { fs: '/dev/loop1', type: 'squashfs', mount: '/snap/core/1', size: 2 * GB, used: 2 * GB },
    { fs: '/dev/sda1', type: 'vfat', mount: '/boot/efi', size: 0.5 * GB, used: 0.1 * GB },
    { fs: '//nas/share', type: 'CIFS', mount: '/mnt/nas', size: 900 * GB, used: 1 * GB },
  ];
  assert.deepEqual(pickDisks(list), [
    { mount: 'C:', used: 300 * GB, size: 400 * GB, pct: 75 },
    { mount: 'D:', used: 100 * GB, size: 500 * GB, pct: 20 },
  ]);
});

test('pickProcs: 유휴 프로세스 빼고 CPU 순(같으면 메모리 순), n 개, 메모리는 바이트', () => {
  const list = [
    { name: 'System Idle Process', cpu: 91, memRss: 8 },
    { name: 'Idle', cpu: 50, memRss: 8 },
    { name: 'a', cpu: 1.04, memRss: 100 },
    { name: 'b', cpu: 5, memRss: 10 },
    { name: 'c', cpu: 1.04, memRss: 300 },
  ];
  assert.deepEqual(pickProcs(list, 2), [{ name: 'b', cpu: 5, mem: 10 * 1024 }, { name: 'c', cpu: 1, mem: 300 * 1024 }]);
  assert.equal(pickProcs(list).length, 3);
});

test('pickGpus: 가상 어댑터 제외, 사용률 못 읽는 카드는 util null, MB→바이트', () => {
  const controllers = [
    { model: 'Mirage Driver', vram: 0 },
    { model: 'Intel(R) Iris(R) Xe Graphics', vram: 1024 },
    { model: 'NVIDIA GeForce RTX 2050', vram: 4096, utilizationGpu: 0, memoryUsed: 0, memoryTotal: 4096 },
  ];
  assert.deepEqual(pickGpus(controllers), [
    { model: 'Intel(R) Iris(R) Xe Graphics', util: null, memUsed: null, memTotal: null },
    { model: 'NVIDIA GeForce RTX 2050', util: 0, memUsed: 0, memTotal: 4096 * MB },
  ]);
});

test('pickTemp: main 없고 cores 비면 null, main 이 없으면 코어 최대값', () => {
  assert.equal(pickTemp({ main: null, cores: [], max: null }), null);
  assert.equal(pickTemp({ main: 0, cores: [], max: 0 }), null);
  assert.deepEqual(pickTemp({ main: 51, cores: [50, 53], max: 60 }), { main: 51, max: 60, cores: [50, 53] });
  assert.deepEqual(pickTemp({ main: null, cores: [48, 55] }), { main: 55, max: 55, cores: [48, 55] });
});

// ---- 수집기 ----

function fakeTimers() {
  const active = new Map();
  const timeouts = new Map();
  let next = 1;
  return {
    active,
    timeouts,
    setTimeout: (fn, ms) => {
      const id = next++;
      timeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => timeouts.delete(id),
    fireTimeouts: () => {
      const list = [...timeouts.values()];
      timeouts.clear();
      for (const t of list) t.fn();
    },
    setInterval: (fn, ms) => {
      const id = next++;
      active.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => active.delete(id),
    fire: (ms) => {
      for (const t of [...active.values()]) if (t.ms === ms) t.fn();
    },
  };
}
const flush = () => new Promise((r) => setImmediate(r));
const deferred = () => {
  let resolve;
  let reject;
  const p = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { p, resolve, reject };
};

function setup({ si = {}, os = {}, platform = 'linux' } = {}) {
  const sent = [];
  const timers = fakeTimers();
  const calls = { powerShellStart: 0, powerShellRelease: 0 };
  const fakeSi = {
    powerShellStart: () => calls.powerShellStart++,
    powerShellRelease: () => calls.powerShellRelease++,
    networkInterfaces: async () => [{ iface: 'eth0', internal: false, virtual: false }],
    ...si,
  };
  const fakeOs = { cpus: () => [core(0, 0)], totalmem: () => 16 * GB, freemem: () => 4 * GB, ...os };
  const mon = createSystemMonitor({ si: fakeSi, os: fakeOs, platform, send: (s) => sent.push(s), timers });
  return { mon, sent, timers, calls };
}

test('수집기: 원하는 항목만 읽고, 이전 읽기가 안 끝나면 그 회차는 건너뜀', async () => {
  let netCalls = 0;
  let procCalls = 0;
  let pending = deferred();
  const { mon, timers } = setup({ si: {
    networkStats: () => {
      netCalls++;
      return pending.p;
    },
    processes: async () => {
      procCalls++;
      return { list: [] };
    },
  } });
  mon.setWanted(['net']);
  await flush();
  assert.equal(netCalls, 1);
  timers.fire(2000); // 아직 첫 읽기가 안 끝남 → 건너뜀
  await flush();
  assert.equal(netCalls, 1);
  pending.resolve([{ iface: 'eth0', rx_sec: 1, tx_sec: 1 }]);
  await flush();
  pending = deferred();
  timers.fire(2000);
  await flush();
  assert.equal(netCalls, 2);
  assert.equal(procCalls, 0);
  mon.dispose();
});

test('수집기: 네트워크 첫 읽기는 기준값이라 보내지 않고, 다음부터 합계를 보냄', async () => {
  const { mon, sent, timers } = setup({ si: { networkStats: async () => [{ iface: 'eth0', rx_sec: 300, tx_sec: 30 }] } });
  mon.setWanted(['net']);
  await flush();
  assert.equal(sent.length, 0);
  timers.fire(2000);
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].metric, 'net');
  assert.equal(sent[0].ok, true);
  assert.deepEqual(sent[0].value, { rx: 300, tx: 30 });
  assert.equal(typeof sent[0].at, 'number');
  mon.dispose();
});

test('수집기: CPU 는 두 번째 읽기부터 사용률을 보냄', async () => {
  const snaps = [[core(0, 0)], [core(30, 70)]];
  const { mon, sent, timers } = setup({ os: { cpus: () => snaps.shift() } });
  mon.setWanted(['cpu']);
  await flush();
  assert.equal(sent.length, 0);
  timers.fire(1000);
  await flush();
  assert.deepEqual(sent.map((s) => [s.metric, s.ok, s.value]), [['cpu', true, { total: 30, cores: [30] }]]);
  mon.dispose();
});

test('수집기: 메모리는 Windows·Linux 에서 os 값, macOS 에서 si.mem().available', async () => {
  const a = setup({ platform: 'win32' });
  a.mon.setWanted(['mem']);
  await flush();
  assert.deepEqual(a.sent[0].value, { used: 12 * GB, total: 16 * GB, pct: 75 });
  a.mon.dispose();
  const b = setup({ platform: 'darwin', si: { mem: async () => ({ total: 16 * GB, available: 12 * GB }) } });
  b.mon.setWanted(['mem']);
  await flush();
  assert.deepEqual(b.sent[0].value, { used: 4 * GB, total: 16 * GB, pct: 25 });
  b.mon.dispose();
});

test('수집기: 2번 실패로는 안내 안 함, 3번 연속이면 ok:false, 다시 성공하면 ok:true', async () => {
  let fail = true;
  const { mon, sent, timers } = setup({ si: { processes: async () => {
    if (fail) throw new Error('powershell 지연');
    return { list: [{ name: 'a', cpu: 3, memRss: 1 }] };
  } } });
  mon.setWanted(['proc']);
  await flush();
  timers.fire(5000);
  await flush();
  assert.equal(sent.length, 0);
  timers.fire(5000);
  await flush();
  assert.deepEqual(sent.map((s) => [s.metric, s.ok]), [['proc', false]]);
  fail = false;
  timers.fire(5000);
  await flush();
  assert.deepEqual(sent.map((s) => [s.metric, s.ok]), [['proc', false], ['proc', true]]);
  mon.dispose();
});

test('수집기: 지원 안 함(null)은 바로 ok:false', async () => {
  const { mon, sent } = setup({ si: { cpuTemperature: async () => ({ main: null, cores: [], max: null }) } });
  mon.setWanted(['temp']);
  await flush();
  assert.deepEqual(sent.map((s) => [s.metric, s.ok]), [['temp', false]]);
  mon.dispose();
});

test('수집기: setWanted([]) 면 모든 타이머 해제, 모르는 항목은 무시', async () => {
  const { mon, timers } = setup({ si: { fsSize: async () => [] } });
  mon.setWanted(['cpu', 'mem', 'disk', 'rocket']);
  assert.equal(timers.active.size, 3);
  mon.setWanted([]);
  assert.equal(timers.active.size, 0);
  await flush();
});

test('수집기: Windows 에서도 상시 PowerShell 을 켜지 않음(여러 줄 명령이 멈춤)', async () => {
  const { mon, calls } = setup({ platform: 'win32', si: { fsSize: async () => [], processes: async () => ({ list: [] }) } });
  mon.setWanted(['cpu', 'disk', 'proc']);
  mon.setWanted(['cpu']);
  assert.equal(calls.powerShellStart, 0);
  assert.equal(calls.powerShellRelease, 0);
  mon.dispose();
  await flush();
});

test('수집기: 끝나지 않는 읽기는 시간 초과로 실패 처리하고 다음 회차를 다시 읽음', async () => {
  let calls = 0;
  const { mon, sent, timers } = setup({ si: { processes: () => {
    calls++;
    return new Promise(() => {}); // 영원히 안 끝남
  } } });
  mon.setWanted(['proc']);
  await flush();
  assert.equal(calls, 1);
  for (let i = 0; i < 3; i++) {
    timers.fireTimeouts(); // 이번 읽기 시간 초과
    await flush();
    timers.fire(5000);
    await flush();
  }
  assert.equal(calls, 4); // 매 회차 다시 읽음(멈춘 읽기가 막지 않음)
  assert.deepEqual(sent.map((x) => [x.metric, x.ok]), [['proc', false]]); // 3번 연속 실패
  mon.dispose();
});

test('수집기: 구독을 끊은 뒤 도착한 결과는 보내지 않음', async () => {
  const pending = deferred();
  const { mon, sent } = setup({ si: { fsSize: () => pending.p } });
  mon.setWanted(['disk']);
  mon.setWanted([]);
  pending.resolve([{ fs: 'C:', type: 'NTFS', mount: 'C:', size: 400 * GB, used: 300 * GB }]);
  await flush();
  assert.equal(sent.length, 0);
});
