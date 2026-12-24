// README 데모 영상 녹화: 데모 페이지로 앱을 띄워 주요 기능을 차례로 보여 주고,
// 화면 전송(CDP screencast) 프레임을 ffmpeg 로 docs/media/demo.mp4 · demo.gif 로 만든다.
// 필요: ffmpeg(PATH), npm 의존성(playwright-core, electron). 실행: npm run demo:record
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { startDemoServer } from './demo/pages.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEDIA = path.join(ROOT, 'docs/media');
const W = 1280;
const H = 720;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = await startDemoServer();
const U = (p) => `http://ops.local:${srv.port}${p}`;
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-demo-'));
const frames = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-demo-frames-'));
const panel = (id, x, y, title, p, refreshSec) => ({ id, x, y, w: 1, h: 1, title, url: U(p), refreshSec, zoom: 1 });
fs.writeFileSync(path.join(userData, 'dashboard.json'), JSON.stringify({
  version: 1, title: '운영 관제', grid: { rows: 2, cols: 3, colSizes: [1, 1, 1], rowSizes: [1, 1] },
  panels: [
    panel('status', 0, 0, '서비스 상태', '/status', 10),
    panel('cpu', 1, 0, 'CPU', '/cpu', 60),
    panel('deploy', 2, 0, '배포', '/deploy', 5),
    // 시스템 상태 칸: 컴퓨터 이름·프로세스 이름·드라이브가 영상에 나오지 않게 제목을 정하고 항목을 줄인다.
    { id: 'sys', x: 0, y: 1, w: 1, h: 1, title: '이 컴퓨터', url: '', refreshSec: 300, zoom: 1, kind: 'system', metrics: ['cpu', 'mem', 'net'] },
  ],
  settings: { persistSessionCookies: true, hideHeaders: false },
}));

const app = await electron.launch({
  executablePath: (await import('electron')).default,
  args: [ROOT, '--host-resolver-rules=MAP ops.local 127.0.0.1'], // 영상에 127.0.0.1 대신 그럴듯한 주소가 보이게
  // 화면 전송으로 찍으므로 창은 투명하게(녹화하는 동안 사용 중인 화면을 가리지 않게)
  env: { ...process.env, DASHBOARD_USER_DATA: userData, DASHBOARD_HIDDEN_WINDOW: '1' },
});
const win = await app.firstWindow();
await win.waitForLoadState('domcontentloaded');
await app.evaluate(({ BrowserWindow }, [w, h]) => {
  const bw = BrowserWindow.getAllWindows()[0];
  bw.setContentSize(w, h);
  bw.center();
}, [W, H]);
const menu = (cmd) => app.evaluate(({ BrowserWindow }, c) => BrowserWindow.getAllWindows()[0].webContents.send('menu', c), cmd);

// 녹화에만 쓰는 덧그림: 마우스 포인터(화면 전송엔 OS 포인터가 안 찍힘)와 아래쪽 설명 자막.
// popover 로 띄워 대화상자(top layer) 위에도 보이게 하고, 대화상자가 열리면 다시 올린다.
await win.evaluate(() => {
  const mk = (id, html, css) => {
    const el = document.createElement('div');
    el.id = id;
    el.popover = 'manual';
    el.innerHTML = html;
    el.style.cssText = `position:fixed;inset:auto;margin:0;padding:0;border:0;background:transparent;overflow:visible;pointer-events:none;${css}`;
    document.body.append(el);
    el.showPopover();
    return el;
  };
  const cur = mk('demo-cursor', '<svg width="26" height="26" viewBox="0 0 26 26"><path d="M3 2 L3 21 L8 16.5 L11.5 24 L15 22.5 L11.6 15.2 L18 15.2 Z" fill="#fff" stroke="#000" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    'left:0;top:0;width:26px;height:26px;transform:translate(-60px,-60px);filter:drop-shadow(0 2px 3px rgba(0,0,0,.5))');
  const cap = mk('demo-caption', '', 'left:24px;bottom:24px;padding:10px 20px;border-radius:999px;background:rgba(12,15,20,.9);color:#fff;font:600 19px "Segoe UI","Malgun Gothic",system-ui;border:1px solid rgba(255,255,255,.22);box-shadow:0 8px 24px rgba(0,0,0,.45);opacity:0;transition:opacity .25s;white-space:nowrap');
  const ring = mk('demo-ring', '', 'left:0;top:0;width:34px;height:34px;border-radius:50%;border:3px solid #ffd33d;opacity:0;transform:translate(-60px,-60px)');
  window.__demo = {
    cursor(x, y) { cur.style.transform = `translate(${x - 3}px, ${y - 2}px)`; },
    caption(t) { if (t) cap.textContent = t; cap.style.opacity = t ? '1' : '0'; },
    click(x, y) {
      ring.style.transition = 'none';
      ring.style.transform = `translate(${x - 17}px, ${y - 17}px) scale(.4)`;
      ring.style.opacity = '1';
      requestAnimationFrame(() => {
        ring.style.transition = 'transform .45s ease-out, opacity .45s ease-out';
        ring.style.transform = `translate(${x - 17}px, ${y - 17}px) scale(1.4)`;
        ring.style.opacity = '0';
      });
    },
    raise() { for (const el of [ring, cap, cur]) { el.hidePopover(); el.showPopover(); } },
  };
});

let pos = { x: W * 0.62, y: H * 0.72 };
const cursorAt = (x, y) => win.evaluate(([a, b]) => window.__demo.cursor(a, b), [x, y]);
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
async function moveTo(x, y, ms = 700) {
  const from = pos;
  const n = Math.max(6, Math.round(ms / 30));
  for (let i = 1; i <= n; i++) {
    const t = ease(i / n);
    const p = { x: from.x + (x - from.x) * t, y: from.y + (y - from.y) * t };
    await win.mouse.move(p.x, p.y);
    await cursorAt(p.x, p.y);
    await sleep(ms / n / 2);
  }
  pos = { x, y };
}
async function click(x, y) {
  await moveTo(x, y);
  await win.evaluate(([a, b]) => window.__demo.click(a, b), [x, y]);
  await win.mouse.click(x, y);
}
const caption = (t) => win.evaluate((s) => window.__demo.caption(s), t);
const center = async (loc) => {
  const b = await loc.boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
};

// 페이지가 다 뜨기를 기다린 뒤 녹화 시작(시스템 칸 그래프가 어느 정도 쌓이게)
await sleep(9000);
await cursorAt(pos.x, pos.y);
const cdp = await win.context().newCDPSession(win);
const stamps = [];
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  fs.writeFileSync(path.join(frames, `f${String(stamps.length).padStart(5, '0')}.jpg`), Buffer.from(data, 'base64'));
  stamps.push(metadata.timestamp);
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });

// 1) 관제 화면: 칸마다 자동 새로고침(제목줄 링이 남은 시간)
await caption('칸마다 다른 주기로 자동 새로고침');
await moveTo(W * 0.55, H * 0.6, 900);
await sleep(3200);
await caption('이 컴퓨터의 CPU · 메모리 · 네트워크도 한 칸에');
await moveTo(...(await center(win.locator('section.panel[data-id="sys"] .sys'))), 800);
await sleep(2600);

// 2) 편집 모드에서 빈 칸 두 개를 끌어 합치고 패널 추가
await caption('Ctrl+E · 편집 모드');
await menu('toggle-edit');
await sleep(1300);
await caption('빈 칸을 끌어서 합치기');
const [ax, ay] = await center(win.locator('.empty-cell[data-x="1"][data-y="1"]'));
const [bx, by] = await center(win.locator('.empty-cell[data-x="2"][data-y="1"]'));
await moveTo(ax, ay);
await win.evaluate(([a, b]) => window.__demo.click(a, b), [ax, ay]);
await win.mouse.down();
await moveTo(bx, by, 1100);
await sleep(500);
await win.mouse.up();
const dlg = win.locator('dialog[open]');
await dlg.waitFor({ timeout: 5000 });
await win.evaluate(() => window.__demo.raise());
await caption('합친 칸에 넣을 주소');
const [tx, ty] = await center(dlg.locator('input[type=text]').nth(0));
await click(tx, ty);
await dlg.locator('input[type=text]').nth(0).pressSequentially('트래픽', { delay: 90 });
const [ux, uy] = await center(dlg.locator('input[type=text]').nth(1));
await click(ux, uy);
await dlg.locator('input[type=text]').nth(1).pressSequentially(U('/traffic'), { delay: 35 });
await sleep(400);
const [sx, sy] = await center(dlg.locator('button[type=submit]'));
await click(sx, sy);
await sleep(1200);

// 3) 경계선을 끌어 열 비율 조절
await caption('경계선을 끌어 비율 조절');
const gutter = win.locator('.gutter[data-axis="col"]').first();
const [gx, gy] = await center(gutter);
await moveTo(gx, gy + 60);
await win.mouse.down();
await moveTo(gx + 130, gy + 60, 1000);
await win.mouse.up();
await sleep(700);
await caption('Ctrl+E · 보기 모드로');
await menu('toggle-edit');
await sleep(2200);

// 4) 제목줄 숨기기: 얇은 선(남은 시간)만 남고, 선에 마우스를 올리면 나타남
await caption('Ctrl+Shift+H · 제목줄 숨기기');
await menu('toggle-headers');
await moveTo(W * 0.5, H * 0.55, 600);
await sleep(2200);
await caption('위쪽 선에 마우스를 올리면 제목줄');
const bar = await win.locator('section.panel[data-id="cpu"] .head-bar').boundingBox();
await moveTo(bar.x + bar.width * 0.45, bar.y + 4, 900);
await sleep(1200);

// 5) 한 칸 크게 보기 → Esc 로 돌아가기
await caption('⤢ 한 칸 크게 보기');
const [mx, my] = await center(win.locator('section.panel[data-id="cpu"] .panel-head button[aria-label="크게 보기"]'));
await click(mx, my);
await moveTo(W * 0.5, H * 0.6, 700);
await sleep(2000);
await caption('Esc 로 돌아가기');
await win.keyboard.press('Escape');
await sleep(1600);
await menu('toggle-headers');
await caption('');
await sleep(1500);

await cdp.send('Page.stopScreencast');
await app.close();
srv.close();

// 프레임 시각대로 길이를 주어 이어 붙인다(화면이 안 바뀌면 프레임이 안 오므로)
const list = stamps.map((t, i) => {
  const next = stamps[i + 1] ?? t + 0.5;
  return `file '${path.join(frames, `f${String(i).padStart(5, '0')}.jpg`).replace(/\\/g, '/')}'\nduration ${Math.max(0.01, next - t).toFixed(3)}`;
}).join('\n');
fs.writeFileSync(path.join(frames, 'list.txt'), `${list}\nfile '${path.join(frames, `f${String(stamps.length - 1).padStart(5, '0')}.jpg`).replace(/\\/g, '/')}'\n`);
fs.mkdirSync(MEDIA, { recursive: true });
const mp4 = path.join(MEDIA, 'demo.mp4');
const gif = path.join(MEDIA, 'demo.gif');
const ff = (args) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
ff(['-f', 'concat', '-safe', '0', '-i', path.join(frames, 'list.txt'), '-vf', `fps=30,scale=${W}:-2:flags=lanczos`,
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', '-preset', 'slow', '-movflags', '+faststart', mp4]);
ff(['-i', mp4, '-vf', 'fps=12,scale=880:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle', gif]);
fs.rmSync(frames, { recursive: true, force: true });
fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
const mb = (f) => (fs.statSync(f).size / 1048576).toFixed(1);
console.log(`프레임 ${stamps.length}개, ${(stamps.at(-1) - stamps[0]).toFixed(1)}초 → ${path.relative(ROOT, mp4)} ${mb(mp4)}MB, ${path.relative(ROOT, gif)} ${mb(gif)}MB`);
