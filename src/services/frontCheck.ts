import i18n from '../i18n/i18n';
import { useAppStore } from '../store/appStore';
import { notify } from './alerts';

const HOUR_MS = 60 * 60 * 1000;

export const startFrontCheck = (): (() => void) => {
  let timer: ReturnType<typeof setInterval> | null = null;
  let armed = '';
  const apply = () => {
    const { settings, loaded } = useAppStore.getState();
    const hours = loaded && settings.notificationsEnabled ? settings.frontCheckInterval || 0 : 0;
    const singlet = settings.accountMode === 'singlet';
    const next = `${hours}|${singlet}`;
    if (next === armed) return;
    armed = next;
    if (timer) { clearInterval(timer); timer = null; }
    if (hours <= 0) return;
    timer = setInterval(() => {
      const title = singlet ? `◈ ${i18n.t('notification.statusCheck')}` : `◈ ${i18n.t('notification.frontCheck')}`;
      const body = singlet ? i18n.t('notification.whatsYourStatus') : i18n.t('notification.whosFronting');
      notify('frontCheck', title, body);
    }, hours * HOUR_MS);
  };
  apply();
  const unsub = useAppStore.subscribe((s, p) => {
    if (s.settings !== p.settings || s.loaded !== p.loaded) apply();
  });
  return () => {
    unsub();
    if (timer) clearInterval(timer);
  };
};
