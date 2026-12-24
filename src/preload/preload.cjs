// 렌더러에 노출하는 최소 API. sandbox 환경이라 CommonJS.
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const handler = (_event, ...args) => cb(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('dashboard', {
  platform: process.platform,

  loadDashboard: () => ipcRenderer.invoke('dashboard:load'),
  saveDashboard: (d) => ipcRenderer.invoke('dashboard:save', d),
  saveDashboardSync: (d) => ipcRenderer.sendSync('dashboard:save-sync', d),
  exportDashboard: (d) => ipcRenderer.invoke('dashboard:export', d),
  importDashboard: () => ipcRenderer.invoke('dashboard:import'),

  onMenu: on('menu'),
  onWindowVisible: on('window:visible'),
  onGuestEscape: on('guest:escape'),
  lastInputAt: (wcId) => ipcRenderer.invoke('guest:last-input', wcId),

  onAuthRequest: on('auth:request'),
  respondAuth: (requestId, answer) => ipcRenderer.send('auth:respond', requestId, answer),
  canRememberCredentials: () => ipcRenderer.invoke('auth:can-remember'),
  clearAuthCancel: (wcId) => ipcRenderer.send('auth:clear-cancel', wcId),

  onCertError: on('cert:error'),
  trustCert: (info) => ipcRenderer.invoke('cert:trust', info),
  listTrustedCerts: () => ipcRenderer.invoke('cert:list'),
  removeTrustedCert: (key) => ipcRenderer.invoke('cert:remove', key),

  setSystemMetrics: (list) => ipcRenderer.send('sys:want', list),
  onSystemSample: on('sys:sample'),
  systemInfo: () => ipcRenderer.invoke('sys:info'),
});
