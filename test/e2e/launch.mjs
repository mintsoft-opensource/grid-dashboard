// E2E 공용: 임시 userData 로 앱을 띄운다.
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function tempUserData() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gd-e2e-'));
}

export async function launchApp(userDataDir, extraEnv = {}) {
  const electronPath = (await import('electron')).default;
  const app = await electron.launch({
    executablePath: electronPath,
    args: [ROOT],
    // 창은 띄우지 않는다(사용 중인 화면을 가리지 않게). 눈으로 보려면 E2E_SHOW=1.
    env: { ...process.env, DASHBOARD_USER_DATA: userDataDir, DASHBOARD_HIDDEN_WINDOW: process.env.E2E_SHOW === '1' ? '0' : '1', ...extraEnv },
  });
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  return { app, win };
}
