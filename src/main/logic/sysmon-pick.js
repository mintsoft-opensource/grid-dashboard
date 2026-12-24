// 시스템 상태 수집 결과를 화면에 보낼 모양으로 다듬는 순수 함수들(systeminformation·os 원본 → 표본 값).

const round1 = (n) => Math.round(n * 10) / 10;
const MB = 2 ** 20;
const MIN_DISK_BYTES = 2 ** 30;
// 네트워크·메모리·가상 파일시스템은 '이 컴퓨터의 드라이브' 가 아니다.
const SKIP_FS_TYPES = new Set(['tmpfs', 'devtmpfs', 'squashfs', 'overlay', 'nfs', 'nfs4', 'cifs', 'smbfs', 'autofs']);
const SKIP_MOUNT = /^\/(snap|run|sys|proc|dev)\//;
const IDLE_PROC = /^(system idle process|idle)$/i;
const ifaceKey = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();

/** os.cpus() 두 스냅숏 → 전체·코어별 사용률(프로세서 시간 기준). 이전 값이 없거나 코어 수가 다르면 null. */
export function cpuUsage(prev, cur) {
  if (!Array.isArray(prev) || !Array.isArray(cur) || prev.length !== cur.length || !cur.length) return null;
  let busySum = 0;
  let allSum = 0;
  const cores = cur.map((c, i) => {
    const t = c.times;
    const p = prev[i].times;
    const idle = t.idle - p.idle;
    const all = (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.irq - p.irq) + idle;
    busySum += all - idle;
    allSum += all;
    return all > 0 ? round1(((all - idle) / all) * 100) : 0;
  });
  return { total: allSum > 0 ? round1((busySum / allSum) * 100) : 0, cores };
}

/** 사용 = 전체 − 사용 가능(작업 관리자와 같은 뜻). */
export function memUsage(total, available) {
  const used = Math.max(0, total - available);
  return { used, total, pct: total > 0 ? round1((used / total) * 100) : 0 };
}

/**
 * 내부(loopback)·가상 인터페이스를 뺀 받기·보내기 초당 바이트 합계. 아직 못 잰 속도(null·음수)는 0.
 * ifaces(si.networkInterfaces 결과)가 없으면 이름으로 loopback 만 뺀다. 두 결과는 이름의 공백이 달라 공백을 무시하고 맞춘다.
 */
export function pickNet(stats, ifaces) {
  if (!Array.isArray(stats) || !stats.length) return null;
  const skip = new Set();
  if (Array.isArray(ifaces)) for (const i of ifaces) if (i.internal || i.virtual) skip.add(ifaceKey(i.iface));
  const rate = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  let rx = 0;
  let tx = 0;
  for (const s of stats) {
    const key = ifaceKey(s.iface);
    if (skip.has(key) || (!Array.isArray(ifaces) && (key.includes('loopback') || key === 'lo'))) continue;
    rx += rate(s.rx_sec);
    tx += rate(s.tx_sec);
  }
  return { rx, tx };
}

/** 이 컴퓨터의 드라이브만(작거나 가상·네트워크 파일시스템 제외), mount 중복 없이 mount 순. */
export function pickDisks(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const d of list) {
    const size = Number(d.size);
    const used = Number(d.used);
    if (!Number.isFinite(size) || size < MIN_DISK_BYTES || !Number.isFinite(used)) continue;
    if (SKIP_FS_TYPES.has(String(d.type || '').toLowerCase()) || SKIP_MOUNT.test(d.mount || '') || seen.has(d.mount)) continue;
    seen.add(d.mount);
    out.push({ mount: d.mount, used, size, pct: round1((used / size) * 100) });
  }
  return out.sort((a, b) => String(a.mount).localeCompare(String(b.mount)));
}

/** CPU 를 많이 쓰는 순(같으면 메모리 순) n 개. 유휴 프로세스는 뺀다. memRss 는 KB 라 바이트로 바꾼다. */
export function pickProcs(list, n = 10) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => p && !IDLE_PROC.test(p.name || ''))
    .sort((a, b) => (b.cpu || 0) - (a.cpu || 0) || (b.memRss || 0) - (a.memRss || 0))
    .slice(0, n)
    .map((p) => ({ name: p.name, cpu: round1(p.cpu || 0), mem: (p.memRss || 0) * 1024 }));
}

/** 가상 어댑터(VRAM 없고 사용률·메모리 정보도 없음, 예: Mirage Driver)를 뺀 그래픽카드. 못 읽는 값은 null. */
export function pickGpus(controllers) {
  if (!Array.isArray(controllers)) return [];
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return controllers
    .filter((c) => c && (num(c.vram) > 0 || num(c.utilizationGpu) != null || num(c.memoryTotal) != null))
    .map((c) => ({
      model: c.model || c.name || '',
      util: num(c.utilizationGpu),
      memUsed: num(c.memoryUsed) == null ? null : c.memoryUsed * MB,
      memTotal: num(c.memoryTotal) == null ? null : c.memoryTotal * MB,
    }));
}

/** CPU 온도(°C). 읽을 수 있는 값이 하나도 없으면 null. */
export function pickTemp(t) {
  if (!t) return null;
  const cores = (Array.isArray(t.cores) ? t.cores : []).filter((v) => Number.isFinite(v) && v > 0);
  const main = Number.isFinite(t.main) && t.main > 0 ? t.main : cores.length ? Math.max(...cores) : null;
  if (main == null) return null;
  const max = Number.isFinite(t.max) && t.max > 0 ? t.max : Math.max(main, ...cores);
  return { main, max, cores };
}

// ── Windows 가벼운 읽기용 ──

/**
 * `netsh interface ipv4|ipv6 show subinterfaces` 출력 → [{ iface, rx, tx }](누적 바이트).
 * 줄 모양: MTU · MediaSenseState · 받은 바이트 · 보낸 바이트 · 인터페이스 이름(공백 포함 가능). 머리줄은 언어마다 달라 숫자 줄만 본다.
 */
export function parseNetshSubinterfaces(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.match(/^\s*\d+\s+\d+\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/);
    if (m) out.push({ iface: m[3], rx: Number(m[1]), tx: Number(m[2]) });
  }
  return out;
}

/** 여러 목록(IPv4·IPv6)의 누적 바이트를 인터페이스별로 더한다. → Map(iface → { rx, tx }) */
export function sumCounters(...lists) {
  const sum = new Map();
  for (const list of lists) {
    for (const { iface, rx, tx } of list) {
      const s = sum.get(iface) ?? { rx: 0, tx: 0 };
      sum.set(iface, { rx: s.rx + rx, tx: s.tx + tx });
    }
  }
  return sum;
}

/** 두 누적값 사이의 초당 바이트(pickNet 이 받는 모양). 처음 보이거나 줄어든(초기화된) 값은 0. */
export function counterRates(prev, cur, seconds) {
  const rate = (a, b) => (seconds > 0 && b != null && a >= b ? (a - b) / seconds : 0);
  return [...cur].map(([iface, c]) => {
    const p = prev.get(iface);
    return { iface, rx_sec: rate(c.rx, p?.rx), tx_sec: rate(c.tx, p?.tx) };
  });
}

/** `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits` → 카드별 값(MB). 못 읽는 값은 null. */
export function parseNvidiaSmi(text) {
  const num = (v) => (/^\d+(\.\d+)?$/.test(v) ? Number(v) : null);
  return String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.split(',').map((v) => v.trim()))
    .filter((f) => f.length >= 4 && f[0])
    .map(([name, util, memUsed, memTotal]) => ({ name, util: num(util), memUsed: num(memUsed), memTotal: num(memTotal) }));
}
