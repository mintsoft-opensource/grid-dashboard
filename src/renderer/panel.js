// 패널 하나: 제목줄 + webview + 오류/인증서 덮개 + 편집 덮개. 새로고침 판단은 tick() 에서.
import { h, timeText } from './dom.js';
import { createRing, setRing } from './ring.js';
import { S } from './strings.js';
import { buildEditCover } from './panel-chrome.js';
import {
  IDLE_DEFER_MS, effectiveIntervalMs, isDue, shouldDeferForInput, remainingFraction, formatRemaining,
  isNetworkError, crashBackoffMs,
} from '../shared/scheduler.js';

const PARTITION = 'persist:dashboard';
const INPUT_TRACKER = `(() => {
  if (window.__dashTrack) return; window.__dashTrack = true; window.__dashLastInput = 0;
  const mark = () => { window.__dashLastInput = Date.now(); };
  for (const t of ['pointerdown', 'keydown', 'wheel']) addEventListener(t, mark, { capture: true, passive: true });
})()`;
const PROBE = '({ sx: scrollX, sy: scrollY, li: window.__dashLastInput || 0, href: location.href })';
const PROBE_TIMEOUT_MS = 2000;
const SCROLL_RESTORE_DELAYS = [0, 500, 1500];
const RECOVERED_BADGE_MS = 10000;
const CRASH_RESET_MS = 10 * 60 * 1000; // 10분 동안 안 죽으면 재생성 간격을 처음부터
// reload() 가 조용히 취소되는 경우(POST 결과 페이지의 재전송 확인 등) 이 시간 안에 탐색이 시작되지 않으면 GET 으로 다시 연다.
const START_WATCH_MS = 5000;

const isCertError = (code) => typeof code === 'number' && code <= -200 && code > -300;
const stripHash = (u) => (u || '').split('#')[0];
const withTimeout = (p, ms) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
const hostOf = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return '';
  }
};

export class Panel {
  kind = 'web';

  constructor(model, hooks) {
    this.model = model;
    this.hooks = hooks; // { onEdit, onDelete, onToggleMaximize, trustCert(info), lastInputAt(wcId), clearAuthCancel(wcId), onAttached(panel) }
    this.wcId = null;
    this.ready = false;
    this.pageTitle = '';
    this.s = {
      loading: false, failed: false, retriedOnce: false, lastLoadedAt: null, lastOkAt: null,
      httpCode: 0, error: null, cert: null, homeUrl: null, loadingHome: false,
      deferUntil: 0, refreshing: false, recoveredUntil: 0, pendingScroll: null,
      startWatch: null, crashCount: 0, lastCrashAt: 0,
    };
    this.#build();
    this.#navigate(model.url, true);
  }

  #build() {
    this.ring = createRing();
    this.dot = h('span', { class: 'dot' });
    this.titleEl = h('span', { class: 'title' });
    this.codeEl = h('span', { class: 'badge badge-err', hidden: true });
    this.recEl = h('span', { class: 'badge badge-rec', hidden: true, text: S.recovered });
    this.homeBtn = h('button', { class: 'icon', title: S.goHome, 'aria-label': S.goHome, hidden: true, text: '⌂', onclick: () => this.goHome() });
    this.timeEl = h('span', { class: 'time' });
    this.refreshBtn = h('button', { class: 'icon', title: S.refresh, 'aria-label': S.refresh, text: '⟳', onclick: () => this.refresh('manual') });
    this.maxBtn = h('button', { class: 'icon', title: S.maximize, 'aria-label': S.maximize, text: '⤢', onclick: () => this.hooks.onToggleMaximize(this.model.id) });
    // 보기 모드에서도 편집 모드로 바꾸지 않고 주소·새로고침 주기 등을 바로 고칠 수 있게 한다.
    this.settingsBtn = h('button', { class: 'icon', title: S.settings, 'aria-label': S.settings, text: '⚙', onclick: () => this.hooks.onEdit(this.model.id) });
    this.ringWrap = h('span', { class: 'ring-wrap' }, this.ring.el);
    // 제목줄을 숨겼을 때만 보이는 3px 선: 남은 시간만큼 줄어들고, 마우스를 올리면 제목줄이 나타난다.
    this.barFill = h('div', { class: 'head-bar-fill' });
    this.bar = h('div', { class: 'head-bar', 'aria-hidden': 'true' }, this.barFill);

    this.head = h('div', { class: 'panel-head', ondblclick: (e) => {
      if (e.target.closest('button')) return;
      this.hooks.onToggleMaximize(this.model.id);
    } }, this.dot, this.titleEl, this.codeEl, this.recEl, this.homeBtn, this.timeEl, this.ringWrap, this.refreshBtn, this.settingsBtn, this.maxBtn);
    // 마우스로 누른 제목줄 버튼이 포커스를 갖지 않게 한다(클릭은 그대로). 포커스가 남으면 대화상자를 Esc 로 닫은 뒤
    // 포커스가 이 버튼으로 돌아와 :focus-visible 이 되고, 숨긴 제목줄이 사이트 위에 계속 떠 있게 된다. Tab 이동은 그대로.
    this.head.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) e.preventDefault();
    });

    this.wv = document.createElement('webview');
    this.wv.setAttribute('partition', PARTITION);
    this.wv.setAttribute('allowpopups', '');
    this.overlay = h('div', { class: 'overlay', hidden: true });
    this.body = h('div', { class: 'panel-body' }, this.wv, this.overlay);

    const cover = buildEditCover(this.model, this.hooks);
    this.cover = cover.el;
    this.coverTitle = cover.titleEl;
    this.coverUrl = cover.infoEl;

    this.el = h('section', { class: 'panel', dataset: { id: this.model.id } }, this.bar, this.head, this.body, this.cover);
    this.#wire();
    this.#render();
  }

  #wire() {
    const wv = this.wv;
    const s = this.s;
    wv.addEventListener('did-attach', () => {
      if (this.webContentsId() != null) this.hooks.onAttached?.(this);
    });
    wv.addEventListener('dom-ready', () => {
      this.ready = true;
      try {
        wv.setZoomFactor(this.model.zoom);
      } catch { /* 아직 준비 안 됨 */ }
      wv.executeJavaScript(INPUT_TRACKER).catch(() => {});
    });
    // 로딩 상태는 메인 프레임 문서 탐색만으로 판단한다. did-start/stop-loading 은 iframe 로드에도 발생해
    // 광고·위젯 iframe 이 바뀔 때마다 새로고침 타이머가 리셋되고 오류 표시가 지워졌다.
    wv.addEventListener('did-start-navigation', (e) => {
      if (!e.isMainFrame || e.isInPlace) return;
      s.startWatch = null;
      s.loading = true;
      s.failed = false;
      s.error = null;
      s.httpCode = 0;
      this.#render();
    });
    wv.addEventListener('did-navigate', (e) => {
      s.httpCode = e.httpResponseCode || 0;
    });
    wv.addEventListener('did-fail-load', (e) => {
      if (!e.isMainFrame || e.errorCode === -3) return;
      s.failed = true;
      s.error = { code: e.errorCode, desc: e.errorDescription, url: e.validatedURL };
      this.#finishLoad();
    });
    wv.addEventListener('did-finish-load', () => {
      this.#finishLoad();
      this.#restoreScroll();
    });
    // 취소된 탐색(다운로드·204 등)은 위 두 이벤트가 오지 않으므로 전체 로딩이 끝날 때 마무리한다.
    wv.addEventListener('did-stop-loading', () => {
      if (s.loading && !s.startWatch) this.#finishLoad();
    });
    wv.addEventListener('page-title-updated', (e) => {
      this.pageTitle = e.title;
      this.#renderHead();
    });
    wv.addEventListener('render-process-gone', () => {
      const now = Date.now();
      if (now - s.lastCrashAt > CRASH_RESET_MS) s.crashCount = 0;
      s.crashCount += 1;
      s.lastCrashAt = now;
      const wait = crashBackoffMs(s.crashCount); // 로드할 때마다 죽는 페이지가 무한 재생성되지 않게
      s.failed = true;
      s.loading = false;
      s.startWatch = null;
      s.deferUntil = now + wait; // 기다리는 동안 틱이 따로 다시 열지 않게
      s.error = { code: 'crash', desc: S.crashed, url: this.#url() || this.model.url };
      this.#render();
      setTimeout(() => {
        s.recoveredUntil = Date.now() + RECOVERED_BADGE_MS;
        this.#navigate(s.error?.url || this.model.url, false);
      }, wait);
    });
  }

  #finishLoad() {
    const s = this.s;
    const now = Date.now();
    s.loading = false;
    s.startWatch = null;
    s.lastLoadedAt = now;
    if (!s.failed) {
      s.lastOkAt = now;
      s.retriedOnce = false;
      s.cert = null;
      if (s.loadingHome) s.homeUrl = this.#url();
    }
    s.loadingHome = false;
    this.#render();
  }

  /**
   * 이 패널 webview 의 webContents id. did-attach 이벤트가 탐색 이벤트보다 늦게 오는 경우가 있어
   * 이벤트를 기다리지 않고 필요할 때 직접 묻는다(main 이 보낸 인증서 오류를 패널에 연결할 때 필요).
   */
  webContentsId() {
    if (this.wcId == null) {
      try {
        this.wcId = this.wv.getWebContentsId();
      } catch {
        this.wcId = null; // 아직 연결 전
      }
    }
    return this.wcId;
  }

  #url() {
    try {
      return this.wv.getURL();
    } catch {
      return '';
    }
  }

  #navigate(url, isHome) {
    this.s.pendingScroll = null;
    if (!url) {
      this.wv.src = 'about:blank';
      this.#render();
      return;
    }
    this.s.loadingHome = isHome;
    this.s.loading = true;
    if (this.ready) this.s.startWatch = { at: Date.now(), kind: 'navigate' };
    this.wv.src = url; // 같은 값을 다시 넣으면 다시 불러온다
  }

  #restoreScroll() {
    const p = this.s.pendingScroll;
    this.s.pendingScroll = null;
    if (!p || stripHash(this.#url()) !== stripHash(p.href)) return;
    const code = `scrollTo(${Number(p.x) || 0}, ${Number(p.y) || 0})`;
    for (const d of SCROLL_RESTORE_DELAYS) setTimeout(() => this.wv.executeJavaScript(code).catch(() => {}), d);
  }

  update(model) {
    const prev = this.model;
    this.model = model;
    if (model.url !== prev.url) {
      this.s.homeUrl = null;
      this.pageTitle = ''; // 이전 사이트 제목이 새 주소(또는 주소 없음)에 남지 않게
      this.#navigate(model.url, true);
    }
    if (model.zoom !== prev.zoom && this.ready) {
      try {
        this.wv.setZoomFactor(model.zoom);
      } catch { /* 무시 */ }
    }
    if (model.refreshSec !== prev.refreshSec) this.s.retriedOnce = false;
    this.#render();
  }

  goHome() {
    this.#navigate(this.model.url, true);
  }

  async #lastInput(probe) {
    // 페이지 안 기록(메인 프레임)과 main 프로세스가 본 입력(iframe 안 키 입력 포함) 중 늦은 쪽.
    const wcId = this.webContentsId();
    const fromMain = wcId == null ? 0 : await this.hooks.lastInputAt?.(wcId).catch(() => 0);
    return Math.max(probe?.li || 0, fromMain || 0);
  }

  /** reason: 'manual' | 'auto' */
  async refresh(reason = 'manual') {
    const s = this.s;
    if (!this.model.url || s.refreshing) return;
    s.refreshing = true;
    if (reason === 'manual' && this.webContentsId() != null) this.hooks.clearAuthCancel?.(this.wcId);
    try {
      if (s.failed) {
        if (reason === 'auto' && this.model.refreshSec === 0) s.retriedOnce = true;
        this.#navigate(s.error?.url || this.model.url, !s.homeUrl);
        return;
      }
      let probe = null;
      if (this.ready) probe = await withTimeout(this.wv.executeJavaScript(PROBE), PROBE_TIMEOUT_MS).catch(() => null);
      const li = reason === 'auto' ? await this.#lastInput(probe) : 0;
      if (reason === 'auto' && shouldDeferForInput(Date.now(), li)) {
        s.deferUntil = li + IDLE_DEFER_MS;
        return;
      }
      if (!this.ready) {
        this.#navigate(this.model.url, true);
        return;
      }
      s.pendingScroll = probe && (probe.sx || probe.sy) ? { x: probe.sx, y: probe.sy, href: probe.href } : null;
      s.loading = true;
      s.startWatch = { at: Date.now(), kind: 'reload' };
      this.wv.reload();
    } finally {
      s.refreshing = false;
    }
  }

  tick(now, { hidden, offline = false }) {
    const s = this.s;
    if (!this.model.url) {
      this.#setRemaining(null);
      this.ringWrap.title = S.refreshOff;
      return;
    }
    if (s.startWatch && now - s.startWatch.at > START_WATCH_MS) {
      const { kind } = s.startWatch;
      s.startWatch = null;
      s.loading = false;
      if (kind === 'reload') this.#navigate(this.#url() || this.model.url, false); // 취소된 reload → GET 으로
      else s.lastLoadedAt = now; // 시작조차 안 된 탐색은 다음 주기에 다시
    }
    const networkError = s.failed && isNetworkError(s.error?.code);
    const intervalMs = effectiveIntervalMs({ refreshSec: this.model.refreshSec, failed: s.failed, retriedOnce: s.retriedOnce, networkError });
    const left = intervalMs == null || s.lastLoadedAt == null ? null : s.lastLoadedAt + intervalMs - now;
    this.#setRemaining(intervalMs == null ? null : remainingFraction({ now, lastLoadedAt: s.lastLoadedAt, intervalMs }));
    this.ringWrap.title = intervalMs == null ? S.refreshOff : S.nextRefresh(formatRemaining(left ?? intervalMs));
    if (this.retryLine) this.retryLine.textContent = left == null ? S.noMoreRetry : S.nextRetry(formatRemaining(left));
    if (this.recEl.hidden !== now >= s.recoveredUntil) this.recEl.hidden = now >= s.recoveredUntil;
    if (s.refreshing || now < s.deferUntil) return;
    if (isDue({ now, lastLoadedAt: s.lastLoadedAt, intervalMs, loading: s.loading, hidden, offline })) this.refresh('auto');
  }

  /** fraction: 1(방금 갱신) → 0(곧 갱신), null 이면 자동 새로고침 꺼짐. 링과 숨김용 선에 같이 그린다. */
  #setRemaining(fraction) {
    setRing(this.ring, fraction);
    this.barFill.style.width = fraction == null ? '0%' : `${(fraction * 100).toFixed(1)}%`;
  }

  /** 네트워크가 다시 연결됐을 때: 네트워크 오류로 실패한 패널만 바로 다시 연다. */
  onOnline() {
    if (this.s.failed && isNetworkError(this.s.error?.code)) this.refresh('auto');
  }

  showCertError(info) {
    this.s.cert = info;
    this.#render();
  }

  setMaximized(on) {
    this.el.classList.toggle('maximized', on);
    this.maxBtn.textContent = on ? '⤡' : '⤢';
    this.maxBtn.title = on ? S.restore : S.maximize;
  }

  destroy() {
    this.el.remove();
  }

  #render() {
    this.#renderHead();
    this.#renderOverlay();
  }

  #renderHead() {
    const s = this.s;
    const m = this.model;
    // 주소 없는 패널은 about:blank 를 불러도 '정상' 이 아니라 대기 상태로 보인다.
    const blank = !m.url;
    const status = blank ? 'idle' : s.loading ? 'loading' : s.failed || s.httpCode >= 400 ? 'error' : s.lastOkAt ? 'ok' : 'idle';
    this.dot.className = `dot dot-${status}`;
    this.bar.classList.toggle('error', status === 'error');
    const title = m.title || (blank ? '' : this.pageTitle || hostOf(m.url)) || S.untitled;
    this.titleEl.textContent = title;
    this.titleEl.title = m.url;
    this.coverTitle.textContent = m.title || S.untitled;
    this.coverUrl.textContent = m.url || S.noUrl;
    this.codeEl.hidden = blank || !(s.httpCode >= 400);
    this.codeEl.textContent = String(s.httpCode);
    const cur = this.#url();
    this.homeBtn.hidden = !(s.homeUrl && cur && stripHash(cur) !== stripHash(s.homeUrl));
    const okAt = blank ? null : s.lastOkAt;
    this.timeEl.textContent = okAt ? timeText(okAt) : '—';
    this.timeEl.title = okAt ? S.lastUpdated(timeText(okAt)) : '';
  }

  #renderOverlay() {
    const s = this.s;
    const o = this.overlay;
    this.retryLine = null;
    o.replaceChildren();
    if (!this.model.url) {
      o.append(h('p', { class: 'muted', text: S.noUrl }));
      o.hidden = false;
      return;
    }
    if (!s.failed || !s.error) {
      o.hidden = true;
      return;
    }
    o.hidden = false;
    // 인증서 정보(IPC)는 did-start-loading 보다 먼저 올 수 있어 로드 시작 때 지우지 않고, 같은 호스트일 때 쓴다.
    if (isCertError(s.error.code) && s.cert && hostOf(s.cert.url) === hostOf(s.error.url)) {
      const c = s.cert;
      o.append(
        h('h3', { text: S.certTitle }),
        h('p', { text: `${c.host}:${c.port} · ${c.error}` }),
        c.changed ? h('p', { class: 'warn', text: S.certChanged }) : null,
        h('p', { class: 'mono', text: `${S.certFingerprint}: ${c.fingerprint}` }),
        h('p', { class: 'muted', text: `${c.subject || ''}${c.issuer ? ` · ${c.issuer}` : ''}` }),
        h('div', { class: 'row' },
          h('button', { class: c.changed ? 'btn danger' : 'btn primary', text: S.certTrust, onclick: async () => {
            await this.hooks.trustCert({ host: c.host, port: c.port, fingerprint: c.fingerprint });
            this.#navigate(c.url || this.model.url, !s.homeUrl);
          } }),
          h('button', { class: 'btn', text: S.retry, onclick: () => this.refresh('manual') })),
      );
      return;
    }
    this.retryLine = h('p', { class: 'muted' });
    const code = typeof s.error.code === 'number' ? ` (${s.error.code})` : '';
    o.append(
      h('h3', { text: S.loadFailed }),
      h('p', { text: `${s.error.desc || ''}${code}` }),
      h('p', { class: 'muted mono', text: s.error.url || '' }),
      this.retryLine,
      h('div', { class: 'row' }, h('button', { class: 'btn primary', text: S.retry, onclick: () => this.refresh('manual') })),
    );
  }
}
