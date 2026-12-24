// 시스템 상태 수집기: 렌더러가 원하는 항목만 항목별 주기로 읽어 표본을 보낸다.
// 표본: { metric, ok: true, at, value } 또는 { metric, ok: false, at }(못 읽음).
import { execFile } from 'node:child_process';
import { METRICS, INTERVAL_MS } from '../shared/sysmon.js';
import {
  cpuUsage, memUsage, pickNet, pickDisks, pickProcs, pickGpus, pickTemp,
  parseNetshSubinterfaces, sumCounters, counterRates, parseNvidiaSmi,
} from './logic/sysmon-pick.js';

// systeminformation 의 상시 PowerShell(powerShellStart)은 쓰지 않는다: 여러 줄 명령(processes 등)이 표준 입력 모드에서
// 끝나지 않아 읽기가 영원히 멈췄다(5.33.40, Windows 11 에서 확인). 매번 PowerShell 을 띄우는 기본 방식을 쓴다.
// 그래서 Windows 에서 자주 읽는 네트워크·GPU 는 라이브러리 대신 가벼운 기본 명령(netsh · nvidia-smi)으로 읽는다:
// networkStats('*') 는 1회 ≈6 CPU초(인터페이스 목록 재조회 + 인터페이스마다 PowerShell), graphics() 는 ≈7 CPU초였다.
// 끝나지 않는 읽기가 그 항목을 영원히 막지 않도록 이 시간이 지나면 실패로 본다.
const READ_TIMEOUT_MS = 30000;
const EXEC_TIMEOUT_MS = 10000;
const IFACE_REFRESH_MS = 60000; // Linux·macOS: 새로 꽂은 인터페이스를 잡으려고 목록을 다시 읽는 간격
// 첫 읽기가 기준값만 잡았으면(네트워크·프로세스·CPU) 주기를 기다리지 않고 이만큼 뒤에 한 번 더 읽어 첫 값을 빨리 보낸다.
export const FOLLOWUP_MS = 1000;
const orNull = (list) => (list.length ? list : null);

/** 명령을 셸 없이 실행해 표준 출력을 돌려준다(창 없이, 시간 제한). input 은 표준 입력으로 보낸다. */
function defaultExec(file, args, input = '') {
  return new Promise((resolve, reject) => {
    const cp = execFile(file, args, { windowsHide: true, timeout: EXEC_TIMEOUT_MS, maxBuffer: 1 << 20 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    cp.stdin?.on('error', () => {}); // 입력을 다 읽기 전에 끝나는 명령
    cp.stdin?.end(input);
  });
}

// netsh 를 한 번만 띄워 IPv4·IPv6 표를 함께 받는다(표준 입력의 명령을 차례로 실행).
const NETSH_SCRIPT = 'interface ipv4 show subinterfaces\r\ninterface ipv6 show subinterfaces\r\nexit\r\n';
const SMI_ARGS = ['--query-gpu=name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'];
// PATH(보통 System32)에 없으면 드라이버 설치 위치
const SMI_CANDIDATES = ['nvidia-smi', `${process.env.ProgramW6432 || 'C:\\Program Files'}\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe`];
const isNvidia = (c) => /nvidia/i.test(`${c?.vendor ?? ''} ${c?.model ?? ''}`);

/**
 * 읽기 함수: undefined = 이번엔 보낼 것 없음(기준값만 잡음), null = 이 컴퓨터에서는 못 읽음, 예외 = 일시적 실패.
 * reset() 은 구독을 새로 시작할 때 부른다(숨어 있던 동안의 평균이 첫 값으로 나가지 않게).
 */
export function makeReaders({ si, os, platform, exec = defaultExec, now = Date.now }) {
  let cpuPrev = null;
  let netFresh = true;
  let netPrev = null;
  let ifacesP = null;
  let ifacesAt = 0;
  let gpuListP = null;
  let smiPath = null;
  const ifaces = () => {
    if (!ifacesP) ifacesAt = now();
    ifacesP ??= Promise.resolve()
      .then(() => si.networkInterfaces())
      .catch(() => {
        ifacesP = null; // 다음에 다시 시도
        return null;
      });
    return ifacesP;
  };

  // Windows 네트워크: netsh 의 인터페이스별 누적 바이트(IPv4 + IPv6) 차이로 속도를 직접 계산한다.
  // IPv6 를 끈 컴퓨터에서는 그 표 대신 안내문이 나와 숫자 줄이 없을 뿐이다.
  const readNetWindows = async () => {
    const [out, info] = await Promise.all([exec('netsh', [], NETSH_SCRIPT), ifaces()]);
    const cur = sumCounters(parseNetshSubinterfaces(out));
    const at = now();
    const prev = netPrev;
    netPrev = { at, cur };
    if (!prev) return undefined; // 첫 값은 기준값
    return pickNet(counterRates(prev.cur, cur, (at - prev.at) / 1000), info);
  };
  // 그 밖: 인터페이스 목록은 한 번만 읽고 그 이름만 넘긴다('*' 는 매번 목록을 다시 읽는다).
  const readNetLib = async () => {
    if (ifacesP && now() - ifacesAt > IFACE_REFRESH_MS) ifacesP = null;
    const info = await ifaces();
    const names = Array.isArray(info) ? info.filter((i) => !i.internal && !i.virtual).map((i) => i.iface) : [];
    const stats = await si.networkStats(names.length ? names.join(',') : '*');
    if (netFresh) {
      netFresh = false; // 첫 값은 직전 호출 이후의 평균이라 버린다
      return undefined;
    }
    return pickNet(stats, info);
  };

  // Windows GPU: 카드 목록(무거움)은 처음 한 번만, NVIDIA 사용률·메모리는 매번 nvidia-smi 로.
  const gpuList = () => {
    gpuListP ??= Promise.resolve()
      .then(() => si.graphics())
      .then((g) => g?.controllers ?? [])
      .catch((e) => {
        gpuListP = null; // 다음에 다시 시도
        throw e;
      });
    return gpuListP;
  };
  const readSmi = async () => {
    for (const file of smiPath ? [smiPath] : SMI_CANDIDATES) {
      try {
        const out = await exec(file, SMI_ARGS);
        smiPath = file;
        return parseNvidiaSmi(out);
      } catch {
        // 다음 후보(한 번 찾은 뒤의 실패는 이번 회차만 못 읽음)
      }
    }
    return [];
  };
  const readGpuWindows = async () => {
    const list = await gpuList();
    const smi = list.some(isNvidia) ? await readSmi() : [];
    let k = 0;
    const merged = list.map((c) => {
      // 목록을 읽을 때의 사용률이 옛 값으로 남지 않게 매번 덮어쓴다.
      if (!isNvidia(c)) return { ...c, utilizationGpu: undefined, memoryUsed: undefined };
      const s = smi[k++];
      return { ...c, utilizationGpu: s?.util ?? null, memoryUsed: s?.memUsed ?? null, memoryTotal: s?.memTotal ?? c.memoryTotal ?? null };
    });
    return orNull(pickGpus(merged));
  };

  return {
    cpu: {
      reset: () => {
        cpuPrev = null;
      },
      read: async () => {
        const cur = os.cpus();
        const r = cpuUsage(cpuPrev, cur);
        cpuPrev = cur;
        return r ?? undefined;
      },
    },
    mem: {
      // macOS 의 os.freemem() 은 캐시를 사용 중으로 세므로 si.mem() 의 available 을 쓴다.
      read: async () => {
        if (platform !== 'darwin') return memUsage(os.totalmem(), os.freemem());
        const m = await si.mem();
        return memUsage(m.total, m.available);
      },
    },
    net: {
      reset: () => {
        netFresh = true;
        netPrev = null;
      },
      read: platform === 'win32' ? readNetWindows : readNetLib,
    },
    disk: { read: async () => orNull(pickDisks(await si.fsSize())) },
    // Windows 에서도 si.processes() 를 쓴다. 더 가벼운 길을 재 봤지만 정확하지 않거나 효과가 없었다(관리자 권한 없이):
    // Get-Process 는 Defender·System·svchost 등 수백 개의 CPU 시간을 못 읽고, 칸을 줄인 WMI 질의는 비용이 같았으며
    // (1.6 대 1.7 CPU초), typeperf 는 읽는 사이 목록이 바뀌어 값이 다른 프로세스 칸으로 밀렸다.
    proc: { read: async () => orNull(pickProcs((await si.processes())?.list)) },
    gpu: { read: platform === 'win32' ? readGpuWindows : async () => orNull(pickGpus((await si.graphics())?.controllers)) },
    temp: { read: async () => pickTemp(await si.cpuTemperature()) },
  };
}

export function createSystemMonitor({
  si, os, platform, send,
  timers = {
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  },
  failLimit = 3,
  readTimeoutMs = READ_TIMEOUT_MS,
  now = Date.now,
  exec = defaultExec,
}) {
  const readers = makeReaders({ si, os, platform, exec, now });
  const subs = new Map(); // metric → { timer, fails }
  const busy = new Set(); // 읽는 중인 항목(겹치는 회차는 건너뛴다)

  function readWithTimeout(metric) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = timers.setTimeout(() => reject(new Error('timeout')), readTimeoutMs);
    });
    return Promise.race([readers[metric].read(), timeout]).finally(() => timers.clearTimeout(timer));
  }

  async function run(metric, sub) {
    if (busy.has(metric)) return;
    busy.add(metric);
    try {
      const value = await readWithTimeout(metric);
      if (subs.get(metric) !== sub) return;
      if (value === undefined) {
        // 기준값만 잡은 첫 읽기: 주기를 기다리지 않고 곧 한 번 더(구독마다 한 번만)
        if (!sub.followed) {
          sub.followed = true;
          sub.follow = timers.setTimeout(() => run(metric, sub), FOLLOWUP_MS);
        }
        return;
      }
      if (value === null) {
        send({ metric, ok: false, at: now() });
        return;
      }
      sub.fails = 0;
      send({ metric, ok: true, at: now(), value });
    } catch {
      // PowerShell 이 가끔 늦는 정도로는 '읽을 수 없음' 을 띄우지 않는다.
      if (subs.get(metric) !== sub) return;
      sub.fails += 1;
      if (sub.fails >= failLimit) send({ metric, ok: false, at: now() });
    } finally {
      busy.delete(metric);
    }
  }

  function setWanted(list) {
    const want = new Set(METRICS.filter((m) => Array.isArray(list) && list.includes(m)));
    for (const [m, sub] of subs) {
      if (want.has(m)) continue;
      timers.clearInterval(sub.timer);
      if (sub.follow) timers.clearTimeout(sub.follow);
      subs.delete(m);
    }
    const started = [];
    for (const m of want) {
      if (subs.has(m)) continue;
      readers[m].reset?.();
      const sub = { timer: null, fails: 0, followed: false, follow: null };
      sub.timer = timers.setInterval(() => run(m, sub), INTERVAL_MS[m]);
      subs.set(m, sub);
      started.push([m, sub]);
    }
    for (const [m, sub] of started) run(m, sub);
  }

  return { setWanted, dispose: () => setWanted([]) };
}
