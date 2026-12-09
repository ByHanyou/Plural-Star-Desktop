type RelayEvent = { id: number; type: 'open' | 'message' | 'error' | 'close'; data?: string };

const sockets = new Map<number, MainRelaySocket>();
const early = new Map<number, RelayEvent[]>();
let stopListening: (() => void) | null = null;

const route = (event: RelayEvent): void => {
  const socket = sockets.get(event.id);
  if (socket) {
    socket.receive(event);
    return;
  }
  const list = early.get(event.id) || [];
  list.push(event);
  early.set(event.id, list);
};

class MainRelaySocket {
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  private id: number | null = null;
  private closing = false;

  constructor(url: string, token: string) {
    if (!stopListening) stopListening = window.electronAPI.relay.onEvent(route);
    window.electronAPI.relay.open(url, token).then(id => {
      const pending = early.get(id) || [];
      early.delete(id);
      if (this.closing) {
        window.electronAPI.relay.close(id);
        this.finish();
        return;
      }
      this.id = id;
      sockets.set(id, this);
      for (const event of pending) this.receive(event);
    }, e => {
      this.onerror?.(e);
      this.finish();
    });
  }

  send(data: string): void {
    if (this.id === null || this.readyState !== 1) throw new Error('relay socket is not open');
    window.electronAPI.relay.send(this.id, data);
  }

  close(): void {
    if (this.readyState >= 2) return;
    this.closing = true;
    this.readyState = 2;
    if (this.id !== null) window.electronAPI.relay.close(this.id);
  }

  receive(event: RelayEvent): void {
    if (event.type === 'open') {
      if (this.readyState === 0) this.readyState = 1;
      this.onopen?.({});
    } else if (event.type === 'message') {
      if (typeof event.data === 'string') this.onmessage?.({ data: event.data });
    } else if (event.type === 'error') {
      this.onerror?.({});
    } else {
      this.finish();
    }
  }

  private finish(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    if (this.id !== null) sockets.delete(this.id);
    this.onclose?.({});
  }
}

export const openRelaySocket = (url: string, token: string): WebSocket =>
  new MainRelaySocket(url, token) as unknown as WebSocket;
