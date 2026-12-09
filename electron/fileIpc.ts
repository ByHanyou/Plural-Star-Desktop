import { app, dialog } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { handle, handleLogged } from './ipc.js';
import { shellLabels } from './shell.js';

export const IMAGE_MIME_BY_EXT = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'], ['webp', 'image/webp'], ['svg', 'image/svg+xml'],
]);

const sanitizeFilters = (raw: unknown): Electron.FileFilter[] | null => {
  if (!Array.isArray(raw)) return null;
  const out = raw
    .filter(f => f && typeof f.name === 'string' && Array.isArray(f.extensions))
    .map(f => ({ name: String(f.name).slice(0, 200), extensions: f.extensions.filter((x: unknown) => typeof x === 'string').map((x: string) => x.slice(0, 20)) }));
  return out.length ? out : null;
};

const DIALOG_FOLDER_FILE = 'dialog-folder.json';
let dialogFolder: string | undefined;
let dialogFolderLoaded = false;

const dialogFolderPath = (): string => path.join(app.getPath('userData'), DIALOG_FOLDER_FILE);

const lastDialogFolder = (): string | undefined => {
  if (!dialogFolderLoaded) {
    dialogFolderLoaded = true;
    try {
      const saved: unknown = JSON.parse(fs.readFileSync(dialogFolderPath(), 'utf8'));
      const dir = saved && typeof saved === 'object' ? (saved as { dir?: unknown }).dir : undefined;
      if (typeof dir === 'string' && fs.existsSync(dir)) dialogFolder = dir;
    } catch {}
  }
  return dialogFolder;
};

const rememberDialogFolder = (filePath: string | undefined): void => {
  if (!filePath) return;
  dialogFolder = path.dirname(filePath);
  try {
    fs.writeFileSync(dialogFolderPath(), JSON.stringify({ dir: dialogFolder }));
  } catch (e) {
    console.error('[dialog] could not save the last folder:', e);
  }
};

export const registerFileIpc = (): void => {
  handle('dialog:openFile', async (_e, filters?: Electron.FileFilter[]) => {
    const result = await dialog.showOpenDialog({
      defaultPath: lastDialogFolder(),
      properties: ['openFile'],
      filters: sanitizeFilters(filters) || [
        { name: shellLabels.jsonFiles, extensions: ['json'] },
        { name: shellLabels.textFiles, extensions: ['txt'] },
        { name: shellLabels.allFiles, extensions: ['*'] },
      ],
    });
    if (!result.canceled) rememberDialogFolder(result.filePaths[0]);
    return result.canceled ? null : result.filePaths[0];
  });

  handle('dialog:saveFile', async (_e, defaultName: string, filters?: Electron.FileFilter[]) => {
    const folder = lastDialogFolder();
    const result = await dialog.showSaveDialog({
      defaultPath: folder && typeof defaultName === 'string' ? path.join(folder, defaultName) : defaultName,
      filters: sanitizeFilters(filters) || [
        { name: shellLabels.backup, extensions: ['zip'] },
        { name: shellLabels.jsonFiles, extensions: ['json'] },
        { name: shellLabels.allFiles, extensions: ['*'] },
      ],
    });
    if (!result.canceled) rememberDialogFolder(result.filePath);
    return result.canceled ? null : result.filePath;
  });

  handle('file:readAsBase64', async (_e, filePath: string) => {
    try {
      const buffer = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase().replace('.', '');
      const mime = IMAGE_MIME_BY_EXT.get(ext) ?? 'application/octet-stream';
      return `data:${mime};base64,${buffer.toString('base64')}`;
    } catch (e) {
      console.error('[file:readAsBase64] error:', e);
      return null;
    }
  });

  handle('file:size', (_e, filePath: string) => {
    try {
      const stat = fs.statSync(filePath);
      return stat.isFile() ? stat.size : null;
    } catch (e) {
      console.error('[file:size] error:', e);
      return null;
    }
  });

  handleLogged('file:readRange', (filePath: string, start: number, end: number) => {
    const from = Math.max(0, Math.floor(Number(start) || 0));
    const length = Math.max(0, Math.floor(Number(end) || 0) - from);
    const buffer = Buffer.alloc(length);
    const fd = fs.openSync(filePath, 'r');
    try {
      const read = fs.readSync(fd, buffer, 0, length, from);
      return buffer.subarray(0, read).toString('base64');
    } finally {
      fs.closeSync(fd);
    }
  });

  handleLogged('file:write', (filePath: string, content: string) => {
    fs.writeFileSync(filePath, content, 'utf8');
  });

  handleLogged('file:writeBytes', (filePath: string, base64: string) => {
    fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
  });
};
