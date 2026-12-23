// 시스템 상태 수집기를 메인 창과 잇는다: 원하는 항목 받기(sys:want), 표본 밀어 주기(sys:sample), 컴퓨터 정보(sys:info).
import os from 'node:os';
import { app, ipcMain } from 'electron';
import si from 'systeminformation';
import { createSystemMonitor } from './sysmon.js';

export function installSystemMonitor({ getWindow }) {
  const fromMainWindow = (e) => e.sender === getWindow()?.webContents;
  const monitor = createSystemMonitor({
    si,
    os,
    platform: process.platform,
    send: (sample) => {
      const wc = getWindow()?.webContents;
      if (wc && !wc.isDestroyed()) wc.send('sys:sample', sample);
    },
  });
  ipcMain.on('sys:want', (e, list) => {
    if (fromMainWindow(e)) monitor.setWanted(Array.isArray(list) ? list : []);
  });
  ipcMain.handle('sys:info', (e) => {
    if (!fromMainWindow(e)) throw new Error('forbidden');
    return { hostname: os.hostname(), cores: os.cpus().length };
  });
  app.on('will-quit', () => monitor.dispose());
  return monitor;
}
