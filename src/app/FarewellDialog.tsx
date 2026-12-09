import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Btn, useDialogFocus, useEscapeKey } from '../components/ui';
import { DISCORD_URL } from '../utils';
import { logError } from '../utils/log';

const FAREWELL_SEEN_KEY = 'ps.farewellSeen';

const farewellSeen = (): boolean => {
  try {
    return localStorage.getItem(FAREWELL_SEEN_KEY) !== null;
  } catch (e) {
    logError('farewell', e);
    return true;
  }
};

export function FarewellDialog() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(() => !farewellSeen());
  const [hide, setHide] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const msgId = useId();
  const close = () => {
    if (hide) {
      try {
        localStorage.setItem(FAREWELL_SEEN_KEY, '1');
      } catch (e) {
        logError('farewell', e);
      }
    }
    setOpen(false);
  };
  useEscapeKey(open, close);
  useDialogFocus(open, dialogRef);
  if (!open) return null;
  return (
    <div className="modal-overlay" role="presentation" onClick={close}>
      <div ref={dialogRef} className="modal modal--sm" role="alertdialog" aria-modal="true" aria-labelledby={msgId} tabIndex={-1} onClick={e => e.stopPropagation()}>
        <div className="modal__body">
          <p id={msgId} style={{ color: 'var(--dim)', fontSize: 13, lineHeight: 1.5, whiteSpace: 'pre-line' }}>{t('hub.farewellMessage')}</p>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginTop: 10 }}>
            <input type="checkbox" checked={hide} onChange={e => setHide(e.target.checked)} />
            <span style={{ fontSize: 13, color: 'var(--dim)' }}>{t('hub.dontShowAgain')}</span>
          </label>
        </div>
        <div className="modal__footer">
          <Btn variant="ghost" onClick={close}>{t('common.ok')}</Btn>
          <Btn onClick={() => { close(); window.open(DISCORD_URL, '_blank'); }}>{t('hub.joinDiscord')}</Btn>
        </div>
      </div>
    </div>
  );
}
