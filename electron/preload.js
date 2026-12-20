'use strict';

/**
 * Electron 预加载脚本：
 * 只向本地页面暴露系统文件/文件夹选择器，不开放 Node.js 能力。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('yinshuNative', {
  isElectron: true,
  platform: process.platform,
  pickFile: (options) => ipcRenderer.invoke('yinshu:dialog:open', { ...(options || {}), mode: 'file' }),
  pickFolder: (options) => ipcRenderer.invoke('yinshu:dialog:open', { ...(options || {}), mode: 'folder' }),
  update: {
    getState: () => ipcRenderer.invoke('yinshu:update:state'),
    check: (options) => ipcRenderer.invoke('yinshu:update:check', options || {}),
    download: () => ipcRenderer.invoke('yinshu:update:download'),
    install: () => ipcRenderer.invoke('yinshu:update:install'),
    onStatus: (callback) => {
      const listener = (_event, state) => { try { callback && callback(state); } catch (e) {} };
      ipcRenderer.on('yinshu:update:status', listener);
      return () => ipcRenderer.removeListener('yinshu:update:status', listener);
    },
  }
});