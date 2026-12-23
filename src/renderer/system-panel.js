// 시스템 상태 칸: 웹페이지 대신 이 컴퓨터의 CPU·메모리 등을 그린다. 값은 공용 저장소(sys-store)에서 받는다.
// 격자·편집 레이어가 웹 칸(Panel)과 똑같이 다루도록 같은 이름의 멤버를 둔다(새로고침 관련은 하는 일 없음).
import { h } from './dom.js';
import { S } from './strings.js';
import { buildEditCover } from './panel-chrome.js';
import { sysLayout } from './sys-layout.js';
import { HISTORY_MS, levelOf, formatBytes, formatRate } from '../shared/sysmon.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const GRAPH_W = 600;
// 표본 간격이 이보다 벌어지면(창이 숨어 있던 동안 등) 그래프 선을 잇지 않는다.
const GAP_BREAK_MS = { cpu: 5000, mem: 5000, net: 10000 };
const MAX_PROCS = 10;
const PAD_X = 8; // .sys-grid 안쪽 여백(CSS 와 같게)
const PAD_Y = 6;
const LIST_METRICS = new Set(['disk', 'proc', 'gpu']);

const clampPct = (n) => Math.max(0, Math.min(100, Number(n) || 0));
const pct = (n) => `${Math.round(n)}%`;
const lv = (n) => `lv-${levelOf(n)}`;

function svg(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** 그래프(최근 60초, 선 + 아래 채움). series 이름은 CSS 클래스로 색을 정한다. */
function createGraph(series) {
  const el = svg('svg', { class: 'sys-graph', viewBox: `0 0 ${GRAPH_W} 100`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const paths = series.map((name) => {
    const fill = svg('path', { class: `g-fill ${name}` });
    const line = svg('path', { class: `g-line ${name}` });
    el.append(fill, line);
    return { fill, line };
  });
  return { el, paths };
}

/** points: [{ at, y(0~100) }]. 오른쪽 끝이 지금, 왼쪽 끝이 60초 전. */
function drawSeries(path, points, now, breakMs) {
  const segs = [];
  let cur = null;
  let prevAt = -Infinity;
  for (const p of points) {
    const x = (GRAPH_W - ((now - p.at) / HISTORY_MS) * GRAPH_W).toFixed(1);
    const y = (100 - clampPct(p.y)).toFixed(1);
    if (!cur || p.at - prevAt > breakMs) segs.push((cur = []));
    cur.push(`${x},${y}`);
    prevAt = p.at;
  }
  path.line.setAttribute('d', segs.map((s) => `M${s.join('L')}`).join(''));
  path.fill.setAttribute('d', segs.map((s) => `M${s[0].split(',')[0]},100L${s.join('L')}L${s.at(-1).split(',')[0]},100Z`).join(''));
}

/** 목록 한 줄: 이름 | (막대) | 숫자 | (자세히 — 좁으면 CSS 가 숨김). */
function row({ name, value = null, num, detail = '', muted = false }) {
  const bar = value == null ? null : h('span', { class: `sys-bar ${lv(value)}` }, h('i', { style: `width:${clampPct(value)}%` }));
  return h('div', { class: `sys-row${bar ? '' : ' nobar'}`, title: [name, num, detail].filter(Boolean).join(' · ') },
    h('span', { class: 'sys-name', text: name }),
    bar,
    h('span', { class: `sys-num${muted ? ' muted' : ''}`, text: num }),
    detail ? h('span', { class: 'sys-detail', text: detail }) : null);
}

function setValue(sec, text, cls = '') {
  sec.value.textContent = text;
  sec.value.className = `sys-value ${cls}`.trim();
}

function ensureGraph(sec, series) {
  if (!sec.parts?.graph) {
    const graph = createGraph(series);
    sec.main.replaceChildren(graph.el);
    sec.parts = { graph };
  }
  return sec.parts.graph;
}

// 항목별 그리기. panel 은 기록·배치를 얻으려고 받는다.
const RENDER = {
  cpu(panel, sec, v) {
    setValue(sec, pct(v.total), lv(v.total));
    sec.sub.textContent = S.sysCores(v.cores.length);
    if (!sec.parts?.cores || sec.parts.cores.children.length !== v.cores.length) {
      const cores = h('div', { class: 'sys-cores' }, v.cores.map(() => h('div', { class: 'sys-core' }, h('i'))));
      const graph = createGraph(['cpu']);
      sec.main.replaceChildren(cores, graph.el);
      sec.parts = { cores, graph };
    }
    v.cores.forEach((c, i) => {
      const bar = sec.parts.cores.children[i];
      bar.className = `sys-core ${lv(c)}`;
      bar.title = `${i + 1}: ${pct(c)}`;
      bar.firstChild.style.height = `${clampPct(c)}%`;
    });
    const hist = panel.sys.store.history('cpu');
    drawSeries(sec.parts.graph.paths[0], hist.map((q) => ({ at: q.at, y: q.value.total })), Date.now(), GAP_BREAK_MS.cpu);
  },
  mem(panel, sec, v) {
    setValue(sec, pct(v.pct), lv(v.pct));
    sec.sub.textContent = `${formatBytes(v.used)} / ${formatBytes(v.total)}`;
    const graph = ensureGraph(sec, ['mem']);
    const hist = panel.sys.store.history('mem');
    drawSeries(graph.paths[0], hist.map((q) => ({ at: q.at, y: q.value.pct })), Date.now(), GAP_BREAK_MS.mem);
  },
  net(panel, sec, v) {
    setValue(sec, `↓ ${formatRate(v.rx)}`, 'c-rx');
    sec.value.title = S.sysRecv;
    sec.sub.textContent = `↑ ${formatRate(v.tx)}`;
    sec.sub.className = 'sys-sub c-tx';
    sec.sub.title = S.sysSend;
    const graph = ensureGraph(sec, ['rx', 'tx']);
    const hist = panel.sys.store.history('net');
    // 둘 중 큰 값에 맞춰 세로 눈금을 정한다(너무 작은 흔들림이 꽉 차 보이지 않게 최소 1KB/s).
    const top = Math.max(1024, ...hist.map((q) => Math.max(q.value.rx, q.value.tx)));
    const now = Date.now();
    drawSeries(graph.paths[0], hist.map((q) => ({ at: q.at, y: (q.value.rx / top) * 95 })), now, GAP_BREAK_MS.net);
    drawSeries(graph.paths[1], hist.map((q) => ({ at: q.at, y: (q.value.tx / top) * 95 })), now, GAP_BREAK_MS.net);
  },
  disk(panel, sec, list) {
    const top = list.reduce((a, b) => (b.pct > a.pct ? b : a));
    setValue(sec, pct(top.pct), lv(top.pct));
    sec.sub.textContent = top.mount;
    sec.main.replaceChildren(...list.slice(0, panel.layout.listRows)
      .map((d) => row({ name: d.mount, value: d.pct, num: pct(d.pct), detail: `${formatBytes(d.used)} / ${formatBytes(d.size)}` })));
  },
  proc(panel, sec, list) {
    setValue(sec, pct(list[0].cpu), lv(list[0].cpu));
    sec.sub.textContent = list[0].name;
    sec.main.replaceChildren(...list.slice(0, Math.min(MAX_PROCS, panel.layout.listRows))
      .map((p) => row({ name: p.name, num: pct(p.cpu), detail: formatBytes(p.mem) })));
  },
  gpu(panel, sec, list) {
    const readable = list.find((g) => g.util != null);
    if (readable) {
      setValue(sec, pct(readable.util), lv(readable.util));
      sec.sub.textContent = readable.model;
    } else {
      setValue(sec, '');
      sec.sub.textContent = `${list[0].model} · ${S.sysUtilUnreadable}`;
    }
    sec.main.replaceChildren(...list.slice(0, panel.layout.listRows).map((g) => {
      if (g.util == null) return row({ name: g.model, num: S.sysUtilUnreadable, muted: true });
      const mem = g.memTotal == null ? '' : `${g.memUsed == null ? '—' : formatBytes(g.memUsed)} / ${formatBytes(g.memTotal)}`;
      return row({ name: g.model, value: g.util, num: pct(g.util), detail: mem });
    }));
  },
  temp(panel, sec, t) {
    setValue(sec, `${Math.round(t.main)}°C`, lv(t.main));
    sec.sub.textContent = S.sysMaxTemp(`${Math.round(t.max)}°C`);
  },
};

export class SystemPanel {
  kind = 'system';

  /** sys: { store: createSysStore(), info: { hostname, cores } } */
  constructor(model, hooks, sys) {
    this.model = model;
    this.hooks = hooks;
    this.sys = sys;
    this.secs = new Map(); // metric → { el, value, sub, main, parts }
    this.layout = sysLayout(0, 0, model.metrics.length);
    this.#build();
    this.off = sys.store.subscribe((s) => {
      if (!this.secs.has(s.metric)) return;
      this.#renderMetric(s.metric);
      this.#renderHead();
    });
    this.ro = new ResizeObserver(() => this.#relayout());
    this.ro.observe(this.body);
  }

  #build() {
    this.dot = h('span', { class: 'dot' });
    this.titleEl = h('span', { class: 'title' });
    this.maxBtn = h('button', { class: 'icon', title: S.maximize, 'aria-label': S.maximize, text: '⤢', onclick: () => this.hooks.onToggleMaximize(this.model.id) });
    const settingsBtn = h('button', { class: 'icon', title: S.settings, 'aria-label': S.settings, text: '⚙', onclick: () => this.hooks.onEdit(this.model.id) });
    // 제목줄을 숨겼을 때 남는 선. 카운트다운이 없으므로 채움 없이 선만.
    this.bar = h('div', { class: 'head-bar', 'aria-hidden': 'true' });
    this.head = h('div', { class: 'panel-head', ondblclick: (e) => {
      if (e.target.closest('button')) return;
      this.hooks.onToggleMaximize(this.model.id);
    } }, this.dot, this.titleEl, settingsBtn, this.maxBtn);
    // 웹 칸과 같은 이유: 마우스로 누른 버튼이 포커스를 갖지 않게(숨긴 제목줄이 떠 있지 않게).
    this.head.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) e.preventDefault();
    });
    this.grid = h('div', { class: 'sys-grid' });
    this.body = h('div', { class: 'panel-body sys-body' }, this.grid);
    const cover = buildEditCover(this.model, this.hooks);
    this.coverTitle = cover.titleEl;
    this.coverInfo = cover.infoEl;
    this.el = h('section', { class: 'panel panel-system', dataset: { id: this.model.id } }, this.bar, this.head, this.body, cover.el);
    this.#buildSections();
    this.#renderHead();
  }

  #buildSections() {
    this.secs.clear();
    const els = this.model.metrics.map((m) => {
      const sec = {
        value: h('span', { class: 'sys-value' }),
        sub: h('span', { class: 'sys-sub' }),
        main: h('div', { class: LIST_METRICS.has(m) ? 'sys-main sys-list' : 'sys-main' }),
        parts: null,
      };
      sec.el = h('section', { class: 'sys-sec', dataset: { metric: m, state: 'wait' } },
        h('div', { class: 'sys-head' }, h('span', { class: 'sys-label', text: S.sysLabel[m] }), sec.value, sec.sub),
        sec.main);
      this.secs.set(m, sec);
      return sec.el;
    });
    this.grid.replaceChildren(...els);
    for (const m of this.secs.keys()) this.#renderMetric(m);
  }

  #renderMetric(metric) {
    const sec = this.secs.get(metric);
    const s = this.sys.store.latest(metric);
    const state = !s ? 'wait' : s.ok ? 'ok' : 'off';
    sec.el.dataset.state = state;
    if (s) sec.el.dataset.at = String(s.at);
    sec.sub.className = 'sys-sub';
    sec.sub.removeAttribute('title');
    sec.value.removeAttribute('title');
    if (state !== 'ok') {
      // 못 읽는 값은 0 이 아니라 안내로 보인다.
      setValue(sec, '');
      sec.sub.textContent = state === 'wait' ? S.sysReading : S.sysUnreadable;
      sec.main.replaceChildren();
      sec.parts = null;
      return;
    }
    RENDER[metric](this, sec, s.value);
  }

  #renderHead() {
    const m = this.model;
    const title = m.title || this.sys.info.hostname || S.sysThisComputer;
    this.titleEl.textContent = title;
    this.coverTitle.textContent = title;
    this.coverInfo.textContent = S.sysCoverInfo(m.metrics.length);
    const latest = m.metrics.map((k) => this.sys.store.latest(k));
    const status = latest.some((s) => s?.ok) ? 'ok' : latest.length && latest.every((s) => s && !s.ok) ? 'error' : 'idle';
    this.dot.className = `dot dot-${status}`;
    this.bar.classList.toggle('error', status === 'error');
  }

  /** 칸 크기에 맞춰 열 수·보여 줄 양을 정한다. 배율은 안쪽 격자에 CSS zoom 으로 준다. */
  #relayout() {
    const z = this.model.zoom || 1;
    const w = this.body.clientWidth / z;
    const hgt = this.body.clientHeight / z;
    const l = sysLayout(w - PAD_X * 2, hgt - PAD_Y * 2, this.model.metrics.length);
    Object.assign(this.grid.style, {
      width: `${w}px`,
      height: `${hgt}px`,
      zoom: String(z),
      gridTemplateColumns: `repeat(${l.cols}, minmax(0, 1fr))`,
      gridTemplateRows: `repeat(${l.rows}, minmax(0, 1fr))`,
    });
    const listChanged = this.layout.listRows !== l.listRows;
    this.layout = l;
    this.body.dataset.size = l.size;
    if (listChanged) for (const m of LIST_METRICS) if (this.secs.has(m)) this.#renderMetric(m);
  }

  update(model) {
    const prev = this.model;
    this.model = model;
    if (prev.metrics.join() !== model.metrics.join()) this.#buildSections();
    if (prev.metrics.length !== model.metrics.length || prev.zoom !== model.zoom) this.#relayout();
    this.#renderHead();
  }

  setMaximized(on) {
    this.el.classList.toggle('maximized', on);
    this.maxBtn.textContent = on ? '⤡' : '⤢';
    this.maxBtn.title = on ? S.restore : S.maximize;
  }

  destroy() {
    this.off();
    this.ro.disconnect();
    this.el.remove();
  }

  // 웹 칸 전용 동작: 시스템 상태 칸에서는 하는 일이 없다.
  tick() {}
  refresh() {}
  onOnline() {}
  showCertError() {}
  webContentsId() {
    return null;
  }
}
