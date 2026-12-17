import { useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { clamp, type Member } from '../utils';
import { sidePictureSnippet } from '../markdown/parse';
import { memberFacetPools } from '../picker/memberPicker';
import { MemberSelect } from './MemberSelect';
import { Modal } from './ui';

type MdTool = { label: string; nameKey: string; before: string; after: string; style?: CSSProperties; side?: 'left' | 'right'; link?: boolean };

const MD_TOOLS: MdTool[] = [
  { label: 'B', nameKey: 'markdown.toolBold', before: '**', after: '**', style: { fontWeight: 700 } },
  { label: 'I', nameKey: 'markdown.toolItalic', before: '*', after: '*', style: { fontStyle: 'italic' } },
  { label: 'S', nameKey: 'markdown.toolStrike', before: '~~', after: '~~', style: { textDecoration: 'line-through' } },
  { label: 'H1', nameKey: 'markdown.toolH1', before: '# ', after: '' },
  { label: 'H2', nameKey: 'markdown.toolH2', before: '## ', after: '' },
  { label: 'H3', nameKey: 'markdown.toolH3', before: '### ', after: '' },
  { label: '🔗', nameKey: 'markdown.toolLink', before: '[', after: '', link: true },
  { label: '🖼︎', nameKey: 'markdown.toolImage', before: '<img src="', after: '" width="100" height="100">' },
  { label: '🖼︎≡', nameKey: 'markdown.toolImageLeft', before: '', after: '', side: 'left' },
  { label: '≡🖼︎', nameKey: 'markdown.toolImageRight', before: '', after: '', side: 'right' },
  { label: '•', nameKey: 'markdown.toolBullets', before: '- ', after: '' },
  { label: '1.', nameKey: 'markdown.toolNumbered', before: '1. ', after: '' },
  { label: '❝', nameKey: 'markdown.toolQuote', before: '> ', after: '' },
  { label: '</>', nameKey: 'markdown.toolCode', before: '`', after: '`' },
  { label: '-', nameKey: 'markdown.toolDivider', before: '\n---\n', after: '' },
];

const TOOL_BTN: CSSProperties = {
  padding: '2px 8px', fontSize: 12, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--dim)', cursor: 'pointer',
};

function MentionPicker({ members, onPick, onCancel }: { members: Member[]; onPick: (m: Member) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const pools = useMemo(() => memberFacetPools(members, t), [members, t]);
  return (
    <Modal open title={t('mention.pickMember')} onClose={onCancel}>
      <MemberSelect pools={pools} onPick={onPick} autoFocus maxResults={Infinity} listMaxHeight={320} />
    </Modal>
  );
}

export function MarkdownField({ label, ariaLabel, value, onChange, placeholder, members }: {
  label?: string; ariaLabel?: string; value: string; onChange: (v: string) => void; placeholder?: string; members?: Member[];
}) {
  const id = useId();
  const { t } = useTranslation();
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const selRef = useRef<number | null>(null);
  const [mentioning, setMentioning] = useState(false);

  const insertAtCursor = (build: (prior: string, rest: string) => string) => {
    const at = selRef.current == null ? value.length : clamp(selRef.current, 0, value.length);
    const prior = value.slice(0, at);
    const rest = value.slice(at);
    const snippet = build(prior, rest);
    onChange(prior + snippet + rest);
    const caret = at + snippet.length;
    selRef.current = caret;
    requestAnimationFrame(() => {
      const area = areaRef.current;
      if (!area) return;
      area.focus();
      area.setSelectionRange(caret, caret);
    });
  };

  const insertTool = (tool: MdTool) => {
    const side = tool.side;
    if (side) {
      insertAtCursor((prior, rest) => sidePictureSnippet(prior, rest, side, t('editor.urlPlaceholder'), t('editor.textPlaceholder')));
      return;
    }
    const after = tool.link ? `](${t('editor.linkUrl')})` : tool.after;
    const filler = tool.before.includes('<img') ? t('editor.urlPlaceholder') : (after ? t('editor.textPlaceholder') : '');
    insertAtCursor(() => tool.before + filler + after);
  };

  const insertMention = (m: Member) => {
    insertAtCursor(prior => `${prior && !prior.endsWith(' ') && !prior.endsWith('\n') ? ' ' : ''}@[${m.name}](member:${m.id}) `);
    setMentioning(false);
  };

  return (
    <div className="field">
      {label && <label className="field__label" htmlFor={id}>{label}</label>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
        {MD_TOOLS.map(tool => {
          const name = t(tool.nameKey);
          return (
            <button key={tool.nameKey} type="button" aria-label={name} title={name} onClick={() => insertTool(tool)} style={{ ...TOOL_BTN, ...tool.style }}>
              {tool.label}
            </button>
          );
        })}
        {members && members.length > 0 && (
          <button type="button" aria-label={t('mention.pickMember')} title={t('mention.pickMember')} onClick={() => setMentioning(true)}
            style={{ ...TOOL_BTN, marginLeft: 'auto', fontWeight: 700, color: 'var(--accent)', border: '1px solid var(--accent)', background: 'var(--accent-bg)' }}>
            @
          </button>
        )}
      </div>
      <textarea ref={areaRef} id={id} aria-label={label ? undefined : (ariaLabel || placeholder)} className="field__input field__input--multi" value={value}
        onChange={e => onChange(e.target.value)} onSelect={e => { selRef.current = e.currentTarget.selectionEnd; }}
        placeholder={placeholder} rows={4} />
      {mentioning && members && <MentionPicker members={members} onPick={insertMention} onCancel={() => setMentioning(false)} />}
    </div>
  );
}
