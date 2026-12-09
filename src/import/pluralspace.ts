import { store, KEYS } from '../storage';
import { importNameKey } from './importNames';
import { stampSettings } from '../sync/settingsMerge';
import { Member, JournalEntry, ChatChannel, ChatCategory, CustomFieldDef, CustomFieldType, MemberGroup, MemberPoll, NoteboardEntry, Relationship, RelationshipTypeDef, AppSettings, withFieldValue, pushTo, uid, findOpenFrontInHistory } from '../utils';
import { allRelationshipTypes, findDuplicateRelationship, upsertRelationshipType } from '../utils/relationships';
import { DEFAULT_MOODS } from '../utils/moods';
import i18n from '../i18n/i18n';
import { asArray } from './formats';
import { msOf, normHex, convertPluralSpaceFronts, finalizeMemberReplace, mergeHistoryEntries, isOpenPluralSystem, isPluralSpaceExport, normalizeOpenPlural, journalSig, chatSig, mergePluralSpaceExports, pluralSpaceMoodNames } from './convert';
import type { PsExport, PsMember, PsFront, PsFieldDef, PsFieldValue, PsGroup, PsJournalEntry, PsChannel, PsMessage, PsPoll, PsPollOption, PsRef, PsRelationship, PsRelationshipType, PsNoteboardPost, PsMood } from './formats';
import { ConvertedImport, httpUrl, unnamed, fieldName } from './converted';
import { bytesToDataUri, inlineRemoteAvatars } from './importMedia';
import { ImportCtx, ImportUserError, importErrorText } from './ctx';
import { log } from '../utils/log';
import { appendChat, channelByName, importedSystem, mergeImportedGroups, mergeTarget, readFileBytes, remapGroupParents, remapHistory, markEmojiNames } from './applyCommon';
import { openZipPath, zipText } from './zipReader';
import type { ZipReader } from './zipReader';

interface PluralSpaceImport extends ConvertedImport {
  journal: { title: string; body: string; authorIds: string[]; timestamp: number; hashtags: string[]; pinned?: boolean }[];
  chatChannels: { name: string; createdAt: number; category?: string; sortOrder?: number; messages: { authorId: string; content: string; timestamp: number }[] }[];
  polls: { question: string; createdBy: string; createdAt: number; closedAt?: number; multipleChoice?: boolean; options: { text: string; votes: string[] }[] }[];
  relationshipTypes: { key: string; name: string; directional: boolean; inverseName?: string; color?: string }[];
  relationships: { fromId: string; toId: string; typeKey: string; note: string }[];
  noteboards: { memberId: string; authorId: string; content: string; timestamp: number; pinned?: boolean }[];
  extraSystems: { name: string; memberIds: string[] }[];
  moodNames: string[];
  systemTerm?: string;
  avatarMediaPaths: Record<string, string>;
  bannerMediaPaths: Record<string, string>;
  systemAvatarPath?: string;
  systemBannerPath?: string;
}

const PS_TYPE = new Map<string, CustomFieldType>([['text', 'text'], ['number', 'number'], ['boolean', 'toggle'], ['toggle', 'toggle'], ['date', 'date'], ['color', 'color'], ['markdown', 'markdown']]);

const nameKey = (v: unknown): string => String(v || '').trim().toLowerCase();

export const convertPluralSpace = (d: PsExport): PluralSpaceImport => {
  const sys = d.system || {};
  const mem = asArray<PsMember>(d.members);

  const cfDefs: CustomFieldDef[] = [];
  const cfIdByName = new Map<string, string>();
  const ensureDef = (name: string, type?: unknown, markdown?: boolean): string => {
    const key = name.toLowerCase();
    const known = cfIdByName.get(key);
    if (known) return known;
    const id = uid();
    const fieldType = PS_TYPE.get(String(type)) ?? 'text';
    cfDefs.push({ id, name, type: fieldType, sortOrder: cfDefs.length, ...(markdown && fieldType === 'text' ? { markdown: true } : {}) });
    cfIdByName.set(key, id);
    return id;
  };
  asArray<PsFieldDef>(d.custom_fields).forEach((f, i) => ensureDef(fieldName(f?.name, i), f?.field_type, f?.supports_markdown));

  const psGroups = asArray<PsGroup>(d.member_groups);
  const groups: MemberGroup[] = [];
  const gmap = new Map<string, string>();
  psGroups.forEach(g => {
    const gid = uid();
    const name = String(g?.name || i18n.t('memberGroups.group'));
    const description = String(g?.description || '').trim();
    gmap.set(String(g?.id), gid);
    gmap.set(name.toLowerCase(), gid);
    groups.push({
      id: gid, name, color: g?.color ? normHex(g.color) : undefined,
      ...(g?.id != null ? { sourceId: `sp:${String(g.id)}` } : {}),
      ...(description ? { description } : {}),
      ...(typeof g?.sort_order === 'number' ? { sortOrder: g.sort_order } : {}),
    });
  });
  psGroups.forEach(g => {
    if (g?.parent_id == null) return;
    const childId = gmap.get(String(g.id));
    const parentId = gmap.get(String(g.parent_id));
    if (!childId || !parentId || childId === parentId) return;
    const child = groups.find(x => x.id === childId);
    if (child) child.parentId = parentId;
  });
  const groupIdsOf = (m: PsMember): string[] => (Array.isArray(m.groups) ? m.groups : []).map(g => {
    const k = typeof g === 'object' && g !== null ? String(g.id ?? g.name ?? '') : String(g);
    return gmap.get(k) || gmap.get(k.toLowerCase());
  }).filter((x): x is string => !!x);

  const idMap = new Map<string, string>();
  const nameToLocal = new Map<string, string>();
  const avatarMediaPaths: Record<string, string> = {};
  const bannerMediaPaths: Record<string, string> = {};
  const members: Member[] = mem.map(m => {
    const id = uid();
    idMap.set(String(m.id), id);
    const n = nameKey(m.name);
    if (n) nameToLocal.set(n, id);
    const dn = nameKey(m.display_name);
    if (dn && !nameToLocal.has(dn)) nameToLocal.set(dn, id);
    const grouped = new Map<string, string[]>();
    asArray<PsFieldValue>(m.custom_field_values).forEach(cv => {
      const name = String(cv?.field_name || '').trim();
      if (!name || cv?.value == null) return;
      const fid = ensureDef(name);
      pushTo(grouped, fid, String(cv.value));
    });
    const mediaPath = String(m.avatar_media_path || '');
    if (mediaPath) avatarMediaPaths[id] = mediaPath;
    const bannerPath = String(m.banner_media_path || '');
    if (bannerPath) bannerMediaPaths[id] = bannerPath;
    const name = unnamed(String(m.name || '').trim() || m.display_name);
    const displayName = typeof m.display_name === 'string' ? m.display_name.trim() : '';
    return {
      id, sourceId: 'ps:' + String(m.id),
      name,
      ...(displayName && displayName !== name ? { nickname: displayName } : {}),
      ...(typeof m.private === 'boolean' ? { private: m.private } : {}),
      ...(typeof m.sort_order === 'number' ? { sortOrder: m.sort_order } : {}),
      ...(m.proxy_tags && m.proxy_tags.length > 0 ? { pkProxyTags: m.proxy_tags } : {}),
      pronouns: String(m.pronouns || ''),
      role: Array.isArray(m.role) ? m.role.join(', ') : String(m.role || ''),
      color: normHex(m.color), description: String(m.description || ''),
      archived: !!m.is_archived, isCustomFront: !!m.is_custom_front,
      createdAt: msOf(m.created_at) || undefined,
      avatar: httpUrl(m.avatar_path),
      tags: [], groupIds: groupIdsOf(m),
      customFields: [...grouped].map(([fieldId, vals]) => ({ fieldId, value: vals.join('\n') })),
    };
  });

  const moods = asArray<PsMood>(d.moods);
  const history = convertPluralSpaceFronts(asArray<PsFront>(d.fronts), idMap, moods);
  const byName = (name: unknown): string => nameToLocal.get(nameKey(name)) || '';
  const localOf = (ref: { id?: unknown; name?: unknown } | undefined): string =>
    idMap.get(String(ref?.id)) || byName(ref?.name);

  const journal = asArray<PsJournalEntry>(d.journal_entries).map(j => ({
    title: String(j?.title || '').trim(),
    body: String(j?.content || ''),
    authorIds: [...new Set([
      ...asArray<PsRef>(j?.members).map(localOf),
      ...asArray<unknown>(j?.author_member_ids).map(id => idMap.get(String(id)) || ''),
    ].filter(Boolean))],
    timestamp: msOf(j?.date) || msOf(j?.created_at) || Date.now(),
    hashtags: asArray<string>(j?.hashtags),
    ...(j?.pinned ? { pinned: true } : {}),
  }));

  const noteboards = asArray<PsNoteboardPost>(d.noteboards).flatMap(p => {
    const memberId = idMap.get(String(p?.member_id));
    const authorId = p?.author_member_id != null ? idMap.get(String(p.author_member_id)) || '' : '';
    const content = String(p?.content || '');
    const timestamp = msOf(p?.created_at);
    return memberId && content && timestamp ? [{ memberId, authorId, content, timestamp, ...(p.pinned ? { pinned: true } : {}) }] : [];
  });

  const chatChannels = asArray<PsChannel>(d.chat_channels).map(ch => ({
    name: String(ch?.name || '').trim() || i18n.t('chat.importedChannel'),
    createdAt: msOf(ch?.created_at) || Date.now(),
    ...(ch?.category ? { category: ch.category } : {}),
    ...(typeof ch?.sort_order === 'number' ? { sortOrder: ch.sort_order } : {}),
    messages: asArray<PsMessage>(ch?.messages).map(msg => ({
      authorId: idMap.get(String(msg?.member_id)) || byName(msg?.member_name),
      content: String(msg?.content || ''),
      timestamp: msOf(msg?.created_at) || Date.now(),
    })),
  }));

  const polls = asArray<PsPoll>(d.polls).map(p => {
    const desc = String(p?.description || '').trim();
    return {
      question: [String(p?.title || '').trim(), desc].filter(Boolean).join(' - ') || '?',
      createdBy: idMap.get(String(p?.created_by_member_id)) || localOf(p?.created_by_member),
      createdAt: msOf(p?.created_at) || Date.now(),
      closedAt: p?.closed === true || (p?.status && p.status !== 'open') ? (msOf(p?.closes_at) || Date.now()) : undefined,
      ...(p?.allows_multiple_votes === true ? { multipleChoice: true } : {}),
      options: asArray<PsPollOption>(p?.options).map(o => ({
        text: String(o?.text || ''),
        votes: [...new Set(asArray<{member_id?: unknown; member_name?: string}>(o?.votes).map(v => idMap.get(String(v?.member_id)) || byName(v?.member_name)).filter(Boolean))],
      })),
    };
  });

  const relationshipTypes = asArray<PsRelationshipType>(d.relationship_types).flatMap(rt => {
    const name = String(rt?.name || '').trim();
    if (!name) return [];
    const directional = rt?.symmetric !== true;
    const inverseName = String(rt?.inverse_name || '').trim();
    return [{
      key: String(rt?.id), name, directional,
      ...(directional && inverseName ? { inverseName } : {}),
      ...(rt?.color ? { color: normHex(rt.color) } : {}),
    }];
  });

  const relationships = asArray<PsRelationship>(d.relationships).flatMap(e => {
    const fromId = idMap.get(String(e?.from_member_id));
    const toId = idMap.get(String(e?.to_member_id));
    return fromId && toId && fromId !== toId ? [{ fromId, toId, typeKey: String(e?.type_id), note: String(e?.note || '').trim() }] : [];
  });

  const extraSystems = asArray<{ name: string; member_ids: unknown[] }>(d.extra_systems).map(s => ({
    name: s.name,
    memberIds: asArray<unknown>(s.member_ids).map(mid => idMap.get(String(mid)) || '').filter(Boolean),
  }));

  return {
    sourceLabel: 'PluralSpace', members, history, groups, customFieldDefs: cfDefs,
    systemName: sys.name, systemDesc: sys.description || undefined,
    journal, chatChannels, polls, relationshipTypes, relationships, noteboards, extraSystems,
    moodNames: pluralSpaceMoodNames(moods),
    systemTerm: String(sys.system_term || '').trim() || undefined,
    avatarMediaPaths, bannerMediaPaths,
    systemAvatarPath: sys.avatar_media_path || undefined,
    systemBannerPath: sys.banner_media_path || undefined,
  };
};

const readZipExport = async (zip: ZipReader): Promise<PsExport | null> => {
  const opNames = zip.names.filter(n => /(^|\/)(openplural|pluralport)\.json$/i.test(n));
  if (opNames.length > 0) {
    const systems: { data: PsExport; name: string }[] = [];
    for (const entry of opNames) {
      try {
        const root: unknown = JSON.parse((await zipText(zip, entry)) || '');
        const data = normalizeOpenPlural(root, entry.replace(/[^/]*$/, ''));
        if (data) systems.push({ data, name: String(data.system?.name || '').trim() || i18n.t('share.systemN', { n: systems.length + 1 }) });
      } catch (e) { log.debug('import', e); }
    }
    return mergePluralSpaceExports(systems);
  }
  const jsonName = zip.has('data.json')
    ? 'data.json'
    : zip.names.find(n => /(^|\/)data\.json$/i.test(n)) || zip.names.find(n => /\.json$/i.test(n));
  if (!jsonName) return null;
  try {
    const data: unknown = JSON.parse((await zipText(zip, jsonName)) || '');
    if (isOpenPluralSystem(data)) return normalizeOpenPlural(data, jsonName.replace(/[^/]*$/, ''));
    return isPluralSpaceExport(data) ? data : null;
  } catch (e) {
    log.debug('import', e);
    return null;
  }
};

export const handleImportPluralSpace = async (ctx: ImportCtx) => {
  const { t, setImporting, showStatus, history, system, onUpdate } = ctx;
  const filePath = await window.electronAPI.dialog.openFile([
    { name: t('share.psFilterName'), extensions: ['zip', 'json'] },
    { name: t('fileDialog.allFiles'), extensions: ['*'] },
  ]);
  if (!filePath) return;
  setImporting(true);
  try {
    let zip: ZipReader | null = null;
    let ps: PsExport | null = null;
    if (/\.zip$/i.test(filePath)) {
      try { zip = await openZipPath(filePath); } catch (e) { log.debug('import', e); throw new ImportUserError(t('share.psNotExport')); }
      ps = await readZipExport(zip);
    } else {
      const bytes = await readFileBytes(filePath, t('share.psNotExport'));
      let d: unknown;
      try { d = JSON.parse(new TextDecoder('utf-8').decode(bytes)); } catch { throw new ImportUserError(t('share.psNotExport')); }
      if (isOpenPluralSystem(d)) ps = normalizeOpenPlural(d);
      else if (isPluralSpaceExport(d)) ps = d;
    }
    if (!ps) throw new ImportUserError(t('share.psNotExport'));
    const conv = convertPluralSpace(ps);

    const sep = filePath.includes('\\') ? '\\' : '/';
    const baseDir = filePath.slice(0, filePath.lastIndexOf(sep));
    const loadMedia = async (rel: string | undefined): Promise<string | null> => {
      const relNorm = String(rel || '').replace(/^[/\\]+/, '');
      if (!relNorm || relNorm.includes('..')) return null;
      if (zip) {
        const zipKey = relNorm.replace(/\\/g, '/');
        const name = zip.has(zipKey) ? zipKey : zip.has(String(rel)) ? String(rel) : '';
        if (!name) return null;
        const bytes = await zip.read(name).catch(e => { log.debug('import', e); return undefined; });
        return bytes && bytes.length > 0 ? bytesToDataUri(bytes, name) : null;
      }
      const abs = baseDir + sep + relNorm.replace(/[/\\]+/g, sep);
      return window.electronAPI.file.readAsBase64(abs).catch(e => { log.debug('import', e); return null; });
    };

    const batch: Record<string, unknown> = {};

    const systemAvatar = await loadMedia(conv.systemAvatarPath);
    if (systemAvatar) conv.systemAvatar = systemAvatar;
    const systemBanner = await loadMedia(conv.systemBannerPath);
    if (systemBanner) conv.systemBanner = systemBanner;

    const existingDefs = await store.getStrict<CustomFieldDef[]>(KEYS.customFieldDefs, []) || [];
    const defRemap = new Map<string, string>();
    const defsToAdd: CustomFieldDef[] = [];
    (conv.customFieldDefs || []).forEach(dd => {
      const ex = existingDefs.find(e => importNameKey(e.name) === importNameKey(dd.name));
      defRemap.set(dd.id, ex ? ex.id : dd.id);
      if (!ex) defsToAdd.push(dd);
    });
    if (defsToAdd.length > 0) batch[KEYS.customFieldDefs] = [...existingDefs, ...defsToAdd];

    const psGroups = conv.groups || [];
    const { groups: mergedGroupList, remap: groupRemap } = mergeImportedGroups(await store.getStrict<MemberGroup[]>(KEYS.groups, []) || [], psGroups, g => g.sourceId || `sp:${String(g.id)}`);
    let groupsOut = remapGroupParents(mergedGroupList, groupRemap);
    const extraGroupsOf = new Map<string, string[]>();
    conv.extraSystems.forEach(s => {
      const srcId = `ps:sys:${importNameKey(s.name)}`;
      let g = groupsOut.find(x => x.sourceId === srcId) || groupsOut.find(x => !x.sourceId && importNameKey(x.name) === importNameKey(s.name));
      if (!g) {
        g = { id: uid(), name: s.name, sourceId: srcId };
        groupsOut = [...groupsOut, g];
      }
      const gid = g.id;
      s.memberIds.forEach(mid => pushTo(extraGroupsOf, mid, gid));
    });
    if (psGroups.length > 0 || conv.extraSystems.length > 0) batch[KEYS.groups] = groupsOut;

    const existing = await store.getStrict<Member[]>(KEYS.members, []) || [];
    const merged = [...existing];
    const idRemap = new Map<string, string>();
    const toAdd: Member[] = [];
    conv.members.forEach(nm => {
      const fixed: Member = {
        ...nm,
        customFields: (nm.customFields || []).map(cv => ({ ...cv, fieldId: defRemap.get(cv.fieldId) || cv.fieldId })),
        groupIds: [...new Set([...(nm.groupIds || []).map(g => groupRemap.get(g) || g), ...(extraGroupsOf.get(nm.id) || [])])],
      };
      const di = mergeTarget(merged, idRemap, nm.sourceId, nm.name);
      if (di >= 0) {
        const dup = merged[di];
        idRemap.set(nm.id, dup.id);
        const mergedCF = (fixed.customFields || []).reduce((acc, cv) => withFieldValue(acc, cv.fieldId, cv.value), dup.customFields || []);
        merged[di] = {
          ...dup, name: fixed.name, pronouns: fixed.pronouns, role: fixed.role, color: fixed.color,
          description: fixed.description, archived: fixed.archived,
          ...(fixed.nickname ? { nickname: fixed.nickname } : {}),
          ...(typeof fixed.private === 'boolean' ? { private: fixed.private } : {}),
          ...(typeof fixed.sortOrder === 'number' ? { sortOrder: fixed.sortOrder } : {}),
          ...(fixed.pkProxyTags ? { pkProxyTags: fixed.pkProxyTags } : {}),
          isCustomFront: dup.isCustomFront, isFacet: dup.isFacet,
          sourceId: nm.sourceId, customFields: mergedCF,
          groupIds: [...new Set([...(dup.groupIds || []), ...(fixed.groupIds || [])])],
          ...(dup.deleted ? { deleted: false } : {}),
        };
      } else {
        idRemap.set(nm.id, nm.id);
        toAdd.push(fixed);
      }
    });
    let allMembers: Member[] = [...finalizeMemberReplace(merged, idRemap, ctx.importMode), ...toAdd];

    let avatarsLoaded = 0;
    const applyMedia = async (paths: Record<string, string>, field: 'avatar' | 'banner') => {
      for (const [origId, rel] of Object.entries(paths)) {
        const localId = idRemap.get(origId) || origId;
        const uri = await loadMedia(rel);
        if (!uri) continue;
        allMembers = allMembers.map(m => m.id === localId ? { ...m, [field]: uri } : m);
        if (field === 'avatar') avatarsLoaded++;
      }
    };
    await applyMedia(conv.avatarMediaPaths, 'avatar');
    await applyMedia(conv.bannerMediaPaths, 'banner');
    allMembers = await inlineRemoteAvatars(allMembers);
    batch[KEYS.members] = allMembers;

    if (conv.history.length > 0) {
      const mergedHistory = mergeHistoryEntries(remapHistory(conv.history, idRemap), history);
      batch[KEYS.history] = mergedHistory;
      const open = findOpenFrontInHistory(mergedHistory);
      if (open) batch[KEYS.front] = open;
    }

    const moodNames = conv.history.length > 0 ? conv.moodNames : [];
    if (conv.systemTerm || moodNames.length > 0) {
      const cur = await store.getStrict<AppSettings>(KEYS.settings);
      if (cur) {
        let next: AppSettings = cur;
        if (conv.systemTerm && cur.terminology?.system !== conv.systemTerm) next = { ...next, terminology: { ...(next.terminology || {}), system: conv.systemTerm } };
        const known = new Set([...DEFAULT_MOODS, ...(next.customMoods || [])].map(m => m.toLowerCase()));
        const addMoods = moodNames.filter(n => !known.has(n.toLowerCase()));
        if (addMoods.length > 0) next = { ...next, customMoods: [...(next.customMoods || []), ...addMoods] };
        if (next !== cur) batch[KEYS.settings] = stampSettings(cur, next);
      }
    }

    if (conv.journal.length > 0) {
      const existingJ = await store.getStrict<JournalEntry[]>(KEYS.journal, []) || [];
      const seenJ = new Set(existingJ.map(journalSig));
      const newJ: JournalEntry[] = conv.journal.map(j => ({
        id: uid(), title: j.title, body: j.body,
        authorIds: j.authorIds.map(id => idRemap.get(id) || id),
        hashtags: j.hashtags, timestamp: j.timestamp,
        ...(j.pinned ? { pinned: true } : {}),
      }));
      batch[KEYS.journal] = [...newJ.filter(j => !seenJ.has(journalSig(j))), ...existingJ].sort((a, b) => b.timestamp - a.timestamp);
    }

    if (conv.noteboards.length > 0) {
      const existingN = await store.getStrict<NoteboardEntry[]>(KEYS.noteboards, []) || [];
      const seenN = new Set(existingN.map(chatSig));
      const addN: NoteboardEntry[] = [];
      conv.noteboards.forEach(p => {
        const entry: NoteboardEntry = {
          id: uid(),
          memberId: idRemap.get(p.memberId) || p.memberId,
          authorId: p.authorId ? idRemap.get(p.authorId) || p.authorId : '',
          content: p.content,
          timestamp: p.timestamp,
          ...(p.pinned ? { pinned: true } : {}),
        };
        if (!seenN.has(chatSig(entry))) { seenN.add(chatSig(entry)); addN.push(entry); }
      });
      if (addN.length > 0) batch[KEYS.noteboards] = [...existingN, ...addN];
    }

    if (conv.chatChannels.length > 0) {
      const mergedCh: ChatChannel[] = [...(await store.getStrict<ChatChannel[]>(KEYS.chatChannels, []) || [])];
      const categories: ChatCategory[] = [...(await store.getStrict<ChatCategory[]>(KEYS.chatCategories, []) || [])];
      let categoriesChanged = false;
      const categoryId = (name: string): string => {
        const found = categories.find(c => importNameKey(c.name) === importNameKey(name));
        if (found) return found.id;
        const created: ChatCategory = { id: uid(), name, sortOrder: categories.length, createdAt: Date.now() };
        categories.push(created);
        categoriesChanged = true;
        return created.id;
      };
      for (const ch of conv.chatChannels) {
        const local = channelByName(mergedCh, ch.name, ch.createdAt);
        if (ch.category) local.categoryId = categoryId(ch.category);
        if (typeof ch.sortOrder === 'number') local.sortOrder = ch.sortOrder;
        if (ch.messages.length === 0) continue;
        const channelId = local.id;
        await appendChat(batch, channelId, ch.messages.map(msg => ({
          id: uid(), channelId,
          authorId: idRemap.get(msg.authorId) || msg.authorId || '',
          type: 'text', content: msg.content, timestamp: msg.timestamp,
        })));
      }
      if (categoriesChanged) batch[KEYS.chatCategories] = categories;
      batch[KEYS.chatChannels] = mergedCh;
    }

    if (conv.polls.length > 0) {
      const existingPolls = await store.getStrict<MemberPoll[]>(KEYS.polls, []) || [];
      const pollSig = (p: MemberPoll) => `${p.createdAt}|${p.question}`;
      const seenP = new Set(existingPolls.map(pollSig));
      const newPolls: MemberPoll[] = conv.polls.map(p => {
        const creator = idRemap.get(p.createdBy) || p.createdBy || '';
        return {
          id: uid(), targetMemberId: creator, question: p.question,
          createdBy: creator, createdAt: p.createdAt, closedAt: p.closedAt,
          ...(p.multipleChoice ? { multipleChoice: true } : {}),
          options: p.options.map(o => ({ id: uid(), label: o.text, votes: o.votes.map(v => idRemap.get(v) || v) })),
        };
      });
      batch[KEYS.polls] = [...existingPolls, ...newPolls.filter(p => !seenP.has(pollSig(p)))];
    }

    if (conv.relationships.length > 0) {
      const storedTypes = await store.getStrict<RelationshipTypeDef[]>(KEYS.relationshipTypes, []) || [];
      let customTypes = storedTypes;
      const typeIdMap = new Map<string, string>();
      conv.relationshipTypes.forEach(rt => {
        const match = allRelationshipTypes(customTypes).find(k => importNameKey(k.name) === importNameKey(rt.name) && !!k.directional === rt.directional);
        if (match) { typeIdMap.set(rt.key, match.id); return; }
        const id = uid();
        const { key: _key, ...fields } = rt;
        customTypes = upsertRelationshipType(customTypes, id, fields);
        typeIdMap.set(rt.key, id);
      });
      if (customTypes !== storedTypes) batch[KEYS.relationshipTypes] = customTypes;
      const types = allRelationshipTypes(customTypes);
      const existingRels = await store.getStrict<Relationship[]>(KEYS.relationships, []) || [];
      const rels = [...existingRels];
      conv.relationships.forEach(r => {
        const fromId = idRemap.get(r.fromId) || r.fromId;
        const toId = idRemap.get(r.toId) || r.toId;
        const typeId = typeIdMap.get(r.typeKey);
        if (!typeId || fromId === toId) return;
        if (findDuplicateRelationship(rels, types.find(x => x.id === typeId), typeId, fromId, toId)) return;
        rels.push({ id: uid(), fromId, toId, typeId, ...(r.note ? { note: r.note } : {}), createdAt: Date.now() });
      });
      const added = rels.slice(existingRels.length);
      if (added.length > 0) {
        batch[KEYS.relationships] = rels;
        const mapIds = await store.getStrict<string[] | null>(KEYS.systemMapMembers, null);
        if (mapIds) {
          const missing = [...new Set(added.flatMap(r => [r.fromId, r.toId]))].filter(id => !mapIds.includes(id));
          if (missing.length > 0) batch[KEYS.systemMapMembers] = [...mapIds, ...missing];
        }
      }
    }

    const sys = importedSystem(system, conv);
    if (sys) batch[KEYS.system] = sys;

    await store.setBatch(markEmojiNames(batch));
    showStatus(t('share.psImportDone', { members: toAdd.length, history: conv.history.length, avatars: avatarsLoaded }));
    onUpdate();
  } catch (e) {
    showStatus(t('share.statusError', {msg: importErrorText(e, t)}), true);
  } finally {
    setImporting(false);
  }
};
