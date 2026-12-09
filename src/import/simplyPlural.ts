import { store, KEYS } from '../storage';
import { importNameKey } from './importNames';
import { Member, HistoryEntry, CustomFieldDef, CustomFieldValue, withFieldValue, MemberGroup, ChatChannel, ChatCategory, JournalEntry, MemberPoll, NoteboardEntry, SystemInfo, blankMember, uid, findOpenFrontInHistory } from '../utils';
import { convertSPSwitches, mergeForeignMember, mergeHistoryEntries, finalizeMemberReplace, normHex, spFieldType, spFieldText, normId, localIds, chatSig, journalSig } from './convert';
import { isSpExportFile } from './detect';
import { spAvatarUrl, inlineRemoteAvatars } from './importMedia';
import { ImportCtx, ImportUserError, importErrorText } from './ctx';
import { asArray, cleanImportedName } from './formats';
import { pickBrowserFile } from '../utils/filePick';
import { claimCustomFront, spChat, spJournalEntries, spNoteboardEntries, spPolls, spSwitchesWithNotes } from './spExtras';
import { appendChat, markEmojiNames } from './applyCommon';
import { log } from '../utils/log';
import type { SpUserDoc, SpMemberDoc, SpGroupDoc, SpFieldDoc, SpCustomFrontDoc } from './formats';

export const handleImportSP = async (ctx: ImportCtx) => {
  const { setImporting, extSel, importMode, showStatus, onUpdate, system, t } = ctx;
  pickBrowserFile('.json,.txt', async file => {
    setImporting(true);
    try {
      ctx.control?.beginFromLabel(t('share.importing'));
      const text = await file.text();
      const data: unknown = JSON.parse(text);
      if (!isSpExportFile(data)) throw new ImportUserError(t('share.notValidSPExport'));
      const spMembers = asArray<SpMemberDoc>(data.members).map(m => {
        if (m?.name) m.name = cleanImportedName(m.name);
        return m;
      });
      const spFronts = asArray<SpCustomFrontDoc>(data.frontStatuses);
      const spUsers = asArray<SpUserDoc>(data.users);
      const spGroups = asArray<SpGroupDoc>(data.groups);
      const spCustomFields = asArray<SpFieldDoc>(data.customFields);
      const sysData: SpUserDoc = spUsers[0] || {};
      const fallbackUid = String(spMembers.find(x => x.uid)?.uid || data.uid || '');
      const batch: Record<string, unknown> = {};

      if (extSel.system) {
        const name = sysData.username || sysData.name || system.name;
        const desc = sysData.desc || sysData.description || system.description;
        let next: SystemInfo = { ...system, name: name || system.name, description: desc };
        if (extSel.avatars) {
          const url = spAvatarUrl(sysData, fallbackUid);
          const avatar = url ? await window.electronAPI.net.fetchImage(url).catch(e => { log.debug('import', e); return null; }) : null;
          if (avatar) next = { ...next, avatar };
        }
        batch[KEYS.system] = next;
      }

      const idMap = new Map<string, string>();
      let added = 0;
      let historyCount = 0;
      if (extSel.members && (spMembers.length > 0 || spFronts.length > 0)) {
        const merged: Member[] = [...(await store.getStrict<Member[]>(KEYS.members, []) || [])];
        spMembers.forEach(m => {
          const incoming: Partial<Member> = {
            name: m.name || t('common.unknown'),
            pronouns: m.pronouns || '',
            color: normHex(m.color),
            description: m.desc || '',
            archived: !!m.archived,
            ...(typeof m.private === 'boolean' ? { private: m.private } : {}),
          };
          const before = merged.length;
          const extId = normId(m._id);
          if (extId) mergeForeignMember(merged, idMap, extId, incoming);
          else merged.push(blankMember({ customFields: [], createdAt: undefined, ...incoming }));
          if (merged.length > before) added++;
        });
        spFronts.forEach(cf => {
          const extId = normId(cf?._id);
          const name = String(cf?.name || '').trim();
          if (!extId || !name) return;
          claimCustomFront(merged, extId, name);
          const before = merged.length;
          mergeForeignMember(merged, idMap, extId, {
            name,
            description: String(cf.desc || ''),
            color: normHex(cf.color),
            isCustomFront: true,
            ...(typeof cf.private === 'boolean' ? { private: cf.private } : {}),
          });
          if (merged.length > before) added++;
        });
        let membersNow = finalizeMemberReplace(merged, idMap, importMode);
        if (extSel.avatars) {
          const spDocs = [...spMembers, ...spFronts];
          const withUrls = new Set<string>();
          membersNow = membersNow.map(lm => {
            const doc = spDocs.find(sd => sd._id && idMap.get(normId(sd._id)) === lm.id);
            const url = doc ? spAvatarUrl(doc, fallbackUid) : undefined;
            if (!url) return lm;
            withUrls.add(lm.id);
            return { ...lm, avatar: url };
          });
          if (withUrls.size > 0) {
            const inlined = await inlineRemoteAvatars(membersNow.filter(lm => withUrls.has(lm.id)));
            const byId = new Map(inlined.map(lm => [lm.id, lm]));
            membersNow = membersNow.map(lm => byId.get(lm.id) || lm);
          }
        }
        if (extSel.customFields && spCustomFields.length > 0) {
          const existingDefs = await store.getStrict<CustomFieldDef[]>(KEYS.customFieldDefs, []) || [];
          const fieldIdMap = new Map<string, string>();
          const newDefs: CustomFieldDef[] = [];
          spCustomFields.forEach((cf, i) => {
            const spIds = [cf.id, cf.uuid, cf._id].map(normId).filter(Boolean);
            const spName = cf.name || t('share.fieldN', {n: i + 1});
            const existing = existingDefs.find(d => importNameKey(d.name) === importNameKey(spName));
            const localId = existing?.id ?? uid();
            if (!existing) newDefs.push({id: localId, name: String(spName), type: spFieldType(cf.type), sortOrder: cf.order ?? i});
            spIds.forEach(k => fieldIdMap.set(k, localId));
          });
          if (newDefs.length > 0) batch[KEYS.customFieldDefs] = [...existingDefs, ...newDefs];
          membersNow = membersNow.map(lm => {
            const spMember = spMembers.find(sm => sm._id && idMap.get(normId(sm._id)) === lm.id);
            if (!spMember) return lm;
            const info = spMember.info;
            if (!info || typeof info !== 'object') return lm;
            let newCF: CustomFieldValue[] = lm.customFields || [];
            Object.entries(info).forEach(([spFieldId, rawValue]) => {
              const localFieldId = fieldIdMap.get(normId(spFieldId)) || fieldIdMap.get(spFieldId);
              const text = spFieldText(rawValue);
              if (localFieldId && text !== null) newCF = withFieldValue(newCF, localFieldId, text);
            });
            return {...lm, customFields: newCF};
          });
        }
        if (extSel.groups && spGroups.length > 0) {
          const mergedGroups: MemberGroup[] = [...(await store.getStrict<MemberGroup[]>(KEYS.groups, []) || [])];
          const groupByExt = new Map<string, string>();
          const groupMemberMap = new Map<string, string[]>();
          spGroups.forEach(g => {
            const gName = g.name || t('memberGroups.group');
            const externalId = normId(g._id ?? g.id);
            if (!gName || !externalId) return;
            const srcId = `ext:${externalId}`;
            const bySource = mergedGroups.findIndex(eg => eg.sourceId === srcId);
            const idx = bySource >= 0 ? bySource : mergedGroups.findIndex(eg => !eg.sourceId && importNameKey(eg.name) === importNameKey(gName));
            const gColor = g.color || undefined;
            const description = String(g.desc || '').trim();
            const extra = description ? { description } : {};
            let localId: string;
            if (idx >= 0) {
              localId = mergedGroups[idx].id;
              mergedGroups[idx] = { ...mergedGroups[idx], name: gName, color: gColor ?? mergedGroups[idx].color, sourceId: srcId, ...extra };
            } else {
              localId = uid();
              mergedGroups.push({ id: localId, name: gName, color: gColor, sourceId: srcId, ...extra });
            }
            groupByExt.set(externalId, localId);
            groupMemberMap.set(localId, Array.isArray(g.members) ? g.members : []);
          });
          spGroups.forEach(g => {
            const child = groupByExt.get(normId(g._id ?? g.id));
            const parentExt = normId(g.parent);
            const parent = parentExt && parentExt !== 'root' ? groupByExt.get(parentExt) : undefined;
            if (!child || !parent || child === parent) return;
            const at = mergedGroups.findIndex(x => x.id === child);
            if (at >= 0) mergedGroups[at] = { ...mergedGroups[at], parentId: parent };
          });
          batch[KEYS.groups] = mergedGroups;
          const memberLocalIdsByGroup = new Map<string, Set<string>>();
          for (const [localGroupId, externalMemberIds] of groupMemberMap) {
            memberLocalIdsByGroup.set(localGroupId, new Set(localIds(idMap, externalMemberIds)));
          }
          membersNow = membersNow.map(lm => {
            const additions: string[] = [];
            for (const [localGroupId, localMemberSet] of memberLocalIdsByGroup) {
              if (localMemberSet.has(lm.id) && !(lm.groupIds || []).includes(localGroupId)) additions.push(localGroupId);
            }
            if (additions.length === 0) return lm;
            return {...lm, groupIds: [...(lm.groupIds || []), ...additions]};
          });
        }
        batch[KEYS.members] = membersNow;
        if (extSel.frontHistory && asArray(data.frontHistory).length > 0) {
          const newH = convertSPSwitches(spSwitchesWithNotes(data), idMap);
          historyCount = newH.length;
          if (newH.length > 0) {
            const existingHistory = await store.getStrict<HistoryEntry[]>(KEYS.history, []) || [];
            const mergedHistory = mergeHistoryEntries(newH, existingHistory);
            batch[KEYS.history] = mergedHistory;
            const open = findOpenFrontInHistory(mergedHistory);
            if (open) batch[KEYS.front] = open;
          }
        }

        const journal = spJournalEntries(data, idMap);
        if (journal.length > 0) {
          const existingJ = await store.getStrict<JournalEntry[]>(KEYS.journal, []) || [];
          const seenJ = new Set(existingJ.map(journalSig));
          const addJ = journal.filter(e => !seenJ.has(journalSig(e)));
          if (addJ.length > 0) batch[KEYS.journal] = [...addJ, ...existingJ].sort((a, b) => b.timestamp - a.timestamp);
        }
        const notes = spNoteboardEntries(data, idMap);
        if (notes.length > 0) {
          const existingN = await store.getStrict<NoteboardEntry[]>(KEYS.noteboards, []) || [];
          const seenN = new Set(existingN.map(chatSig));
          const addN = notes.filter(e => !seenN.has(chatSig(e)));
          if (addN.length > 0) batch[KEYS.noteboards] = [...existingN, ...addN];
        }
        if (asArray(data.channels).length > 0) {
          const chat = spChat(data, idMap, await store.getStrict<ChatChannel[]>(KEYS.chatChannels, []) || [], await store.getStrict<ChatCategory[]>(KEYS.chatCategories, []) || []);
          for (const [channelId, msgs] of chat.messages) await appendChat(batch, channelId, msgs);
          batch[KEYS.chatCategories] = chat.categories;
          batch[KEYS.chatChannels] = chat.channels;
        }
        const polls = spPolls(data, idMap);
        if (polls.length > 0) {
          const existingP = await store.getStrict<MemberPoll[]>(KEYS.polls, []) || [];
          const pollSig = (p: MemberPoll) => `${p.createdAt}|${p.question}`;
          const seenP = new Set(existingP.map(pollSig));
          const addP = polls.filter(p => !seenP.has(pollSig(p)));
          if (addP.length > 0) batch[KEYS.polls] = [...existingP, ...addP];
        }
      }

      await store.setBatch(markEmojiNames(batch));
      showStatus(t('share.statusSpImported', {members: added, history: historyCount}));
      onUpdate();
    } catch (e) {
      showStatus(t('share.statusImportErrorSafe', {msg: importErrorText(e, t)}), true);
    } finally {
      setImporting(false);
    }
  });
};
