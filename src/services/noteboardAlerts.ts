import i18n from '../i18n/i18n';
import { store, KEYS } from '../storage';
import { useAppStore } from '../store/appStore';
import { Member, allFrontMemberIds } from '../utils';
import { notify } from './alerts';
import { logError } from '../utils/log';

const notifyUnread = async (newlyFronting: string[], members: Member[]): Promise<void> => {
  const allNotes = useAppStore.getState().noteboards;
  const lastSeen = (await store.get<Record<string, number>>(KEYS.lastNoteboardSeen, {})) || {};
  const entries: { memberName: string; unreadCount: number }[] = [];
  const notified: Record<string, number> = {};
  for (const memberId of newlyFronting) {
    const member = members.find(m => m.id === memberId);
    if (!member) continue;
    const lastSeenTs = lastSeen[memberId] || 0;
    const unread = allNotes.filter(n => n.memberId === memberId && !n.read && n.timestamp > lastSeenTs);
    if (unread.length > 0) {
      entries.push({ memberName: member.name, unreadCount: unread.length });
      notified[memberId] = Math.max(...unread.map(n => n.timestamp));
    }
  }
  if (entries.length === 0) return;
  const totalNotes = entries.reduce((sum, e) => sum + e.unreadCount, 0);
  const title = i18n.t('notification.noteboardUnreadTitle', { count: totalNotes });
  const body = entries.map(e => i18n.t('notification.noteboardUnreadLine', { name: e.memberName, count: e.unreadCount })).join('\n');
  notify('noteboard', title, body);
  await store.set(KEYS.lastNoteboardSeen, { ...lastSeen, ...notified });
};

export const startNoteboardAlerts = (): (() => void) => {
  let prevFrontIds = new Set<string>();
  const run = () => {
    const { loaded, settings, front, members } = useAppStore.getState();
    if (!loaded) return;
    if (!settings.notificationsEnabled || !settings.noteboardNotifications || settings.accountMode === 'singlet') {
      prevFrontIds = new Set();
      return;
    }
    const currentIds = new Set(allFrontMemberIds(front));
    const newlyFronting = [...currentIds].filter(id => !prevFrontIds.has(id));
    prevFrontIds = currentIds;
    if (currentIds.size === 0 || newlyFronting.length === 0) return;
    notifyUnread(newlyFronting, members).catch(e => logError('noteboard', e));
  };
  run();
  return useAppStore.subscribe((s, p) => {
    if (s.front !== p.front || s.members !== p.members || s.settings !== p.settings || s.loaded !== p.loaded) run();
  });
};
