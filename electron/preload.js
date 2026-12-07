// The only computer abilities the Firstbox page gets: save a file into the Downloads folder and open that folder,
// and keep the daily backups in Documents/Firstbox Backups.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('firstboxDesktop', {
  saveFile: (name, bytes) => ipcRenderer.invoke('firstbox:save-file', String(name), bytes),
  shareFile: (name, bytes, text, phone) => ipcRenderer.invoke('firstbox:share-file', String(name), bytes, String(text || ''), String(phone || '')),   // Share on WhatsApp (Raj, Dec 2026)
  openFolder: () => ipcRenderer.invoke('firstbox:open-folder'),
  getSaveFolder: () => ipcRenderer.invoke('firstbox:get-save-folder'),        // {folder, custom, missing, wanted}
  chooseSaveFolder: () => ipcRenderer.invoke('firstbox:choose-save-folder'),  // opens the Mac/Windows folder picker
  resetSaveFolder: () => ipcRenderer.invoke('firstbox:reset-save-folder'),
  version: () => ipcRenderer.invoke('firstbox:version'),
  saveBackup: (name, bytes) => ipcRenderer.invoke('firstbox:save-backup', String(name), bytes),   // Documents/Firstbox Backups (Raj, Dec 2026)
  backupInfo: () => ipcRenderer.invoke('firstbox:backup-info'),
  openBackups: () => ipcRenderer.invoke('firstbox:open-backups'),
  platform: process.platform,
  confirmsUnload: true,  // main.js shows the unsaved-changes question on close
  fixedDownloads: true   // files always go to Downloads; nobody can change it (Raj, Nov 2026)
});
