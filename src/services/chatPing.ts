import i18n from '../i18n/i18n';
import { truncateRunes } from '../utils';
import { notify } from './alerts';

export const showChatPingNotification = (channelName: string, speakerName: string, preview: string): void => {
  const safePreview = truncateRunes((preview || '').replace(/\s+/g, ' ').trim(), 140);
  const title = i18n.t('notification.chatPingTitle', { speaker: speakerName, channel: channelName });
  const body = safePreview
    ? i18n.t('notification.chatPingBody', { preview: safePreview })
    : i18n.t('notification.chatPingBodyEmpty');
  notify('chat', title, body);
};
