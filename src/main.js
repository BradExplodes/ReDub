import fs from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell, systemPreferences } from 'electron';
import { importPack } from './server/packs.js';
import { startServer } from './server/server.js';
import { handleUpdates } from './updates.js';

// Lets tests run against a throwaway profile.
if (process.env.REDUB_DATA) app.setPath('userData', path.resolve(process.env.REDUB_DATA));
// Lets tests use a stand-in for GameBanana.
const standIn = process.env.REDUB_GAMEBANANA;

let window;
let server;

async function start() {
  const data = app.getPath('userData');
  const library = path.join(data, 'packs');
  await fs.mkdir(library, { recursive: true });

  const packDirs = [library];
  if (!app.isPackaged) packDirs.push(path.join(app.getAppPath(), 'example_dub_packs'));
  const gamebanana = standIn ? { api: `${standIn}/apiv11`, images: standIn } : undefined;
  const options = { packDirs, library, gamebanana, cacheDir: path.join(data, 'video-cache'), exportDir: path.join(data, 'exports'), partyDir: path.join(data, 'party'), toolsDir: path.join(data, 'tools') };
  // Browsers tie saved settings to the address, so prefer the same port every time.
  server = await startServer({ ...options, port: 47613 }).catch(() => startServer(options));

  if (process.platform === 'darwin') await systemPreferences.askForMediaAccess('microphone');
  session.defaultSession.setPermissionRequestHandler((contents, permission, done) => {
    done(['media', 'fullscreen', 'clipboard-sanitized-write'].includes(permission) && contents.getURL().startsWith(`${server.origin}/`));
  });

  async function importAll(paths) {
    const added = [];
    const errors = [];
    for (const source of paths) {
      try {
        added.push(...(await importPack(source, library)).map((p) => p.title));
      } catch (error) {
        errors.push(`${path.basename(source)}: ${error.message}`);
      }
    }
    return { added, errors };
  }
  ipcMain.handle('packs:import', (_, paths) => importAll(paths.filter((p) => typeof p === 'string' && p)));
  ipcMain.handle('packs:pick', async (_, kind) => {
    const folder = kind === 'folder';
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Add dub packs',
      properties: [folder ? 'openDirectory' : 'openFile', 'multiSelections'],
      filters: folder ? [] : [{ name: 'Dub packs', extensions: ['zip', 'rar'] }],
    });
    return filePaths;
  });
  ipcMain.handle('packs:reveal', () => shell.openPath(library));
  // Only a pack's or creator's page on GameBanana opens in the web browser.
  ipcMain.handle('site:open', (_, url) => {
    if (url === 'https://github.com/BradExplodes/ReDub' || (typeof url === 'string' && /^https:\/\/gamebanana\.com\/(mods|members)\/\d+$/.test(url))) shell.openExternal(url);
  });
  handleUpdates((share) => !window.isDestroyed() && window.webContents.send('update:progress', share));
  ipcMain.handle('window:is-fullscreen', () => window.isFullScreen());
  ipcMain.handle('window:set-fullscreen', (_, on) => window.setFullScreen(Boolean(on)));

  window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 820,
    minHeight: 620,
    backgroundColor: '#eff4fc',
    icon: path.join(import.meta.dirname, 'public', 'art', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs') },
  });
  // Without this, Ctrl+R would reload the page and throw away a game.
  if (app.isPackaged && process.platform !== 'darwin') Menu.setApplicationMenu(null);
  for (const on of [true, false]) {
    window.on(on ? 'enter-full-screen' : 'leave-full-screen', () => window.webContents.send('window:fullscreen', on));
  }
  session.defaultSession.on('will-download', (_, item) => {
    if (!item.getSavePath()) item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('videos'), item.getFilename()) });
    item.once('done', (__, state) => window.webContents.send('download:done', state === 'completed' ? item.getSavePath() : null));
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${server.origin}/`)) event.preventDefault();
  });
  window.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      message: 'Close ReDub?',
      detail: 'You’ll lose any takes you haven’t saved as a video, and leave any lobby you’re in.',
      buttons: ['Close', 'Stay'],
      defaultId: 1,
      cancelId: 1,
    });
    if (choice === 0) event.preventDefault(); // "prevent" here means ignore the page's objection
  });
  window.loadURL(`${server.origin}/`);
}

app.on('second-instance', () => {
  if (window?.isMinimized()) window.restore();
  window?.focus();
});
app.on('window-all-closed', async () => {
  await server?.close(); // says goodbye to friends and stops the link
  app.quit();
});

if (app.requestSingleInstanceLock()) app.whenReady().then(start);
else app.quit();
