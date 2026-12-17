import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { FrontTierKey, HistoryChangeType, HistoryEntry, JournalEntry, Member, TIER_I18N_KEY, fmtDur, fmtNum, fmtTime, singletStatuses, isRosterMember, isFacetMember, isCustomFrontMember, translateMood } from '../../utils';
import {
  MemberEvent, MemberSummary, TierDetails, eventDetails, hasEntry, memberEvents, mergedFrontSessions, sessionsTotalMs, summarizeMemberEvents,
} from '../../history/memberHistory';
import { pickerPool } from '../../picker/memberPicker';
import { TierDetailLine } from '../../components/TierDetailLine';
import { EmptyState } from '../../components/ui';
import { entryLocked } from '../../utils/locks';
import { TIER_COLOR } from '../../theme';

const EVENT_ICONS: Record<MemberEvent['type'], string> = { front: '◈', mood: '◉', location: '⊙', note: '✎', journal: '📖' };

function StatCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ flex: 1, minWidth: 110, padding: 10, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 10 }}>
      <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.8, color: 'var(--muted)', marginBottom: 3 }}>{label}</div>
      {children}
    </div>
  );
}

function MemberSummaryCards({ totalMs, sessions, summary }: { totalMs: number; sessions: number; summary: MemberSummary }) {
  const { t } = useTranslation();
  const valueStyle = { fontSize: 13, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const;
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
      <StatCard label={t('history.totalTime')}>
        <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--accent)' }}>{fmtDur(0, totalMs)}</div>
      </StatCard>
      <StatCard label={t('history.sessions')}>
        <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>{fmtNum(sessions, 0)}</div>
      </StatCard>
      {summary.topMood && (
        <StatCard label={t('history.topMood')}>
          <div style={valueStyle}>{translateMood(summary.topMood, t)}</div>
        </StatCard>
      )}
      {summary.topLoc && (
        <StatCard label={t('history.topLocation')}>
          <div style={valueStyle}>{summary.topLoc}</div>
        </StatCard>
      )}
      {summary.avgEnergy !== null && (
        <StatCard label={t('energy.avgEnergy')}>
          <div style={valueStyle}>{t('energy.outOfTen', { value: fmtNum(summary.avgEnergy, 1, 1) })}</div>
        </StatCard>
      )}
    </div>
  );
}

function JournalEventBody({ entry, locked }: { entry: JournalEntry; locked: boolean }) {
  const { t } = useTranslation();
  const tags = entry.hashtags || [];
  return (
    <>
      <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--text)', marginBottom: 2 }}>{locked ? '🔒 ' : ''}{entry.title || t('common.untitled')}</div>
      {entry.body && !locked && (
        <div style={{ fontSize: 12, color: 'var(--dim)', lineHeight: 1.45, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{entry.body}</div>
      )}
      {!locked && tags.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
          {tags.map(tag => (
            <span key={tag} style={{ padding: '2px 7px', borderRadius: 999, fontSize: 10, color: 'var(--info)', border: '1px solid var(--border)' }}>{tag}</span>
          ))}
        </div>
      )}
    </>
  );
}

function MemberEventRow({ event, label, details, color, journalLocked }: {
  event: MemberEvent; label: string; details: TierDetails; color: string; journalLocked: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ padding: 12, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 4 }}>
        <span style={{ fontSize: 12, color, fontWeight: 600 }}><span aria-hidden>{EVENT_ICONS[event.type]} </span>{label}</span>
        <span style={{ fontSize: 11, color: 'var(--muted)', marginLeft: 'auto' }}>{fmtTime(event.time)}</span>
      </div>
      {hasEntry(event) ? (
        <>
          {event.type === 'front' && (
            <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>
              {fmtTime(event.entry.startTime)}{event.entry.endTime === null ? ` → ${t('history.now')}` : event.entry.endTime ? ` → ${fmtTime(event.entry.endTime)}` : ''}
              {'  '}<span style={{ color: 'var(--accent)' }}>{fmtDur(event.entry.startTime, event.entry.endTime)}</span>
            </div>
          )}
          <TierDetailLine tier={{ memberIds: [], mood: details.mood, location: details.location, energyLevel: details.energy, note: details.note || '' }} />
        </>
      ) : (
        <JournalEventBody entry={event.journalEntry} locked={journalLocked || entryLocked(event.journalEntry)} />
      )}
    </div>
  );
}

export function MemberHistory({ history, journal, members, singlet, selfId, journalLockOn, effEnd }: {
  history: HistoryEntry[];
  journal: JournalEntry[];
  members: Member[];
  singlet: boolean;
  selfId?: string;
  journalLockOn: boolean;
  effEnd: (e: HistoryEntry) => number | null;
}) {
  const { t } = useTranslation();
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const memberMap = useMemo(() => new Map(members.map(m => [m.id, m])), [members]);
  const selectedMember = selectedMemberId ? memberMap.get(selectedMemberId) : undefined;

  const pickerMembers = singlet
    ? [...members.filter(m => m.id === selfId), ...singletStatuses(members)]
    : members.filter(isRosterMember);
  const pickerCustomFronts = singlet ? [] : members.filter(isCustomFrontMember);
  const pools = (singlet
    ? [pickerPool('members', pickerMembers, t)]
    : [pickerPool('members', pickerMembers, t), pickerPool('facets', members.filter(isFacetMember), t), pickerPool('customFronts', pickerCustomFronts, t)]
  ).filter(p => p.members.length > 0);

  const mergedSessions = useMemo(() => (selectedMemberId ? mergedFrontSessions(history, selectedMemberId) : []), [history, selectedMemberId]);
  const allMemberEvents = useMemo<MemberEvent[]>(
    () => (selectedMemberId ? memberEvents(selectedMemberId, mergedSessions, history, journal) : []),
    [selectedMemberId, mergedSessions, history, journal],
  );
  const memberSummary = useMemo<MemberSummary | null>(
    () => (selectedMember ? summarizeMemberEvents(selectedMember.id, allMemberEvents) : null),
    [selectedMember, allMemberEvents],
  );

  const withTier = (key: string, tier?: FrontTierKey | null): string =>
    tier && tier !== 'primary' ? t(key, { context: 'tier', tier: t(TIER_I18N_KEY[tier]) }) : t(key);

  const getEventLabel = (type: HistoryChangeType, entry: HistoryEntry, d: TierDetails, frontTier?: FrontTierKey | null): string => {
    if ((type === 'mood' || type === 'location') && d.mood && d.location) return withTier('history.moodLocationChanged', entry.changeTier);
    if (type === 'mood') return withTier('history.moodChanged', entry.changeTier);
    if (type === 'location') return withTier('history.locationChanged', entry.changeTier);
    if (type === 'note') return withTier('history.noteUpdated', entry.changeTier);
    return singlet ? t('history.statusChange') : withTier('history.frontSwitch', frontTier);
  };

  if (pools.length === 0) {
    return <EmptyState>{singlet ? t('profile.noStatuses') : t('history.noMembers')}</EmptyState>;
  }

  return (
    <div>
      <select aria-label={t('history.selectMember')} value={selectedMemberId} onChange={e => setSelectedMemberId(e.target.value)} style={{
        width: '100%', marginBottom: 12, background: 'var(--surface)', color: selectedMemberId ? 'var(--accent)' : 'var(--muted)',
        border: '1px solid var(--border)', borderRadius: 8, padding: '9px 12px', fontSize: 13,
      }}>
        <option value="">{t('history.selectMember')}</option>
        {pools.map(p => (
          <optgroup key={p.label} label={p.label}>
            {p.members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </optgroup>
        ))}
      </select>

      {selectedMember && allMemberEvents.length > 0 && memberSummary && (
        <MemberSummaryCards totalMs={sessionsTotalMs(mergedSessions, effEnd)} sessions={mergedSessions.length} summary={memberSummary} />
      )}

      {allMemberEvents.length === 0 ? (
        <EmptyState>{selectedMember ? t('history.noActivity', { name: selectedMember.name }) : t('history.selectMember')}</EmptyState>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {allMemberEvents.map((event, i) => {
            const details = hasEntry(event) ? eventDetails(event.type, event.entry, selectedMemberId) : {};
            const label = hasEntry(event) ? getEventLabel(event.type, event.entry, details, event.tier) : t('history.journalEntry');
            const color = !hasEntry(event) ? 'var(--info)' : event.type === 'front' ? TIER_COLOR[event.tier || 'primary'] : 'var(--dim)';
            return <MemberEventRow key={`${event.type}-${event.time}-${i}`} event={event} label={label} details={details} color={color} journalLocked={journalLockOn} />;
          })}
        </div>
      )}
    </div>
  );
}
