// E2E 회귀: 최종 리뷰에서 나온 실제 사용 결함들을 앱을 띄워 확인한다.
// 실행: npm run test:e2e:review  (인터넷 불필요)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { launchApp, tempUserData, ROOT } from './launch.mjs';
import { startFixtures } from './fixture-server.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = path.join(ROOT, 'test/e2e/out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];

async function step(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
    console.log(`PASS  ${name}`);
  } catch (e) {
    results.push(['FAIL', name]);
    // assert 의 첫 줄은 'Expected values to be strictly equal:' 뿐이라 첫 의미 있는 줄까지 보여 준다
    const lines = String(e?.message || e).split('\n').filter((l) => l.trim());
    console.log(`FAIL  ${name}\n      ${lines.slice(0, 4).join('\n      ')}`);
    // 실패 원인 확인용: 그 순간 화면을 남긴다
    await win?.screenshot({ path: path.join(OUT, `fail-${results.length}.png`) }).catch(() => {});
  }
}

async function waitFor(fn, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await fn()) return;
    } catch { /* 재시도 */ }
    if (Date.now() > end) throw new Error(`시간 초과: ${label}`);
    await sleep(250);
  }
}

const wvSel = (id) => `section.panel[data-id="${id}"] webview`;
const inGuest = (win, id, code) => win.evaluate(([sel, c]) => document.querySelector(sel).executeJavaScript(c), [wvSel(id), code]);

const fx = await startFixtures();
const dir = tempUserData();
const P = (id, x, y, url, refreshSec = 0, zoom = 1) => ({ id, x, y, w: 1, h: 1, title: id, url, refreshSec, zoom });
fs.writeFileSync(path.join(dir, 'dashboard.json'), JSON.stringify({
  version: 1,
  title: '리뷰 회귀',
  grid: { rows: 2, cols: 4, colSizes: [1, 1, 1, 1], rowSizes: [1, 1] },
  panels: [
    P('iframe', 0, 0, `${fx.httpBase}/iframe-host`, 5),
    P('iframe404', 1, 0, `${fx.httpBase}/iframe-404`),
    P('zoomHalf', 2, 0, `${fx.httpBase}/page/31`, 0, 0.5),
    P('zoomFull', 3, 0, `${fx.httpBase}/page/32`, 0, 1),
    P('post', 0, 1, `${fx.httpBase}/post-form`, 5),
    P('xorigin', 1, 1, `${fx.httpBase}/xorigin-img`),
    P('popup', 2, 1, ''),
  ],
  settings: { persistSessionCookies: true },
}));

let { app, win } = await launchApp(dir);
const t0 = Date.now();

await step('같은 사이트 패널 두 개가 서로 다른 배율을 유지 (I2)', async () => {
  await waitFor(async () => (await inGuest(win, 'zoomHalf', 'document.readyState')) === 'complete'
    && (await inGuest(win, 'zoomFull', 'document.readyState')) === 'complete', 10000, '두 패널 로드');
  await sleep(1500);
  const half = await inGuest(win, 'zoomHalf', 'devicePixelRatio');
  const full = await inGuest(win, 'zoomFull', 'devicePixelRatio');
  assert.ok(Math.abs(half / full - 0.5) < 0.05, `배율 비 ${half}/${full}`);
});

await step('다른 출처 이미지의 인증 요구로 로그인 창이 뜨지 않음 (I6)', async () => {
  await waitFor(async () => (fx.hits['/basic'] || 0) >= 1, 8000, '다른 출처 /basic 요청');
  await sleep(1000);
  assert.equal(await win.locator('dialog[open]').count(), 0);
});

await step('404 페이지 안 iframe 이 갱신돼도 404 표시 유지 (I1)', async () => {
  await waitFor(async () => (fx.hits['/ticker'] || 0) >= 6, 10000, 'iframe 갱신');
  const badge = win.locator('section.panel[data-id="iframe404"] .badge-err');
  assert.equal(await badge.isVisible(), true, '404 배지가 사라짐');
  assert.equal(await badge.textContent(), '404');
});

await step('iframe 이 1초마다 갱신돼도 5초 주기 새로고침이 계속됨 (I1)', async () => {
  // 고정 마감 대신 조건을 기다린다(PC 가 바쁠 때의 오판 방지). 결함이 있으면 1회에서 멈춰 시간 초과로 실패한다.
  await waitFor(async () => (fx.hits['/iframe-host'] || 0) >= 2, Math.max(0, t0 + 30000 - Date.now()), `본문 재요청(현재 ${fx.hits['/iframe-host']}회)`);
});

await step('POST 결과 페이지도 자동 새로고침이 멈추지 않음 (I3)', async () => {
  await waitFor(async () => (fx.hits['/post-result'] || 0) >= 2, Math.max(0, t0 + 30000 - Date.now()), `POST 결과 재요청(현재 ${fx.hits['/post-result']}회)`);
});

await step('사용자 조작 없는 새 탭 열기는 외부 브라우저로 보내지 않음 (M7)', async () => {
  await app.evaluate(({ shell }) => {
    globalThis.__opened = [];
    shell.openExternal = async (u) => { globalThis.__opened.push(u); };
  });
  await win.evaluate(([sel, url]) => { document.querySelector(sel).src = url; }, [wvSel('popup'), `${fx.httpBase}/autopopup`]);
  await waitFor(async () => (await inGuest(win, 'popup', 'document.readyState')) === 'complete', 8000, '자동 팝업 페이지');
  await sleep(1500);
  const opened = await app.evaluate(() => globalThis.__opened);
  assert.equal(opened.filter((u) => u.endsWith('/page/77')).length, 0, `열림: ${opened.join(', ')}`);
});

await step('사용자가 누른 새 탭 링크는 외부 브라우저로 열림 (M7)', async () => {
  await win.evaluate((sel) => {
    const wv = document.querySelector(sel);
    wv.sendInputEvent({ type: 'mouseDown', x: 50, y: 50, button: 'left', clickCount: 1 });
    wv.sendInputEvent({ type: 'mouseUp', x: 50, y: 50, button: 'left', clickCount: 1 });
  }, wvSel('popup'));
  await waitFor(async () => (await app.evaluate(() => globalThis.__opened)).some((u) => u.endsWith('/page/78')), 5000, '/page/78 열림');
});

await step('제목을 바꾸자마자 종료해도 저장됨 (M1)', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('file:')).webContents.send('menu', 'toggle-edit'));
  await win.locator('#toolbar input[type="text"]').first().fill('바로 종료 제목');
  await app.close();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'dashboard.json'), 'utf8'));
  assert.equal(saved.title, '바로 종료 제목');
});

// 2단계: 인증 취소 기억과 삭제 되돌리기
const dir2 = tempUserData();
fs.writeFileSync(path.join(dir2, 'dashboard.json'), JSON.stringify({
  version: 1, title: '리뷰 회귀 2', grid: { rows: 2, cols: 2, colSizes: [1, 1], rowSizes: [1, 1] },
  panels: [P('auth', 0, 0, `${fx.httpBase}/basic`, 5), P('victim', 1, 0, `${fx.httpBase}/page/50`)],
  settings: { persistSessionCookies: true },
}));
({ app, win } = await launchApp(dir2));

await step('인증 창을 취소하면 자동 새로고침 때 다시 묻지 않음 (M5)', async () => {
  await win.locator('dialog[open]').waitFor({ timeout: 10000 });
  const before = fx.hits['/basic'] || 0;
  await win.locator('dialog[open] button', { hasText: '취소' }).click();
  await waitFor(async () => (fx.hits['/basic'] || 0) > before, 12000, '다음 자동 새로고침');
  await sleep(1500);
  assert.equal(await win.locator('dialog[open]').count(), 0);
});

await step('보기 모드 제목줄 ⚙ 로 주소·새로고침 주기 변경', async () => {
  assert.equal(await win.locator('body.mode-view').count(), 1);
  await win.locator('section.panel[data-id="victim"] .panel-head button[aria-label="설정"]').click();
  const dlg = win.locator('dialog[open]');
  await dlg.waitFor({ timeout: 3000 });
  await dlg.locator('input[type="text"]').nth(1).fill(`${fx.httpBase}/page/51`);
  await dlg.locator('select').first().selectOption('30');
  await win.screenshot({ path: path.join(OUT, '7-panel-settings-from-header.png') });
  await dlg.locator('button[type="submit"]').click();
  await waitFor(async () => (fx.hits['/page/51'] || 0) >= 1, 8000, '새 주소 로드');
  await sleep(600);
  const v = JSON.parse(fs.readFileSync(path.join(dir2, 'dashboard.json'), 'utf8')).panels.find((p) => p.id === 'victim');
  assert.equal(v.url, `${fx.httpBase}/page/51`);
  assert.equal(v.refreshSec, 30);
  assert.equal(await win.locator('body.mode-view').count(), 1, '보기 모드 유지');
});

await step('패널을 지운 뒤 되돌리기로 복구 (M12)', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu', 'toggle-edit'));
  await win.locator('section.panel[data-id="victim"] .edit-cover button.danger').click();
  assert.equal(await win.locator('section.panel[data-id="victim"]').count(), 0);
  await win.locator('.toast-action').click();
  await waitFor(async () => (await win.locator('section.panel[data-id="victim"]').count()) === 1, 3000, '패널 복구');
  await sleep(600);
  const saved = JSON.parse(fs.readFileSync(path.join(dir2, 'dashboard.json'), 'utf8'));
  assert.ok(saved.panels.some((p) => p.id === 'victim'));
});
await step('실행 중 추가한 https 패널에 매번 인증서 경고가 뜸(연결 전 도착한 알림 보관)', async () => {
  const menu = (c) => app.evaluate(({ BrowserWindow }, cmd) => BrowserWindow.getAllWindows()[0].webContents.send('menu', cmd), c);
  if (await win.locator('body.mode-edit').count()) await menu('toggle-edit');
  const misses = [];
  for (let i = 0; i < 10; i++) {
    const url = `${fx.httpsBase}/race${i}`;
    await menu('toggle-edit');
    await win.locator('.empty-cell').first().click();
    const dlg = win.locator('dialog[open]');
    await dlg.locator('input[type=text]').nth(1).fill(url);
    await dlg.locator('button[type=submit]').click();
    await menu('toggle-edit');
    const panel = win.locator(`section.panel:has(.title[title="${url}"])`);
    const shown = await panel.locator('.overlay button', { hasText: '이 사이트 인증서 신뢰' }).waitFor({ timeout: 10000 }).then(() => true, () => false);
    if (!shown) misses.push(i);
    await menu('toggle-edit');
    await panel.locator('.edit-cover button.danger').click();
    await menu('toggle-edit');
  }
  assert.deepEqual(misses, [], `경고 누락 회차: ${misses.join(',')}`);
});

// 3단계: 제목줄 숨기기
await app.close();
const dir3 = tempUserData();
fs.writeFileSync(path.join(dir3, 'dashboard.json'), JSON.stringify({
  version: 1, title: '리뷰 회귀 3', grid: { rows: 2, cols: 2, colSizes: [1, 1], rowSizes: [1, 1] },
  panels: [P('ok', 0, 0, `${fx.httpBase}/page/60`, 10), P('bad', 1, 0, `${fx.httpBase}/nope`, 60), P('low', 0, 1, `${fx.httpBase}/page/61`, 30), P('off', 1, 1, `${fx.httpBase}/page/62`, 0)],
  settings: { persistSessionCookies: true },
}));
({ app, win } = await launchApp(dir3));

await step('제목줄 숨기기: 선만 남고, 선에 올리면 나타나며, 편집 모드에선 보이고, 재시작 후 유지', async () => {
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir3, 'dashboard.json'), 'utf8'));
  const head = win.locator('section.panel[data-id="ok"] .panel-head');
  const opacity = () => head.evaluate((e) => getComputedStyle(e).opacity);
  await waitFor(async () => (await win.locator('section.panel[data-id="ok"] .dot-ok').count()) === 1, 10000, '첫 칸 로드');
  // 보기 메뉴의 Ctrl+Shift+H 항목을 눌러 숨긴다(메뉴 배선까지 확인)
  const clicked = await app.evaluate(({ Menu }) => {
    const walk = (items) => { for (const it of items) { if (it.accelerator === 'CmdOrCtrl+Shift+H') return it; const sub = it.submenu && walk(it.submenu.items); if (sub) return sub; } return null; };
    const item = walk(Menu.getApplicationMenu().items);
    if (!item) return false;
    item.click();
    return true;
  });
  assert.ok(clicked, '보기 메뉴에 Ctrl+Shift+H 항목 없음');
  await waitFor(async () => (await win.locator('body.hide-heads').count()) === 1, 3000, 'hide-heads 적용');
  await waitFor(() => saved().settings.hideHeaders === true, 3000, '숨김 저장');
  await waitFor(async () => (await opacity()) === '0', 2000, '제목줄 숨김');
  const pb = await win.locator('section.panel[data-id="ok"]').boundingBox();
  const wb = await win.locator(wvSel('ok')).boundingBox();
  assert.ok(wb.y - pb.y <= 6, `webview 가 칸 위쪽에서 ${wb.y - pb.y}px 아래`);
  await sleep(2500); // 선 채움이 줄어드는 모습과 오류 칸(빨간 선)이 보이도록
  await win.screenshot({ path: path.join(OUT, '8-headers-hidden.png') });
  const bar = await win.locator('section.panel[data-id="ok"] .head-bar').boundingBox();
  await win.mouse.move(bar.x + bar.width / 2, bar.y + 7);
  await waitFor(async () => (await opacity()) === '1', 2000, '선에 올리면 제목줄 표시');
  await win.screenshot({ path: path.join(OUT, '8-headers-hidden-reveal.png') });
  await win.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await waitFor(async () => (await opacity()) === '0', 2000, '떠나면 다시 숨김');
  // 제목줄이 떠 있던 동안 깔리는 투명 막이 사이트 클릭을 막지 않아야 한다
  await inGuest(win, 'ok', "window.__downs = 0; addEventListener('mousedown', () => window.__downs++); true");
  await win.mouse.click(pb.x + pb.width / 2, pb.y + pb.height / 2 + 20);
  await waitFor(async () => (await inGuest(win, 'ok', 'window.__downs')) >= 1, 2000, '숨긴 뒤 사이트 클릭 전달');
  // ⟳ 를 마우스로 누른 뒤에도 떠나면 숨는다(버튼 포커스로 남지 않음)
  await win.mouse.move(bar.x + bar.width / 2, bar.y + 7);
  await waitFor(async () => (await opacity()) === '1', 2000, '다시 표시');
  await win.locator('section.panel[data-id="ok"] .panel-head button[aria-label="새로고침"]').click();
  await win.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await waitFor(async () => (await opacity()) === '0', 2000, '⟳ 누른 뒤 떠나면 숨김');
  const menu = (c) => app.evaluate(({ BrowserWindow }, cmd) => BrowserWindow.getAllWindows()[0].webContents.send('menu', cmd), c);
  await menu('toggle-edit');
  await waitFor(async () => (await win.locator('body.hide-heads').count()) === 0, 2000, '편집 모드에서 hide-heads 해제');
  await waitFor(async () => (await opacity()) === '1', 2000, '편집 모드에서 제목줄 보임');
  await menu('toggle-edit');
  await waitFor(async () => (await win.locator('body.hide-heads').count()) === 1, 2000, '보기 모드 복귀 시 다시 숨김');
  await app.close();
  ({ app, win } = await launchApp(dir3));
  await waitFor(async () => (await win.locator('body.hide-heads').count()) === 1, 5000, '재시작 후 유지');
  const vw = await win.evaluate(() => window.innerWidth);
  await win.mouse.move(vw / 2, 2);
  await win.locator('#heads-pill').click();
  await waitFor(async () => (await win.locator('body.hide-heads').count()) === 0, 2000, '위쪽 버튼으로 다시 보이기');
  await waitFor(() => saved().settings.hideHeaders === false, 3000, '보이기 저장');
});

// 제목줄 숨김 상태의 경계 동작 — 위 단계 끝에서 보이기로 돌아왔으므로 다시 숨긴다
const sendMenu = (c) => app.evaluate(({ BrowserWindow }, cmd) => BrowserWindow.getAllWindows()[0].webContents.send('menu', cmd), c);
const headOpacity = (id) => win.locator(`section.panel[data-id="${id}"] .panel-head`).evaluate((e) => getComputedStyle(e).opacity);
async function revealHead(id) {
  const bar = await win.locator(`section.panel[data-id="${id}"] .head-bar`).boundingBox();
  await win.mouse.move(bar.x + bar.width * 0.75, bar.y + 7);
  await waitFor(async () => (await headOpacity(id)) === '1', 2000, `${id} 제목줄 표시`);
}
async function centerOf(id) {
  const b = await win.locator(`section.panel[data-id="${id}"]`).boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
}

await step('숨긴 제목줄: ⚙ 를 Esc 로 닫거나 ⤢ 를 Esc 로 풀어도 떠나면 숨음', async () => {
  await sendMenu('toggle-headers');
  await waitFor(async () => (await win.locator('body.hide-heads').count()) === 1, 2000, '숨김');
  await revealHead('ok');
  await win.locator('section.panel[data-id="ok"] .panel-head button[aria-label="설정"]').click();
  await win.locator('dialog[open]').waitFor({ timeout: 3000 });
  await win.keyboard.press('Escape');
  await waitFor(async () => (await win.locator('dialog[open]').count()) === 0, 2000, '설정 닫힘');
  await win.mouse.move(...(await centerOf('ok')));
  await waitFor(async () => (await headOpacity('ok')) === '0', 2000, '⚙→Esc 뒤 떠나면 숨김');
  await revealHead('ok');
  await win.locator('section.panel[data-id="ok"] .panel-head button[aria-label="크게 보기"]').click();
  await waitFor(async () => (await win.locator('section.panel.maximized').count()) === 1, 2000, '최대화');
  await win.keyboard.press('Escape');
  await waitFor(async () => (await win.locator('section.panel.maximized').count()) === 0, 2000, 'Esc 로 최대화 해제');
  await win.mouse.move(...(await centerOf('ok')));
  await waitFor(async () => (await headOpacity('ok')) === '0', 2000, '⤢→Esc 뒤 떠나면 숨김');
});

await step('숨긴 제목줄: 옆 칸 사이트로 한 번에 옮겨도 숨음', async () => {
  await revealHead('ok');
  await win.mouse.move(...(await centerOf('bad'))); // 칸 사이 6px 를 건너뛰는 빠른 이동
  await waitFor(async () => (await headOpacity('ok')) === '0', 2000, '옆 칸으로 옮기면 숨김');
});

await step('숨긴 제목줄: 자동 새로고침이 꺼진 칸도 선이 보임', async () => {
  const [bar, border] = await win.locator('section.panel[data-id="off"]').evaluate((p) =>
    [getComputedStyle(p.querySelector('.head-bar')).backgroundColor, getComputedStyle(p).borderTopColor]);
  assert.notEqual(bar, border, `선 색 ${bar} 이 테두리와 같아 보이지 않음`);
});

// 4단계: 빈 칸 끌어서 합치기
await app.close();
const dir4 = tempUserData();
fs.writeFileSync(path.join(dir4, 'dashboard.json'), JSON.stringify({
  version: 1, title: '리뷰 회귀 4', grid: { rows: 2, cols: 3, colSizes: [1, 1, 1], rowSizes: [1, 1] },
  panels: [P('a', 0, 0, `${fx.httpBase}/page/89`, 0)],
  settings: { persistSessionCookies: true },
}));
({ app, win } = await launchApp(dir4));
const saved4 = () => JSON.parse(fs.readFileSync(path.join(dir4, 'dashboard.json'), 'utf8'));
const cellCenter = async (x, y) => {
  const b = await win.locator(`.empty-cell[data-x="${x}"][data-y="${y}"]`).boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
};
const addFromDialog = async (url) => {
  const dlg = win.locator('dialog[open]');
  await dlg.waitFor({ timeout: 3000 });
  await dlg.locator('input[type=text]').nth(1).fill(url);
  await dlg.locator('button[type=submit]').click();
  await waitFor(async () => (await win.locator('dialog[open]').count()) === 0, 2000, '추가 창 닫힘');
  await sleep(600);
};
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu', 'toggle-edit'));
await win.locator('body.mode-edit').waitFor({ timeout: 3000 });

await step('빈 칸 합치기: 거꾸로 끌어도 초록 미리보기, 놓으면 그 크기로 추가', async () => {
  assert.equal(await win.locator('.empty-cell[data-x="1"][data-y="0"] .hint').textContent({ timeout: 2000 }), '끌어서 여러 칸 합치기');
  const [fx1, fy1] = await cellCenter(2, 1);
  const [tx, ty] = await cellCenter(1, 0);
  await win.mouse.move(fx1, fy1);
  await win.mouse.down();
  await win.mouse.move(tx, ty, { steps: 8 });
  assert.equal(await win.locator('.ghost').count(), 1, '미리보기 없음');
  assert.equal(await win.locator('.ghost.invalid').count(), 0, '빈 칸만 골랐는데 빨강');
  await win.screenshot({ path: path.join(OUT, '9-merge-drag.png') });
  await win.mouse.up();
  await addFromDialog(`${fx.httpBase}/page/90`);
  const ps = saved4().panels;
  assert.equal(ps.length, 2, `패널 수 ${ps.length}`);
  const n = ps.find((p) => p.id !== 'a');
  assert.deepEqual([n.x, n.y, n.w, n.h], [1, 0, 2, 2]);
});

await step('빈 칸 합치기: 패널이 걸리면 빨간 미리보기, 놓아도 추가 안 됨', async () => {
  const [sx, sy] = await cellCenter(0, 1);
  const a = await win.locator('section.panel[data-id="a"]').boundingBox();
  await win.mouse.move(sx, sy);
  await win.mouse.down();
  await win.mouse.move(a.x + a.width / 2, a.y + a.height / 2, { steps: 8 });
  assert.equal(await win.locator('.ghost.invalid').count(), 1, '빨간 미리보기 없음');
  await win.screenshot({ path: path.join(OUT, '9-merge-drag-invalid.png') });
  await win.mouse.up();
  await sleep(500);
  assert.equal(await win.locator('dialog[open]').count(), 0, '추가 창이 열림');
  assert.equal(saved4().panels.length, 2);
});

const menu4 = (c) => app.evaluate(({ BrowserWindow }, cmd) => BrowserWindow.getAllWindows()[0].webContents.send('menu', cmd), c);

await step('빈 칸 안내 문구가 읽기 쉬운 대비(4.5:1 이상)', async () => {
  await win.mouse.move(5, 5);
  await sleep(300);
  const ratio = await win.locator('.empty-cell[data-x="0"][data-y="1"] .hint').evaluate((el) => {
    const rgb = (s) => s.match(/[\d.]+/g).map(Number);
    let op = 1;
    for (let n = el; n; n = n.parentElement) op *= Number(getComputedStyle(n).opacity);
    let bgEl = el;
    while (bgEl && rgb(getComputedStyle(bgEl).backgroundColor)[3] === 0) bgEl = bgEl.parentElement;
    const bg = rgb(getComputedStyle(bgEl ?? document.body).backgroundColor).slice(0, 3);
    const fg = rgb(getComputedStyle(el).color);
    const a = (fg[3] ?? 1) * op;
    const mix = fg.slice(0, 3).map((c, i) => c * a + bg[i] * (1 - a));
    const lum = (c) => {
      const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [hi, lo] = [lum(mix), lum(bg)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  });
  assert.ok(ratio >= 4.5, `대비 ${ratio.toFixed(2)}:1`);
});

await step('빈 칸 버튼 이름은 "+ 패널 추가"(끌기 안내는 화면에만)', async () => {
  const total = await win.locator('.empty-cell').count();
  const named = await win.getByRole('button', { name: '+ 패널 추가', exact: true }).count();
  assert.ok(total > 0);
  assert.equal(named, total, `이름이 맞는 빈 칸 ${named}/${total}`);
});

await step('빈 칸 합치기: 끄는 도중 화면이 다시 그려져도 미리보기가 남지 않고 창도 안 열림', async () => {
  const [sx, sy] = await cellCenter(0, 1);
  await win.mouse.move(sx, sy);
  await win.mouse.down();
  await win.mouse.move(sx + 30, sy + 10, { steps: 4 });
  assert.equal(await win.locator('.ghost').count(), 1, '미리보기 없음');
  await menu4('toggle-headers'); // 편집 모드에서 설정만 바뀌어도 격자를 다시 그린다
  await sleep(300);
  await win.mouse.move(sx + 40, sy + 20, { steps: 2 });
  await win.mouse.up();
  await sleep(500);
  const left = await win.locator('.ghost').count();
  const dialogs = await win.locator('dialog[open]').count();
  if (dialogs) await win.keyboard.press('Escape');
  await menu4('toggle-headers');
  await sleep(300);
  assert.equal(left, 0, '미리보기가 남음');
  assert.equal(dialogs, 0, '추가 창이 열림');
});

await step('빈 칸: 끌지 않고 누르면 지금처럼 1칸 추가', async () => {
  await win.locator('.empty-cell[data-x="0"][data-y="1"]').click({ timeout: 2000 });
  await addFromDialog(`${fx.httpBase}/page/91`);
  const ps = saved4().panels;
  assert.equal(ps.length, 3, `패널 수 ${ps.length}`);
  const n = ps.find((p) => p.url.endsWith('/page/91'));
  assert.deepEqual([n.x, n.y, n.w, n.h], [0, 1, 1, 1]);
});

await step('빈 칸 안내 문구가 아주 작은 칸 밖으로 넘치지 않음', async () => {
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(640, 400); });
  for (let i = 0; i < 8; i++) await win.getByRole('button', { name: '행 늘리기' }).click();
  for (let i = 0; i < 7; i++) await win.getByRole('button', { name: '열 늘리기' }).click();
  await sleep(500);
  const spills = await win.locator('.empty-cell').evaluateAll((cells) => cells.filter((c) => {
    const hint = c.querySelector('.hint');
    if (!hint || hint.offsetParent === null) return false;
    const a = c.getBoundingClientRect();
    const b = hint.getBoundingClientRect();
    return b.top < a.top || b.bottom > a.bottom || b.left < a.left || b.right > a.right;
  }).length);
  await win.screenshot({ path: path.join(OUT, '9-merge-small-cells.png') });
  assert.equal(spills, 0, `안내가 넘친 칸 ${spills}개`);
});

await step('패널 추가 창: 주소를 비워도 저장되고 나중에 입력', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800));
  await sleep(300);
  await win.locator('.empty-cell').first().click();
  const dlg = win.locator('dialog[open]');
  await dlg.waitFor({ timeout: 3000 });
  const urlIn = dlg.locator('input[type=text]').nth(1);
  assert.match(await urlIn.getAttribute('placeholder'), /나중에/);
  await urlIn.fill('ftp://x');
  await dlg.locator('button[type=submit]').click();
  await sleep(300);
  assert.equal(await dlg.locator('.field-error').first().isVisible(), true, '잘못된 주소인데 오류 없음');
  assert.equal(await win.locator('dialog[open]').count(), 1, '잘못된 주소로 저장됨');
  await urlIn.fill('  ');
  await dlg.locator('input[type=text]').nth(0).fill('나중에');
  await dlg.locator('button[type=submit]').click();
  await waitFor(async () => (await win.locator('dialog[open]').count()) === 0, 2000, '빈 주소로 저장해 창 닫힘');
  await sleep(600);
  const p = saved4().panels.find((q) => q.title === '나중에');
  assert.ok(p, '빈 주소 패널이 저장되지 않음');
  assert.equal(p.url, '');
});

await step('주소 없는 패널: 빈 칸 표시, ⚙ 로 나중에 넣으면 열리고, 지우면 이전 사이트 흔적 없이 돌아감', async () => {
  await menu4('toggle-edit');
  await win.locator('body.mode-view').waitFor({ timeout: 3000 });
  const later = saved4().panels.find((q) => q.title === '나중에');
  const sec = win.locator(`section.panel[data-id="${later.id}"]`);
  const look = async (s) => ({
    dot: await s.locator('.panel-head .dot').getAttribute('class'),
    time: await s.locator('.panel-head .time').textContent(),
    title: await s.locator('.panel-head .title').textContent(),
    overlay: await s.locator('.overlay').evaluate((o) => (o.hidden ? '' : o.textContent)),
  });
  await sleep(1500);
  let v = await look(sec);
  assert.match(v.overlay, /주소가 설정되지 않았습니다/);
  assert.match(v.dot, /dot-idle/, `주소 없는데 상태 ${v.dot}`);
  assert.equal(v.time, '—', `주소 없는데 갱신 시각 ${v.time}`);
  await sec.locator('.panel-head button[aria-label="설정"]').click();
  let dlg = win.locator('dialog[open]');
  await dlg.waitFor({ timeout: 3000 });
  await dlg.locator('input[type="text"]').nth(1).fill(`${fx.httpBase}/page/92`);
  await dlg.locator('button[type="submit"]').click();
  await waitFor(async () => /dot-ok/.test(await sec.locator('.panel-head .dot').getAttribute('class')), 8000, '나중에 넣은 주소 로드');
  await waitFor(() => saved4().panels.find((q) => q.id === later.id).url === `${fx.httpBase}/page/92`, 3000, '나중에 넣은 주소 저장');

  // 제목을 따로 안 준 패널(사이트 제목 'Page 90' 표시)의 주소를 지우면 이전 사이트 제목·상태가 남지 않음
  const merged = saved4().panels.find((q) => q.url.endsWith('/page/90'));
  const sec2 = win.locator(`section.panel[data-id="${merged.id}"]`);
  await waitFor(async () => (await sec2.locator('.panel-head .title').textContent()) === 'Page 90', 5000, '사이트 제목 표시');
  await sec2.locator('.panel-head button[aria-label="설정"]').click();
  dlg = win.locator('dialog[open]');
  await dlg.waitFor({ timeout: 3000 });
  await dlg.locator('input[type="text"]').nth(1).fill('');
  await dlg.locator('button[type="submit"]').click();
  await sleep(1500);
  v = await look(sec2);
  assert.match(v.overlay, /주소가 설정되지 않았습니다/);
  assert.equal(v.title, '제목 없음', `지운 뒤 제목 ${v.title}`);
  assert.match(v.dot, /dot-idle/, `지운 뒤 상태 ${v.dot}`);
  assert.equal(v.time, '—', `지운 뒤 갱신 시각 ${v.time}`);
  assert.equal(await sec2.locator('.panel-head .ring-wrap').getAttribute('title'), '자동 새로고침 꺼짐');
});

// 5단계: 시스템 상태 칸 (10×10 격자 — 가장 작은 칸은 창 최소 크기에서 확인)
await app.close();
const dir5 = tempUserData();
const SYS_ALL = ['cpu', 'mem', 'net', 'disk', 'proc', 'gpu', 'temp'];
const SP = (id, x, y, w, h, metrics, title = '') => ({ id, x, y, w, h, title, url: '', refreshSec: 300, zoom: 1, kind: 'system', metrics });
fs.writeFileSync(path.join(dir5, 'dashboard.json'), JSON.stringify({
  version: 1, title: '리뷰 회귀 5', grid: { rows: 10, cols: 10, colSizes: Array(10).fill(1), rowSizes: Array(10).fill(1) },
  panels: [
    SP('sys', 0, 0, 6, 6, SYS_ALL),
    SP('cpuonly', 0, 6, 3, 4, ['cpu'], 'CPU 만'),
    SP('tiny', 9, 9, 1, 1, SYS_ALL, '작은 칸'),
    { ...P('web5', 6, 0, `${fx.httpBase}/page/95`, 0), w: 4, h: 4 },
  ],
  settings: { persistSessionCookies: true },
}));
({ app, win } = await launchApp(dir5));
const saved5 = () => JSON.parse(fs.readFileSync(path.join(dir5, 'dashboard.json'), 'utf8'));
// 항목 상자(크기에 따라 테두리 상자 / 숫자 조각, 온도는 CPU 상자 모서리일 수 있음)
const sysSec = (id, metric) => win.locator(`section.panel[data-id="${id}"] .sys [data-metric="${metric}"]`);
const sysNum = (id, metric) => sysSec(id, metric).locator('.num, .v').first();
const setWin = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
const sendToWin = (channel, v) => app.evaluate(({ BrowserWindow }, [c, v]) => BrowserWindow.getAllWindows()[0].webContents.send(c, v), [channel, v]);
// 칸 안의 상자·목록·조각이 자기 자리(와 칸) 밖으로 넘친 곳. 자르는 상자(overflow: hidden)도 안쪽 내용 크기로 잡는다.
const sysOverflow = (id) => win.locator(`section.panel[data-id="${id}"] .sys`).evaluate((root) => {
  const bad = [];
  const r0 = root.getBoundingClientRect();
  const name = (el) => `${el.className}${el.dataset.metric ? `[${el.dataset.metric}]` : ''}`;
  for (const el of [root, ...root.querySelectorAll('.lay, .sbox, .cpu-main, .list, .chips, .chip')]) {
    if (el !== root && (el.hidden || el.getClientRects().length === 0)) continue;
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) {
      bad.push(`${name(el)} 안쪽 ${el.scrollWidth}×${el.scrollHeight} > ${el.clientWidth}×${el.clientHeight}`);
    }
    const r = el.getBoundingClientRect();
    if (r.left < r0.left - 1 || r.top < r0.top - 1 || r.right > r0.right + 1 || r.bottom > r0.bottom + 1) bad.push(`${name(el)} 칸 밖`);
  }
  return bad;
});

await step('시스템 칸: 몇 초 안에 CPU % 와 코어 막대(코어 수만큼)가 나타남', async () => {
  await setWin(1280, 800);
  await waitFor(async () => /\d+%/.test(await sysNum('sys', 'cpu').textContent()), 8000, 'CPU 숫자');
  assert.equal(await sysSec('sys', 'cpu').locator('[data-core]').count(), os.cpus().length);
  await sleep(8000); // 느린 항목(프로세스·GPU·디스크)까지 오게
  await win.screenshot({ path: path.join(OUT, '10-sysmon.png') });
});

await step('시스템 칸: 보통 크기에서도 상자·목록이 자리 밖으로 넘치지 않음', async () => {
  const bad = [];
  for (const id of ['sys', 'cpuonly', 'tiny']) for (const b of await sysOverflow(id)) bad.push(`${id}: ${b}`);
  assert.deepEqual(bad, []);
});

await step('시스템 칸: 글자는 모두 읽기 쉬운 대비(4.5:1 이상, 그래프 아래 60초 글자 포함)', async () => {
  const low = await win.locator('section.panel[data-id="sys"] .sys *').evaluateAll((els) => {
    const rgb = (s) => s.match(/[\d.]+/g).map(Number);
    const lum = (c) => {
      const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const out = [];
    for (const el of els) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own || el.getClientRects().length === 0 || getComputedStyle(el).visibility === 'hidden') continue;
      let op = 1;
      for (let n = el; n; n = n.parentElement) op *= Number(getComputedStyle(n).opacity);
      let bgEl = el;
      while (bgEl && rgb(getComputedStyle(bgEl).backgroundColor)[3] === 0) bgEl = bgEl.parentElement;
      const bg = rgb(getComputedStyle(bgEl ?? document.body).backgroundColor).slice(0, 3);
      const fg = rgb(getComputedStyle(el).color);
      const a = (fg[3] ?? 1) * op;
      const mix = fg.slice(0, 3).map((c, i) => c * a + bg[i] * (1 - a));
      const [hi, lo] = [lum(mix), lum(bg)].sort((x, y) => y - x);
      const ratio = (hi + 0.05) / (lo + 0.05);
      if (ratio < 4.5) out.push(`${el.className || el.tagName} "${el.textContent.trim().slice(0, 12)}" ${ratio.toFixed(2)}:1`);
    }
    return [...new Set(out)];
  });
  assert.deepEqual(low, []);
});

await step('시스템 칸: 고른 항목만 보이고, 못 읽는 항목은 0 대신 안내', async () => {
  assert.equal(await win.locator('section.panel[data-id="sys"] .sys [data-metric]').count(), 7);
  assert.deepEqual(await win.locator('section.panel[data-id="cpuonly"] .sys [data-metric]').evaluateAll((l) => l.map((e) => e.dataset.metric)), ['cpu']);
  await waitFor(async () => (await sysSec('sys', 'temp').getAttribute('data-state')) !== 'wait', 20000, '온도 결과');
  const t = await sysSec('sys', 'temp').textContent();
  assert.match(t, /°C|읽을 수 없음/);
  assert.doesNotMatch(t, /(^|\D)0°C/);
});

await step('시스템 칸: 제목을 비우면 컴퓨터 이름', async () => {
  assert.equal(await win.locator('section.panel[data-id="sys"] .panel-head .title').textContent(), os.hostname());
  assert.equal(await win.locator('section.panel[data-id="cpuonly"] .panel-head .title').textContent(), 'CPU 만');
});

await step('시스템 칸: 아주 작은 칸(10×10 격자, 창 최소 크기)에서도 넘치지 않음', async () => {
  await setWin(640, 400);
  await sleep(800);
  const bad = [];
  for (const id of ['sys', 'cpuonly', 'tiny']) for (const b of await sysOverflow(id)) bad.push(`${id}: ${b}`);
  await win.screenshot({ path: path.join(OUT, '10-sysmon-small.png') });
  assert.deepEqual(bad, []);
  await setWin(1280, 800);
  await sleep(500);
});

await step('시스템 칸: 창이 숨으면 수집이 멈추고 다시 보이면 이어감', async () => {
  const at = () => sysSec('sys', 'cpu').getAttribute('data-at');
  await sendToWin('window:visible', false);
  await sleep(1500); // 이미 출발한 표본은 도착할 수 있음
  const a = await at();
  await sleep(3000);
  assert.equal(await at(), a, '숨긴 동안 CPU 값이 바뀜');
  await sendToWin('window:visible', true);
  await waitFor(async () => (await at()) !== a, 5000, '다시 보인 뒤 CPU 갱신');
});

await step('시스템 칸: 제목줄 숨김에서도 선만 남고(채움 없음) 올리면 제목줄', async () => {
  await sendToWin('menu', 'toggle-headers');
  await win.locator('body.hide-heads').waitFor({ timeout: 3000 });
  const sec = win.locator('section.panel[data-id="sys"]');
  const bar = sec.locator('.head-bar');
  const head = sec.locator('.panel-head');
  const opacity = () => head.evaluate((e) => getComputedStyle(e).opacity);
  assert.equal(Math.round((await bar.boundingBox()).height), 3);
  assert.equal(await sec.locator('.head-bar-fill').count(), 0);
  await waitFor(async () => (await opacity()) === '0', 2000, '처음엔 숨음(사라지는 전환 0.45초)');
  const b = await bar.boundingBox();
  await win.mouse.move(b.x + b.width * 0.75, b.y + 7); // 기존 단계와 같은 위치(선 아래 감지 영역)
  await waitFor(async () => (await opacity()) === '1', 2000, '제목줄 나타남');
  const body = await sec.locator('.sys-body').boundingBox();
  await win.mouse.move(body.x + body.width / 2, body.y + body.height - 10);
  await waitFor(async () => (await opacity()) === '0', 2000, '떠나면 숨음');
  await sendToWin('menu', 'toggle-headers');
  await win.locator('body:not(.hide-heads)').waitFor({ timeout: 3000 });
});

const kindTab = (dlg, text) => dlg.locator('.seg label', { hasText: text });
const checkedMetrics = (dlg) => dlg.locator('input[name=metric]:checked').evaluateAll((l) => l.map((e) => e.value));
const closeDialog = async () => waitFor(async () => (await win.locator('dialog[open]').count()) === 0, 2000, '창 닫힘');

await step('추가 창: 시스템 상태를 고르면 주소·새로고침 대신 항목(기본 4개)과 GPU 안내', async () => {
  await sendToWin('menu', 'toggle-edit');
  await win.locator('body.mode-edit').waitFor({ timeout: 3000 });
  await win.locator('.empty-cell[data-x="3"][data-y="6"]').click();
  const dlg = win.locator('dialog[open]');
  await dlg.waitFor({ timeout: 3000 });
  assert.equal(await dlg.locator('input[name=kind][value=web]').isChecked(), true, '새 칸 기본은 웹페이지');
  await kindTab(dlg, '시스템 상태').click();
  assert.equal(await dlg.locator('input[type=text]').nth(1).isVisible(), false, '주소 입력이 보임');
  assert.equal(await dlg.locator('select').first().isVisible(), false, '새로고침 선택이 보임');
  assert.deepEqual(await checkedMetrics(dlg), ['cpu', 'mem', 'net', 'disk']);
  assert.match(await dlg.locator('.metric-hint').textContent(), /외장 그래픽/);
  assert.equal(await dlg.locator('.metric-hint').isVisible(), true);
});

await step('추가 창: 항목을 모두 끄면 저장 안 됨', async () => {
  const dlg = win.locator('dialog[open]');
  for (const m of ['cpu', 'mem', 'net', 'disk']) await dlg.locator(`input[name=metric][value=${m}]`).uncheck();
  await dlg.locator('button[type=submit]').click();
  await sleep(300);
  assert.equal(await win.locator('dialog[open]').count(), 1, '항목 0개로 저장됨');
  assert.equal(await dlg.locator('.metrics-error').isVisible(), true, '안내가 안 보임');
});

await step('추가 창: 시스템 상태로 저장 → 파일에 kind·metrics, 칸에 CPU 표시', async () => {
  const dlg = win.locator('dialog[open]');
  await dlg.locator('input[name=metric][value=temp]').check();
  await dlg.locator('input[name=metric][value=cpu]').check();
  await dlg.locator('input[type=text]').nth(0).fill('새 시스템');
  await dlg.locator('button[type=submit]').click();
  await closeDialog();
  await sleep(600);
  const p = saved5().panels.find((q) => q.title === '새 시스템');
  assert.ok(p, '저장 안 됨');
  assert.deepEqual([p.kind, p.url, p.metrics], ['system', '', ['cpu', 'temp']]);
  await sendToWin('menu', 'toggle-edit');
  await win.locator('body.mode-view').waitFor({ timeout: 3000 });
  await waitFor(async () => /\d+%/.test(await sysNum(p.id, 'cpu').textContent()), 8000, '새 칸 CPU 숫자');
  assert.equal(await win.locator(`section.panel[data-id="${p.id}"] .sys [data-metric]`).count(), 2);
});

await step('⚙: 웹 칸을 시스템으로, 다시 웹으로 바꿔도 남는 것 없음', async () => {
  const sec = () => win.locator('section.panel[data-id="web5"]');
  const openSettings = async () => {
    await sec().locator('.panel-head button[aria-label="설정"]').click();
    const dlg = win.locator('dialog[open]');
    await dlg.waitFor({ timeout: 3000 });
    return dlg;
  };
  let dlg = await openSettings();
  assert.equal(await dlg.locator('input[name=kind][value=web]').isChecked(), true);
  await kindTab(dlg, '시스템 상태').click();
  await dlg.locator('button[type=submit]').click();
  await closeDialog();
  await sleep(600);
  assert.equal(await sec().locator('webview').count(), 0, '시스템으로 바꿨는데 webview 남음');
  assert.equal(await sec().locator('.sys-body').count(), 1);
  let p = saved5().panels.find((q) => q.id === 'web5');
  assert.deepEqual([p.kind, p.url], ['system', '']);
  dlg = await openSettings();
  assert.equal(await dlg.locator('input[name=kind][value=system]').isChecked(), true);
  await kindTab(dlg, '웹페이지').click();
  await dlg.locator('input[type=text]').nth(1).fill(`${fx.httpBase}/page/96`);
  await dlg.locator('button[type=submit]').click();
  await closeDialog();
  await sleep(600);
  assert.equal(await sec().locator('.sys-body').count(), 0, '웹으로 바꿨는데 시스템 화면 남음');
  assert.equal(await sec().locator('webview').count(), 1);
  p = saved5().panels.find((q) => q.id === 'web5');
  assert.equal('kind' in p, false, '웹 칸에 kind 남음');
  assert.equal('metrics' in p, false, '웹 칸에 metrics 남음');
  assert.equal(p.url, `${fx.httpBase}/page/96`);
  await waitFor(async () => /Page 96/.test(await inGuest(win, 'web5', 'document.body.innerText')), 5000, '새 주소 열림');
});

await app.close();

fx.close();
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} 통과`);
process.exit(failed ? 1 : 0);
