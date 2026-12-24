// 대시보드 설정 모델: 기본값, URL 보정, 검증. main·renderer·테스트가 함께 쓰는 순수 모듈.
import { normalizeMetrics } from './sysmon.js';
import { S } from '../renderer/strings.js';

export const LIMITS = Object.freeze({
  minTracks: 1,
  maxTracks: 10,
  minRefreshSec: 5,
  maxRefreshSec: 86400,
  minZoom: 0.25,
  maxZoom: 3,
  defaultRefreshSec: 300,
  maxTitleLength: 100,
});

const DEFAULT_TITLE = S.defaultTitle;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
// 사내·로컬 네트워크에서 흔한 도메인 끝. 이런 호스트는 보통 https 가 아니다.
const PRIVATE_SUFFIXES = ['.local', '.lan', '.home', '.internal', '.intranet', '.corp', '.localhost', '.test', '.home.arpa'];
const HTTPS_PORTS = new Set([443, 8443]);

/** 사용자가 입력한 주소를 http/https URL로 보정한다. 쓸 수 없으면 null. */
export function normalizeUrl(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s) return null;
  if (!SCHEME_RE.test(s)) {
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s)) return null; // javascript:, mailto: 등
    const hostPort = s.split(/[/?#]/)[0];
    const portMatch = hostPort.match(/:(\d+)$/);
    const port = portMatch ? Number(portMatch[1]) : null;
    const host = hostPort.replace(/:\d+$/, '').toLowerCase();
    const isPrivate = host === 'localhost' || IPV4_RE.test(host) || host.startsWith('[') || !host.includes('.')
      || PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix));
    let useHttps = !isPrivate && port === null;
    if (port !== null && HTTPS_PORTS.has(port)) useHttps = true;
    s = (useHttps ? 'https://' : 'http://') + s;
  }
  let url;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  return url.href;
}

export function defaultDashboard() {
  return {
    version: 1,
    title: DEFAULT_TITLE,
    grid: { rows: 2, cols: 2, colSizes: [1, 1], rowSizes: [1, 1] },
    panels: [],
    settings: { persistSessionCookies: true, hideHeaders: false },
  };
}

export function newPanel({ x, y, w = 1, h = 1 }) {
  return {
    id: globalThis.crypto.randomUUID(),
    x,
    y,
    w,
    h,
    title: '',
    url: '',
    refreshSec: LIMITS.defaultRefreshSec,
    zoom: 1,
  };
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => Number.isInteger(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const cleanTitle = (v, fallback) =>
  typeof v === 'string' ? v.trim().slice(0, LIMITS.maxTitleLength) : fallback;

function normalizeSizes(sizes, n) {
  const ok = Array.isArray(sizes) && sizes.length === n && sizes.every((v) => Number.isFinite(v) && v > 0);
  return ok ? sizes.slice() : Array(n).fill(1);
}

function normalizeRefresh(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return LIMITS.defaultRefreshSec;
  if (v <= 0) return 0;
  return clamp(Math.round(v), LIMITS.minRefreshSec, LIMITS.maxRefreshSec);
}

function overlaps(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** 대시보드 JSON을 검증한다. 사소한 값은 보정하고, 구조가 틀리면 거부한다. */
export function validateDashboard(raw) {
  const fail = (error) => ({ ok: false, error });
  if (!isObj(raw)) return fail(S.errNotDashboard);
  if (raw.version !== undefined && raw.version !== 1) return fail(S.errVersion(raw.version));

  const g = raw.grid;
  if (!isObj(g)) return fail(S.errNoGrid);
  const { minTracks, maxTracks } = LIMITS;
  if (!isInt(g.rows) || !isInt(g.cols) || g.rows < minTracks || g.cols < minTracks || g.rows > maxTracks || g.cols > maxTracks) {
    return fail(S.errTracks);
  }
  const grid = {
    rows: g.rows,
    cols: g.cols,
    colSizes: normalizeSizes(g.colSizes, g.cols),
    rowSizes: normalizeSizes(g.rowSizes, g.rows),
  };

  const rawPanels = raw.panels === undefined ? [] : raw.panels;
  if (!Array.isArray(rawPanels)) return fail(S.errPanels);
  const panels = [];
  const ids = new Set();
  for (const p of rawPanels) {
    if (!isObj(p)) return fail(S.errPanel);
    if (typeof p.id !== 'string' || !p.id || ids.has(p.id)) return fail(S.errPanelId);
    ids.add(p.id);
    const { x, y, w, h } = p;
    if (![x, y, w, h].every(isInt) || x < 0 || y < 0 || w < 1 || h < 1 || x + w > grid.cols || y + h > grid.rows) {
      return fail(S.errOutOfGrid(p.id));
    }
    // 시스템 상태 칸은 주소를 쓰지 않으므로 무엇이 들어 있든 검사하지 않고 비운다.
    const isSystem = p.kind === 'system';
    let url = '';
    if (!isSystem && p.url !== undefined && p.url !== '') {
      url = normalizeUrl(p.url);
      if (!url) return fail(S.errBadUrl(p.url));
    }
    const panel = {
      id: p.id,
      x, y, w, h,
      title: cleanTitle(p.title, ''),
      url,
      refreshSec: normalizeRefresh(p.refreshSec),
      zoom: typeof p.zoom === 'number' && Number.isFinite(p.zoom) ? clamp(p.zoom, LIMITS.minZoom, LIMITS.maxZoom) : 1,
    };
    // 웹 칸은 예전 모양 그대로(kind 키 없음) 두어 이전 버전과 파일이 같다.
    if (isSystem) Object.assign(panel, { kind: 'system', metrics: normalizeMetrics(p.metrics) });
    if (panels.some((q) => overlaps(q, panel))) return fail(S.errOverlap(p.id));
    panels.push(panel);
  }

  const s = isObj(raw.settings) ? raw.settings : {};
  return {
    ok: true,
    value: {
      version: 1,
      title: cleanTitle(raw.title, DEFAULT_TITLE) || DEFAULT_TITLE,
      grid,
      panels,
      settings: {
        persistSessionCookies: typeof s.persistSessionCookies === 'boolean' ? s.persistSessionCookies : true,
        hideHeaders: typeof s.hideHeaders === 'boolean' ? s.hideHeaders : false,
      },
    },
  };
}
