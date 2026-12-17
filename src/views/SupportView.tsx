import { useTranslation } from 'react-i18next';
import { SUPPORT_LINKS } from '../utils';

export default function SupportView() {
  const { t } = useTranslation();
  return (
    <div className="support-view">
      {SUPPORT_LINKS.map(s => (
        <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" className="support-row"
          style={{ display: 'flex', alignItems: 'center', padding: 14, marginBottom: 10, borderRadius: 14, border: '1px solid var(--border)', backgroundColor: 'var(--card)', textDecoration: 'none', color: 'inherit', cursor: 'pointer' }}>
          <span aria-hidden style={{ fontSize: 22, color: 'var(--accent)', marginRight: 14 }}>✦</span>
          <div style={{ flex: 1, fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>{t(s.labelKey)}</div>
          <span aria-hidden style={{ fontSize: 14, color: 'var(--dim)', marginLeft: 8 }}>{'↗︎'}</span>
        </a>
      ))}
    </div>
  );
}
