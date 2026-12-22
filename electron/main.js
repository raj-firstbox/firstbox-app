// Firstbox desktop app (Mac and Windows).
// Opens the Firstbox page in its own window. If the online copy of the page is reachable it loads that,
// so changes reach everyone without reinstalling; otherwise it uses the copy built into the app.
// PDFs and other files the page saves go straight into this computer's Downloads folder (Raj, Nov 2026: the same on
// every computer, and nobody can change it — there is no "Change save folder" any more).
const { app, BrowserWindow, ipcMain, shell, dialog, Menu } = require('electron');
const path = require('path');
const fs = require('fs');

const CONFIG = (() => { try { return require('./app-config.json'); } catch (e) { return {}; } })();
const LOCAL_INDEX = path.join(__dirname, '..', 'web', 'index.html');
const ONLINE_URL = CONFIG.uiUrl || '';
const ONLINE_ORIGIN = ONLINE_URL ? new URL(ONLINE_URL).origin : null;

let win = null;

// ---- Where files are saved: always the computer's own Downloads folder ----
const saveRoot = () => app.getPath('downloads');
function downloadsFolder() {
  const dir = saveRoot();
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
  return dir;
}
function saveFolderInfo() { return { folder: saveRoot(), custom: false, missing: false, fixed: true }; }
function safeName(name) {
  return String(name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) || 'file';
}
// A file name not used yet in the folder: "Bill.pdf", then "Bill (1).pdf", "Bill (2).pdf"…
function freeName(dir, file) {
  const ext = path.extname(file), base = file.slice(0, file.length - ext.length);
  let full = path.join(dir, file);
  for (let i = 1; fs.existsSync(full) && i < 1000; i++) full = path.join(dir, base + ' (' + i + ')' + ext);
  return full;
}
function isTrusted(url) {
  if (!url) return false;
  if (url.startsWith('file://')) return true;
  try { return !!ONLINE_ORIGIN && new URL(url).origin === ONLINE_ORIGIN; } catch (e) { return false; }
}

// Save a file the page made: every PDF / file goes straight into Downloads.
ipcMain.handle('firstbox:save-file', async (event, name, bytes) => {
  if (!isTrusted(event.senderFrame && event.senderFrame.url)) throw new Error('Not allowed');
  const full = freeName(downloadsFolder(), safeName(name));   // Raj (Dec 2026): downloading again makes a new copy "… (1).pdf", like a browser
  fs.writeFileSync(full, Buffer.from(bytes));   // Raj (Dec 2026): no Finder / Explorer window after saving
  return full;
});
// WhatsApp (Raj, Dec 2026, v1.1.0): open the WhatsApp app on this computer, not WhatsApp Web, whenever it is installed.
// wa.me / api.whatsapp.com links become whatsapp://send?phone=…&text=… ; without the app they open in the browser as before.
function hasWhatsAppApp() {
  try { return !!app.getApplicationNameForProtocol('whatsapp://'); } catch (e) { return false; }
}
function whatsAppAppUrl(url) {
  let u; try { u = new URL(url); } catch (e) { return null; }
  const host = u.hostname.replace(/^www\./, '');
  let phone = '';
  if (host === 'wa.me') phone = u.pathname.replace(/\D/g, '');
  else if (host === 'api.whatsapp.com' || host === 'web.whatsapp.com') phone = String(u.searchParams.get('phone') || '').replace(/\D/g, '');
  else return null;
  const text = u.searchParams.get('text') || '';
  const q = [];
  if (phone) q.push('phone=' + phone);
  if (text) q.push('text=' + encodeURIComponent(text));
  return 'whatsapp://send' + (q.length ? '?' + q.join('&') : '');
}
async function openLink(url) {
  const app2 = hasWhatsAppApp() && whatsAppAppUrl(url);
  if (app2) { try { await shell.openExternal(app2); return; } catch (e) { /* fall back to the browser */ } }
  if (/^https?:/i.test(url)) shell.openExternal(url);
}
// Share on WhatsApp (Raj, Dec 2026). Mac and Windows: the PDF goes into Downloads, the client's chat opens in the
// WhatsApp app (no message typed — Raj), and Finder / Explorer shows the PDF so it can be dragged into the chat.
ipcMain.handle('firstbox:share-file', async (event, name, bytes, text, phone) => {
  if (!isTrusted(event.senderFrame && event.senderFrame.url)) throw new Error('Not allowed');
  const full = freeName(downloadsFolder(), safeName(name));
  fs.writeFileSync(full, Buffer.from(bytes));
  const ph = String(phone || '').replace(/\D/g, '');
  await openLink('https://wa.me/' + ph);
  shell.showItemInFolder(full);
  return { how: 'chat', path: full };
});
ipcMain.handle('firstbox:open-folder', async (event) => {
  if (!isTrusted(event.senderFrame && event.senderFrame.url)) return;
  return shell.openPath(downloadsFolder());
});
ipcMain.handle('firstbox:version', () => app.getVersion());
ipcMain.handle('firstbox:get-save-folder', (event) => isTrusted(event.senderFrame && event.senderFrame.url) ? saveFolderInfo() : null);
// Older pages may still ask to change the folder: the answer is always Downloads.
ipcMain.handle('firstbox:choose-save-folder', (event) => isTrusted(event.senderFrame && event.senderFrame.url) ? saveFolderInfo() : null);
ipcMain.handle('firstbox:reset-save-folder', (event) => isTrusted(event.senderFrame && event.senderFrame.url) ? saveFolderInfo() : null);

// ---- Automatic daily backups (Raj, Dec 2026): the owner's app writes one backup a day into Documents/Firstbox Backups ----
// Kept: every day of the last 60 days, and the first backup of every month for ever.
const backupsFolder = () => { const dir = path.join(app.getPath('documents'), 'Firstbox Backups'); try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {} return dir; };
const BK_RE = /^Firstbox backup (\d{4})-(\d{2})-(\d{2})\.json$/;
function backupList() { try { return fs.readdirSync(backupsFolder()).filter(f => BK_RE.test(f)).sort(); } catch (e) { return []; } }
function pruneBackups() {
  const files = backupList(), cutoff = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10), months = new Map();
  for (const f of files) { const m = BK_RE.exec(f), ym = m[1] + '-' + m[2]; if (!months.has(ym)) months.set(ym, f); }   // files are sorted, so the first one seen is the month's first
  const firstOfMonth = new Set(months.values());
  for (const f of files) { const m = BK_RE.exec(f), day = m[1] + '-' + m[2] + '-' + m[3]; if (day < cutoff && !firstOfMonth.has(f)) { try { fs.unlinkSync(path.join(backupsFolder(), f)); } catch (e) {} } }
}
ipcMain.handle('firstbox:save-backup', async (event, name, bytes) => {
  if (!isTrusted(event.senderFrame && event.senderFrame.url)) throw new Error('Not allowed');
  const file = safeName(name); if (!BK_RE.test(file)) throw new Error('Not a backup file name');
  const full = path.join(backupsFolder(), file), tmp = full + '.part';
  fs.writeFileSync(tmp, Buffer.from(bytes)); fs.renameSync(tmp, full);
  pruneBackups();
  return full;
});
ipcMain.handle('firstbox:backup-info', (event) => {
  if (!isTrusted(event.senderFrame && event.senderFrame.url)) return null;
  const files = backupList(), last = files[files.length - 1];
  let at = 0; try { if (last) at = fs.statSync(path.join(backupsFolder(), last)).mtimeMs; } catch (e) {}
  return { folder: backupsFolder(), count: files.length, last: last || '', lastAt: at };
});
ipcMain.handle('firstbox:open-backups', (event) => { if (isTrusted(event.senderFrame && event.senderFrame.url)) return shell.openPath(backupsFolder()); });

async function onlineReachable() {
  if (!ONLINE_URL) return false;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(ONLINE_URL + (ONLINE_URL.includes('?') ? '&' : '?') + 'check=' + Date.now(), { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(t);
    return res.ok;
  } catch (e) { return false; }
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1380, height: 900, minWidth: 900, minHeight: 600,
    title: 'Firstbox',
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  });
  // The page asks before closing when there are unsaved changes (Save button). Show that question as a normal Mac/Windows dialog.
  win.webContents.on('will-prevent-unload', e => {
    const choice = dialog.showMessageBoxSync(win, {type:'question', buttons:['Close without saving', 'Stay and save'], defaultId:1, cancelId:1,
      message:'You have unsaved changes', detail:'Press Save in Firstbox before closing, or close without saving them.'});
    if (choice === 0) e.preventDefault();
  });
  win.once('ready-to-show', () => win.show());

  // Links to other websites open in the normal browser; the app window stays on Firstbox.
  win.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!isTrusted(url)) { e.preventDefault(); openLink(url); } });
  // If the online copy fails part-way (connection lost), fall back to the built-in copy.
  win.webContents.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    if (isMainFrame && url && !url.startsWith('file://')) win.loadFile(LOCAL_INDEX);
  });

  if (await onlineReachable()) win.loadURL(ONLINE_URL);
  else win.loadFile(LOCAL_INDEX);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [
      { label: 'Open Downloads folder', click: () => shell.openPath(downloadsFolder()) },
      { label: 'Open Backups folder', click: () => shell.openPath(backupsFolder()) },
      { label: 'PDFs are saved in Downloads', enabled: false },
      { type: 'separator' },
      isMac ? { role: 'close' } : { role: 'quit' }
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => win && win.reload() },
      { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      { type: 'separator' }, { role: 'togglefullscreen' }
    ] },
    { role: 'windowMenu' },
    { label: 'Help', submenu: [
      { label: 'About Firstbox', click: () => dialog.showMessageBox(win, { type: 'info', title: 'Firstbox', message: 'Firstbox', detail: 'Version ' + app.getVersion() }) },
      { label: 'Check for updates', click: () => checkForUpdates(true) }
    ] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Updates of the app itself (rare: the page updates on its own when online).
// Windows installs updates by itself. Macs show a message with a link to the new download.
async function checkForUpdates(manual) {
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = process.platform === 'win32';
    autoUpdater.on('update-available', info => {
      if (process.platform === 'win32') return;
      const url = CONFIG.downloadsUrl;
      dialog.showMessageBox(win, { type: 'info', title: 'Update available', message: 'Firstbox ' + info.version + ' is available.',
        detail: 'Download the new version and drag it into Applications to replace this one. Your data is not affected.',
        buttons: url ? ['Download', 'Later'] : ['OK'] }).then(r => { if (url && r.response === 0) shell.openExternal(url); });
    });
    autoUpdater.on('update-downloaded', () => {
      dialog.showMessageBox(win, { type: 'info', title: 'Update ready', message: 'A new version of Firstbox is ready.', detail: 'It will be installed when you close Firstbox.', buttons: ['Restart now', 'Later'] })
        .then(r => { if (r.response === 0) autoUpdater.quitAndInstall(); });
    });
    const r = await autoUpdater.checkForUpdates();
    if (manual && (!r || !r.updateInfo || r.updateInfo.version === app.getVersion())) dialog.showMessageBox(win, { type: 'info', message: 'Firstbox is up to date.', detail: 'Version ' + app.getVersion() });
  } catch (e) {
    if (manual) dialog.showMessageBox(win, { type: 'info', message: 'Couldn’t check for updates right now.', detail: String(e && e.message || e) });
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    if (app.isPackaged) setTimeout(() => checkForUpdates(false), 8000);
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
