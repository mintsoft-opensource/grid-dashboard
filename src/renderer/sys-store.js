// 시스템 상태 표본 저장소: 항목별 최신 값과 그래프용 60초 기록. 모든 시스템 칸이 하나를 같이 쓴다
// (새로 추가한 칸도 이미 쌓인 기록을 바로 그린다).
import { HISTORY_MS } from '../shared/sysmon.js';

const GRAPHED = new Set(['cpu', 'mem', 'net']);

export function createSysStore(now = Date.now) {
  const latest = new Map();
  const hist = new Map();
  const subs = new Set();
  const trim = (list) => {
    const cut = now() - HISTORY_MS;
    while (list.length && list[0].at < cut) list.shift();
    return list;
  };
  return {
    push(sample) {
      latest.set(sample.metric, sample);
      if (sample.ok && GRAPHED.has(sample.metric)) {
        const list = hist.get(sample.metric) ?? [];
        list.push({ at: sample.at, value: sample.value });
        hist.set(sample.metric, trim(list));
      }
      for (const fn of subs) fn(sample);
    },
    latest: (metric) => latest.get(metric) ?? null,
    history: (metric) => trim(hist.get(metric) ?? []).slice(),
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}
