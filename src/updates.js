// Looks for a newer ReDub on GitHub when the app opens, and installs it if the player agrees.
// electron-updater checks each download against the checksum published with the release.
import { app, ipcMain } from 'electron';
import updater from 'electron-updater';

const { CancellationToken } = updater;

// Only the installed app can replace itself: not a copy run from source, or an unpacked AppImage.
const canUpdate = app.isPackaged && (process.platform === 'win32' || Boolean(process.env.APPIMAGE));

/** `tell` sends the page how much has downloaded, from 0 to 1. */
export function handleUpdates(tell) {
  const autoUpdater = canUpdate ? updater.autoUpdater : null;
  let cancel = null;
  if (autoUpdater) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.logger = null;
    // Lets tests use a stand-in for GitHub.
    if (process.env.REDUB_UPDATES) autoUpdater.setFeedURL({ provider: 'generic', url: process.env.REDUB_UPDATES });
    autoUpdater.on('error', () => {}); // whoever asked is told instead
    autoUpdater.on('download-progress', ({ percent }) => tell(Math.min(0.99, percent / 100)));
  }

  /** Resolves with the newer version, or null. Being offline is nothing to bother the player with. */
  ipcMain.handle('update:check', async () => {
    const found = await autoUpdater?.checkForUpdates().catch(() => null);
    return found?.isUpdateAvailable ? { version: found.updateInfo.version, current: app.getVersion() } : null;
  });

  /** Downloads the newer version, then restarts into it. Resolves with why, if that didn't happen. */
  ipcMain.handle('update:install', async () => {
    if (!autoUpdater || cancel) return 'failed';
    const token = (cancel = new CancellationToken());
    try {
      await autoUpdater.downloadUpdate(token);
      if (token.cancelled) return 'cancelled';
      tell(1);
      const stopped = new Promise((resolve) => autoUpdater.once('error', () => resolve('failed')));
      autoUpdater.quitAndInstall(true, true);
      return await stopped;
    } catch {
      return token.cancelled ? 'cancelled' : 'failed';
    } finally {
      cancel = null;
    }
  });
  ipcMain.handle('update:cancel', () => cancel?.cancel());
}
