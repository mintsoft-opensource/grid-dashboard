// 시스템 상태 칸의 배치: 칸 크기(px)와 고른 항목으로 테두리 상자들의 배치 나무를 정한다(btop 처럼).
// 그래프 상자(CPU·메모리·네트워크)와 프로세스는 남는 자리를 나눠 갖고, 디스크·GPU·온도는 내용 높이만큼.
// 상자마다 들어갈 모양(코어 목록 / 띠, 그래프 유무, 프로세스 줄 수)도 여기서 정한다. 아래 수치는 styles.css 의
// 시스템 상태 칸 규칙과 같게 맞춘다(크기만으로 정하므로 그린 결과를 다시 재지 않아도 칸 밖으로 넘치지 않는다).

const SIZES = {
  // 칸 안쪽 여백(위는 상자 이름이 테두리 위로 나오는 자리), 상자 사이 간격, 상자 테두리 + 안쪽 여백, 큰 숫자 줄
  md: { padT: 13, padB: 8, padX: 8, vgap: 14, hgap: 10, chromeH: 19, chromeW: 22, hero: 26, meter: 16 },
  sm: { padT: 11, padB: 6, padX: 6, vgap: 12, hgap: 10, chromeH: 15, chromeW: 18, hero: 22, meter: 12 },
};
const GRAPH_MIN_H = 28;
const GRAPH_MIN_W = 160;
const GRAPH_TOP = 4; // 그래프 위 여백
const STRIP = 21; // 코어 띠(위 여백 5 + 높이 16)
const CORE_ROW = 16; // 코어 목록 한 줄(13 + 간격 3)
const CORE_COL_W = 118;
const CORE_GAP = 12; // 코어 목록 열 사이, 그래프와 코어 목록 사이
const NET_ROW = 22; // 받기·보내기를 한 줄에
const NET_STACK = 36; // 위아래로
const NET_STACK_W = 230; // 상자 안쪽 폭이 이보다 좁으면 위아래로
const LIST_ROW = 20; // 디스크·GPU 한 줄(17 + 간격 3, 목록 위 여백 3 은 첫 줄 간격 자리)
const PROC_HEAD = 23; // 목록 위 여백 3 + 머리줄 20
const PROC_ROW = 19;
const PROC_MIN_ROWS = 2;
export const PROC_MAX_ROWS = 20; // 수집기가 보내는 상위 프로세스 수와 같게
const DETAIL_W = 380; // 디스크·GPU 의 용량 글자를 보일 상자 안쪽 폭
const PROC_MEM_W = 210; // 프로세스 메모리 열을 보일 상자 안쪽 폭
const BOX_MIN_W = 130;
const MEMNET_H_W = 300; // 메모리·네트워크를 나란히 둘 폭
const TWO_COL_MIN_W = 520;
const CHIPS_MIN_W = 140;
const SAFE = 2; // 글꼴 차이로 마지막 줄이 반쯤 잘리지 않게

const GRAPHS = ['cpu', 'mem', 'net'];

/**
 * @param {number} width 칸 본문 폭(배율을 나눈 CSS px)
 * @param {number} height
 * @param {string[]} metrics METRICS 순서의 고른 항목
 * @param {{ cores?: number, rows?: { disk?: number, gpu?: number } }} info 코어 수, 목록 줄 수(모르면 1)
 * @returns {{ size: 'chips' } | { size: 'md'|'sm', root: object }}
 *   size: md = 그래프까지, sm = 숫자·막대만, chips = 항목마다 이름과 숫자 한 조각.
 *   root: { kind: 'v'|'h', f, kids } 또는 { kind: 'box', metric, f, ...모양 }. f > 0 이면 남는 자리를 그 비율로 나눠 갖고,
 *   f = 0 이면 내용 크기만큼(fill 이면 내용 크기 + 남는 자리를 똑같이 나눠).
 */
export function sysLayout(width, height, metrics, info = {}) {
  const ms = metrics.filter((m) => m !== 'temp' || !metrics.includes('cpu'));
  const ctx = { cores: Math.max(1, info.cores || 1), rows: info.rows || {}, tempInCpu: metrics.includes('cpu') && metrics.includes('temp') };
  if (!ms.length || width < CHIPS_MIN_W) return { size: 'chips' };
  const hasGraph = ms.some((m) => GRAPHS.includes(m));
  const canTwo = hasGraph && ms.includes('proc') && width >= TWO_COL_MIN_W;
  const order = width >= height * 1.1 ? ['two', 'one', 'row'] : ['one', 'two', 'row'];
  for (const size of ['md', 'sm']) {
    for (const a of order) {
      if ((a === 'two' && !canTwo) || (a === 'row' && ms.length < 2)) continue;
      const s = SIZES[size];
      const root = arrange(a, ms, size, width);
      if (place(root, width - s.padX * 2, height - s.padT - s.padB, size, ctx)) return { size, root };
    }
  }
  return { size: 'chips' };
}

const box = (metric, f = 0) => ({ kind: 'box', metric, f });
const group = (kind, kids, f = 0) => ({ kind, f, kids });

function arrange(a, ms, size, width) {
  const md = size === 'md';
  const s = SIZES[size];
  const has = (m) => ms.includes(m);
  if (a === 'row') {
    const W = { cpu: 1.5, proc: 1.5, gpu: 1.2, temp: 0.7 };
    return group('h', ms.map((m) => box(m, W[m] ?? 1)), 1);
  }
  // 그래프 묶음: CPU, 메모리|네트워크. 작은 칸(sm)에서는 프로세스가 없는 쪽에서만 CPU 가 남는 높이를 갖는다.
  const graphs = (colWidth, colHasProc) => {
    const out = [];
    if (has('cpu')) out.push(box('cpu', md ? 1.5 : colHasProc ? 0 : 1));
    const mn = ['mem', 'net'].filter(has);
    if (mn.length === 2 && colWidth >= MEMNET_H_W) out.push(group('h', mn.map((m) => box(m, 1)), md ? 1 : 0));
    else for (const m of mn) out.push(box(m, md ? 1 : 0));
    return out;
  };
  const lists = (procFirst, procF) => {
    const out = ['disk', 'gpu', 'temp'].filter(has).map((m) => box(m));
    if (has('proc')) out[procFirst ? 'unshift' : 'push'](box('proc', procF));
    return out;
  };
  if (a === 'two') {
    const left = (width - s.padX * 2 - s.hgap) * (1.75 / 2.75);
    return group('h', [group('v', graphs(left, false), 1.75), group('v', lists(true, 1), 1)], 1);
  }
  return group('v', [...graphs(width - s.padX * 2, has('proc')), ...lists(false, md ? 1.5 : 1)], 1);
}

/** 상자 안쪽에 필요한 높이(늘어나지 않는 상자는 이 높이, 늘어나는 상자는 최소 이만큼). */
function need(m, size, iw, ctx) {
  const s = SIZES[size];
  const md = size === 'md';
  const rows = (k) => Math.max(1, ctx.rows[k] || 1) * LIST_ROW;
  const netHero = iw < NET_STACK_W ? NET_STACK : NET_ROW;
  switch (m) {
    case 'cpu':
      return md ? s.hero + STRIP + GRAPH_TOP + GRAPH_MIN_H : s.hero + STRIP;
    case 'mem':
      return md ? s.hero + s.meter + GRAPH_MIN_H : s.hero + s.meter;
    case 'net':
      return md ? netHero + GRAPH_TOP + GRAPH_MIN_H : netHero;
    case 'disk':
    case 'gpu':
      return rows(m);
    case 'proc':
      return PROC_HEAD + PROC_MIN_ROWS * PROC_ROW;
    default:
      return s.hero; // temp
  }
}

function natH(n, w, size, ctx) {
  const s = SIZES[size];
  if (n.kind === 'box') return need(n.metric, size, w - s.chromeW, ctx) + s.chromeH;
  if (n.kind === 'h') {
    const ws = split(n.kids, w, s.hgap);
    return Math.max(...n.kids.map((k, i) => natH(k, ws[i], size, ctx)));
  }
  return n.kids.reduce((a, k) => a + natH(k, w, size, ctx), 0) + s.vgap * (n.kids.length - 1);
}

/** 가로 묶음의 폭 나누기(모두 f 비율, CSS 의 flex: f 1 0 과 같게). */
function split(kids, w, gap) {
  const sum = kids.reduce((a, k) => a + (k.f || 1), 0);
  const free = w - gap * (kids.length - 1);
  return kids.map((k) => (free * (k.f || 1)) / sum);
}

/** 나무에 크기를 나눠 주고 상자마다 모양을 정한다. 어느 상자든 필요한 크기보다 작으면 false. */
function place(n, w, hgt, size, ctx) {
  const s = SIZES[size];
  if (n.kind === 'box') return shapeBox(n, w - s.chromeW, hgt - s.chromeH, size, ctx);
  if (n.kind === 'h') {
    const ws = split(n.kids, w, s.hgap);
    return n.kids.every((k, i) => place(k, ws[i], hgt, size, ctx));
  }
  // 세로: 늘어나지 않는 것은 내용 높이, 나머지를 f 비율로. 늘어나는 것이 없으면 모두 내용 높이 + 남는 자리를 똑같이.
  if (n.kids.every((k) => !k.f)) for (const k of n.kids) k.fill = true;
  const nat = n.kids.map((k) => (k.f ? 0 : natH(k, w, size, ctx)));
  const free = hgt - s.vgap * (n.kids.length - 1) - nat.reduce((a, b) => a + b, 0);
  if (free < 0) return false;
  const fills = n.kids.filter((k) => k.fill).length;
  const sumF = n.kids.reduce((a, k) => a + (k.f || 0), 0);
  return n.kids.every((k, i) => place(k, w, k.f ? (free * k.f) / sumF : nat[i] + (k.fill ? free / fills : 0), size, ctx));
}

function shapeBox(b, iw, ih, size, ctx) {
  if (iw < BOX_MIN_W - SIZES[size].chromeW || ih + 0.5 < need(b.metric, size, iw, ctx)) return false;
  const md = size === 'md';
  switch (b.metric) {
    case 'cpu': {
      b.temp = ctx.tempInCpu;
      b.graph = md;
      b.cores = 'strip';
      b.coreCols = 0;
      if (!md) break;
      // 코어 목록을 그래프 옆에 둘 수 있으면(열을 늘려서라도) 목록, 아니면 띠
      const main = ih - SIZES.md.hero - GRAPH_TOP;
      for (let k = 1; k <= 4; k++) {
        const listH = Math.ceil(ctx.cores / k) * CORE_ROW - 3;
        const listW = k * CORE_COL_W + (k - 1) * CORE_GAP;
        if (listH <= main && iw - CORE_GAP - listW >= GRAPH_MIN_W) {
          b.cores = 'side';
          b.coreCols = k;
          break;
        }
      }
      break;
    }
    case 'mem':
      b.graph = md;
      break;
    case 'net':
      b.graph = md;
      b.stack = iw < NET_STACK_W;
      break;
    case 'disk':
    case 'gpu':
      b.detail = iw >= DETAIL_W;
      break;
    case 'proc':
      b.rows = Math.max(1, Math.min(PROC_MAX_ROWS, Math.floor((ih - PROC_HEAD - SAFE) / PROC_ROW)));
      b.mem = iw >= PROC_MEM_W;
      break;
    default:
  }
  return true;
}
