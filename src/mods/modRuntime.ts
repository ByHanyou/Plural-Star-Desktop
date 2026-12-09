import React from 'react';
import { create } from 'zustand';
import { useAppStore } from '../store/appStore';
import i18n from '../i18n/i18n';
import { logError } from '../utils/log';
import { MAX_MODS, ModError, readSparkleMeta, sparkleCss } from './sparkleCore';

export type SavedMod = { id: string; source: string; enabled: boolean };
export type ModWrapper = { id: string; component: React.ComponentType<{ children?: React.ReactNode }> };
export type ModNotice = { title: string; message: string };

type ModState = { enabled: boolean; wrappers: ModWrapper[]; notices: ModNotice[] };
type ActiveMod = { source: string; dispose: (() => void)[] };
type Slot = { api: unknown; started: boolean; failed: boolean; error: unknown };
type Outcome = { started: boolean; failed: boolean; error: unknown };

export const useModStore = create<ModState>(() => ({ enabled: false, wrappers: [], notices: [] }));

const MODS_KEY = 'ps.mods';
const ENABLED_KEY = 'ps.modsEnabled';
const BOOT_KEY = 'ps.modBoot';
const SLOTS = '__sparkleSlots';
const ID_PATTERN = /^[a-z0-9-]{1,80}$/;
const CALL_PREFIX = /^Failed to execute '[^']+' on '[^']+': /;

let records: SavedMod[] = [];
let loading: Promise<void> | undefined;
let writes: Promise<void> = Promise.resolve();
let runs: Promise<void> = Promise.resolve();
let started = false;
let crashed: string | null = null;
let slotCount = 0;
const active = new Map<string, ActiveMod>();

const disk = () => window.electronAPI.store;

const notify = (title: string, message: string): void => {
  useModStore.setState(s => ({ notices: [...s.notices, { title, message }] }));
};

export const dismissModNotice = (): void => {
  useModStore.setState(s => ({ notices: s.notices.slice(1) }));
};

const toText = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : JSON.stringify(value);
};

const fromText = (text: string): unknown => {
  try {
    const value: unknown = JSON.parse(text);
    return (value !== null && typeof value === 'object') || typeof value === 'number' || typeof value === 'boolean' ? value : text;
  } catch {
    return text;
  }
};

const modStorage = {
  getItem: async (key: string): Promise<string | null> => toText(await disk().get(key)),
  setItem: async (key: string, value: string): Promise<void> => {
    await disk().set(key, fromText(String(value)));
  },
  removeItem: async (key: string): Promise<void> => {
    await disk().remove(key);
  },
  getAllKeys: (): Promise<string[]> => disk().allKeys(),
  multiGet: (keys: string[]): Promise<[string, string | null][]> =>
    Promise.all(keys.map(async (key): Promise<[string, string | null]> => [key, toText(await disk().get(key))])),
  multiSet: async (pairs: [string, string][]): Promise<void> => {
    for (const [key, value] of pairs) await disk().set(key, fromText(String(value)));
  },
  multiRemove: async (keys: string[]): Promise<void> => {
    for (const key of keys) await disk().remove(key);
  },
};

const modName = (row: SavedMod): string => {
  try {
    return readSparkleMeta(row.source).name;
  } catch {
    return row.id;
  }
};

const byLoadOrder = (list: ModWrapper[]): ModWrapper[] => {
  const rank = new Map(records.map((r, i) => [r.id, i]));
  const last = records.length;
  return list
    .map((wrapper, i) => ({ wrapper, i }))
    .sort((a, b) => (rank.get(a.wrapper.id) ?? last) - (rank.get(b.wrapper.id) ?? last) || a.i - b.i)
    .map(item => item.wrapper);
};

const stop = (id: string): void => {
  const entry = active.get(id);
  if (!entry) return;
  active.delete(id);
  for (const dispose of entry.dispose.reverse()) {
    try {
      dispose();
    } catch (e) {
      logError('mods', e);
    }
  }
  useModStore.setState(s => ({ wrappers: s.wrappers.filter(w => w.id !== id) }));
};

const execute = (source: string, api: unknown): Outcome => {
  const host = window as unknown as Record<string, Record<string, Slot> | undefined>;
  const slots = host[SLOTS] ?? (host[SLOTS] = {});
  const token = `m${++slotCount}`;
  const slot: Slot = { api, started: false, failed: false, error: undefined };
  let parseError: unknown;
  const onError = (event: ErrorEvent) => {
    if (!slot.started) parseError = event.error ?? event.message;
  };
  const script = document.createElement('script');
  script.textContent = `(function(){var s=window.${SLOTS}[${JSON.stringify(token)}];s.started=true;try{(function(api){\n${source}\n})(s.api);}catch(e){s.failed=true;s.error=e;}})();`;
  slots[token] = slot;
  window.addEventListener('error', onError);
  try {
    document.head.appendChild(script);
  } finally {
    window.removeEventListener('error', onError);
    script.remove();
    delete slots[token];
  }
  if (!slot.started) return { started: false, failed: true, error: parseError };
  return { started: true, failed: slot.failed, error: slot.error };
};

const run = (row: SavedMod): void => {
  const entry: ActiveMod = { source: row.source, dispose: [] };
  active.set(row.id, entry);
  const api = {
    React,
    storage: modStorage,
    store: useAppStore,
    fetch: globalThis.fetch.bind(globalThis),
    css: sparkleCss,
    wrapApp(component: ModWrapper['component']) {
      if (active.get(row.id) !== entry) return;
      if (!component || (typeof component !== 'function' && typeof component !== 'object')) throw new Error('Expected a React component.');
      useModStore.setState(s => ({ wrappers: byLoadOrder([...s.wrappers, { id: row.id, component }]) }));
    },
    onDispose(callback: () => void) {
      if (typeof callback !== 'function') throw new Error('Expected a cleanup function.');
      if (active.get(row.id) === entry) entry.dispose.push(callback);
      else callback();
    },
  };
  const outcome = execute(row.source, api);
  if (!outcome.failed) return;
  stop(row.id);
  notify(modName(row), outcome.started
    ? i18n.t('mods.failed', { error: String(outcome.error) })
    : i18n.t('mods.errSyntax', { error: (outcome.error instanceof Error ? outcome.error.message : String(outcome.error ?? '')).replace(CALL_PREFIX, '') }));
};

const reconcile = (): Promise<void> => {
  runs = runs.then(async () => {
    const enabled = useModStore.getState().enabled;
    for (const [id, entry] of [...active]) {
      if (!enabled || !records.some(r => r.id === id && r.enabled && r.source === entry.source)) stop(id);
    }
    if (!enabled || !started) return;
    for (const row of records) {
      if (!row.enabled || active.has(row.id)) continue;
      await disk().set(BOOT_KEY, row.id);
      run(row);
      await disk().remove(BOOT_KEY);
    }
  }).catch(e => logError('mods', e));
  return runs;
};

export const loadMods = (): Promise<void> => {
  if (!loading) {
    loading = (async () => {
      const [data, flag, boot] = await Promise.all([disk().get(MODS_KEY), disk().get(ENABLED_KEY), disk().get(BOOT_KEY)]);
      const list: unknown = data ?? [];
      if (!Array.isArray(list) || list.length > MAX_MODS) throw new ModError('storage');
      const seen = new Set<string>();
      let next: SavedMod[] = list.map((item: unknown) => {
        const row = item as Partial<SavedMod> | null;
        if (!row || typeof row.id !== 'string' || !ID_PATTERN.test(row.id) || seen.has(row.id) || typeof row.source !== 'string' || typeof row.enabled !== 'boolean') throw new ModError('storage');
        seen.add(row.id);
        readSparkleMeta(row.source);
        return { id: row.id, source: row.source, enabled: row.enabled };
      });
      if (boot) {
        const hit = next.find(r => r.id === boot);
        if (hit?.enabled) {
          crashed = modName(hit);
          next = next.map(r => (r.id === boot ? { ...r, enabled: false } : r));
          await disk().set(MODS_KEY, next);
        }
        await disk().remove(BOOT_KEY);
      }
      records = next;
      useModStore.setState({ enabled: flag === true });
    })().catch(e => {
      loading = undefined;
      throw e;
    });
  }
  return loading;
};

export const listMods = (): SavedMod[] => records.map(r => ({ ...r }));

export const saveMods = (update: (current: SavedMod[]) => SavedMod[]): Promise<void> => {
  const task = writes.then(async () => {
    await loadMods();
    const next = update(listMods());
    if (next.length > MAX_MODS) throw new ModError('tooMany');
    const ids = new Set<string>();
    for (const row of next) {
      if (!ID_PATTERN.test(row.id) || ids.has(row.id) || typeof row.enabled !== 'boolean') throw new ModError('storage');
      ids.add(row.id);
      readSparkleMeta(row.source);
    }
    await disk().set(MODS_KEY, next);
    records = next;
    await reconcile();
  });
  writes = task.catch(() => undefined);
  return task;
};

export const setModsEnabled = async (value: boolean): Promise<void> => {
  await loadMods();
  await disk().set(ENABLED_KEY, value);
  useModStore.setState({ enabled: value });
  await reconcile();
};

export const startMods = async (): Promise<void> => {
  if (started) return;
  try {
    await loadMods();
  } catch (e) {
    logError('mods', e);
    return;
  }
  if (started) return;
  started = true;
  if (crashed) {
    notify(crashed, i18n.t('mods.crashedOff'));
    crashed = null;
  }
  await reconcile();
};

export const reloadMods = (): Promise<void> => {
  runs = runs.then(() => {
    for (const id of [...active.keys()]) stop(id);
  }).catch(e => logError('mods', e));
  return reconcile();
};

export const turnOffModsAfterCrash = (): void => {
  if (active.size === 0) return;
  setModsEnabled(false)
    .then(() => notify('SparkleScript', i18n.t('mods.renderOff')))
    .catch(e => logError('mods', e));
};

export const resetMods = async (): Promise<void> => {
  for (const id of [...active.keys()]) stop(id);
  records = [];
  crashed = null;
  useModStore.setState({ enabled: false, wrappers: [], notices: [] });
  await Promise.all([MODS_KEY, ENABLED_KEY, BOOT_KEY].map(key => disk().remove(key)));
  loading = undefined;
};
