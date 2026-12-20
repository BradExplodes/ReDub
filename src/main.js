import fs from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, session, shell, systemPreferences } from 'electron';
import { importPack } from './server/packs.js';
import { startServer } from './server/server.js';

// Lets tests run against a throwaway profile.
if (process.env.REDUB_DATA) app.setPath('userData', path.resolve(process.env.REDUB_DATA));

let window;

async function start() {
  const data = app.getPath('userData');
  const library = path.join(data, 'packs');
  await fs.mkdir(library, { recursive: true });

  const packDirs = [library];
  if (!app.isPackaged) packDirs.push(path.join(app.getAppPath(), 'example_dub_packs'));
  const options = { packDirs, cacheDir: path.join(data, 'video-cache'), exportDir: path.join(data, 'exports') };
  // Browsers tie saved settings to the address, so prefer the same port every time.
  const server = await startServer({ ...options, port: 47613 }).catch(() => startServer(options));

  if (process.platform === 'darwin') await systemPreferences.askForMediaAccess('microphone');
  session.defaultSession.setPermissionRequestHandler((contents, permission, done) => {
    done(['media', 'fullscreen'].includes(permission) && contents.getURL().startsWith(`${server.origin}/`));
  });

  async function importAll(paths) {
    const added = [];
    const errors = [];
    for (const source of paths) {
      try {
        added.push(...(await importPack(source, library)));
      } catch (error) {
        errors.push(`${path.basename(source)}: ${error.message}`);
      }
    }
    return { added, errors };
  }
  ipcMain.handle('packs:import', (_, paths) => importAll(paths.filter((p) => typeof p === 'string' && p)));
  ipcMain.handle('packs:choose', async (_, kind) => {
    const folder = kind === 'folder';
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Add dub packs',
      properties: [folder ? 'openDirectory' : 'openFile', 'multiSelections'],
      filters: folder ? [] : [{ name: 'Zipped dub packs', extensions: ['zip'] }],
    });
    return importAll(filePaths);
  });
  ipcMain.handle('packs:reveal', () => shell.openPath(library));
  ipcMain.handle('window:quit', () => window.close());
  ipcMain.handle('window:is-fullscreen', () => window.isFullScreen());
  ipcMain.handle('window:set-fullscreen', (_, on) => window.setFullScreen(Boolean(on)));

  window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 820,
    minHeight: 620,
    backgroundColor: '#2a1230',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs') },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${server.origin}/`)) event.preventDefault();
  });
  window.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      message: 'Leave and lose this dub?',
      detail: 'Your recorded takes are only kept while this pack is open.',
      buttons: ['Leave', 'Stay'],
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
app.on('window-all-closed', () => app.quit());

if (app.requestSingleInstanceLock()) app.whenReady().then(start);
else app.quit();
