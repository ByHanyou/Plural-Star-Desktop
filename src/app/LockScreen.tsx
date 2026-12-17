import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { checkSecret } from '../utils/secrets';

export function LockScreen({ hash, legacy, systemName, onUnlock }: {
  hash?: string; legacy?: string; systemName?: string; onUnlock: () => void;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const errorId = useId();
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  const submit = async () => {
    if (checking) return;
    setChecking(true);
    const ok = await checkSecret(input, hash, legacy);
    setChecking(false);
    if (ok) {
      setInput('');
      setError('');
      onUnlock();
    } else {
      setError(t('lock.wrongPassword'));
    }
  };

  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <form onSubmit={e => { e.preventDefault(); void submit(); }} style={{ width: '100%', maxWidth: 360 }}>
        <h1 style={{ fontFamily: 'var(--font-display)', color: 'var(--accent)', fontSize: 24, fontWeight: 600, textAlign: 'center', margin: '0 0 8px' }}>{systemName || t('lock.locked')}</h1>
        <p style={{ color: 'var(--dim)', fontSize: 14, textAlign: 'center', margin: '0 0 20px' }}>{t('lock.subtitle')}</p>
        <div className="field">
          <label className="field__label" htmlFor={inputId}>{t('lock.password')}</label>
          <input id={inputId} className="field__input" type="password" autoFocus value={input} placeholder={t('lock.passwordPlaceholder')}
            aria-invalid={!!error} aria-describedby={error ? errorId : undefined}
            style={error ? { borderColor: 'var(--danger)' } : undefined}
            onChange={e => { setInput(e.target.value); if (error) setError(''); }} />
        </div>
        {error && <p id={errorId} role="alert" style={{ color: 'var(--danger)', fontSize: 12, margin: '0 0 10px' }}>{error}</p>}
        <button type="submit" className="btn btn--solid btn--full" disabled={checking} aria-busy={checking}>{t('lock.unlock')}</button>
      </form>
    </div>
  );
}
