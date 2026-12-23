import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUrl, defaultDashboard, validateDashboard, newPanel, LIMITS } from '../src/shared/config.js';

test('normalizeUrl: 도메인은 https 접두', () => {
  assert.equal(normalizeUrl('example.com'), 'https://example.com/');
});

test('normalizeUrl: localhost·IP·점 없는 호스트는 http 접두', () => {
  assert.equal(normalizeUrl('localhost:3000'), 'http://localhost:3000/');
  assert.equal(normalizeUrl('192.168.0.10:8080/grafana'), 'http://192.168.0.10:8080/grafana');
  assert.equal(normalizeUrl('nas'), 'http://nas/');
});

test('normalizeUrl: 스킴이 있으면 유지하고 정규화', () => {
  assert.equal(normalizeUrl('HTTPS://Example.com/a'), 'https://example.com/a');
  assert.equal(normalizeUrl('  http://example.com/x?y=1  '), 'http://example.com/x?y=1');
});

test('normalizeUrl: http/https 외 스킴과 빈 값은 null', () => {
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl('ftp://x'), null);
  assert.equal(normalizeUrl('file:///etc/passwd'), null);
  assert.equal(normalizeUrl('  '), null);
  assert.equal(normalizeUrl(undefined), null);
});

test('defaultDashboard 는 검증을 통과', () => {
  const r = validateDashboard(defaultDashboard());
  assert.equal(r.ok, true);
  assert.equal(r.value.grid.rows, 2);
  assert.equal(r.value.grid.cols, 2);
  assert.equal(r.value.settings.persistSessionCookies, true);
});

function withPanels(panels, grid = { rows: 2, cols: 2, colSizes: [1, 1], rowSizes: [1, 1] }) {
  return { ...defaultDashboard(), grid, panels };
}
const P = (o) => ({ id: o.id, x: 0, y: 0, w: 1, h: 1, title: '', url: 'https://a.com/', refreshSec: 300, zoom: 1, ...o });

test('validateDashboard: 겹치는 패널은 거부', () => {
  const r = validateDashboard(withPanels([P({ id: 'a', w: 2 }), P({ id: 'b', x: 1 })]));
  assert.equal(r.ok, false);
});

test('validateDashboard: 격자 밖 패널은 거부', () => {
  assert.equal(validateDashboard(withPanels([P({ id: 'a', x: 1, w: 2 })])).ok, false);
  assert.equal(validateDashboard(withPanels([P({ id: 'a', y: -1 })])).ok, false);
});

test('validateDashboard: 잘못된 URL·중복 id 는 거부', () => {
  assert.equal(validateDashboard(withPanels([P({ id: 'a', url: 'ftp://x/' })])).ok, false);
  assert.equal(validateDashboard(withPanels([P({ id: 'a' }), P({ id: 'a', x: 1 })])).ok, false);
});

test('validateDashboard: 빈 URL 은 허용(설정 전 패널)', () => {
  assert.equal(validateDashboard(withPanels([P({ id: 'a', url: '' })])).ok, true);
});

test('validateDashboard: 객체가 아니면 거부', () => {
  assert.equal(validateDashboard('{').ok, false);
  assert.equal(validateDashboard(null).ok, false);
});

test('validateDashboard: sizes 길이 불일치는 1로 보정', () => {
  const r = validateDashboard(withPanels([], { rows: 2, cols: 3, colSizes: [1, 2], rowSizes: [1, 1] }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.grid.colSizes, [1, 1, 1]);
});

test('validateDashboard: 수치는 범위로 clamp, 0초는 유지', () => {
  const r = validateDashboard(withPanels([P({ id: 'a', refreshSec: 2, zoom: 9 }), P({ id: 'b', x: 1, refreshSec: 0 })]));
  assert.equal(r.ok, true);
  assert.equal(r.value.panels[0].refreshSec, LIMITS.minRefreshSec);
  assert.equal(r.value.panels[0].zoom, LIMITS.maxZoom);
  assert.equal(r.value.panels[1].refreshSec, 0);
});

test('validateDashboard: 행·열은 1~10 범위 밖이면 거부', () => {
  assert.equal(validateDashboard(withPanels([], { rows: 0, cols: 2, colSizes: [1, 1], rowSizes: [] })).ok, false);
  assert.equal(validateDashboard(withPanels([], { rows: 11, cols: 2, colSizes: [1, 1], rowSizes: [] })).ok, false);
});

test('newPanel: 기본값', () => {
  const p = newPanel({ x: 1, y: 0 });
  assert.equal(typeof p.id, 'string');
  assert.deepEqual({ x: p.x, y: p.y, w: p.w, h: p.h, refreshSec: p.refreshSec, zoom: p.zoom, url: p.url }, { x: 1, y: 0, w: 1, h: 1, refreshSec: 300, zoom: 1, url: '' });
});

test('normalizeUrl: 사설 TLD 와 443 외 명시 포트는 http (리뷰 I8)', () => {
  assert.equal(normalizeUrl('nas.local:5000'), 'http://nas.local:5000/');
  assert.equal(normalizeUrl('raspberrypi.local'), 'http://raspberrypi.local/');
  assert.equal(normalizeUrl('grafana.lan:3000'), 'http://grafana.lan:3000/');
  assert.equal(normalizeUrl('router.home.arpa'), 'http://router.home.arpa/');
  assert.equal(normalizeUrl('grafana.example.com:3000'), 'http://grafana.example.com:3000/');
  assert.equal(normalizeUrl('example.com:8443'), 'https://example.com:8443/');
  assert.equal(normalizeUrl('example.com:443/x'), 'https://example.com/x');
});

test('settings.hideHeaders 는 boolean 만 받고 기본은 false', () => {
  assert.equal(defaultDashboard().settings.hideHeaders, false);
  const base = defaultDashboard();
  assert.equal(validateDashboard({ ...base, settings: { hideHeaders: true } }).value.settings.hideHeaders, true);
  assert.equal(validateDashboard({ ...base, settings: { hideHeaders: 'yes' } }).value.settings.hideHeaders, false);
  assert.equal(validateDashboard({ ...base, settings: {} }).value.settings.hideHeaders, false);
  const { settings, ...noSettings } = base;
  assert.equal(validateDashboard(noSettings).value.settings.hideHeaders, false);
});

test('newPanel: 크기를 주면 그 크기, 없으면 1×1', () => {
  const a = newPanel({ x: 1, y: 0, w: 2, h: 3 });
  assert.deepEqual([a.x, a.y, a.w, a.h], [1, 0, 2, 3]);
  const b = newPanel({ x: 0, y: 1 });
  assert.deepEqual([b.w, b.h], [1, 1]);
});

const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));

test('validateDashboard: system 패널은 kind·metrics 유지, url 은 비우고 이상한 url 도 거부 안 함', () => {
  const r = validateDashboard({ grid: { rows: 1, cols: 1 }, panels: [{ id: 's', x: 0, y: 0, w: 1, h: 1, kind: 'system', url: 'javascript:alert(1)', metrics: ['gpu', 'cpu', 'zzz'] }] });
  assert.equal(r.ok, true);
  assert.deepEqual(pick(r.value.panels[0], ['kind', 'url', 'metrics']), { kind: 'system', url: '', metrics: ['cpu', 'gpu'] });
});

test('validateDashboard: system 패널의 metrics 가 없거나 비면 기본 4개', () => {
  const r = validateDashboard({ grid: { rows: 1, cols: 2 }, panels: [
    { id: 'a', x: 0, y: 0, w: 1, h: 1, kind: 'system' },
    { id: 'b', x: 1, y: 0, w: 1, h: 1, kind: 'system', metrics: [] },
  ] });
  assert.deepEqual(r.value.panels.map((p) => p.metrics), [['cpu', 'mem', 'net', 'disk'], ['cpu', 'mem', 'net', 'disk']]);
});

test('validateDashboard: 모르는 kind 는 웹 패널이고 kind·metrics 키가 생기지 않음', () => {
  const r = validateDashboard({ grid: { rows: 1, cols: 2 }, panels: [
    { id: 'w', x: 0, y: 0, w: 1, h: 1, kind: 'rocket', url: 'http://a/', metrics: ['cpu'] },
    { id: 'v', x: 1, y: 0, w: 1, h: 1, kind: 'web', url: 'http://b/' },
  ] });
  assert.equal(r.ok, true);
  for (const p of r.value.panels) {
    assert.equal('kind' in p, false);
    assert.equal('metrics' in p, false);
  }
  assert.equal(r.value.panels[0].url, 'http://a/');
});
