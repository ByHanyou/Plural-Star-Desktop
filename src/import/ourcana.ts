import { Member, MemberGroup, CustomFieldDef, CustomFieldType, CustomFieldValue, asRecord, pushTo, uid } from '../utils';
import i18n from '../i18n/i18n';
import { bytesToDataUri } from './importMedia';
import { asArray } from './formats';
import { normHex, convertOurcanaFronts, localIds } from './convert';
import type { OuExport, OuNode, OuEdge, OuMember, OuFront, OuTag, OuAssetIndexEntry, OuFieldDef } from './formats';
import { ConvertedImport, optString, optNumber, httpUrl, unnamed, fieldName } from './converted';
import { zipText } from './zipReader';
import type { ZipReader } from './zipReader';
import { log } from '../utils/log';

const OURCANA_FIELD_TYPE = new Map<string, CustomFieldType>([['number', 'number'], ['boolean', 'toggle'], ['toggle', 'toggle'], ['date', 'date']]);

const OURCANA_UPDATE_FIELDS: (keyof Member)[] = ['name', 'nickname', 'pronouns', 'color', 'description', 'archived'];

const fieldValue = (v: unknown): CustomFieldValue['value'] => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : String(v));

const nicknameOf = (useDisplay: unknown, displayName: unknown, name: string): Partial<Member> => {
  const dn = typeof displayName === 'string' ? displayName.trim() : '';
  return !useDisplay && dn && dn !== name ? { nickname: dn } : {};
};

const ourAssetIndex = async (zip: ZipReader): Promise<OuAssetIndexEntry[]> => {
  const idxName = zip.names.find(n => n.endsWith('image_assets/index.json'));
  if (!idxName) return [];
  try {
    return asArray<OuAssetIndexEntry>(asRecord(JSON.parse((await zipText(zip, idxName)) || ''))?.assets);
  } catch (e) {
    log.debug('import', e);
    return [];
  }
};

const ourAssetName = (zip: ZipReader, assets: OuAssetIndexEntry[], ownerId: string, role: string): string | null => {
  if (!ownerId) return null;
  const hit = assets
    .filter(a => a && a.role === role && String(a.ownerId) === ownerId && typeof a.localPath === 'string')
    .sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0))[0];
  if (!hit) return null;
  return zip.names.find(n => n === hit.localPath || n.endsWith(`/${hit.localPath}`)) || null;
};

const ourZipAvatarName = (zip: ZipReader, ownerId: string): string | null => {
  if (!ownerId) return null;
  return zip.names.find(n => {
    const parts = n.split('/');
    const file = parts[parts.length - 1];
    return parts[parts.length - 2] === 'avatars' && file.startsWith(`${ownerId}.`);
  }) || null;
};

const zipUri = async (zip: ZipReader, name: string | null): Promise<string | undefined> => {
  if (!name) return undefined;
  try {
    const bytes = await zip.read(name);
    return bytes && bytes.length > 0 ? bytesToDataUri(bytes, name.split('/').pop() || 'a.png') : undefined;
  } catch (e) {
    log.debug('import', e);
    return undefined;
  }
};

const withZipMedia = async (conv: ConvertedImport, zip: ZipReader | undefined, ownerIds: ReadonlyMap<string, string>, systemId: string): Promise<ConvertedImport> => {
  if (!zip) return conv;
  const assets = await ourAssetIndex(zip);
  const members: Member[] = [];
  for (const m of conv.members) {
    const ownerId = ownerIds.get(m.id) || '';
    const avatar = await zipUri(zip, ourZipAvatarName(zip, ownerId));
    const banner = await zipUri(zip, ourAssetName(zip, assets, ownerId, 'banner'));
    members.push({ ...m, ...(avatar ? { avatar } : {}), ...(banner ? { banner } : {}) });
  }
  if (!systemId) return { ...conv, members };
  return {
    ...conv,
    members,
    systemAvatar: (await zipUri(zip, ourZipAvatarName(zip, systemId))) || (await zipUri(zip, ourAssetName(zip, assets, systemId, 'avatar'))),
    systemBanner: await zipUri(zip, ourAssetName(zip, assets, systemId, 'banner')),
  };
};

const convertOurcanaGraph = (nodes: OuNode[], edges: OuEdge[]): { conv: ConvertedImport; ownerIds: Map<string, string>; systemId: string } => {
  const byType = (t: string) => nodes.filter(n => n && n.type === t);
  const sysNode = byType('system')[0];
  const sys = sysNode?.properties || {};

  const cfDefs: CustomFieldDef[] = [];
  const cfIdMap = new Map<string, string>();
  byType('customField')
    .slice()
    .sort((a, b) => (optNumber(a.properties?.order) ?? 0) - (optNumber(b.properties?.order) ?? 0))
    .forEach((n, i) => {
      const p = n.properties || {};
      const id = uid();
      cfIdMap.set(String(n.id), id);
      const type = OURCANA_FIELD_TYPE.get(String(p.type || 'text').toLowerCase()) ?? 'text';
      cfDefs.push({ id, name: fieldName(p.label, i), type, sortOrder: optNumber(p.order) ?? i });
    });

  const tagNodes = byType('tag').filter(n => !String(n.id).startsWith('tag_default_'));
  const groups: MemberGroup[] = [];
  const gmap = new Map<string, string>();
  tagNodes.forEach(n => {
    const p = n.properties || {};
    const gid = uid();
    gmap.set(String(n.id), gid);
    groups.push({ id: gid, name: String(p.label || i18n.t('memberGroups.group')), color: p.color ? normHex(p.color) : undefined, sourceId: 'ou:' + String(n.id) });
  });
  tagNodes.forEach(n => {
    const p = n.properties || {};
    if (p.parentId == null) return;
    const childId = gmap.get(String(n.id));
    const parentId = gmap.get(String(p.parentId));
    if (!childId || !parentId || childId === parentId) return;
    const g = groups.find(x => x.id === childId);
    if (g) g.parentId = parentId;
  });
  const memberIdSet = new Set(byType('member').map(n => String(n.id)));
  const tagIdsByMember = new Map<string, string[]>();
  edges.forEach(e => {
    if (!e || e.type !== 'taggedWith') return;
    const from = String(e.from);
    const gid = gmap.get(String(e.to));
    if (!memberIdSet.has(from) || !gid) return;
    pushTo(tagIdsByMember, from, gid);
  });

  const idMap = new Map<string, string>();
  const ownerIds = new Map<string, string>();
  const members: Member[] = byType('member').map(n => {
    const p = n.properties || {};
    const id = uid();
    idMap.set(String(n.id), id);
    ownerIds.set(id, String(n.id));
    const useDisplay = p.showOnlyDisplayName && p.displayName;
    const cfs: CustomFieldValue[] = [];
    const vals = asRecord(p.customFields) || {};
    for (const k in vals) {
      const fieldId = cfIdMap.get(String(k));
      const v = vals[k];
      if (!fieldId || v === null || v === undefined || v === '') continue;
      cfs.push({ fieldId, value: fieldValue(v) });
    }
    const name = unnamed(useDisplay ? p.displayName : p.name);
    return {
      id,
      sourceId: String(p.ourcanaId || n.id),
      name,
      ...nicknameOf(useDisplay, p.displayName, name),
      pronouns: String(p.pronouns || ''),
      role: '',
      color: normHex(p.color),
      description: String(p.desc || ''),
      archived: !!p.archived,
      avatar: httpUrl(p.avatarUrl),
      tags: [],
      groupIds: tagIdsByMember.get(String(n.id)) || [],
      customFields: cfs,
    };
  });

  const fronts = byType('frontEvent').concat(byType('front')).concat(byType('frontEntry'));
  const history = convertOurcanaFronts(
    fronts.map(n => {
      const p = n.properties || {};
      return {
        memberIds: Array.isArray(p.memberIds) ? p.memberIds : (p.memberId ? [p.memberId] : []),
        startTime: p.startTime,
        endTime: p.endTime,
        isLive: p.isLive,
      };
    }),
    idMap,
  );

  return {
    conv: {
      sourceLabel: 'Ourcana',
      members,
      history,
      groups,
      customFieldDefs: cfDefs,
      systemName: sys.username ? String(sys.username) : undefined,
      systemDesc: sys.desc ? String(sys.desc) : undefined,
      updateFields: OURCANA_UPDATE_FIELDS,
    },
    ownerIds,
    systemId: sysNode ? String(sysNode.id) : '',
  };
};

const convertOurcanaFlat = (d: OuExport): { conv: ConvertedImport; ownerIds: Map<string, string>; systemId: string } => {
  const sys = d.system || {};
  const mem = asArray<OuMember>(d.members);
  const fronts = asArray<OuFront>(d.frontHistory);
  const tags = asArray<OuTag>(d.tags);
  const cfDefs: CustomFieldDef[] = [];
  const cfIdMap = new Map<string, string>();
  asArray<OuFieldDef>(d.ourcanaFieldDefs).forEach((f, i) => {
    const id = uid();
    cfIdMap.set(String(f.id), id);
    cfDefs.push({ id, name: fieldName(f.name, i), type: OURCANA_FIELD_TYPE.get(String(f.type || 'text').toLowerCase()) ?? 'text', sortOrder: f.order ?? i });
  });
  const idMap = new Map<string, string>();
  const ownerIds = new Map<string, string>();
  const groups: MemberGroup[] = [];
  const gmap = new Map<string, string>();
  tags.forEach(tg => {
    const gid = uid();
    gmap.set(String(tg.id), gid);
    groups.push({ id: gid, name: String(tg.label || tg.name || i18n.t('memberGroups.group')), color: tg.color ? normHex(tg.color) : undefined, sourceId: 'ou:' + String(tg.id) });
  });
  tags.forEach(tg => {
    if (tg.parentId == null) return;
    const childId = gmap.get(String(tg.id));
    const parentId = gmap.get(String(tg.parentId));
    if (!childId || !parentId || childId === parentId) return;
    const g = groups.find(x => x.id === childId);
    if (g) g.parentId = parentId;
  });
  const members: Member[] = mem.map(m => {
    const id = uid();
    idMap.set(String(m.id), id);
    ownerIds.set(id, String(m.id));
    const useDisplay = m.showOnlyDisplayName && m.displayName;
    const name = unnamed(useDisplay ? m.displayName : m.name);
    const cfs: CustomFieldValue[] = [];
    const vals = asRecord(m.ourcanaFieldValues) || {};
    for (const k in vals) {
      const fieldId = cfIdMap.get(String(k));
      const v = vals[k];
      if (!fieldId || v === null || v === undefined || v === '') continue;
      cfs.push({ fieldId, value: fieldValue(v) });
    }
    return {
      id, sourceId: String(m.id),
      name,
      ...nicknameOf(useDisplay, m.displayName, name),
      pronouns: String(m.pronouns || ''), role: '', color: normHex(m.color), description: String(m.desc || ''),
      archived: !!m.archived, avatar: httpUrl(m.avatarUrl),
      tags: [], groupIds: Array.isArray(m.tagIds) ? localIds(gmap, m.tagIds) : [], customFields: cfs,
    };
  });
  const history = convertOurcanaFronts(fronts, idMap);
  return {
    conv: {
      sourceLabel: 'Ourcana', members, history, groups, customFieldDefs: cfDefs,
      systemName: optString(sys.name), systemDesc: optString(sys.desc), updateFields: OURCANA_UPDATE_FIELDS,
    },
    ownerIds,
    systemId: String(sys.ourcanaId || ''),
  };
};

export const convertOurcana = async (d: OuExport, zip?: ZipReader): Promise<ConvertedImport> => {
  const { conv, ownerIds, systemId } = d.graph && Array.isArray(d.graph.nodes)
    ? convertOurcanaGraph(d.graph.nodes, asArray<OuEdge>(d.graph.edges))
    : convertOurcanaFlat(d);
  return withZipMedia(conv, zip, ownerIds, systemId);
};
