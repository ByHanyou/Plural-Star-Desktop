import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertDialog, Btn, ChoiceDialog, Hint, StatusBanner, Toggle } from '../components/ui';
import { fileSlug, moveInList } from '../utils';
import { decodeBase64, encodeUTF8 } from '../network/bytes';
import { MAX_MOD_BYTES, ModError, readSparkleMeta } from '../mods/sparkleCore';
import type { ModErrorCode, SparkleMeta } from '../mods/sparkleCore';
import { listMods, loadMods, reloadMods, saveMods, setModsEnabled, useModStore } from '../mods/modRuntime';
import type { SavedMod } from '../mods/modRuntime';

const GUIDE_URL = 'https://github.com/ByHanyou/Plural-Star/blob/main/wiki/SparkleScript.md';

const MOD_FILTERS = [{ name: 'SparkleScript', extensions: ['sparkle'] }];

const ERROR_KEYS: Record<ModErrorCode, string> = {
  tooBig: 'mods.errTooBig',
  notSparkle: 'mods.errNotSparkle',
  metadata: 'mods.errMetadata',
  tooMany: 'mods.errTooMany',
  storage: 'mods.errStorage',
  read: 'mods.errRead',
};

const ARROW_STYLE = { background: 'none', border: 'none', fontSize: 13, padding: '2px 4px' };

type Dialog =
  | { kind: 'enable' }
  | { kind: 'edit'; row: SavedMod; name: string }
  | { kind: 'remove'; row: SavedMod; name: string }
  | { kind: 'info'; title: string; message: string };

const metaOf = (row: SavedMod): SparkleMeta => {
  try {
    return readSparkleMeta(row.source);
  } catch {
    return { name: row.id, version: '', description: '' };
  }
};

export default function ModManagerView() {
  const { t } = useTranslation();
  const enabled = useModStore(s => s.enabled);
  const [rows, setRows] = useState<SavedMod[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const working = useRef(false);
  const arrowRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const focusAfter = useRef<string | null>(null);

  const describe = (e: unknown): string => {
    if (e instanceof ModError) return t(ERROR_KEYS[e.code], { error: e.detail });
    return e instanceof Error ? e.message : String(e);
  };

  useEffect(() => {
    loadMods().then(() => setRows(listMods())).catch(e => setError(describe(e)));
  }, []);

  useEffect(() => {
    const key = focusAfter.current;
    if (busy || !key) return;
    focusAfter.current = null;
    arrowRefs.current[key]?.focus();
  }, [busy, rows]);

  const action = async (work: () => Promise<void>): Promise<void> => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
      setRows(listMods());
    } catch (e) {
      setError(describe(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const closeDialog = () => setDialog(null);

  const metas = rows.map(metaOf);

  const moveMod = (from: number, to: number) => {
    void action(() => saveMods(current => moveInList(current, from, to)));
  };

  const stepMod = (index: number, dir: 1 | -1) => {
    const to = index + dir;
    if (working.current || to < 0 || to >= rows.length) return;
    const up = to === 0 ? false : to === rows.length - 1 ? true : dir === -1;
    focusAfter.current = `${rows[index].id}:${up ? 'up' : 'down'}`;
    moveMod(index, to);
  };

  const saveAndReload = () => {
    void action(async () => {
      await saveMods(current => current);
      await reloadMods();
    });
  };

  const importFile = (replaceId?: string): Promise<void> => action(async () => {
    const path = await window.electronAPI.dialog.openFile([...MOD_FILTERS, { name: t('fileDialog.allFiles'), extensions: ['*'] }]);
    if (!path) return;
    const dataUri = await window.electronAPI.file.readAsBase64(path);
    if (!dataUri) throw new ModError('read');
    let source: string;
    try {
      const bytes = decodeBase64(dataUri.slice(dataUri.indexOf(',') + 1));
      if (bytes.length > MAX_MOD_BYTES) throw new ModError('tooBig');
      source = encodeUTF8(bytes);
    } catch (e) {
      throw e instanceof ModError ? e : new ModError('read');
    }
    const meta = readSparkleMeta(source);
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    await saveMods(current => (replaceId
      ? current.map(row => (row.id === replaceId ? { ...row, source, enabled: false } : row))
      : [...current, { id, source, enabled: false }]));
    setDialog({ kind: 'info', title: t('mods.importedTitle'), message: t('mods.importedMsg', { name: meta.name }) });
  });

  const toggleEnabled = () => {
    if (enabled) {
      void action(() => setModsEnabled(false));
      return;
    }
    setDialog({ kind: 'enable' });
  };

  const toggleMod = (row: SavedMod) => {
    void action(() => saveMods(current => current.map(item => (item.id === row.id ? { ...item, enabled: !item.enabled } : item))));
  };

  const saveCode = (row: SavedMod, name: string) => {
    closeDialog();
    void (async () => {
      try {
        const path = await window.electronAPI.dialog.saveFile(`${fileSlug(name, 'mod')}.sparkle`, MOD_FILTERS);
        if (path) await window.electronAPI.file.write(path, row.source);
      } catch {
        setError(t('mods.errShare'));
      }
    })();
  };

  const editing = dialog?.kind === 'edit' ? dialog : null;
  const removing = dialog?.kind === 'remove' ? dialog : null;
  const info = dialog?.kind === 'info' ? dialog : null;

  return (
    <div style={{ maxWidth: 640, margin: '0 auto' }}>
      <Hint>{t('mods.intro')}</Hint>
      <Toggle label={t('mods.enable')} description={t('mods.enableDesc')} value={enabled} onChange={toggleEnabled} />
      {rows.length > 1 && <Hint>{t('mods.loadOrder')}</Hint>}
      {rows.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <Btn disabled={busy || !enabled} onClick={saveAndReload}>{t('mods.saveReload')}</Btn>
        </div>
      )}
      {rows.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
          {rows.map((row, i) => {
            const meta = metas[i];
            const first = i === 0;
            const last = i === rows.length - 1;
            const movable = rows.length > 1;
            return (
              <div key={row.id}
                draggable={movable}
                onDragStart={() => setDragIdx(i)}
                onDragOver={e => { e.preventDefault(); }}
                onDrop={() => { if (dragIdx !== null && dragIdx !== i) moveMod(dragIdx, i); setDragIdx(null); }}
                onDragEnd={() => setDragIdx(null)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px',
                  background: dragIdx === i ? 'var(--accent-bg)' : 'var(--card)',
                  border: '1px solid var(--border)', borderRadius: 8, cursor: movable ? 'grab' : undefined,
                }}>
                {movable && <span aria-hidden style={{ fontSize: 16, color: 'var(--muted)', cursor: 'grab', userSelect: 'none' }}>⋮⋮</span>}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Toggle label={meta.name} description={`${meta.version} · ${meta.description || t('mods.noDescription')}`}
                    value={row.enabled} disabled={!enabled} onChange={() => toggleMod(row)} />
                  <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                    <Btn variant="ghost" disabled={busy} aria-label={t('common.editNamed', { name: meta.name })}
                      onClick={() => setDialog({ kind: 'edit', row, name: meta.name })}>{t('common.edit')}</Btn>
                    <Btn variant="ghost" disabled={busy} aria-label={t('common.removeNamed', { name: meta.name })}
                      onClick={() => setDialog({ kind: 'remove', row, name: meta.name })}>{t('common.remove')}</Btn>
                  </div>
                </div>
                {movable && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <button ref={el => { arrowRefs.current[`${row.id}:up`] = el; }} disabled={first} onClick={() => stepMod(i, -1)}
                      aria-label={first ? t('common.moveUpNamed', { name: meta.name }) : t('customFields.moveUpNamed', { name: meta.name, above: metas[i - 1].name })}
                      style={{ ...ARROW_STYLE, color: first ? 'var(--muted)' : 'var(--dim)', cursor: first ? 'default' : 'pointer' }}>▲</button>
                    <button ref={el => { arrowRefs.current[`${row.id}:down`] = el; }} disabled={last} onClick={() => stepMod(i, 1)}
                      aria-label={last ? t('common.moveDownNamed', { name: meta.name }) : t('customFields.moveDownNamed', { name: meta.name, below: metas[i + 1].name })}
                      style={{ ...ARROW_STYLE, color: last ? 'var(--muted)' : 'var(--dim)', cursor: last ? 'default' : 'pointer' }}>▼</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Btn variant="ghost" disabled={busy} onClick={() => setDialog({ kind: 'info', title: t('mods.newTitle'), message: t('mods.newMsg') })}>{t('mods.newMod')}</Btn>
        <Btn variant="ghost" disabled={busy} onClick={() => { void importFile(); }}>{t('mods.import')}</Btn>
        <Btn variant="ghost" onClick={() => window.open(GUIDE_URL, '_blank')}>{t('mods.guide')}</Btn>
      </div>
      <StatusBanner status={error ? { msg: error, error: true } : null} style={{ padding: '10px 14px', marginTop: 16 }} />

      <ChoiceDialog open={dialog?.kind === 'enable'} title={t('mods.enableTitle')} message={t('mods.enableMsg')} onCancel={closeDialog}>
        <Btn onClick={() => { closeDialog(); void action(() => setModsEnabled(true)); }}>{t('mods.enableConfirm')}</Btn>
      </ChoiceDialog>
      <ChoiceDialog open={!!editing} title={t('mods.editTitle')} message={t('mods.editMsg')} onCancel={closeDialog}>
        <Btn variant="ghost" onClick={() => { if (editing) saveCode(editing.row, editing.name); }}>{t('mods.shareCode')}</Btn>
        <Btn onClick={() => { closeDialog(); if (editing) void importFile(editing.row.id); }}>{t('mods.importEdited')}</Btn>
      </ChoiceDialog>
      <ChoiceDialog open={!!removing} title={t('mods.removeTitle')} message={removing ? t('mods.removeMsg', { name: removing.name }) : ''} onCancel={closeDialog}>
        <Btn variant="danger" onClick={() => {
          closeDialog();
          if (removing) void action(() => saveMods(current => current.filter(item => item.id !== removing.row.id)));
        }}>{t('common.remove')}</Btn>
      </ChoiceDialog>
      <AlertDialog open={!!info} title={info?.title ?? ''} message={info?.message ?? ''} onClose={closeDialog} />
    </div>
  );
}
