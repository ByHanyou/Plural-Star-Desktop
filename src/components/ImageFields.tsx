import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { Member } from '../utils';
import { AddRow, ImageErrorDialog, clickable, linkButton } from './ui';
import { MemberAvatar } from './MemberAvatar';
import { errorMessage } from '../utils/log';

export function AvatarLink({ onLinked, fontSize }: { onLinked: (dataUrl: string) => void; fontSize?: number }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apply = async () => {
    const url = input.trim();
    if (linking || !url) return;
    if (!/^https?:\/\//i.test(url)) { setError(''); return; }
    setLinking(true);
    try {
      const uri = await window.electronAPI.net.fetchImage(url);
      if (uri) { onLinked(uri); setOpen(false); setInput(''); }
      else setError('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLinking(false);
    }
  };
  return (
    <>
      <button type="button" aria-expanded={open} style={linkButton('var(--accent)', fontSize)} onClick={() => setOpen(!open)}>
        <span aria-hidden>🔗 </span>{t('modal.linkPfp')}
      </button>
      {open && (
        <div style={{ marginTop: 8, textAlign: 'left' }}>
          <AddRow value={input} onChange={setInput} onAdd={() => void apply()} placeholder="https://…" label={t('modal.linkPfp')} />
        </div>
      )}
      <ImageErrorDialog error={error} onClose={() => setError(null)} />
    </>
  );
}

export function AvatarField({ member, onPick, onRemove, onView, onLinked }: {
  member: Pick<Member, 'name' | 'color' | 'avatar' | 'avatarTransparent'>;
  onPick: () => void;
  onRemove: () => void;
  onView?: () => void;
  onLinked: (dataUrl: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ textAlign: 'center', marginBottom: 16 }}>
      <MemberAvatar member={member} size={72} fontSize={24} onActivate={onPick} label={t('modal.changePfp')}
        style={{ margin: '0 auto', cursor: 'pointer', border: `2px solid ${member.color}` }} />
      <div style={{ marginTop: 6, display: 'flex', justifyContent: 'center', gap: 8 }}>
        <button type="button" aria-label={t('modal.changePfp')} style={linkButton('var(--accent)')} onClick={onPick}>📷</button>
        {member.avatar && onView && (
          <button type="button" style={linkButton('var(--accent)')} onClick={onView}>🔍 {t('modal.viewPfp')}</button>
        )}
        {member.avatar && (
          <button type="button" style={linkButton('var(--danger)')} onClick={onRemove}>{t('modal.removePfp')}</button>
        )}
      </div>
      <div style={{ marginTop: 6 }}>
        <AvatarLink onLinked={onLinked} />
      </div>
    </div>
  );
}

export function BannerField({ banner, pickLabel, removeLabel, onPick, onRemove, style }: {
  banner?: string;
  pickLabel: string;
  removeLabel: string;
  onPick: () => void;
  onRemove: () => void;
  style?: CSSProperties;
}) {
  return (
    <div style={{ marginBottom: 12, ...style }}>
      <div style={{
        width: '100%', aspectRatio: '3 / 1', borderRadius: 8, border: '1px dashed var(--border)', overflow: 'hidden', cursor: 'pointer',
        backgroundImage: banner ? `url(${banner})` : undefined, backgroundSize: 'cover', backgroundPosition: 'center',
        backgroundColor: banner ? undefined : 'var(--surface)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--dim)', fontSize: 12,
      }} {...clickable(onPick, pickLabel)}>
        {!banner && pickLabel}
      </div>
      {banner && <button type="button" style={{ ...linkButton('var(--danger)', 10), marginTop: 4 }} onClick={onRemove}>{removeLabel}</button>}
    </div>
  );
}
