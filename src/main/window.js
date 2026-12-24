// 메인 창 생성과 창 위치/크기 저장·복원.
import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { restoreBounds } from './logic/window-bounds.js';
import { readJson, writeJsonAtomic, writeJsonAtomicSync } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FALLBACK = { width: 1600, height: 900 };
const SAVE_DELAY_MS = 500;

export function createMainWindow(userDataDir) {
  const stateFile = path.join(userDataDir, 'window-state.json');
  const { value: saved } = readJson(stateFile, (v) => ({ ok: typeof v === 'object' && v !== null, value: v }), null);
  const bounds = restoreBounds(saved, { displays: screen.getAllDisplays(), primary: screen.getPrimaryDisplay() }, FALLBACK);

  const win = new BrowserWindow({
    ...bounds,
    minWidth: 640,
    minHeight: 400,
    show: false,
    backgroundColor: '#0d0f12',
    autoHideMenuBar: true,
    title: 'Grid Dashboard',
    // Windows·Linux 창 아이콘(macOS 는 앱 번들 아이콘을 쓴다).
    ...(process.platform === 'darwin' ? {} : { icon: path.join(here, '../assets/icon.png') }),
    webPreferences: {
      preload: path.join(here, '../preload/preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: true,
      backgroundThrottling: false,
    },
  });

  if (saved?.maximized) win.maximize();
  if (saved?.fullscreen) win.setFullScreen(true);
  if (process.env.DASHBOARD_HIDDEN_WINDOW === '1') {
    // 자동 검사(E2E)용: 사용 중인 화면을 가리지 않게 투명하고, 클릭을 가로채지 않고, 포커스·작업 표시줄도 건드리지 않는다.
    // 숨긴 창(show: false)은 화면 갱신(requestAnimationFrame)이 멈춰 클릭·스크린샷·전환 검사가 안 되므로 '보이는' 창으로 둔다.
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    win.setSkipTaskbar(true);
    win.once('ready-to-show', () => win.showInactive());
  } else {
    win.once('ready-to-show', () => win.show());
  }

  let timer = null;
  const currentState = () => ({ ...win.getNormalBounds(), maximized: win.isMaximized(), fullscreen: win.isFullScreen() });
  const save = () => {
    if (win.isDestroyed()) return;
    writeJsonAtomic(stateFile, currentState()).catch(() => {});
  };
  const saveSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY_MS);
  };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, saveSoon);
  win.on('close', () => {
    clearTimeout(timer);
    try {
      writeJsonAtomicSync(stateFile, currentState());
    } catch {
      // 종료 중 저장 실패는 무시(다음 실행은 이전 위치나 기본 위치로 시작).
    }
  });

  const sendVisible = (visible) => !win.isDestroyed() && win.webContents.send('window:visible', visible);
  win.on('minimize', () => sendVisible(false));
  win.on('hide', () => sendVisible(false));
  win.on('restore', () => sendVisible(true));
  win.on('show', () => sendVisible(true));
  // 일부 창 관리자는 restore/show 를 빠뜨린다. 포커스를 받을 때 실제 상태로 다시 맞춘다.
  win.on('focus', () => sendVisible(!win.isMinimized() && win.isVisible()));

  // 메인 창 자체는 다른 곳으로 이동하거나 새 창을 열지 않는다.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.loadFile(path.join(here, '../renderer/index.html'));
  return win;
}
