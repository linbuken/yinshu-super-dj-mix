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
  },
  shortcuts: {
    onAction: (callback) => {
      const listener = (_event, payload) => { try { callback && callback(payload); } catch (e) {} };
      ipcRenderer.on('yinshu:shortcut', listener);
      return () => ipcRenderer.removeListener('yinshu:shortcut', listener);
    },
    apply: (list) => ipcRenderer.invoke('yinshu:shortcuts:apply', Array.isArray(list) ? list : []),
    list: () => [
      'Alt+B 黑场开关', 'Alt+1/2/3/4 锁定 Deck A/B/C/D', 'Alt+0 恢复自动选盘',
      'Alt+, 歌词提前 0.1s', 'Alt+. 歌词延后 0.1s', 'Alt+/ 重置本曲偏移',
      'Alt+H 现场健康中心', 'Alt+L 歌词校对', 'Alt+C 中控面板'
    ]
  }
});