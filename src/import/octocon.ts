import { Member, MemberGroup, CustomFieldDef, CustomFieldType, CustomFieldValue, pushTo, uid } from '../utils';
import i18n from '../i18n/i18n';
import { asArray } from './formats';
import { normHex, ocTime, convertSPSwitches } from './convert';
import type { OcExport, OcAlter, OcField, OcTag, OcFront, SpSwitchDoc } from './formats';
import { ConvertedImport, httpUrl, unnamed, fieldName } from './converted';

const OCTOCON_FIELD_TYPE = new Map<string, CustomFieldType>([['number', 'number'], ['boolean', 'toggle']]);

export const convertOctocon = (d: OcExport): ConvertedImport => {
  const u = d.user || {};
  const cfDefs: CustomFieldDef[] = [];
  const cfIdMap = new Map<string, string>();
  asArray<OcField>(u.fields).forEach((f, i) => {
    const id = uid();
    cfIdMap.set(String(f.id), id);
    cfDefs.push({ id, name: fieldName(f.name, i), type: OCTOCON_FIELD_TYPE.get(String(f.type)) ?? 'text', sortOrder: i });
  });
  const groups: MemberGroup[] = [];
  const groupsByAlter = new Map<string, string[]>();
  asArray<OcTag>(d.tags).forEach((tg, i) => {
    const gid = uid();
    groups.push({ id: gid, name: String(tg.name || i18n.t('share.groupN', { n: i + 1 })), color: tg.color ? normHex(tg.color) : undefined, sourceId: 'oc:' + String(tg.id) });
    asArray<unknown>(tg.alters).forEach(aid => pushTo(groupsByAlter, String(aid), gid));
  });
  const idMap = new Map<string, string>();
  const members: Member[] = asArray<OcAlter>(d.alters).map(a => {
    const id = uid();
    idMap.set(String(a.id), id);
    const customFields: CustomFieldValue[] = asArray<{ id?: unknown; value?: unknown }>(a.fields).flatMap(fv => {
      const fieldId = cfIdMap.get(String(fv?.id));
      return fieldId && fv?.value != null ? [{ fieldId, value: String(fv.value) }] : [];
    });
    return {
      id, sourceId: String(a.id),
      name: unnamed(a.name),
      pronouns: String(a.pronouns || ''), role: '', color: normHex(a.color), description: String(a.description || ''),
      avatar: httpUrl(a.avatar_url),
      tags: [], groupIds: [...new Set(groupsByAlter.get(String(a.id)) || [])], customFields,
    };
  });
  const switches: SpSwitchDoc[] = asArray<OcFront>(d.fronts).map(f => ({content: {member: String(f.alter_id), startTime: ocTime(f.time_start), endTime: ocTime(f.time_end), comment: f.comment || ''}}));
  return {
    sourceLabel: 'Octocon', members, history: convertSPSwitches(switches, idMap), groups, customFieldDefs: cfDefs,
    systemName: u.username, systemDesc: u.description,
    updateFields: ['name', 'pronouns', 'color', 'description'],
  };
};
