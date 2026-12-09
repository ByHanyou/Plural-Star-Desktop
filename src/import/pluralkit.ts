import { store, KEYS } from '../storage';
import { importNameKey } from './importNames';
import { Member, MemberGroup, CustomFieldDef, SystemInfo, blankMember, withFieldValue, uid, findOpenFrontInHistory } from '../utils';
import { convertPKSwitches, mergeForeignMember, finalizeMemberReplace, mergeHistoryEntries, normHex, msOf, pkBirthdayType, pkBirthdayValue, localIds } from './convert';
import { isImportStopped } from './progress';
import { ImportCtx, ImportUserError, importErrorText } from './ctx';
import { asArray } from './formats';
import type { PkSystem, PkMember, PkSwitch, PkGroup } from './formats';
import type { PluralKitPreview } from './preview';
import type { TFunction } from 'i18next';
import { parallelMap } from '../utils/concurrency';
import { log } from '../utils/log';
import { markEmojiNames } from './applyCommon';

export const handleTokenFetch = async (ctx: ImportCtx) => {
  const { extToken, showStatus, t, setExtLoading, setExtPreview } = ctx;
  if (!extToken.trim()) { showStatus(t('share.tokenRequired'), true); return; }
  setExtLoading(true); setExtPreview(null);
  const headers = {Authorization: extToken.trim(), 'Content-Type': 'application/json'};
  const netFetch = async <T,>(url: string): Promise<T> => {
    const res = await window.electronAPI.net.fetch(url, { headers });
    if (!res.ok) throw new ImportUserError(t('share.authFailed', {status: res.status}));
    try { return JSON.parse(res.text) as T; } catch { return {} as T; }
  };
  try {
    const [sData, mData, gData] = await Promise.all([
      netFetch<PkSystem>('https://api.pluralkit.me/v2/systems/@me'),
      netFetch<unknown>('https://api.pluralkit.me/v2/systems/@me/members'),
      netFetch<unknown>('https://api.pluralkit.me/v2/systems/@me/groups?with_members=true'),
    ]);
    const PK_PAGE = 100;
    const PK_MAX_PAGES = 200;
    const swData: PkSwitch[] = [];
    const seenSwitch = new Set<string>();
    let before: string | undefined;
    for (let page = 0; page < PK_MAX_PAGES; page++) {
      const url = `https://api.pluralkit.me/v2/systems/@me/switches?limit=${PK_PAGE}${before ? `&before=${encodeURIComponent(before)}` : ''}`;
      const batch = await netFetch<unknown>(url);
      if (!Array.isArray(batch) || batch.length === 0) break;
      const page_: PkSwitch[] = batch;
      let added = 0;
      for (const sw of page_) {
        const id = String(sw?.id || sw?.timestamp || '');
        if (id && seenSwitch.has(id)) continue;
        if (id) seenSwitch.add(id);
        swData.push(sw);
        added++;
      }
      const oldest = page_[page_.length - 1]?.timestamp;
      if (!oldest || oldest === before || added === 0 || page_.length < PK_PAGE) break;
      before = String(oldest);
    }
    setExtPreview({source: 'pluralkit', system: sData, members: asArray<PkMember>(mData), switches: swData, groups: asArray<PkGroup>(gData)});
  } catch (e) {
    if (isImportStopped(e)) showStatus(t('share.importStopped'));
    else showStatus(t('share.statusImportError', {msg: importErrorText(e, t)}), true);
  } finally {
    setExtLoading(false);
  }
};

interface PkRow {
  extId: string;
  aliasId: string;
  matchName: string;
  incoming: Partial<Member>;
  avatarUrl: string;
  bannerUrl: string;
  birthday?: string;
}

const httpOrEmpty = (v: unknown): string => {
  const s = String(v || '').trim();
  return /^https?:\/\//i.test(s) ? s : '';
};

const fetchImageData = (url: string): Promise<string | null> =>
  window.electronAPI.net.fetchImage(url).catch(e => { log.debug('import', e); return null; });

const pkRows = (p: PluralKitPreview, extSel: Record<string, boolean>, t: TFunction): PkRow[] => p.members.map(m => {
  const extId = m.uuid || m.id || '';
  const name = (extSel.displayNames ? (m.display_name || m.name) : (m.name || m.display_name)) || t('common.unknown');
  const other = String((extSel.displayNames ? m.name : m.display_name) || '').trim();
  const incoming: Partial<Member> = {
    name,
    ...(extSel.pronouns !== false ? { pronouns: m.pronouns || '' } : {}),
    color: normHex(m.color),
    description: m.description || '',
    archived: undefined,
    ...(other && other !== name ? { nickname: other } : {}),
    ...(msOf(m.created) ? { createdAt: msOf(m.created) } : {}),
    ...(m.privacy?.visibility ? { private: m.privacy.visibility === 'private' } : {}),
    ...(Array.isArray(m.proxy_tags) ? { pkProxyTags: m.proxy_tags } : {}),
    ...(typeof m.avatar_url === 'string' && m.avatar_url ? { pkAvatarUrl: m.avatar_url } : {}),
    ...(typeof m.banner === 'string' && m.banner ? { pkBannerUrl: m.banner } : {}),
    ...(typeof m.keep_proxy === 'boolean' ? { pkKeepProxy: m.keep_proxy } : {}),
  };
  return {
    extId,
    aliasId: m.id && m.id !== extId ? m.id : '',
    matchName: m.name || m.display_name || '',
    incoming,
    avatarUrl: httpOrEmpty(m.avatar_url),
    bannerUrl: httpOrEmpty(m.banner),
    birthday: String(m.birthday || '').trim() || undefined,
  };
});

export const handleTokenImport = async (ctx: ImportCtx) => {
  const { extPreview, setImporting, system, extSel, members, history, showStatus, setExtPreview, setExtToken, onUpdate, t } = ctx;
  if (!extPreview) return;
  ctx.control?.beginFromLabel(t('share.importing'));
  const rows = pkRows(extPreview, extSel, t);
  setImporting(true);
  try {
    const batch: Record<string, unknown> = {};

    if (extSel.system) {
      let nextSystem: SystemInfo = {...system, name: extPreview.system.name || system.name, description: extPreview.system.description || system.description};
      if (extSel.avatars) {
        const avatarUrl = httpOrEmpty(extPreview.system.avatar_url);
        const bannerUrl = httpOrEmpty(extPreview.system.banner);
        const avatar = avatarUrl ? await fetchImageData(avatarUrl) : null;
        const banner = bannerUrl ? await fetchImageData(bannerUrl) : null;
        nextSystem = { ...nextSystem, ...(avatar ? { avatar } : {}), ...(banner ? { banner } : {}) };
      }
      batch[KEYS.system] = nextSystem;
    }

    const idMap = new Map<string, string>();
    let membersAfter: Member[] = members;
    if (extSel.members && rows.length > 0) {
      const merged: Member[] = [...(await store.getStrict<Member[]>(KEYS.members, []) || [])];
      rows.forEach(r => {
        if (r.extId) {
          const localId = mergeForeignMember(merged, idMap, r.extId, r.incoming);
          if (r.aliasId) idMap.set(r.aliasId, localId);
        } else {
          const created = blankMember(r.incoming);
          merged.push(created);
          if (r.aliasId) idMap.set(r.aliasId, created.id);
        }
      });
      let out = finalizeMemberReplace(merged, idMap, ctx.importMode);

      if (extSel.avatars) {
        const jobs = rows.flatMap(r => {
          const localId = r.extId ? idMap.get(r.extId) : undefined;
          return localId && (r.avatarUrl || r.bannerUrl) ? [{ localId, r }] : [];
        });
        const media = new Map<string, Partial<Member>>();
        await parallelMap(jobs, async ({ localId, r }) => {
          const avatar = r.avatarUrl ? await fetchImageData(r.avatarUrl) : null;
          const banner = r.bannerUrl ? await fetchImageData(r.bannerUrl) : null;
          if (avatar || banner) media.set(localId, { ...(avatar ? { avatar } : {}), ...(banner ? { banner } : {}) });
        }, 4);
        if (media.size > 0) out = out.map(m => { const got = media.get(m.id); return got ? { ...m, ...got } : m; });
      }

      const birthdays = rows.flatMap(r => {
        const localId = r.extId ? idMap.get(r.extId) : undefined;
        return localId && r.birthday ? [{ localId, raw: r.birthday }] : [];
      });
      if (extSel.customFields && birthdays.length > 0) {
        const existingDefs = await store.getStrict<CustomFieldDef[]>(KEYS.customFieldDefs, []) || [];
        const fieldName = t('share.birthdayField');
        let def = existingDefs.find(d => importNameKey(d.name) === importNameKey(fieldName));
        if (!def) {
          def = { id: uid(), name: fieldName, type: pkBirthdayType(birthdays.map(b => b.raw)), sortOrder: existingDefs.length };
          batch[KEYS.customFieldDefs] = [...existingDefs, def];
        }
        const fieldId = def.id;
        const fieldType = def.type;
        const values = new Map(birthdays.map(b => [b.localId, pkBirthdayValue(b.raw, fieldType)]));
        out = out.map(m => {
          const v = values.get(m.id);
          return v ? { ...m, customFields: withFieldValue(m.customFields || [], fieldId, v) } : m;
        });
      }

      if (extSel.groups && extPreview.groups.length > 0) {
        const mergedGroups: MemberGroup[] = [...(await store.getStrict<MemberGroup[]>(KEYS.groups, []) || [])];
        const groupMembers = new Map<string, string[]>();
        extPreview.groups.forEach((g, i) => {
          const externalId = g.uuid || g.id || '';
          const gName = g.name || g.display_name || t('share.groupN', { n: i + 1 });
          if (!gName || !externalId) return;
          const srcId = `pk:${externalId}`;
          const bySource = mergedGroups.findIndex(eg => eg.sourceId === srcId);
          const idx = bySource >= 0 ? bySource : mergedGroups.findIndex(eg => !eg.sourceId && importNameKey(eg.name) === importNameKey(gName));
          const color = g.color ? normHex(g.color) : undefined;
          const description = String(g.description || '').trim();
          const extra = description ? { description } : {};
          let localId: string;
          if (idx >= 0) {
            localId = mergedGroups[idx].id;
            mergedGroups[idx] = { ...mergedGroups[idx], name: gName, color: color ?? mergedGroups[idx].color, sourceId: srcId, ...extra };
          } else {
            localId = uid();
            mergedGroups.push({ id: localId, name: gName, color, sourceId: srcId, ...extra });
          }
          groupMembers.set(localId, localIds(idMap, asArray<string>(g.members)));
        });
        batch[KEYS.groups] = mergedGroups;
        out = out.map(m => {
          const add = [...groupMembers].filter(([gid, ids]) => ids.includes(m.id) && !(m.groupIds || []).includes(gid)).map(([gid]) => gid);
          return add.length ? { ...m, groupIds: [...(m.groupIds || []), ...add] } : m;
        });
      }

      batch[KEYS.members] = out;
      membersAfter = out;
    }

    if (extSel.frontHistory && extPreview.switches.length > 0) {
      let historyIdMap = idMap;
      if (!(extSel.members && rows.length > 0)) {
        historyIdMap = new Map<string, string>();
        rows.forEach(r => {
          if (!r.extId) return;
          const local = membersAfter.find(l => l.sourceId === r.extId) || membersAfter.find(l => importNameKey(l.name) === importNameKey(r.matchName));
          if (!local) return;
          historyIdMap.set(r.extId, local.id);
          if (r.aliasId) historyIdMap.set(r.aliasId, local.id);
        });
      }
      const newH = convertPKSwitches(extPreview.switches, historyIdMap);
      if (newH.length > 0) {
        const merged = mergeHistoryEntries(newH, history);
        batch[KEYS.history] = merged;
        const open = findOpenFrontInHistory(merged);
        if (open) batch[KEYS.front] = open;
      }
    }

    if (Object.keys(batch).length === 0) {
      showStatus(t('share.statusNothingToImport'));
      return;
    }

    await store.setBatch(markEmojiNames(batch));

    showStatus(t('share.statusImportedCounts', {members: extSel.members ? rows.length : 0, switches: extPreview.switches.length}));
    setExtPreview(null); setExtToken('');
    onUpdate();
  } catch (e) {
    if (isImportStopped(e)) showStatus(t('share.importStopped'));
    else showStatus(t('share.statusImportErrorSafe', {msg: importErrorText(e, t)}), true);
  } finally {
    setImporting(false);
  }
};
