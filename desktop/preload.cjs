'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const UPDATE_CHANNEL = 'desktop:update-status';

contextBridge.exposeInMainWorld('diarioDesktop', {
  isDesktop: true,
  platform: process.platform,
  appVersion: process.env.DIARIO_VIVO_APP_VERSION || '1.0.0',

  getInfo: () => ipcRenderer.invoke('desktop:get-info'),
  listDisplays: () => ipcRenderer.invoke('desktop:list-displays'),

  saveReplayFile: (input) => ipcRenderer.invoke('desktop:save-replay', input),
  listReplayFiles: (workspaceId) => ipcRenderer.invoke('desktop:list-replays', workspaceId),
  deleteReplayFiles: (workspaceId, opId) => ipcRenderer.invoke('desktop:delete-replay', workspaceId, opId),
  openReplaysFolder: (workspaceId) => ipcRenderer.invoke('desktop:open-replays-folder', workspaceId),
  openReplayWindow: (input) => ipcRenderer.invoke('desktop:open-replay-window', input),

  getUpdateStatus: () => ipcRenderer.invoke('desktop:get-update-status'),
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
  downloadUpdate: () => ipcRenderer.invoke('desktop:download-update'),
  installUpdateNow: () => ipcRenderer.invoke('desktop:install-update'),

  startGoogleSignIn: () => ipcRenderer.invoke('desktop:google-sign-in'),
  cancelGoogleSignIn: () => ipcRenderer.invoke('desktop:cancel-google-sign-in'),

  getConnectorStatus: () => ipcRenderer.invoke('desktop:get-connector-status'),
  restartConnector: () => ipcRenderer.invoke('desktop:restart-connector'),

  getWindowDisplay: () => ipcRenderer.invoke('desktop:get-window-display'),
  minimizeWindow: (avoidDisplayId) => ipcRenderer.invoke('desktop:minimize-window', avoidDisplayId),

  onUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => {
      try {
        callback(state);
      } catch {
        // Ignore renderer callback errors
      }
    };
    ipcRenderer.on(UPDATE_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(UPDATE_CHANNEL, listener);
    };
  },
});
