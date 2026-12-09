import { useAppStore } from './appStore';
import { saveData, saveMembers, saveSettings } from './actions';
import { migrateSecret } from '../utils/secrets';

let running = false;

const migrateList = async <T extends { id: string }>(
  current: () => T[],
  plainOf: (x: T) => string | undefined,
  hashOf: (x: T) => string | undefined,
  apply: (x: T, hash: string | undefined) => T,
  save: (next: T[]) => Promise<void>,
): Promise<void> => {
  const done = new Map<string, { plain: string; hash: string | undefined }>();
  for (const x of current()) {
    const plain = plainOf(x);
    if (plain) done.set(x.id, { plain, hash: await migrateSecret(hashOf(x), plain) });
  }
  if (done.size === 0) return;
  let changed = false;
  const next = current().map(x => {
    const d = done.get(x.id);
    if (!d || plainOf(x) !== d.plain) return x;
    changed = true;
    return apply(x, d.hash);
  });
  if (changed) await save(next);
};

const migrateSystem = async (): Promise<void> => {
  const before = useAppStore.getState().system;
  if (!before?.journalPassword) return;
  const hash = await migrateSecret(before.journalPasswordHash, before.journalPassword);
  const now = useAppStore.getState().system;
  if (!now || now.journalPassword !== before.journalPassword) return;
  await saveData('system', { ...now, journalPassword: undefined, journalPasswordHash: hash });
};

const migrateSettings = async (): Promise<void> => {
  const before = useAppStore.getState().settings;
  if (!before.appLockPassword) return;
  const hash = await migrateSecret(before.appLockHash, before.appLockPassword);
  const now = useAppStore.getState().settings;
  if (now.appLockPassword !== before.appLockPassword) return;
  await saveSettings({ ...now, appLockPassword: undefined, appLockHash: hash });
};

export const migrateLegacySecrets = async (): Promise<void> => {
  if (running) return;
  running = true;
  try {
    await migrateSystem();
    await migrateSettings();
    await migrateList(
      () => useAppStore.getState().members,
      m => m.mailboxPassword,
      m => m.mailboxPasswordHash,
      (m, hash) => ({ ...m, mailboxPassword: undefined, mailboxPasswordHash: hash }),
      saveMembers,
    );
    await migrateList(
      () => useAppStore.getState().journal,
      e => e.password,
      e => e.passwordHash,
      (e, hash) => ({ ...e, password: undefined, passwordHash: hash }),
      next => saveData('journal', next),
    );
  } finally {
    running = false;
  }
};
