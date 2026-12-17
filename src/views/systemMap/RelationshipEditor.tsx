import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Member, RelationshipTypeDef, relTypeLabel, relTypeInverseLabel, toggleId } from '../../utils';
import { Btn, Dropdown, Field, Modal } from '../../components/ui';
import { MemberToggleChip } from '../../components/MemberChip';
import { relTypeTitle } from './RelationshipTypes';

export interface RelationshipDraft { from: string; toIds: string[]; typeId: string; note: string; editId?: string }

export function RelationshipEditor({ draft, onChange, fromIds, toMembers, toFacets, memberById, types, duplicate, onSave, onDelete, onClose }: {
  draft: RelationshipDraft | null;
  onChange: (d: RelationshipDraft) => void;
  fromIds: string[];
  toMembers: Member[];
  toFacets: Member[];
  memberById: Map<string, Member>;
  types: RelationshipTypeDef[];
  duplicate: boolean;
  onSave: () => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const typeById = new Map(types.map(ty => [ty.id, ty]));
  const editing = !!draft?.editId;
  const chips = (list: Member[]) => draft
    ? list.filter(m => m.id !== draft.from).map(m => (
      <MemberToggleChip key={m.id} member={m} on={draft.toIds.includes(m.id)}
        onToggle={() => onChange({ ...draft, toIds: editing ? [m.id] : toggleId(draft.toIds, m.id) })} />
    ))
    : null;
  const facetChips = chips(toFacets);
  const nameOf = (mid: string) => memberById.get(mid)?.name || '?';
  const selectedTd = draft ? typeById.get(draft.typeId) : undefined;
  return (
    <Modal open={!!draft} title={editing ? t('systemMap.editRelationship') : t('systemMap.addRelationship')} onClose={onClose}
      footer={(
        <>
          {draft?.editId && <Btn variant="danger" onClick={() => { if (draft.editId) onDelete(draft.editId); }}>{t('common.delete')}</Btn>}
          <Btn variant="solid" onClick={onSave}>{t('common.save')}</Btn>
        </>
      )}>
      {draft && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Dropdown<string> label={t('systemMap.from')} value={draft.from} options={fromIds} onChange={v => onChange({ ...draft, from: v })} renderOption={mid => memberById.get(mid)?.name || '?'} />
          <div>
            <div className="field__label" id={`${id}-to`}>{t('systemMap.to')}</div>
            <div className="field__label" id={`${id}-tom`} style={{ marginTop: 4 }}>{t('members.title')}</div>
            <div role="group" aria-labelledby={`${id}-to ${id}-tom`} style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>{chips(toMembers)}</div>
            {facetChips && facetChips.length > 0 && (
              <>
                <div className="field__label" id={`${id}-tof`} style={{ marginTop: 8 }}>{t('members.facets')}</div>
                <div role="group" aria-labelledby={`${id}-to ${id}-tof`} style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>{facetChips}</div>
              </>
            )}
          </div>
          <Dropdown<string> label={t('systemMap.type')} value={draft.typeId} options={types.map(ty => ty.id)} onChange={v => onChange({ ...draft, typeId: v })}
            renderOption={tid => { const ty = typeById.get(tid); return ty ? relTypeTitle(ty, t) : tid; }} />
          {selectedTd && draft.from && draft.toIds.length > 0 && (
            <p style={{ fontSize: 11, color: 'var(--muted)', margin: 0 }}>
              {selectedTd.directional
                ? `${nameOf(draft.from)} (${relTypeLabel(selectedTd, t)}) → ${draft.toIds.map(nameOf).join(', ')} (${relTypeInverseLabel(selectedTd, t)})`
                : `${nameOf(draft.from)} ⟷ ${draft.toIds.map(nameOf).join(', ')} (${relTypeLabel(selectedTd, t)})`}
            </p>
          )}
          <Field label={t('modal.note')} value={draft.note} onChange={v => onChange({ ...draft, note: v })} placeholder={t('systemMap.notePlaceholder')} multiline />
          {duplicate && <div role="alert" style={{ fontSize: 12, color: 'var(--danger)' }}>{t('systemMap.duplicate')}</div>}
        </div>
      )}
    </Modal>
  );
}
