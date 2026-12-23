// 격자 렌더링. Panel 요소는 한 번만 붙이고 이후엔 gridArea 스타일만 바꾼다(webview 재부착 = 페이지 재로드).
import { h } from './dom.js';
import { Panel } from './panel.js';
import { SystemPanel } from './system-panel.js';
import { S } from './strings.js';
import { panelAt, gutterSegments } from '../shared/layout.js';

const px = (list) => list.split(/\s+/).map(parseFloat).filter((n) => Number.isFinite(n));
const kindOf = (m) => (m.kind === 'system' ? 'system' : 'web');
const area = (r) => `${r.y + 1} / ${r.x + 1} / span ${r.h} / span ${r.w}`;

export class GridView {
  constructor(gridEl, hooks) {
    this.grid = gridEl;
    this.hooks = hooks; // { panelHooks, sys: { store, info }, onAddAt(rect) }
    this.panels = new Map();
    this.emptyCells = [];
    this.gutters = [];
    this.editMode = false;
    this.d = null;
    new ResizeObserver(() => this.positionGutters()).observe(gridEl);
  }

  applyTemplate(colSizes, rowSizes) {
    this.grid.style.gridTemplateColumns = colSizes.map((f) => `minmax(0, ${f}fr)`).join(' ');
    this.grid.style.gridTemplateRows = rowSizes.map((f) => `minmax(0, ${f}fr)`).join(' ');
  }

  render(d, { editMode, maximizedId }) {
    this.d = d;
    this.editMode = editMode;
    this.applyTemplate(d.grid.colSizes, d.grid.rowSizes);

    const seen = new Set();
    for (const m of d.panels) {
      seen.add(m.id);
      let p = this.panels.get(m.id);
      if (p && p.kind !== kindOf(m)) {
        // 종류를 바꾸면 칸을 새로 만든다(이전 webview·구독이 남지 않게).
        p.destroy();
        this.panels.delete(m.id);
        p = null;
      }
      if (!p) {
        p = kindOf(m) === 'system' ? new SystemPanel(m, this.hooks.panelHooks, this.hooks.sys) : new Panel(m, this.hooks.panelHooks);
        this.panels.set(m.id, p);
        this.grid.append(p.el);
      } else if (p.model !== m) {
        p.update(m);
      }
      p.el.style.gridArea = area(m);
      p.setMaximized(m.id === maximizedId);
    }
    for (const [id, p] of this.panels) {
      if (seen.has(id)) continue;
      p.destroy();
      this.panels.delete(id);
    }
    this.grid.classList.toggle('has-max', Boolean(maximizedId));

    for (const c of this.emptyCells) c.remove();
    this.emptyCells = [];
    for (const g of this.grid.querySelectorAll('.ghost')) g.remove(); // 끄는 도중 다시 그리면 미리보기도 치운다
    if (editMode) {
      for (let y = 0; y < d.grid.rows; y++) {
        for (let x = 0; x < d.grid.cols; x++) {
          if (panelAt(d.panels, x, y)) continue;
          const cell = h('button', { class: 'empty-cell', type: 'button', dataset: { x: String(x), y: String(y) }, onclick: () => this.hooks.onAddAt({ x, y, w: 1, h: 1 }) },
            h('span', { text: S.addPanel }), h('span', { class: 'hint', 'aria-hidden': 'true', text: S.addPanelHint }));
          cell.style.gridArea = area({ x, y, w: 1, h: 1 });
          this.grid.append(cell);
          this.emptyCells.push(cell);
        }
      }
    }
    this.#syncGutters();
  }

  panel(id) {
    return this.panels.get(id) ?? null;
  }

  panelByWebContentsId(wcId) {
    for (const p of this.panels.values()) if (p.webContentsId() === wcId) return p;
    return null;
  }

  /** 현재 트랙 크기(px)와 간격. 드래그 계산용. */
  trackPx() {
    const cs = getComputedStyle(this.grid);
    return {
      cols: px(cs.gridTemplateColumns),
      rows: px(cs.gridTemplateRows),
      colGap: parseFloat(cs.columnGap) || 0,
      rowGap: parseFloat(cs.rowGap) || 0,
      padLeft: parseFloat(cs.paddingLeft) || 0,
      padTop: parseFloat(cs.paddingTop) || 0,
    };
  }

  #syncGutters() {
    const segs = this.editMode && this.d ? gutterSegments(this.d.grid, this.d.panels) : [];
    const sig = JSON.stringify(segs);
    // 구간이 바뀔 때만 다시 만든다(드래그 중에는 그대로 두어 포인터 캡처가 끊기지 않게).
    if (sig !== this.gutterSig) {
      this.gutterSig = sig;
      for (const g of this.gutters) g.remove();
      this.gutters = segs.map((seg) => this.#gutter(seg));
      if (this.gutters.length) this.grid.append(...this.gutters);
    }
    requestAnimationFrame(() => this.positionGutters());
  }

  #gutter({ axis, index, from, to }) {
    return h('div', {
      class: `gutter gutter-${axis}`, title: S.gutterHint,
      dataset: { axis, index: String(index), from: String(from), to: String(to) },
    });
  }

  /** 경계선 손잡이를 실제 트랙 경계 위치로 옮긴다(요소는 유지해 드래그 중 포인터 캡처가 끊기지 않게). */
  positionGutters() {
    if (!this.gutters.length) return;
    const t = this.trackPx();
    let colEdge = t.padLeft;
    let rowEdge = t.padTop;
    const colPos = t.cols.slice(0, -1).map((w) => (colEdge += w + t.colGap) - t.colGap / 2);
    const rowPos = t.rows.slice(0, -1).map((hgt) => (rowEdge += hgt + t.rowGap) - t.rowGap / 2);
    // 트랙 k 의 시작 위치와 [from, to) 트랙 구간의 길이
    const starts = (sizes, pad, gap) => sizes.map((_, k) => pad + sizes.slice(0, k).reduce((a, b) => a + b, 0) + gap * k);
    const colStart = starts(t.cols, t.padLeft, t.colGap);
    const rowStart = starts(t.rows, t.padTop, t.rowGap);
    const span = (start, sizes, from, to) => start[to - 1] + sizes[to - 1] - start[from];
    for (const g of this.gutters) {
      const i = Number(g.dataset.index);
      const from = Number(g.dataset.from);
      const to = Number(g.dataset.to);
      if (g.dataset.axis === 'col') {
        g.style.left = `${colPos[i]}px`;
        g.style.top = `${rowStart[from]}px`;
        g.style.height = `${span(rowStart, t.rows, from, to)}px`;
      } else {
        g.style.top = `${rowPos[i]}px`;
        g.style.left = `${colStart[from]}px`;
        g.style.width = `${span(colStart, t.cols, from, to)}px`;
      }
    }
  }
}
