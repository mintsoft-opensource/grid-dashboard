// 시스템 상태 칸의 공용 정의: 항목·주기·포맷·색 단계. main·렌더러·테스트가 함께 쓴다.

/** 보여 줄 수 있는 항목(이 순서로 쌓는다). */
export const METRICS = ['cpu', 'mem', 'net', 'disk', 'proc', 'gpu', 'temp'];
/** 새 시스템 칸의 기본 항목. 프로세스·GPU·온도는 Windows 에서 무거워 켜는 사람만 비용을 낸다. */
export const DEFAULT_METRICS = ['cpu', 'mem', 'net', 'disk'];
/** 항목별 수집 주기(ms). */
// Windows 에서는 읽을 때마다 프로세스를 띄우므로(PowerShell 1회 ≈0.5 CPU초, netsh 도 콘솔 호스트와 함께 뜸)
// 부하 기준(2%p)에 맞춰 설계 7.4.1 이 허용한 2배까지 늘림: 네트워크 4초, 프로세스 10초, 온도 20초.
export const INTERVAL_MS = { cpu: 1000, mem: 1000, net: 4000, proc: 10000, gpu: 10000, temp: 20000, disk: 30000 };
/** 그래프로 보여 주는 기록 길이(ms). */
export const HISTORY_MS = 60000;

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** 허용 목록 밖은 버리고 고정 순서·중복 없이. 비면 기본 항목(복사본). */
export function normalizeMetrics(v) {
  const list = Array.isArray(v) ? METRICS.filter((m) => v.includes(m)) : [];
  return list.length ? list : [...DEFAULT_METRICS];
}

/** 화면의 시스템 칸들이 원하는 항목의 합집합. 창이 숨으면 아무것도 원하지 않는다. */
export function wantedMetrics(panels, hidden) {
  if (hidden) return [];
  const want = new Set();
  for (const p of panels) if (p.kind === 'system') for (const m of p.metrics || []) want.add(m);
  return METRICS.filter((m) => want.has(m));
}

/** 사용률 색 단계: 60 미만 ok, 85 미만 warn, 그 이상 err. */
export function levelOf(pct) {
  return pct >= 85 ? 'err' : pct >= 60 ? 'warn' : 'ok';
}

/** 1024 단위. B 는 정수, 나머지는 소수 한 자리. */
export function formatBytes(n) {
  let v = Math.max(0, Number(n) || 0);
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i += 1;
  }
  return i === 0 ? `${Math.round(v)} B` : `${v.toFixed(1)} ${UNITS[i]}`;
}

/** 사용 / 전체. 단위가 같으면 한 번만 붙인다("270.4 / 465.1 GB"). */
export function formatBytesPair(used, total) {
  const a = formatBytes(used);
  const b = formatBytes(total);
  const ua = a.split(' ')[1];
  return ua === b.split(' ')[1] ? `${a.split(' ')[0]} / ${b}` : `${a} / ${b}`;
}

export function formatRate(n) {
  return `${formatBytes(n)}/s`;
}
