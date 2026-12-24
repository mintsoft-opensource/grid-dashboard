// 앱 진입점: 단일 인스턴스, UA, 세션 권한, 창·메뉴·IPC 연결.
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { cleanUserAgent } from './logic/ua.js';
import { createMainWindow } from './window.js';
import { buildMenu } from './menu.js';
import { registerDashboardIpc } from './ipc.js';
import { installWebviewPolicy, lastInputAt, PARTITION } from './webview-policy.js';
import { installAuth } from './auth.js';
import { installCerts } from './certs.js';
import { installCookiePersistence } from './cookies.js';
import { installSystemMonitor } from './sysmon-ipc.js';

if (process.env.DASHBOARD_USER_DATA) app.setPath('userData', process.env.DASHBOARD_USER_DATA);

const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);
let mainWindow = null;
let cookies = null;
let sysmon = null;
const getWindow = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);

function cleanUa(ua) {
  return cleanUserAgent(cleanUserAgent(ua, app.getName()), 'grid-dashboard');
}

function setupSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(cleanUa(ses.getUserAgent()));
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  return ses;
}

function openWindow() {
  mainWindow = createMainWindow(app.getPath('userData'));
  // 화면이 없으면 시스템 상태를 읽을 이유가 없다(새 화면이 뜨면 렌더러가 다시 알려 준다).
  mainWindow.webContents.on('render-process-gone', () => sysmon?.setWanted([]));
  mainWindow.on('closed', () => {
    mainWindow = null;
    sysmon?.setWanted([]);
    // 대시보드를 닫으면 패널이 연 팝업(OAuth 창 등)도 닫는다. 남아 있으면 앱이 끝나지 않는다.
    for (const w of BrowserWindow.getAllWindows()) w.close();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.userAgentFallback = cleanUa(app.userAgentFallback);

  app.on('second-instance', () => {
    const win = getWindow();
    if (!win) {
      if (app.isReady()) openWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  installWebviewPolicy(getWindow);

  app.whenReady().then(() => {
    const userDataDir = app.getPath('userData');
    cookies = installCookiePersistence(setupSession(), userDataDir);
    installAuth({ userDataDir, getWindow });
    installCerts({ userDataDir, getWindow });
    buildMenu((cmd) => getWindow()?.webContents.send('menu', cmd));
    registerDashboardIpc({ userDataDir, getWindow, onSettings: (s) => cookies.setEnabled(s.persistSessionCookies) });
    sysmon = installSystemMonitor({ getWindow });
    ipcMain.handle('guest:last-input', (e, wcId) => (e.sender === getWindow()?.webContents ? lastInputAt(wcId) : 0));
    openWindow();
    app.on('activate', () => {
      // 팝업만 남아 있어도 Dock 을 누르면 대시보드를 다시 연다.
      if (!getWindow()) openWindow();
    });
  });

  app.on('before-quit', () => {
    cookies?.flush();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
