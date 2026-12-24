// 앱 상태와 모드 전환, 1초 틱 루프, 저장, main 프로세스 이벤트 연결.
import { h, toast } from './dom.js';
import { S } from './strings.js';
import { GridView } from './grid-view.js';
import { attachEditLayer } from './edit-layer.js';
import { createToolbar } from './toolbar.js';
import { openPanelDialog } from './panel-dialog.js';
import { askCredentials } from './auth-dialog.js';
import { openCertList } from './cert-dialog.js';
import { newPanel } from '../shared/config.js';
import { resizeGrid } from '../shared/layout.js';
import { wantedMetrics } from '../shared/sysmon.js';
import { createSysStore } from './sys-store.js';

const api = window.dashboard;
const SAVE_DELAY_MS = 300;
const MEMORY_WARN_PANELS = 12;
const PILL_HIDE_MS = 2500;
const UNDO_MS = 8000;
const PENDING_CERT_MS = 30000;
const HEADERS_KEY = navigator.userAgent.includes('Mac') ? '⇧⌘H' : 'Ctrl+Shift+H';
// 패널이 아직 자기 webContents 와 연결되기 전에 도착한 인증서 오류(연결되면 전달)
const pendingCerts = new Map();
const sysStore = createSysStore();
let sysWanted = null; // main 에 마지막으로 알린 시스템 상태 항목(같으면 다시 보내지 않음)

const state = { d: null, editMode: false, maximizedId: null, hidden: false };
let view;
let toolbar;
let saveTimer = null;
let dirty = false; // 아직 디스크에 쓰지 않은 변경이 있음

function render() {
  document.body.classList.toggle('mode-edit', state.editMode);
  document.body.classList.toggle('mode-view', !state.editMode);
  // 제목줄 숨기기는 보기 모드에서만 — 편집 모드에서는 항상 보인다.
  document.body.classList.toggle('hide-heads', state.d.settings.hideHeaders && !state.editMode);
  document.getElementById('heads-pill').textContent = state.d.settings.hideHeaders ? S.showHeaders : S.hideHeaders;
  document.title = state.d.title || S.appName;
  toolbar.update(state.d);
  view.render(state.d, { editMode: state.editMode, maximizedId: state.maximizedId });
  document.getElementById('pill-title').textContent = state.d.title;
  syncSystemMetrics();
}

/** 화면의 시스템 칸들이 원하는 항목을 main 에 알린다. 창이 숨으면 빈 목록 = 수집 멈춤. */
function syncSystemMetrics() {
  const list = wantedMetrics(state.d.panels, state.hidden);
  const key = list.join(',');
  if (key === sysWanted) return;
  sysWanted = key;
  api.setSystemMetrics(list);
}

function saveSoon() {
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const snapshot = state.d;
    api.saveDashboard(snapshot).then(
      () => { if (state.d === snapshot) dirty = false; },
      (e) => toast(S.toastSaveFailed(e.message), 'error'),
    );
  }, SAVE_DELAY_MS);
}

// 저장 대기 중에 창을 닫아도 마지막 변경이 남도록 동기로 쓴다.
function flushOnClose() {
  if (!dirty || !state.d) return;
  clearTimeout(saveTimer);
  api.saveDashboardSync(state.d);
  dirty = false;
}

function warnIfMany() {
  if (state.d.panels.length > MEMORY_WARN_PANELS) toast(S.toastMemory, 'warn', 8000);
}

function commit(next) {
  state.d = next;
  if (state.maximizedId && !next.panels.some((p) => p.id === state.maximizedId)) state.maximizedId = null;
  render();
  saveSoon();
}

function setEditMode(on) {
  state.editMode = on;
  if (on) state.maximizedId = null;
  render();
}

function toggleHeaders() {
  const hide = !state.d.settings.hideHeaders;
  commit({ ...state.d, settings: { ...state.d.settings, hideHeaders: hide } });
  if (hide && !state.editMode) toast(S.toastHeadersHidden(HEADERS_KEY), 'info', 6000);
}

function toggleMaximize(id) {
  state.maximizedId = state.maximizedId === id ? null : id;
  render();
}

async function editPanel(id) {
  const model = state.d.panels.find((p) => p.id === id);
  if (!model) return;
  const r = await openPanelDialog(model, { isNew: false });
  if (r.action === 'save') commit({ ...state.d, panels: state.d.panels.map((p) => (p.id === id ? r.panel : p)) });
  if (r.action === 'delete') deletePanel(id);
}

function deletePanel(id) {
  const removed = state.d.panels.find((p) => p.id === id);
  if (!removed) return;
  commit({ ...state.d, panels: state.d.panels.filter((p) => p.id !== id) });
  toast(S.toastDeleted(removed.title || removed.url || S.untitled), 'info', UNDO_MS, {
    label: S.undo,
    onClick: () => {
      // 그 사이 다른 패널이 자리를 차지했으면 되돌리지 않는다.
      const g = state.d.grid;
      const fits = removed.x + removed.w <= g.cols && removed.y + removed.h <= g.rows;
      const free = !state.d.panels.some((p) => p.x < removed.x + removed.w && removed.x < p.x + p.w && p.y < removed.y + removed.h && removed.y < p.y + p.h);
      if (fits && free) commit({ ...state.d, panels: [...state.d.panels, removed] });
      else toast(S.toastNoRoom(1), 'warn');
    },
  });
}

async function addPanelAt(rect) {
  const r = await openPanelDialog(newPanel(rect), { isNew: true });
  if (r.action !== 'save') return;
  commit({ ...state.d, panels: [...state.d.panels, r.panel] });
  warnIfMany();
}

function changeTracks(dRows, dCols) {
  const g = state.d.grid;
  const r = resizeGrid(g, state.d.panels, g.rows + dRows, g.cols + dCols);
  if (!r.ok) {
    toast(S.toastNoRoom(r.homeless), 'warn');
    return;
  }
  if (r.grid.rows === g.rows && r.grid.cols === g.cols) return;
  commit({ ...state.d, grid: r.grid, panels: r.panels });
}

function refreshAll() {
  for (const p of view.panels.values()) p.refresh('manual');
}

function tick() {
  const now = Date.now();
  const offline = !navigator.onLine; // 절전 복귀 직후처럼 네트워크가 없으면 새로고침을 미룬다
  for (const p of view.panels.values()) p.tick(now, { hidden: state.hidden, offline });
}

function setupPill() {
  const pill = document.getElementById('pills');
  let timer = null;
  const show = () => {
    if (state.editMode) return;
    clearTimeout(timer);
    pill.classList.add('show');
  };
  const hideSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => pill.classList.remove('show'), PILL_HIDE_MS);
  };
  document.getElementById('hover-zone').addEventListener('mouseenter', show);
  document.getElementById('hover-zone').addEventListener('mouseleave', hideSoon);
  pill.addEventListener('mouseenter', show);
  pill.addEventListener('mouseleave', hideSoon);
  document.getElementById('edit-pill').addEventListener('click', () => {
    pill.classList.remove('show');
    setEditMode(true);
  });
  document.getElementById('heads-pill').addEventListener('click', toggleHeaders);
}

function wireMain() {
  api.onMenu((cmd) => {
    if (cmd === 'toggle-edit') setEditMode(!state.editMode);
    if (cmd === 'refresh-all') refreshAll();
    if (cmd === 'toggle-headers') toggleHeaders();
  });
  api.onWindowVisible((visible) => {
    state.hidden = !visible;
    syncSystemMetrics();
    if (visible) tick();
  });
  const escape = () => {
    if (document.querySelector('dialog[open]')) return;
    if (state.maximizedId) toggleMaximize(state.maximizedId);
  };
  api.onGuestEscape(escape);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') escape();
  });

  api.onAuthRequest(async (req) => {
    const panel = view.panelByWebContentsId(req.wcId);
    const canRemember = await api.canRememberCredentials().catch(() => false);
    const answer = await askCredentials(req, { panelTitle: panel?.titleEl.textContent, canRemember });
    api.respondAuth(req.requestId, answer);
  });
  api.onCertError((info) => {
    const panel = view.panelByWebContentsId(info.wcId);
    if (panel) {
      panel.showCertError(info);
      return;
    }
    const now = Date.now();
    for (const [id, v] of pendingCerts) if (now - v.at > PENDING_CERT_MS) pendingCerts.delete(id);
    pendingCerts.set(info.wcId, { info, at: now });
  });
  window.addEventListener('online', () => {
    for (const p of view.panels.values()) p.onOnline();
  });
  window.addEventListener('beforeunload', flushOnClose);
}

async function init() {
  // 컴퓨터 정보는 설정과 함께 받아 시작이 늦어지지 않게 한다.
  const [{ dashboard, recovered }, sysInfo] = await Promise.all([
    api.loadDashboard(),
    api.systemInfo().catch(() => ({ hostname: '', cores: 0 })),
  ]);
  state.d = dashboard;
  api.onSystemSample((s) => sysStore.push(s));

  toolbar = createToolbar({
    onTitle: (t) => {
      state.d = { ...state.d, title: t };
      document.title = t || S.appName;
      document.getElementById('pill-title').textContent = t;
      saveSoon();
    },
    onRows: (delta) => changeTracks(delta, 0),
    onCols: (delta) => changeTracks(0, delta),
    onResetRatio: () => commit({ ...state.d, grid: { ...state.d.grid, colSizes: state.d.grid.colSizes.map(() => 1), rowSizes: state.d.grid.rowSizes.map(() => 1) } }),
    onCerts: () => openCertList(api),
    onPersist: (on) => commit({ ...state.d, settings: { ...state.d.settings, persistSessionCookies: on } }),
    onExport: async () => {
      const r = await api.exportDashboard(state.d).catch((e) => ({ ok: false, error: e.message }));
      if (r.ok) toast(S.toastExported);
      else if (r.error) toast(S.toastExportFailed(r.error), 'error');
    },
    onImport: async () => {
      const r = await api.importDashboard().catch((e) => ({ ok: false, error: e.message }));
      if (r.ok) {
        // 가져오는 것은 제목·격자·패널. 이 컴퓨터의 설정(세션 유지 등)은 그대로 둔다.
        commit({ ...r.dashboard, settings: state.d.settings });
        toast(S.toastImported);
        warnIfMany();
      } else if (!r.canceled) {
        toast(S.toastImportFailed(r.error), 'error');
      }
    },
    onDone: () => setEditMode(false),
  });
  document.body.prepend(toolbar.el);

  view = new GridView(document.getElementById('grid'), {
    panelHooks: {
      onEdit: editPanel,
      onDelete: deletePanel,
      onToggleMaximize: toggleMaximize,
      trustCert: (info) => api.trustCert(info),
      lastInputAt: (wcId) => api.lastInputAt(wcId),
      clearAuthCancel: (wcId) => api.clearAuthCancel(wcId),
      onAttached: (panel) => {
        const pending = pendingCerts.get(panel.wcId);
        if (!pending) return;
        pendingCerts.delete(panel.wcId);
        panel.showCertError(pending.info);
      },
    },
    sys: { store: sysStore, info: sysInfo },
    onAddAt: addPanelAt,
  });
  attachEditLayer(view, { getDashboard: () => state.d, commit, onEdit: editPanel, onAddAt: addPanelAt });

  document.getElementById('pill-label').textContent = S.edit;
  setupPill();
  wireMain();
  state.editMode = state.d.panels.length === 0;
  render();
  if (recovered) toast(S.toastRecovered, 'warn', 10000);
  if (state.d.panels.length === 0) toast(S.firstRunHint, 'info', 10000);
  warnIfMany();
  setInterval(tick, 1000);
}

init().catch((e) => {
  document.body.append(h('pre', { class: 'fatal', text: String(e?.stack || e) }));
});
