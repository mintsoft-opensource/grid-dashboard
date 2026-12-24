// 시스템 상태 칸: 웹페이지 대신 이 컴퓨터의 CPU·메모리 등을 btop 처럼 항목마다 테두리 상자로 그린다.
// 값은 공용 저장소(sys-store)에서 받고, 상자 배치와 상자마다 모양은 sys-layout.js 가 칸 크기로 정한다.
// 격자·편집 레이어가 웹 칸(Panel)과 똑같이 다루도록 같은 이름의 멤버를 둔다(새로고침 관련은 하는 일 없음).
import { h } from './dom.js';
import { S } from './strings.js';
import { buildEditCover } from './panel-chrome.js';
import { sysLayout } from './sys-layout.js';
import { HISTORY_MS, levelOf, formatBytes, formatBytesPair, formatRate } from '../shared/sysmon.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const GW = 600; // 그래프 viewBox 폭(높이 100)
// 표본 간격이 이보다 벌어지면(창이 숨어 있던 동안 등) 그래프 선을 잇지 않는다.
const GAP_BREAK_MS = { cpu: 5000, mem: 5000, net: 10000 };
const LIST_METRICS = ['disk', 'gpu']; // 줄 수가 배치(상자 높이)를 바꾸는 항목
const RELAYOUT_ON = [...LIST_METRICS, 'cpu'];
let uid = 0; // 그래프 채움 그라디언트 id(칸이 여러 개여도 겹치지 않게)

const clampPct = (n) => Math.max(0, Math.min(100, Number(n) || 0));
const pct = (n) => `${Math.round(n)}%`;
const pct1 = (n) => `${(Math.round((Number(n) || 0) * 10) / 10).toFixed(1)}%`;
const lv = (n) => `lv-${levelOf(n)}`;
const deg = (n) => `${Math.round(n)}°C`;
const stateOf = (s) => (!s ? 'wait' : s.ok ? 'ok' : 'off');
const stateText = (st) => (st === 'wait' ? S.sysReading : S.sysUnreadable);

/** CSS 변수는 CSSOM 으로 준다(style 속성 문자열보다 안전하고 값만 바꾸기 쉽다). */
function vars(el, map) {
  for (const [k, v] of Object.entries(map)) el.style.setProperty(`--${k}`, String(v));
  return el;
}
function svg(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
/** 단계 색 막대: 끝까지 깔린 민트→노랑→빨강 위에 빈 부분을 덮어, 막대 끝 색이 곧 단계. */
const meter = (v = 0, cls = '') => vars(h('span', { class: `meter ${cls}`.trim() }), { v: clampPct(v) });
function setNum(el, text, cls = '') {
  el.textContent = text;
  for (const c of [...el.classList]) if (c.startsWith('lv-')) el.classList.remove(c);
  if (cls) el.classList.add(cls);
}
function markState(el, s) {
  const st = stateOf(s);
  el.dataset.state = st;
  if (s) el.dataset.at = String(s.at);
  return st;
}

// ── 그래프 ──

/** 최근 60초 그래프. mirror 면 가운데 선 기준 받기는 위로(민트), 보내기는 아래로(파랑). */
function createGraph({ mirror = false } = {}) {
  const id = `sysg${uid++}`;
  const el = svg('svg', { viewBox: `0 0 ${GW} 100`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const defs = svg('defs');
  el.append(defs);
  if (mirror) el.append(svg('line', { class: 'g-base', x1: 0, x2: GW, y1: 50, y2: 50 }));
  else el.append(svg('line', { class: 'g-grid', x1: 0, x2: GW, y1: 50, y2: 50 }), svg('line', { class: 'g-base', x1: 0, x2: GW, y1: 100, y2: 100 }));
  const series = (mirror ? ['rx', 'tx'] : ['main']).map((name) => {
    const down = name === 'tx';
    const grad = svg('linearGradient', { id: `${id}${name}`, x1: 0, x2: 0, y1: down ? 1 : 0, y2: down ? 0 : 1 });
    grad.append(svg('stop', { offset: 0, class: `g-stop ${name}`, 'stop-opacity': 0.28 }), svg('stop', { offset: 1, class: `g-stop ${name}`, 'stop-opacity': 0.03 }));
    defs.append(grad);
    const fill = svg('path', { fill: `url(#${id}${name})` });
    const line = svg('path', { class: `g-line ${name}` });
    el.append(fill, line);
    return { fill, line, base: mirror ? 50 : 100 };
  });
  return { el: h('div', { class: 'graph' }, el, h('span', { class: 'g-cap', text: S.sysGraphSpan })), series };
}

/** points: [{ at, v }]. 오른쪽 끝 = 가장 최근 표본(빈 데 없이 붙음), 왼쪽 끝 = 그보다 60초 전. */
function drawSeries(s, points, toY, breakMs) {
  const end = points.length ? points.at(-1).at : 0;
  const segs = [];
  let cur = null;
  let prevAt = -Infinity;
  for (const p of points) {
    const x = (GW - ((end - p.at) / HISTORY_MS) * GW).toFixed(1);
    if (!cur || p.at - prevAt > breakMs) segs.push((cur = []));
    cur.push(`${x},${toY(p.v).toFixed(1)}`);
    prevAt = p.at;
  }
  const b = s.base;
  s.line.setAttribute('d', segs.map((g) => `M${g.join('L')}`).join(''));
  s.fill.setAttribute('d', segs.map((g) => `M${g[0].split(',')[0]},${b}L${g.join('L')}L${g.at(-1).split(',')[0]},${b}Z`).join(''));
}
const clearGraph = (g) => {
  for (const s of g.series) drawSeries(s, [], () => 0, 0);
};

// ── 상자 ──

function frame(metric, node, aside = null) {
  const el = h('section', { class: `sbox${node.f ? '' : ' auto'}${node.fill ? ' fill' : ''}`, dataset: { metric, state: 'wait' } },
    h('span', { class: 'sbox-label', text: S.sysLabel[metric] }), aside);
  if (node.f) vars(el, { f: node.f });
  return el;
}
function hero(small) {
  const num = h('span', { class: `num${small ? ' s' : ''}` });
  const sub = h('span', { class: 'sub' });
  return { el: h('div', { class: 'hero' }, num, sub), num, sub };
}
/** 못 읽는 값은 0 이 아니라 '—' 와 안내로. */
function heroState(hr, st) {
  setNum(hr.num, '—');
  hr.sub.textContent = stateText(st);
  hr.sub.title = stateText(st); // 좁아서 잘려도 전체 문장을 볼 수 있게
}

// 상자를 만드는 함수: (배치 나무의 상자, { store, size }) → { el, renders: { 항목: 다시 그리기 } }
const BOXES = {
  cpu(node, P) {
    const temp = node.temp ? h('span', { class: 'sbox-aside', dataset: { metric: 'temp', state: 'wait' } }) : null;
    const el = frame('cpu', node, temp);
    const hr = hero(P.size !== 'md');
    el.append(hr.el);
    const strip = node.cores === 'strip' ? h('div', { class: `strip${!node.graph && node.f ? ' grow' : ''}` }) : null;
    if (strip) el.append(strip);
    let graph = null;
    let list = null;
    if (node.graph) {
      graph = createGraph();
      const main = h('div', { class: 'cpu-main' }, graph.el);
      if (node.cores === 'side') {
        list = h('div', { class: 'cores' });
        list.style.gridTemplateColumns = `repeat(${node.coreCols}, 118px)`;
        main.append(list);
      }
      el.append(main);
    }
    const cpu = () => {
      const s = P.store.latest('cpu');
      const st = markState(el, s);
      if (st !== 'ok') {
        heroState(hr, st);
        strip?.replaceChildren();
        list?.replaceChildren();
        if (graph) clearGraph(graph);
        return;
      }
      const v = s.value;
      setNum(hr.num, pct(v.total), lv(v.total));
      hr.sub.textContent = S.sysCores(v.cores.length);
      hr.sub.title = '';
      if (strip) {
        if (strip.children.length !== v.cores.length) {
          strip.replaceChildren(...v.cores.map(() => h('i', { dataset: { core: '' } })));
          // 코어가 아주 많으면 막대 사이를 좁혀 막대가 사라지지 않게
          strip.style.gap = v.cores.length > 48 ? '0' : v.cores.length > 24 ? '1px' : '';
        }
        v.cores.forEach((c, i) => {
          const bar = strip.children[i];
          bar.className = lv(c);
          bar.title = `${i + 1}: ${pct(c)}`;
          vars(bar, { v: clampPct(c) });
        });
      }
      if (list) {
        if (list.children.length !== v.cores.length) {
          list.replaceChildren(...v.cores.map((_, i) => h('div', { class: 'core', dataset: { core: '' } },
            h('span', { class: 'ci', text: String(i + 1) }), meter(0, 'thin'), h('span', { class: 'cv' }))));
        }
        v.cores.forEach((c, i) => {
          const row = list.children[i];
          vars(row.children[1], { v: clampPct(c) });
          setNum(row.children[2], pct(c), c >= 60 ? lv(c) : '');
        });
      }
      if (graph) {
        const hist = P.store.history('cpu').map((q) => ({ at: q.at, v: q.value.total }));
        drawSeries(graph.series[0], hist, (y) => 100 - clampPct(y), GAP_BREAK_MS.cpu);
      }
    };
    const renders = { cpu };
    if (temp) {
      // 온도는 CPU 상자 오른쪽 위 모서리(따로 한 줄을 차지하지 않게)
      renders.temp = () => {
        const s = P.store.latest('temp');
        const st = markState(temp, s);
        temp.title = st === 'off' ? `${S.sysLabel.temp}: ${S.sysUnreadable}` : '';
        if (st !== 'ok') {
          temp.replaceChildren(`${S.sysLabel.temp} ${st === 'wait' ? S.sysReading : S.sysShortUnreadable}`);
          return;
        }
        const t = s.value;
        const more = Math.round(t.max) > Math.round(t.main) ? ` · ${S.sysMaxTemp(deg(t.max))}` : '';
        temp.replaceChildren(h('span', { class: lv(t.main), text: deg(t.main) }), more);
      };
    }
    return { el, renders };
  },

  mem(node, P) {
    const el = frame('mem', node);
    const hr = hero(P.size !== 'md');
    const bar = meter();
    el.append(hr.el, h('div', { class: 'mem-meter' }, bar));
    const graph = node.graph ? createGraph() : null;
    if (graph) el.append(graph.el);
    const mem = () => {
      const s = P.store.latest('mem');
      const st = markState(el, s);
      if (st !== 'ok') {
        heroState(hr, st);
        vars(bar, { v: 0 });
        if (graph) clearGraph(graph);
        return;
      }
      const v = s.value;
      setNum(hr.num, pct(v.pct), lv(v.pct));
      hr.sub.textContent = formatBytesPair(v.used, v.total);
      hr.sub.title = '';
      vars(bar, { v: clampPct(v.pct) });
      if (graph) {
        const hist = P.store.history('mem').map((q) => ({ at: q.at, v: q.value.pct }));
        drawSeries(graph.series[0], hist, (y) => 100 - clampPct(y), GAP_BREAK_MS.mem);
      }
    };
    return { el, renders: { mem } };
  },

  net(node, P) {
    // 그래프 세로 눈금(최대 속도)은 상자 오른쪽 위 모서리에(그래프 선과 겹치지 않게)
    const peak = node.graph ? h('span', { class: 'sbox-aside' }) : null;
    const el = frame('net', node, peak);
    const rx = h('span', { class: 'num s c-rx', title: S.sysRecv });
    const tx = h('span', { class: 'num t c-tx', title: S.sysSend });
    el.append(h('div', { class: `net-hero${node.stack ? ' stack' : ''}` }, rx, tx));
    const graph = node.graph ? createGraph({ mirror: true }) : null;
    if (graph) el.append(graph.el);
    const net = () => {
      const s = P.store.latest('net');
      const st = markState(el, s);
      if (st !== 'ok') {
        setNum(rx, '—');
        tx.className = 'sub';
        tx.textContent = stateText(st);
        tx.title = stateText(st);
        if (graph) clearGraph(graph);
        if (peak) peak.textContent = '';
        return;
      }
      const v = s.value;
      rx.textContent = `↓ ${formatRate(v.rx)}`;
      tx.className = 'num t c-tx';
      tx.title = S.sysSend;
      tx.textContent = `↑ ${formatRate(v.tx)}`;
      if (graph) {
        const hist = P.store.history('net');
        // 둘 중 큰 값에 맞춰 세로 눈금을 정한다(아주 작은 흔들림이 꽉 차 보이지 않게 최소 1KB/s).
        const top = Math.max(1024, ...hist.map((q) => Math.max(q.value.rx, q.value.tx)));
        drawSeries(graph.series[0], hist.map((q) => ({ at: q.at, v: q.value.rx })), (y) => 50 - (y / top) * 46, GAP_BREAK_MS.net);
        drawSeries(graph.series[1], hist.map((q) => ({ at: q.at, v: q.value.tx })), (y) => 50 + (y / top) * 46, GAP_BREAK_MS.net);
        peak.textContent = S.sysNetPeak(formatRate(top));
      }
    };
    return { el, renders: { net } };
  },

  disk(node, P) {
    const el = frame('disk', node);
    const list = h('div', { class: `list disk-list${node.detail ? '' : ' nodetail'}` });
    el.append(list);
    const disk = () => {
      const s = P.store.latest('disk');
      const st = markState(el, s);
      if (st !== 'ok') return list.replaceChildren(h('span', { class: 'note', text: stateText(st) }));
      list.replaceChildren(...s.value.map((d) => {
        const detail = formatBytesPair(d.used, d.size);
        return h('div', { class: 'r' },
          h('span', { class: 'nm', text: d.mount, title: `${d.mount} · ${pct(d.pct)} · ${detail}` }),
          meter(d.pct),
          h('span', { class: `n ${lv(d.pct)}`, text: pct(d.pct) }),
          node.detail ? h('span', { class: 'n dim', text: detail }) : null);
      }));
    };
    return { el, renders: { disk } };
  },

  gpu(node, P) {
    const el = frame('gpu', node);
    const list = h('div', { class: `list gpu-list${node.detail ? '' : ' nodetail'}` });
    el.append(list);
    const gpu = () => {
      const s = P.store.latest('gpu');
      const st = markState(el, s);
      if (st !== 'ok') return list.replaceChildren(h('span', { class: 'note', text: stateText(st) }));
      list.replaceChildren(...s.value.map((g) => {
        if (g.util == null) {
          return h('div', { class: 'r' }, h('span', { class: 'nm dim', text: g.model, title: g.model }), h('span', { class: 'span3', text: S.sysUtilUnreadable }));
        }
        const mem = g.memTotal == null ? '' : `${g.memUsed == null ? '—' : formatBytes(g.memUsed)} / ${formatBytes(g.memTotal)}`;
        return h('div', { class: 'r' },
          h('span', { class: 'nm', text: g.model, title: [g.model, pct(g.util), mem].filter(Boolean).join(' · ') }),
          meter(g.util),
          h('span', { class: `n ${lv(g.util)}`, text: pct(g.util) }),
          node.detail ? h('span', { class: 'n dim', text: mem }) : null);
      }));
    };
    return { el, renders: { gpu } };
  },

  proc(node, P) {
    const el = frame('proc', node, h('span', { class: 'sbox-aside', text: S.sysByCpu }));
    const list = h('div', { class: `list proc-list${node.mem ? '' : ' nomem'}` });
    el.append(list);
    const head = () => h('div', { class: 'r' },
      h('span', { class: 'nm h', text: S.sysProcHead.name }),
      h('span', { class: 'n h', text: S.sysProcHead.cpu }),
      node.mem ? h('span', { class: 'n h', text: S.sysProcHead.mem }) : null);
    const proc = () => {
      const s = P.store.latest('proc');
      const st = markState(el, s);
      if (st !== 'ok') return list.replaceChildren(head(), h('span', { class: 'note', text: stateText(st) }));
      // 오른쪽 정렬 막대로 순위를 보인다(1위 기준, 다 낮을 때 부풀지 않게 최소 5%)
      const top = Math.max(5, s.value[0]?.cpu || 0);
      list.replaceChildren(head(), ...s.value.slice(0, node.rows).map((p) => h('div', { class: 'r' },
        h('span', { class: 'nm', text: p.name, title: p.name }),
        vars(h('span', { class: `n cpu${p.cpu >= 60 ? ` ${lv(p.cpu)}` : ''}`, text: pct1(p.cpu) }), { w: Math.round((Math.min(p.cpu, top) / top) * 100) }),
        node.mem ? h('span', { class: 'n dim', text: formatBytes(p.mem) }) : null)));
    };
    return { el, renders: { proc } };
  },

  temp(node, P) {
    const el = frame('temp', node);
    const hr = hero(P.size !== 'md');
    el.append(hr.el);
    const temp = () => {
      const s = P.store.latest('temp');
      const st = markState(el, s);
      if (st !== 'ok') return heroState(hr, st);
      setNum(hr.num, deg(s.value.main), lv(s.value.main));
      hr.sub.textContent = S.sysMaxTemp(deg(s.value.max));
      hr.sub.title = '';
    };
    return { el, renders: { temp } };
  },
};

/** 아주 작은 칸: 항목마다 이름과 숫자(그리고 가는 막대) 한 조각. */
function buildChips(P, metrics) {
  const root = h('div', { class: 'chips' });
  const renders = {};
  for (const m of metrics) {
    const k = h('span', { class: 'k' });
    const v = h('span', { class: 'v' });
    const bar = ['cpu', 'mem', 'disk', 'gpu'].includes(m) ? meter() : null;
    const el = h('div', { class: 'chip', dataset: { metric: m, state: 'wait' } }, h('div', { class: 't' }, k, v), bar);
    root.append(el);
    renders[m] = () => {
      const s = P.store.latest(m);
      const st = markState(el, s);
      k.textContent = S.sysLabel[m];
      el.title = '';
      if (st !== 'ok') {
        setNum(v, '—');
        el.title = `${S.sysLabel[m]}: ${stateText(st)}`;
        if (bar) vars(bar, { v: 0 });
        return;
      }
      const x = s.value;
      let text = '';
      let level = null;
      switch (m) {
        case 'cpu':
          [text, level] = [pct(x.total), x.total];
          break;
        case 'mem':
          [text, level] = [pct(x.pct), x.pct];
          el.title = formatBytesPair(x.used, x.total);
          break;
        case 'net':
          text = `↓${formatRate(x.rx)}`;
          el.title = `${S.sysRecv} ${formatRate(x.rx)} · ${S.sysSend} ${formatRate(x.tx)}`;
          break;
        case 'disk': {
          const top = x.reduce((a, b) => (b.pct > a.pct ? b : a));
          k.textContent = top.mount;
          [text, level] = [pct(top.pct), top.pct];
          break;
        }
        case 'proc':
          k.textContent = x[0].name;
          el.title = x[0].name;
          text = pct1(x[0].cpu);
          break;
        case 'gpu': {
          const g = x.find((q) => q.util != null);
          if (g) [text, level] = [pct(g.util), g.util];
          else text = '—';
          el.title = g ? g.model : S.sysUtilUnreadable;
          break;
        }
        default:
          [text, level] = [deg(x.main), x.main];
      }
      setNum(v, text, m === 'net' ? 'c-rx' : level == null ? '' : lv(level));
      if (bar) vars(bar, { v: clampPct(level) });
    };
  }
  return { el: root, renders };
}

export class SystemPanel {
  kind = 'system';

  /** sys: { store: createSysStore(), info: { hostname, cores } } */
  constructor(model, hooks, sys) {
    this.model = model;
    this.hooks = hooks;
    this.sys = sys;
    this.renders = new Map(); // 항목 → 다시 그리기
    this.layoutKey = '';
    this.#build();
    this.off = sys.store.subscribe((s) => {
      if (!this.model.metrics.includes(s.metric)) return;
      // 디스크·GPU 줄 수(와 첫 CPU 표본의 코어 수)가 배치를 바꿀 수 있으므로 배치부터(바뀌었으면 거기서 모두 다시 그린다)
      if (!(RELAYOUT_ON.includes(s.metric) && this.#relayout())) {
        this.renders.get(s.metric)?.();
        this.#fitChips(); // 숫자 폭이 바뀌면 들어가는 조각 수도 바뀐다
      }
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
    this.root = h('div', { class: 'sys' });
    this.body = h('div', { class: 'panel-body sys-body' }, this.root);
    const cover = buildEditCover(this.model, this.hooks);
    this.coverTitle = cover.titleEl;
    this.coverInfo = cover.infoEl;
    this.el = h('section', { class: 'panel panel-system', dataset: { id: this.model.id } }, this.bar, this.head, this.body, cover.el);
    this.#relayout();
    this.#renderHead();
  }

  /** 디스크·GPU 줄 수(배치가 상자 높이를 정하는 데 쓴다). 아직 못 받았으면 안내 한 줄. */
  #rowCounts() {
    const rows = {};
    for (const m of LIST_METRICS) {
      const s = this.sys.store.latest(m);
      rows[m] = s?.ok && Array.isArray(s.value) ? s.value.length : 1;
    }
    return rows;
  }

  /** 칸 크기에 맞춰 배치를 정하고, 바뀌었으면 상자를 새로 만든다. 배율은 안쪽에 CSS zoom 으로. @returns 새로 만들었는지 */
  #relayout() {
    const z = this.model.zoom || 1;
    const w = this.body.clientWidth / z;
    const hgt = this.body.clientHeight / z;
    Object.assign(this.root.style, { width: `${w}px`, height: `${hgt}px`, zoom: String(z) });
    // 코어 수는 받은 표본이 있으면 그것을(컴퓨터 정보를 못 받았어도 코어 목록이 상자를 넘치지 않게)
    const cpu = this.sys.store.latest('cpu');
    const cores = (cpu?.ok && cpu.value.cores?.length) || this.sys.info.cores;
    const l = sysLayout(w, hgt, this.model.metrics, { cores, rows: this.#rowCounts() });
    const key = JSON.stringify(l);
    if (key === this.layoutKey) {
      this.#fitChips(); // 숫자 조각 배치는 크기와 상관없이 같으므로 크기가 바뀌면 들어가는 조각만 다시 고른다
      return false;
    }
    this.layoutKey = key;
    this.body.dataset.size = l.size;
    this.root.className = `sys${l.size === 'sm' ? ' sm' : l.size === 'chips' ? ' tiny' : ''}`;
    this.renders.clear();
    const P = { store: this.sys.store, size: l.size };
    if (l.size === 'chips') {
      const c = buildChips(P, this.model.metrics);
      this.root.replaceChildren(c.el);
      for (const [m, fn] of Object.entries(c.renders)) this.renders.set(m, fn);
    } else {
      this.root.replaceChildren(this.#buildNode(l.root, P));
    }
    for (const fn of this.renders.values()) fn();
    this.#fitChips();
    return true;
  }

  /** 숫자 조각: 칸 안에 다 들어가는 조각만 앞에서부터 보인다(반쯤 잘린 줄의 숫자는 잘못 읽힌다). */
  #fitChips() {
    const box = this.root.querySelector(':scope > .chips');
    if (!box) return;
    const chips = [...box.children];
    for (const c of chips) c.hidden = false;
    const r = box.getBoundingClientRect();
    const cut = chips.findIndex((c) => {
      const q = c.getBoundingClientRect();
      return q.bottom > r.bottom + 0.5 || q.right > r.right + 0.5;
    });
    if (cut >= 0) for (const c of chips.slice(cut)) c.hidden = true;
  }

  #buildNode(n, P) {
    if (n.kind === 'box') {
      const b = BOXES[n.metric](n, P);
      for (const [m, fn] of Object.entries(b.renders)) this.renders.set(m, fn);
      return b.el;
    }
    const el = h('div', { class: `lay ${n.kind}${n.f ? '' : ' auto'}${n.fill ? ' fill' : ''}` }, n.kids.map((k) => this.#buildNode(k, P)));
    if (n.f) vars(el, { f: n.f });
    return el;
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

  update(model) {
    const prev = this.model;
    this.model = model;
    if (prev.metrics.join() !== model.metrics.join()) this.layoutKey = '';
    if (!this.layoutKey || prev.zoom !== model.zoom) this.#relayout();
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
