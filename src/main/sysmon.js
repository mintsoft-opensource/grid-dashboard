// 시스템 상태 수집기: 렌더러가 원하는 항목만 항목별 주기로 읽어 표본을 보낸다.
// 표본: { metric, ok: true, at, value } 또는 { metric, ok: false, at }(못 읽음).
import { METRICS, INTERVAL_MS } from '../shared/sysmon.js';
import { cpuUsage, memUsage, pickNet, pickDisks, pickProcs, pickGpus, pickTemp } from './logic/sysmon-pick.js';

// systeminformation 의 상시 PowerShell(powerShellStart)은 쓰지 않는다: 여러 줄 명령(processes 등)이 표준 입력 모드에서
// 끝나지 않아 읽기가 영원히 멈췄다(5.33.40, Windows 11 에서 확인). 매번 PowerShell 을 띄우는 기본 방식을 쓴다.
// 끝나지 않는 읽기가 그 항목을 영원히 막지 않도록 이 시간이 지나면 실패로 본다.
const READ_TIMEOUT_MS = 30000;
const orNull = (list) => (list.length ? list : null);

/**
 * 읽기 함수: undefined = 이번엔 보낼 것 없음(기준값만 잡음), null = 이 컴퓨터에서는 못 읽음, 예외 = 일시적 실패.
 * reset() 은 구독을 새로 시작할 때 부른다(숨어 있던 동안의 평균이 첫 값으로 나가지 않게).
 */
function makeReaders({ si, os, platform }) {
  let cpuPrev = null;
  let netFresh = true;
  let ifacesP = null;
  const ifaces = () => {
    ifacesP ??= Promise.resolve()
      .then(() => si.networkInterfaces())
      .catch(() => {
        ifacesP = null; // 다음에 다시 시도
        return null;
      });
    return ifacesP;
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
      },
      read: async () => {
        const [stats, info] = await Promise.all([si.networkStats('*'), ifaces()]);
        if (netFresh) {
          netFresh = false; // 첫 값은 직전 호출 이후의 평균이라 버린다
          return undefined;
        }
        return pickNet(stats, info);
      },
    },
    disk: { read: async () => orNull(pickDisks(await si.fsSize())) },
    proc: { read: async () => orNull(pickProcs((await si.processes())?.list)) },
    gpu: { read: async () => orNull(pickGpus((await si.graphics())?.controllers)) },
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
}) {
  const readers = makeReaders({ si, os, platform });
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
      if (subs.get(metric) !== sub || value === undefined) return;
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
      subs.delete(m);
    }
    const started = [];
    for (const m of want) {
      if (subs.has(m)) continue;
      readers[m].reset?.();
      const sub = { timer: null, fails: 0 };
      sub.timer = timers.setInterval(() => run(m, sub), INTERVAL_MS[m]);
      subs.set(m, sub);
      started.push([m, sub]);
    }
    for (const [m, sub] of started) run(m, sub);
  }

  return { setWanted, dispose: () => setWanted([]) };
}
