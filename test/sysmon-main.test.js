import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cpuUsage, memUsage, pickNet, pickDisks, pickProcs, pickGpus, pickTemp,
  parseNetshSubinterfaces, sumCounters, counterRates, parseNvidiaSmi, parseLogicalDisks,
} from '../src/main/logic/sysmon-pick.js';
import { createSystemMonitor, FOLLOWUP_MS, IFACE_WAIT_MS, GPU_LIST_RETRY_MS } from '../src/main/sysmon.js';
import { INTERVAL_MS } from '../src/shared/sysmon.js';

const GB = 2 ** 30;
const MB = 2 ** 20;
const core = (busy, idle) => ({ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } });

test('cpuUsage: 코어별·전체 사용률, 이전 값이 없거나 코어 수가 다르면 null', () => {
  const a = [core(100, 100), core(100, 100)];
  const b = [core(150, 150), core(200, 100)]; // 1번 코어 50%, 2번 코어 100%
  assert.deepEqual(cpuUsage(a, b), { total: 75, cores: [50, 100] });
  assert.equal(cpuUsage(null, b), null);
  assert.equal(cpuUsage(a, [core(1, 1)]), null);
  assert.equal(cpuUsage(a, a), null); // 시간이 안 흘렀으면 0% 를 지어내지 않고 null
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
  // 기본 개수는 칸이 크면 채울 수 있게 20개(칸이 줄 수를 정한다)
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `p${i}`, cpu: i, memRss: 1 }));
  assert.equal(pickProcs(many).length, 20);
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
    fireTimeout: (ms) => {
      for (const [id, t] of [...timeouts]) {
        if (t.ms !== ms) continue;
        timeouts.delete(id);
        t.fn();
      }
    },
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

function setup({ si = {}, os = {}, platform = 'linux', exec = async () => { throw new Error('exec 없음'); }, now } = {}) {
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
  const mon = createSystemMonitor({ si: fakeSi, os: fakeOs, platform, send: (s) => sent.push(s), timers, exec, ...(now ? { now } : {}) });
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
  timers.fire(INTERVAL_MS.net); // 아직 첫 읽기가 안 끝남 → 건너뜀
  await flush();
  assert.equal(netCalls, 1);
  pending.resolve([{ iface: 'eth0', rx_sec: 1, tx_sec: 1 }]);
  await flush();
  pending = deferred();
  timers.fire(INTERVAL_MS.net);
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
  timers.fire(INTERVAL_MS.net);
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
  timers.fire(INTERVAL_MS.proc);
  await flush();
  assert.equal(sent.length, 0);
  timers.fire(INTERVAL_MS.proc);
  await flush();
  assert.deepEqual(sent.map((s) => [s.metric, s.ok]), [['proc', false]]);
  fail = false;
  timers.fire(INTERVAL_MS.proc);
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

test('수집기: 끝나지 않는 읽기는 시간 초과부터 회차마다 실패로 세되, 끝날 때까지 새로 띄우지 않음(멈춘 PowerShell 이 쌓이지 않게)', async () => {
  let calls = 0;
  let pending = deferred();
  const { mon, sent, timers } = setup({ si: { processes: () => {
    calls++;
    return pending.p;
  } } });
  mon.setWanted(['proc']);
  await flush();
  assert.equal(calls, 1);
  timers.fireTimeouts(); // 시간 초과 → 실패 1
  await flush();
  timers.fire(INTERVAL_MS.proc); // 아직 안 끝남 → 실패 2(새로 띄우지 않음)
  await flush();
  assert.equal(sent.length, 0);
  timers.fire(INTERVAL_MS.proc); // 실패 3 → 못 읽음
  await flush();
  assert.equal(calls, 1, '멈춘 읽기가 끝나기 전에는 다시 띄우지 않음');
  assert.deepEqual(sent.map((x) => [x.metric, x.ok]), [['proc', false]]);
  pending.resolve({ list: [{ name: 'late', cpu: 1, memRss: 1 }] }); // 늦게 끝난 결과는 버림
  await flush();
  pending = deferred();
  timers.fire(INTERVAL_MS.proc); // 끝났으니 다시 읽음
  await flush();
  pending.resolve({ list: [{ name: 'a', cpu: 3, memRss: 1 }] });
  await flush();
  assert.equal(calls, 2);
  assert.deepEqual(sent.map((x) => [x.metric, x.ok]), [['proc', false], ['proc', true]]);
  assert.equal(sent[1].value[0].name, 'a');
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

// ── Windows 가벼운 읽기: PowerShell 을 띄우지 않는 netsh · nvidia-smi ──

/** netsh interface ipv4|ipv6 show subinterfaces 모양의 출력(머리줄 한국어 그대로) */
const netsh = (rows) => [
  '',
  '       MTU  MediaSenseState      바이트 인     바이트 아웃  인터페이스',
  '----------  ---------------  ------------  ------------  -------------',
  ...rows.map(([name, rx, tx]) => `      1500                1  ${String(rx).padStart(12)}  ${String(tx).padStart(12)}  ${name}`),
  '',
].join('\r\n');

test('parseNetshSubinterfaces: 머리줄 빼고 인터페이스별 누적 바이트(이름의 공백·한글 유지)', () => {
  const text = netsh([['Loopback Pseudo-Interface 1', 0, 1724270], ['로컬 영역 연결', 0, 0], ['Wi-Fi', 51911045718, 13552170088], ['로컬 영역 연결* 9', 0, 0]]);
  assert.deepEqual(parseNetshSubinterfaces(text), [
    { iface: 'Loopback Pseudo-Interface 1', rx: 0, tx: 1724270 },
    { iface: '로컬 영역 연결', rx: 0, tx: 0 },
    { iface: 'Wi-Fi', rx: 51911045718, tx: 13552170088 },
    { iface: '로컬 영역 연결* 9', rx: 0, tx: 0 },
  ]);
  assert.deepEqual(parseNetshSubinterfaces(''), []);
  assert.deepEqual(parseNetshSubinterfaces(undefined), []);
});

test('counterRates: IPv4·IPv6 를 합친 누적값 차이 ÷ 초, 처음 보이거나 줄어든(초기화된) 값은 0', () => {
  const prev = sumCounters([{ iface: 'Wi-Fi', rx: 1000, tx: 100 }], [{ iface: 'Wi-Fi', rx: 10, tx: 0 }, { iface: 'eth', rx: 500, tx: 500 }]);
  const cur = sumCounters([{ iface: 'Wi-Fi', rx: 3000, tx: 300 }], [{ iface: 'Wi-Fi', rx: 30, tx: 20 }, { iface: 'eth', rx: 100, tx: 900 }, { iface: 'new', rx: 9e9, tx: 9e9 }]);
  assert.deepEqual(counterRates(prev, cur, 2), [
    { iface: 'Wi-Fi', rx_sec: 1010, tx_sec: 110 },
    { iface: 'eth', rx_sec: 0, tx_sec: 200 },
    { iface: 'new', rx_sec: 0, tx_sec: 0 },
  ]);
  assert.deepEqual(counterRates(prev, cur, 0).map((r) => [r.rx_sec, r.tx_sec]), [[0, 0], [0, 0], [0, 0]]);
});

test('parseNvidiaSmi: 줄마다 이름·사용률·메모리(MB), 못 읽는 값([N/A])은 null', () => {
  assert.deepEqual(parseNvidiaSmi('NVIDIA GeForce RTX 2050, 37, 512, 4096\r\nTesla T4, [N/A], [N/A], 15360\r\n'), [
    { name: 'NVIDIA GeForce RTX 2050', util: 37, memUsed: 512, memTotal: 4096 },
    { name: 'Tesla T4', util: null, memUsed: null, memTotal: 15360 },
  ]);
  assert.deepEqual(parseNvidiaSmi(''), []);
  assert.deepEqual(parseNvidiaSmi(undefined), []);
});

test('수집기(Windows): 네트워크는 PowerShell 없이 netsh 한 번(IPv4·IPv6 를 표준 입력으로)으로 읽고, 내부·가상은 빼고 속도를 직접 계산', async () => {
  let t = 1_000_000;
  // 실제 출력처럼 'netsh>' 프롬프트 뒤에 IPv4 표, 그다음 IPv6 표
  const outs = [
    ['netsh>', netsh([['Wi-Fi', 1000, 100], ['로컬 영역 연결', 0, 0], ['Loopback Pseudo-Interface 1', 0, 500]]),
      'netsh>', netsh([['Wi-Fi', 0, 0]]), 'netsh>'].join('\r\n'),
    ['netsh>', netsh([['Wi-Fi', 5000, 900], ['로컬 영역 연결', 4000, 4000], ['Loopback Pseudo-Interface 1', 0, 9000]]),
      'netsh>', netsh([['Wi-Fi', 1000, 100]]), 'netsh>'].join('\r\n'),
  ];
  const execCalls = [];
  const { mon, sent, timers } = setup({
    platform: 'win32',
    now: () => t,
    si: {
      networkStats: async () => {
        throw new Error('Windows 에서 networkStats 를 부르면 안 됨(인터페이스마다 PowerShell)');
      },
      networkInterfaces: async () => [
        { iface: 'Wi-Fi', internal: false, virtual: false },
        { iface: '로컬 영역 연결', internal: false, virtual: true },
        { iface: 'Loopback Pseudo-Interface 1', internal: true, virtual: false },
      ],
    },
    exec: async (file, args, input) => {
      execCalls.push([file, args.length, input]);
      return outs.shift();
    },
  });
  mon.setWanted(['net']);
  await flush();
  assert.equal(sent.length, 0, '첫 읽기는 기준값');
  t += 2000;
  timers.fire(INTERVAL_MS.net);
  await flush();
  assert.deepEqual(sent.map((x) => [x.metric, x.ok, x.value]), [['net', true, { rx: 2500, tx: 450 }]]);
  const script = 'interface ipv4 show subinterfaces\r\ninterface ipv6 show subinterfaces\r\nexit\r\n';
  assert.deepEqual(execCalls, [['netsh', 0, script], ['netsh', 0, script]]); // 회차마다 프로세스 하나
  mon.dispose();
});

test('수집기(Windows): GPU 목록은 처음 한 번만 읽고, NVIDIA 사용률·메모리는 매번 nvidia-smi 로(실패하면 옛 값 대신 null)', async () => {
  let graphicsCalls = 0;
  const smi = ['NVIDIA GeForce RTX 2050, 37, 512, 4096', 'NVIDIA GeForce RTX 2050, 5, 256, 4096'];
  const execCalls = [];
  const { mon, sent, timers } = setup({
    platform: 'win32',
    si: {
      graphics: async () => {
        graphicsCalls++;
        return { controllers: [
          { vendor: 'Intel Corporation', model: 'Intel(R) Iris(R) Xe Graphics', vram: 128 },
          { vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 2050', vram: 4096, utilizationGpu: 99, memoryUsed: 999, memoryTotal: 4096 },
        ] };
      },
    },
    exec: async (file) => {
      execCalls.push(file);
      if (!smi.length) throw new Error('nvidia-smi 실패');
      return smi.shift();
    },
  });
  const rows = () => sent.map((x) => x.value.map((g) => [g.model, g.util, g.memUsed, g.memTotal]));
  const intel = ['Intel(R) Iris(R) Xe Graphics', null, null, null];
  mon.setWanted(['gpu']);
  await flush();
  timers.fire(INTERVAL_MS.gpu);
  await flush();
  mon.setWanted([]);
  mon.setWanted(['gpu']); // 다시 구독해도 목록은 다시 읽지 않음
  await flush();
  assert.equal(graphicsCalls, 1);
  assert.deepEqual(execCalls, ['nvidia-smi', 'nvidia-smi', 'nvidia-smi']);
  assert.deepEqual(rows(), [
    [intel, ['NVIDIA GeForce RTX 2050', 37, 512 * MB, 4096 * MB]],
    [intel, ['NVIDIA GeForce RTX 2050', 5, 256 * MB, 4096 * MB]],
    [intel, ['NVIDIA GeForce RTX 2050', null, null, 4096 * MB]],
  ]);
  mon.dispose();
});

test('수집기(Windows): NVIDIA 카드가 없으면 nvidia-smi 를 띄우지 않음', async () => {
  const execCalls = [];
  const { mon, sent } = setup({
    platform: 'win32',
    si: { graphics: async () => ({ controllers: [{ vendor: 'Intel Corporation', model: 'Intel(R) UHD Graphics', vram: 128 }] }) },
    exec: async (file) => {
      execCalls.push(file);
      return '';
    },
  });
  mon.setWanted(['gpu']);
  await flush();
  assert.deepEqual(execCalls, []);
  assert.deepEqual(sent.map((x) => x.value.map((g) => [g.model, g.util])), [[['Intel(R) UHD Graphics', null]]]);
  mon.dispose();
});

test('수집기(Linux·macOS): 인터페이스 목록을 한 번 읽어 그 이름만 networkStats 에 넘김("*" 는 매번 목록을 다시 읽어 무거움)', async () => {
  const args = [];
  let ifaceCalls = 0;
  const { mon, timers } = setup({ si: {
    networkInterfaces: async () => {
      ifaceCalls++;
      return [
        { iface: 'eth0', internal: false, virtual: false },
        { iface: 'lo', internal: true, virtual: false },
        { iface: 'docker0', internal: false, virtual: true },
        { iface: 'wlan0', internal: false, virtual: false },
      ];
    },
    networkStats: async (a) => {
      args.push(a);
      return [];
    },
  } });
  mon.setWanted(['net']);
  await flush();
  timers.fire(INTERVAL_MS.net);
  await flush();
  assert.deepEqual(args, ['eth0,wlan0', 'eth0,wlan0']);
  assert.equal(ifaceCalls, 1);
  mon.dispose();
});

test('수집기(Linux·macOS): 새로 꽂은 인터페이스도 잡히게 목록은 60초마다 다시 읽음', async () => {
  let t = 0;
  let list = [{ iface: 'eth0', internal: false, virtual: false }];
  const args = [];
  const { mon, timers } = setup({
    now: () => t,
    si: {
      networkInterfaces: async () => list,
      networkStats: async (a) => {
        args.push(a);
        return [];
      },
    },
  });
  mon.setWanted(['net']);
  await flush();
  list = [...list, { iface: 'usb0', internal: false, virtual: false }];
  t += 30_000;
  timers.fire(INTERVAL_MS.net);
  await flush();
  t += 31_000;
  timers.fire(INTERVAL_MS.net);
  await flush();
  assert.deepEqual(args, ['eth0', 'eth0', 'eth0,usb0']);
  mon.dispose();
});

test('수집기: 첫 읽기가 기준값이면 1초 뒤 한 번 더 읽어 첫 값을 빨리 보냄(주기를 기다리지 않음), 구독을 끊으면 취소', async () => {
  const { mon, sent, timers } = setup({ si: { networkStats: async () => [{ iface: 'eth0', rx_sec: 300, tx_sec: 30 }] } });
  mon.setWanted(['net']);
  await flush();
  assert.equal(sent.length, 0);
  timers.fireTimeout(FOLLOWUP_MS);
  await flush();
  assert.deepEqual(sent.map((x) => [x.metric, x.value]), [['net', { rx: 300, tx: 30 }]]);
  // 한 번만: 그 뒤로는 주기대로
  assert.equal([...timers.timeouts.values()].filter((x) => x.ms === FOLLOWUP_MS).length, 0);
  mon.setWanted([]);
  mon.setWanted(['net']);
  await flush();
  mon.setWanted([]);
  timers.fireTimeout(FOLLOWUP_MS);
  await flush();
  assert.equal(sent.length, 1, '끊은 뒤에는 다시 읽지 않음');
  assert.equal(FOLLOWUP_MS, 1000);
});

// ── 최종 검토 수정 ──

test('수집기: CPU 는 구독 직후 다시 읽기와 1초 주기가 겹쳐도 시간이 안 흐른 0% 를 보내지 않음', async () => {
  const snaps = [[core(0, 0)], [core(30, 70)], [core(30, 70)], [core(60, 140)]];
  const { mon, sent, timers } = setup({ os: { cpus: () => snaps.shift() } });
  mon.setWanted(['cpu']);
  await flush();
  timers.fire(INTERVAL_MS.cpu);
  await flush();
  timers.fireTimeout(FOLLOWUP_MS); // 주기가 1초 이하인 항목은 다시 읽기를 걸지 않음
  await flush();
  timers.fire(INTERVAL_MS.cpu); // 같은 스냅숏(시간이 안 흐름) → 보내지 않고 기준값 유지
  await flush();
  timers.fire(INTERVAL_MS.cpu);
  await flush();
  assert.deepEqual(sent.map((s) => s.value.total), [30, 30]);
  mon.dispose();
});

test('수집기: 디스크·프로세스가 빈 결과면(라이브러리는 실패를 빈 목록으로 알림) 일시 실패로 세어 바로 못 읽음을 띄우지 않음', async () => {
  const disks = [[], [{ fs: 'C:', type: 'NTFS', mount: 'C:', size: 400 * GB, used: 100 * GB }]];
  const procs = [{ list: [] }, { list: [] }, { list: [{ name: 'a', cpu: 2, memRss: 1 }] }];
  const { mon, sent, timers } = setup({ si: { fsSize: async () => disks.shift(), processes: async () => procs.shift() } });
  mon.setWanted(['disk', 'proc']);
  await flush();
  timers.fire(INTERVAL_MS.proc);
  await flush();
  assert.deepEqual(sent, [], '빈 결과 한두 번으로는 못 읽음이 아님');
  timers.fire(INTERVAL_MS.disk);
  timers.fire(INTERVAL_MS.proc);
  await flush();
  assert.deepEqual(sent.map((s) => [s.metric, s.ok]).sort(), [['disk', true], ['proc', true]]);
  mon.dispose();
});

test('수집기: 한 번 읽혔던 항목이 null 이면(온도 질의 실패) 일시 실패로 세고, 3번 연속일 때만 못 읽음', async () => {
  const temps = [{ main: 50, cores: [], max: 60 }, { main: null, cores: [] }, { main: null, cores: [] }, { main: null, cores: [] }];
  const { mon, sent, timers } = setup({ si: { cpuTemperature: async () => temps.shift() } });
  mon.setWanted(['temp']);
  await flush();
  timers.fire(INTERVAL_MS.temp);
  await flush();
  timers.fire(INTERVAL_MS.temp);
  await flush();
  assert.deepEqual(sent.map((s) => [s.metric, s.ok]), [['temp', true]]);
  timers.fire(INTERVAL_MS.temp);
  await flush();
  assert.deepEqual(sent.map((s) => [s.metric, s.ok]), [['temp', true], ['temp', false]]);
  mon.dispose();
});

test('수집기: GPU 목록이 비면 저장하지 않고 다시 읽음, 3번 연속 비면 못 읽음 후 10분 동안은 다시 읽지 않음', async () => {
  let t = 0;
  let graphicsCalls = 0;
  const lists = [[], [{ vendor: 'Intel', model: 'Intel UHD', vram: 128 }]];
  const a = setup({ platform: 'win32', now: () => t, si: { graphics: async () => {
    graphicsCalls++;
    return { controllers: lists.shift() };
  } } });
  a.mon.setWanted(['gpu']);
  await flush();
  assert.deepEqual(a.sent, [], '빈 목록 한 번은 일시 실패');
  a.timers.fire(INTERVAL_MS.gpu);
  await flush();
  assert.deepEqual(a.sent.map((s) => [s.metric, s.ok]), [['gpu', true]]);
  assert.equal(graphicsCalls, 2);
  a.mon.dispose();

  graphicsCalls = 0;
  const b = setup({ platform: 'win32', now: () => t, si: { graphics: async () => {
    graphicsCalls++;
    return { controllers: [] };
  } } });
  b.mon.setWanted(['gpu']);
  await flush();
  for (let i = 0; i < 3; i++) {
    b.timers.fire(INTERVAL_MS.gpu);
    await flush();
  }
  assert.equal(graphicsCalls, 3, '3번 연속 빈 뒤로는 무거운 목록 읽기를 멈춤');
  assert.deepEqual(b.sent.map((s) => s.ok), [false, false]);
  t += GPU_LIST_RETRY_MS + 1;
  b.timers.fire(INTERVAL_MS.gpu);
  await flush();
  assert.equal(graphicsCalls, 4, '10분 뒤 다시 확인');
  b.mon.dispose();
});

test('수집기(Linux·macOS): GPU 목록도 한 번만 읽고(라이브러리가 nvidia-smi 를 동기로 불러 앱이 멈춤) NVIDIA 사용률은 nvidia-smi 를 비동기로', async () => {
  let graphicsCalls = 0;
  const execCalls = [];
  const { mon, sent, timers } = setup({
    platform: 'linux',
    si: { graphics: async () => {
      graphicsCalls++;
      return { controllers: [{ vendor: 'NVIDIA Corporation', model: 'GeForce RTX 3060', vram: 12288, utilizationGpu: 1 }] };
    } },
    exec: async (file, args) => {
      execCalls.push([file, args.length]);
      return 'NVIDIA GeForce RTX 3060, 42, 1024, 12288';
    },
  });
  mon.setWanted(['gpu']);
  await flush();
  timers.fire(INTERVAL_MS.gpu);
  await flush();
  timers.fire(INTERVAL_MS.gpu);
  await flush();
  assert.equal(graphicsCalls, 1);
  assert.deepEqual(execCalls.map((c) => c[0]), ['nvidia-smi', 'nvidia-smi', 'nvidia-smi']);
  assert.deepEqual(sent.map((s) => s.value[0].util), [42, 42, 42]);
  mon.dispose();
});

test('수집기(Windows): 인터페이스 목록 읽기가 멈춰도 네트워크 속도는 계속 보냄(목록 없이 loopback 만 뺌)', async () => {
  let t = 1_000_000;
  const outs = [netsh([['Wi-Fi', 1000, 100]]), netsh([['Wi-Fi', 5000, 900]])];
  const { mon, sent, timers } = setup({
    platform: 'win32',
    now: () => t,
    si: { networkInterfaces: () => new Promise(() => {}) },
    exec: async () => outs.shift(),
  });
  mon.setWanted(['net']);
  await flush();
  timers.fireTimeout(IFACE_WAIT_MS); // 목록을 기다리는 시간이 지남 → 목록 없이 진행
  await flush();
  t += 2000;
  timers.fire(INTERVAL_MS.net);
  await flush();
  assert.deepEqual(sent.map((s) => [s.metric, s.ok, s.value]), [['net', true, { rx: 2000, tx: 400 }]]);
  mon.dispose();
});

test('수집기(Windows): netsh 에 새 인터페이스(WSL 의 vEthernet 등)가 보이면 목록을 다시 읽어 가상 어댑터를 뺌', async () => {
  let t = 1_000_000;
  let ifaceCalls = 0;
  const outs = [
    netsh([['Wi-Fi', 1000, 100]]),
    netsh([['Wi-Fi', 2000, 200], ['vEthernet (WSL)', 0, 0]]),
    netsh([['Wi-Fi', 3000, 300], ['vEthernet (WSL)', 9000, 9000]]),
  ];
  const { mon, sent, timers } = setup({
    platform: 'win32',
    now: () => t,
    si: { networkInterfaces: async () => {
      ifaceCalls++;
      const wifi = { iface: 'Wi-Fi', internal: false, virtual: false };
      return ifaceCalls === 1 ? [wifi] : [wifi, { iface: 'vEthernet (WSL)', internal: false, virtual: true }];
    } },
    exec: async () => outs.shift(),
  });
  mon.setWanted(['net']);
  await flush();
  for (let i = 0; i < 2; i++) {
    t += 1000;
    timers.fire(INTERVAL_MS.net);
    await flush();
  }
  assert.deepEqual(sent.map((s) => s.value), [{ rx: 1000, tx: 100 }, { rx: 1000, tx: 100 }]);
  assert.equal(ifaceCalls, 2, '새 이름이 보인 한 번만 다시 읽음');
  mon.dispose();
});

test('parseLogicalDisks: 드라이브·파일시스템·크기·남은 공간(탭 구분) → fsSize 모양', () => {
  assert.deepEqual(parseLogicalDisks('C:\tNTFS\t500\t100\r\nD:\tNTFS\t\t\r\n\r\n'), [
    { fs: 'C:', type: 'NTFS', mount: 'C:', size: 500, used: 400, available: 100 },
  ]);
  assert.deepEqual(parseLogicalDisks(''), []);
});

test('수집기(Windows): 디스크는 로컬 고정 드라이브만 직접 질의(DriveType=3) — 네트워크 드라이브는 건드리지도 않음', async () => {
  const cmds = [];
  const { mon, sent } = setup({
    platform: 'win32',
    si: { fsSize: async () => {
      throw new Error('Windows 에서 fsSize 를 부르면 안 됨(네트워크 드라이브까지 질의)');
    } },
    exec: async (file, args) => {
      const i = args.indexOf('-EncodedCommand');
      cmds.push([file, Buffer.from(args[i + 1], 'base64').toString('utf16le')]);
      return `C:\tNTFS\t${400 * GB}\t${100 * GB}\r\n`;
    },
  });
  mon.setWanted(['disk']);
  await flush();
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0][0], 'powershell');
  assert.match(cmds[0][1], /Win32_LogicalDisk/);
  assert.match(cmds[0][1], /DriveType\s*=\s*3/);
  assert.deepEqual(sent.map((s) => s.value), [[{ mount: 'C:', used: 300 * GB, size: 400 * GB, pct: 75 }]]);
  mon.dispose();
});

test('pickDisks: 같은 저장 공간을 나눠 쓰는 볼륨(macOS APFS, btrfs 하위 볼륨)은 한 줄, 사용 = 전체 − 남은 공간', () => {
  const mac = [
    { fs: '/dev/disk3s1s1', type: 'apfs', mount: '/', size: 494 * GB, used: 11 * GB, available: 200 * GB },
    { fs: '/dev/disk3s6', type: 'apfs', mount: '/System/Volumes/VM', size: 494 * GB, used: 2 * GB, available: 200 * GB },
    { fs: '/dev/disk3s2', type: 'apfs', mount: '/System/Volumes/Preboot', size: 494 * GB, used: 6 * GB, available: 200 * GB },
    { fs: '/dev/disk3s5', type: 'apfs', mount: '/System/Volumes/Data', size: 494 * GB, used: 275 * GB, available: 200 * GB },
    { fs: '/dev/disk1s2', type: 'apfs', mount: '/System/Volumes/xarts', size: 0.5 * GB, used: 0, available: 0.4 * GB },
    { fs: '/dev/disk5s1', type: 'apfs', mount: '/Volumes/Backup', size: 1000 * GB, used: 100 * GB, available: 900 * GB },
  ];
  assert.deepEqual(pickDisks(mac), [
    { mount: '/', used: 294 * GB, size: 494 * GB, pct: 59.5 },
    { mount: '/Volumes/Backup', used: 100 * GB, size: 1000 * GB, pct: 10 },
  ]);
  const btrfs = [
    { fs: '/dev/nvme0n1p3', type: 'btrfs', mount: '/home', size: 950 * GB, used: 400 * GB, available: 500 * GB },
    { fs: '/dev/nvme0n1p3', type: 'btrfs', mount: '/', size: 950 * GB, used: 400 * GB, available: 500 * GB },
  ];
  assert.deepEqual(pickDisks(btrfs), [{ mount: '/', used: 450 * GB, size: 950 * GB, pct: 47.4 }]);
});
