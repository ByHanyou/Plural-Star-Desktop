import i18n from '../i18n/i18n';
import { JournalEntry, Member, fmtTime, fileSlug } from '../utils';

const authorNames = (e: JournalEntry, members: Member[]): string[] =>
  (e.authorIds || []).map(id => members.find(m => m.id === id)?.name).filter((n): n is string => !!n);

const buildJournalTxt = (journal: JournalEntry[], members: Member[]): string =>
  journal.map(e => {
    const authors = authorNames(e, members);
    const header = [
      i18n.t('share.exportTitleLine', { title: e.title || i18n.t('common.untitled') }),
      i18n.t('share.exportDateLine', { date: fmtTime(e.timestamp) }),
      authors.length ? i18n.t('share.exportAuthorsLine', { authors: authors.join(', ') }) : null,
    ].filter(Boolean).join('\n');
    return `${header}\n${'─'.repeat(40)}\n${e.body || ''}\n`;
  }).join('\n\n' + '═'.repeat(40) + '\n\n');

const buildJournalMd = (journal: JournalEntry[], members: Member[]): string =>
  journal.map(e => {
    const authors = authorNames(e, members);
    const meta = [
      `*${fmtTime(e.timestamp)}*`,
      authors.length ? `*${i18n.t('share.exportAuthorsLine', { authors: authors.join(', ') })}*` : null,
    ].filter(Boolean).join(' · ');
    return `# ${e.title || i18n.t('common.untitled')}\n\n${meta}\n\n${e.body || ''}`;
  }).join('\n\n---\n\n');

export type JournalExportFormat = 'txt' | 'md' | 'json';

export const JOURNAL_EXPORT_FORMATS: JournalExportFormat[] = ['txt', 'md', 'json'];

const journalText = (entries: JournalEntry[], members: Member[], fmt: JournalExportFormat, json: unknown): string =>
  fmt === 'txt' ? buildJournalTxt(entries, members) : fmt === 'md' ? buildJournalMd(entries, members) : JSON.stringify(json, null, 2);

const datedName = (slug: string, ext: string): string => `${slug}-${new Date().toISOString().slice(0, 10)}.${ext}`;

const saveText = async (text: string, filename: string, fmt: JournalExportFormat): Promise<boolean> => {
  const filters = [
    { name: i18n.t(fmt === 'json' ? 'fileDialog.jsonFiles' : 'fileDialog.textFiles'), extensions: [fmt] },
    { name: i18n.t('fileDialog.allFiles'), extensions: ['*'] },
  ];
  const path = await window.electronAPI.dialog.saveFile(filename, filters);
  if (!path) return false;
  await window.electronAPI.file.write(path, text);
  return true;
};

export const exportJournal = (journal: JournalEntry[], members: Member[], systemName: string, fmt: JournalExportFormat): Promise<boolean> =>
  saveText(journalText(journal, members, fmt, { journal, exportedAt: new Date().toISOString() }), datedName(`${fileSlug(systemName)}-journal`, fmt), fmt);

export const exportEntry = (entry: JournalEntry, members: Member[], fmt: JournalExportFormat): Promise<boolean> =>
  saveText(journalText([entry], members, fmt, entry), datedName(fileSlug(entry.title || '', 'entry'), fmt), fmt);
