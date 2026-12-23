// 시스템 상태 칸의 배치: 칸 크기(px)와 항목 수로 열 수와 보여 줄 양을 정한다. 크기만으로 정하므로
// 그린 결과를 다시 재지 않고도 어떤 크기에서나 칸 밖으로 넘치지 않는다.

const GAP = 8; // 구역 사이 간격(CSS .sys-grid gap 과 같게)
const HEAD = 24; // 구역 머리줄(항목 이름·값) 높이
const ROW = 16; // 목록 한 줄 높이(CSS .sys-row 와 같게)
const IDEAL_W = 280; // 구역 하나가 편하게 보이는 크기
const IDEAL_H = 80; // 낮게 잡아 좁은 여러 열보다 넓은 열을 고르게(숫자가 잘리지 않게)
const MAX_COLS = 4;
const SM_MIN = 24; // 이보다 낮으면 숫자만(chips)
const MD_MIN = 64; // 이보다 낮으면 그래프·코어 막대를 숨김(sm)

/**
 * @returns {{ cols: number, rows: number, size: 'chips'|'sm'|'md', listRows: number }}
 *   size: md = 그래프·코어 막대까지, sm = 숫자와 목록만, chips = 항목마다 이름과 숫자 한 조각만.
 */
export function sysLayout(width, height, count) {
  const n = Math.max(1, count);
  let cols = 1;
  let best = -Infinity;
  // 구역 하나가 이상적인 크기에 가장 가까워지는 열 수(같으면 적은 쪽).
  for (let c = 1; c <= Math.min(n, MAX_COLS); c++) {
    const r = Math.ceil(n / c);
    const score = Math.min((width - GAP * (c - 1)) / c / IDEAL_W, (height - GAP * (r - 1)) / r / IDEAL_H);
    if (score > best + 1e-9) {
      best = score;
      cols = c;
    }
  }
  const rows = Math.ceil(n / cols);
  const per = (height - GAP * (rows - 1)) / rows;
  const size = per < SM_MIN ? 'chips' : per < MD_MIN ? 'sm' : 'md';
  return { cols, rows, size, listRows: Math.max(0, Math.floor((per - HEAD) / ROW)) };
}
