// 시스템 상태 수집기: 렌더러가 원하는 항목만 항목별 주기로 읽어 표본을 보낸다.
// 표본: { metric, ok: true, at, value } 또는 { metric, ok: false, at }(못 읽음).
import { execFile } from 'node:child_process';
import { METRICS, INTERVAL_MS } from '../shared/sysmon.js';
import {
  cpuUsage, memUsage, pickNet, pickDisks, pickProcs, pickGpus, pickTemp,
  parseNetshSubinterfaces, sumCounters, counterRates, parseNvidiaSmi, parseLogicalDisks, ifaceKey,
} from './logic/sysmon-pick.js';

// systeminformation 의 상시 PowerShell(powerShellStart)은 쓰지 않는다: 여러 줄 명령(processes 등)이 표준 입력 모드에서
// 끝나지 않아 읽기가 영원히 멈췄다(5.33.40, Windows 11 에서 확인). 매번 PowerShell 을 띄우는 기본 방식을 쓴다.
// 그래서 Windows 에서 자주 읽는 네트워크·GPU 는 라이브러리 대신 가벼운 기본 명령(netsh · nvidia-smi)으로 읽는다:
// networkStats('*') 는 1회 ≈6 CPU초(인터페이스 목록 재조회 + 인터페이스마다 PowerShell), graphics() 는 ≈7 CPU초였다.
// 이 시간이 지나도 안 끝난 읽기는 실패로 센다. 라이브러리의 PowerShell 은 시간 제한이 없어 끝낼 수 없으므로,
// 그 읽기가 끝날 때까지 같은 항목을 새로 띄우지 않고(멈춘 PowerShell 이 쌓이지 않게) 회차마다 실패로 센다.
const READ_TIMEOUT_MS = 30000;
const EXEC_TIMEOUT_MS = 10000;
const IFACE_REFRESH_MS = 60000; // Linux·macOS: 새로 꽂은 인터페이스를 잡으려고 목록을 다시 읽는 간격
// 첫 읽기가 기준값만 잡았으면(네트워크·프로세스·CPU) 주기를 기다리지 않고 이만큼 뒤에 한 번 더 읽어 첫 값을 빨리 보낸다.
export const FOLLOWUP_MS = 1000;
// 인터페이스 목록(가상 어댑터를 빼는 데 씀)은 이만큼만 기다리고, 안 오면 직전 목록(없으면 이름으로 loopback 만 빼고)으로 진행한다.
export const IFACE_WAIT_MS = 5000;
// 그래픽카드 목록이 3번 연속 비면(가상 머신 등) 무거운 목록 읽기를 이만큼 쉰다.
export const GPU_LIST_RETRY_MS = 10 * 60_000;
const GPU_EMPTY_LIMIT = 3;
const orNull = (list) => (list.length ? list : null);
const REAL_TIMERS = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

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
// Windows 는 PATH(보통 System32)에 없으면 드라이버 설치 위치
const SMI_CANDIDATES_WIN = ['nvidia-smi', `${process.env.ProgramW6432 || 'C:\\Program Files'}\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe`];
// Windows 디스크: 로컬 고정 드라이브(DriveType=3)만 묻는다. si.fsSize() 는 연결된 네트워크 드라이브까지 묻고(끊긴 드라이브면 질의가 멈춤)
// 결과에 드라이브 종류가 없어 걸러 낼 수도 없다. 인수의 따옴표가 깨지지 않게 EncodedCommand 로 보내고, exec 의 시간 제한이 멈춘 PowerShell 을 끝낸다.
const DISK_PS = 'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object { "{0}`t{1}`t{2}`t{3}" -f $_.DeviceID, $_.FileSystem, $_.Size, $_.FreeSpace }';
const DISK_ARGS = ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', Buffer.from(DISK_PS, 'utf16le').toString('base64')];
const isNvidia = (c) => /nvidia/i.test(`${c?.vendor ?? ''} ${c?.model ?? ''}`);

/**
 * 읽기 함수: undefined = 이번엔 보낼 것 없음(기준값만 잡음), null = 이 컴퓨터에서는 못 읽음, 예외 = 일시적 실패.
 * reset() 은 구독을 새로 시작할 때 부른다(숨어 있던 동안의 평균이 첫 값으로 나가지 않게).
 */
export function makeReaders({ si, os, platform, exec = defaultExec, now = Date.now, timers = REAL_TIMERS }) {
  let cpuPrev = null;
  let netFresh = true;
  let netPrev = null;
  let smiPath = null;

  // 인터페이스 목록: 읽기와 따로 돌린다(멈춰도 네트워크 읽기를 막지 않게, 한 번에 하나만).
  let ifacesInfo = null; // 마지막으로 읽은 목록(못 읽었으면 null)
  let ifacesTried = false;
  let ifacesFetched = false;
  let ifacesAt = 0;
  let ifacesPending = null;
  let ifacesWaitOver = false;
  const knownKeys = new Set(); // 목록을 읽을 때 netsh 에 있던 이름(새 이름이 보이면 다시 읽는다)
  const refreshIfaces = () => {
    if (ifacesPending) return;
    ifacesTried = true;
    ifacesAt = now();
    ifacesWaitOver = false;
    ifacesPending = Promise.resolve()
      .then(() => si.networkInterfaces())
      .then(
        (v) => {
          if (Array.isArray(v)) ifacesInfo = v;
          ifacesFetched = true;
        },
        () => {}, // 직전 목록을 계속 쓴다
      )
      .finally(() => {
        ifacesPending = null;
      });
  };
  const currentIfaces = async () => {
    if (ifacesPending && !ifacesWaitOver) {
      let t = null;
      const late = await Promise.race([
        ifacesPending.then(() => false),
        new Promise((r) => {
          t = timers.setTimeout(() => r(true), IFACE_WAIT_MS);
        }),
      ]);
      timers.clearTimeout(t);
      if (late) ifacesWaitOver = true; // 이번 목록 읽기는 더 기다리지 않는다
    }
    return ifacesInfo;
  };

  // Windows 네트워크: netsh 의 인터페이스별 누적 바이트(IPv4 + IPv6) 차이로 속도를 직접 계산한다.
  // IPv6 를 끈 컴퓨터에서는 그 표 대신 안내문이 나와 숫자 줄이 없을 뿐이다.
  // 인터페이스 목록은 처음과, netsh 에 새 이름(나중에 켠 WSL·Docker 의 vEthernet 등)이 보일 때만 다시 읽는다.
  const readNetWindows = async () => {
    const out = await exec('netsh', [], NETSH_SCRIPT);
    const at = now();
    const cur = sumCounters(parseNetshSubinterfaces(out));
    const fresh = [...cur.keys()].map(ifaceKey).filter((k) => !knownKeys.has(k));
    for (const k of fresh) knownKeys.add(k);
    if (!ifacesTried || fresh.length || (!ifacesFetched && now() - ifacesAt > IFACE_REFRESH_MS)) refreshIfaces();
    const info = await currentIfaces();
    const prev = netPrev;
    netPrev = { at, cur };
    if (!prev) return undefined; // 첫 값은 기준값
    return pickNet(counterRates(prev.cur, cur, (at - prev.at) / 1000), info);
  };
  // 그 밖: 인터페이스 목록은 60초마다 읽고 그 이름만 넘긴다('*' 는 매번 목록을 다시 읽는다).
  const readNetLib = async () => {
    if (!ifacesTried || now() - ifacesAt > IFACE_REFRESH_MS) refreshIfaces();
    const info = await currentIfaces();
    const names = Array.isArray(info) ? info.filter((i) => !i.internal && !i.virtual).map((i) => i.iface) : [];
    const stats = await si.networkStats(names.length ? names.join(',') : '*');
    if (netFresh) {
      netFresh = false; // 첫 값은 직전 호출 이후의 평균이라 버린다
      return undefined;
    }
    return pickNet(stats, info);
  };

  // GPU: 카드 목록(무거움: Windows 는 PowerShell 여러 개, Linux 는 lspci·xrandr 와 동기 nvidia-smi, macOS 는 system_profiler)은
  // 처음 한 번만 읽고, NVIDIA 사용률·메모리는 매번 nvidia-smi 를 비동기로 띄워 읽는다.
  // 라이브러리는 실패를 빈 목록으로 알리므로 빈 목록은 저장하지 않고 다시 읽는다(3번 연속 비면 못 읽음으로 보고 잠시 쉰다).
  let gpuCache = null;
  let gpuEmpties = 0;
  let gpuRestUntil = 0;
  const gpuList = async () => {
    if (gpuCache) return gpuCache;
    if (now() < gpuRestUntil) return [];
    const g = await si.graphics();
    const list = Array.isArray(g?.controllers) ? g.controllers : [];
    if (list.length) {
      gpuCache = list;
      gpuEmpties = 0;
      return list;
    }
    gpuEmpties += 1;
    if (gpuEmpties < GPU_EMPTY_LIMIT) throw new Error('그래픽카드 목록이 비었음(일시적일 수 있음)');
    gpuEmpties = 0;
    gpuRestUntil = now() + GPU_LIST_RETRY_MS;
    return [];
  };
  const smiCandidates = platform === 'win32' ? SMI_CANDIDATES_WIN : ['nvidia-smi'];
  const readSmi = async () => {
    for (const file of smiPath ? [smiPath] : smiCandidates) {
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
  const readGpu = async () => {
    const list = await gpuList();
    if (!list.length) return null;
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
        // 시간이 안 흘러 못 잰 회차는 기준값을 그대로 둔다(다음 회차가 그 사이를 잰다)
        if (r || !Array.isArray(cpuPrev) || cpuPrev.length !== cur.length) cpuPrev = cur;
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
    // 라이브러리는 실패를 빈 목록으로 알리므로(정상 컴퓨터에서 디스크·프로세스 목록은 비지 않는다) 빈 결과는 일시 실패로 센다.
    disk: {
      read: async () => {
        const list = platform === 'win32' ? parseLogicalDisks(await exec('powershell', DISK_ARGS)) : await si.fsSize();
        if (!Array.isArray(list) || !list.length) throw new Error('디스크 목록이 비었음');
        return orNull(pickDisks(list));
      },
    },
    // Windows 에서도 si.processes() 를 쓴다. 더 가벼운 길을 재 봤지만 정확하지 않거나 효과가 없었다(관리자 권한 없이):
    // Get-Process 는 Defender·System·svchost 등 수백 개의 CPU 시간을 못 읽고, 칸을 줄인 WMI 질의는 비용이 같았으며
    // (1.6 대 1.7 CPU초), typeperf 는 읽는 사이 목록이 바뀌어 값이 다른 프로세스 칸으로 밀렸다.
    proc: {
      read: async () => {
        const list = (await si.processes())?.list;
        if (!Array.isArray(list) || !list.length) throw new Error('프로세스 목록이 비었음');
        return orNull(pickProcs(list));
      },
    },
    gpu: { read: readGpu },
    temp: { read: async () => pickTemp(await si.cpuTemperature()) },
  };
}

export function createSystemMonitor({
  si, os, platform, send,
  timers = REAL_TIMERS,
  failLimit = 3,
  readTimeoutMs = READ_TIMEOUT_MS,
  now = Date.now,
  exec = defaultExec,
}) {
  const readers = makeReaders({ si, os, platform, exec, now, timers });
  const subs = new Map(); // metric → { timer, fails }
  const inflight = new Map(); // 읽는 중인 항목 → { timedOut }(끝날 때까지 같은 항목을 새로 읽지 않는다)
  const okSeen = new Set(); // 한 번이라도 읽힌 항목(그 뒤의 null 은 '지원 안 함' 이 아니라 일시 실패)

  // PowerShell 이 가끔 늦는 정도로는 '읽을 수 없음' 을 띄우지 않는다(연속 failLimit 번부터).
  function fail(metric, sub) {
    if (subs.get(metric) !== sub) return;
    sub.fails += 1;
    if (sub.fails >= failLimit) send({ metric, ok: false, at: now() });
  }

  async function run(metric, sub) {
    const cur = inflight.get(metric);
    if (cur) {
      if (cur.timedOut) fail(metric, sub); // 시간 제한을 넘기고도 안 끝남: 새로 띄우지 않고 회차마다 실패로 센다
      return;
    }
    const rec = { timedOut: false };
    inflight.set(metric, rec);
    const reading = Promise.resolve().then(() => readers[metric].read());
    reading.catch(() => {}).finally(() => {
      if (inflight.get(metric) === rec) inflight.delete(metric);
    });
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = timers.setTimeout(() => {
        rec.timedOut = true;
        reject(new Error('timeout'));
      }, readTimeoutMs);
    });
    try {
      const value = await Promise.race([reading, timeout]);
      if (subs.get(metric) !== sub) return;
      if (value === undefined) {
        // 기준값만 잡은 첫 읽기: 주기를 기다리지 않고 곧 한 번 더(구독마다 한 번만).
        // 주기가 그보다 짧거나 같은 항목(CPU)은 주기가 곧 읽으므로 걸지 않는다(둘이 겹치면 시간이 안 흐른 값을 재게 됨).
        if (!sub.followed && INTERVAL_MS[metric] > FOLLOWUP_MS) {
          sub.followed = true;
          sub.follow = timers.setTimeout(() => run(metric, sub), FOLLOWUP_MS);
        }
        return;
      }
      if (value === null) {
        if (okSeen.has(metric)) fail(metric, sub);
        else send({ metric, ok: false, at: now() });
        return;
      }
      okSeen.add(metric);
      sub.fails = 0;
      send({ metric, ok: true, at: now(), value });
    } catch {
      fail(metric, sub);
    } finally {
      timers.clearTimeout(timer);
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
