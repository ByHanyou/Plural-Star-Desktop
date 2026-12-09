import { ipcMain, net } from 'electron';
import type { WebContents } from 'electron';
import { handle } from './ipc.js';
import { fromMainWindow } from './window.js';

type RelayEventType = 'open' | 'message' | 'error' | 'close';

interface RelaySocket {
  ws: Electron.WebSocket;
  owner: WebContents;
}

const MAX_SOCKETS = 4;
const sockets = new Map<number, RelaySocket>();
const watched = new WeakSet<WebContents>();
let nextId = 1;

const emit = (owner: WebContents, id: number, type: RelayEventType, data?: string): void => {
  if (!owner.isDestroyed()) owner.send('relay:event', { id, type, data });
};

const closeQuietly = (ws: Electron.WebSocket): void => {
  try {
    ws.close();
  } catch (e) {
    console.error('[relay:close] error:', e);
  }
};

const watchOwner = (owner: WebContents): void => {
  if (watched.has(owner)) return;
  watched.add(owner);
  owner.once('destroyed', () => {
    for (const [id, s] of sockets) {
      if (s.owner !== owner) continue;
      sockets.delete(id);
      closeQuietly(s.ws);
    }
  });
};

export const registerRelaySocketIpc = (): void => {
  handle('relay:open', (e, url: unknown, token: unknown) => {
    if (typeof url !== 'string' || !/^wss?:\/\//i.test(url) || typeof token !== 'string') throw new Error('invalid relay socket request');
    const owner = e.sender;
    let open = 0;
    for (const s of sockets.values()) if (s.owner === owner) open++;
    if (open >= MAX_SOCKETS) throw new Error('too many relay sockets');
    const id = nextId++;
    const ws = new net.WebSocket(url, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
    sockets.set(id, { ws, owner });
    watchOwner(owner);
    ws.onopen = () => emit(owner, id, 'open');
    ws.onmessage = (ev: { data: unknown }) => {
      if (typeof ev.data === 'string') emit(owner, id, 'message', ev.data);
    };
    ws.onerror = () => emit(owner, id, 'error');
    ws.onclose = () => {
      sockets.delete(id);
      emit(owner, id, 'close');
    };
    return id;
  });

  ipcMain.on('relay:send', (e, id: unknown, data: unknown) => {
    if (!fromMainWindow(e) || typeof id !== 'number' || typeof data !== 'string') return;
    const s = sockets.get(id);
    if (!s || s.owner !== e.sender) return;
    try {
      s.ws.send(data);
    } catch (err) {
      console.error('[relay:send] error:', err);
    }
  });

  ipcMain.on('relay:close', (e, id: unknown) => {
    if (!fromMainWindow(e) || typeof id !== 'number') return;
    const s = sockets.get(id);
    if (!s || s.owner !== e.sender) return;
    sockets.delete(id);
    closeQuietly(s.ws);
  });
};
