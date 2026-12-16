// Bridge between the NewZen Clone page and the desktop app (desktop/main.mjs).
// The page gets these few calls and nothing else; the main process checks every call again.
// (Sandboxed preload scripts must be CommonJS.)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld(
  'newzenDesktop',
  Object.freeze({
    platform: process.platform,
    /** The system folder picker. Resolves with the chosen folder, or null. */
    pickFolder: (options = {}) =>
      ipcRenderer.invoke('newzen:pick-folder', {
        defaultPath: typeof options.defaultPath === 'string' ? options.defaultPath : undefined,
        title: typeof options.title === 'string' ? options.title : undefined,
      }),
    /** Taskbar progress: 0..1, above 1 for "busy, amount unknown", below 0 to remove it. */
    setProgress: (value) => ipcRenderer.send('newzen:progress', Number(value)),
    /** A system notification, shown only while the window is in the background. */
    notify: (title, body) => ipcRenderer.send('newzen:notify', { title: String(title ?? ''), body: String(body ?? '') }),
    /** A newer version on GitHub (checked once per start): resolves with { version, url }, or null. */
    getUpdate: () => ipcRenderer.invoke('newzen:get-update'),
  }),
);
