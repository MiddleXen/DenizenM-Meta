import { cache } from 'react';
import type { Metadata } from 'next';
import { DOC_CARD_END, HEAD_BUDGET_BYTES, getMetaDocs, handleGlobalSearch, handleMetaPage } from './meta-store';
import { getMatchQuality } from './meta-loader';
import {
  getCommandAsyncStatus,
  getObjectTypeAsyncStatus,
  getTagAsyncStatus,
} from './async-safety';
import { matchEventPatternPrepared, prepareEventQuery } from './meta-data';
import { expandInheritedQueries, normalizeScriptQuery } from './object-inheritance';
import { defaultGuideUrl, rewriteGuideHref } from './companion-url';
import { cleanTag, ownGet, stripMetaLinksToText } from './util';
import { FEATURES_STYLE_RE_SRC } from './card-height';
import { hrefForSuggestion } from './suggestions';
import {
  DocViewModel,
  MetaActionObject,
  MetaCommandObject,
  MetaDocsData,
  MetaEventObject,
  MetaLanguageObject,
  MetaMechanismObject,
  MetaObjectTypeObject,
  MetaTagObject,
} from './types';

export interface DocsLookupIndex {
  commands: MetaCommandObject[];
  tags: MetaTagObject[];
  events: MetaEventObject[];
  mechanisms: MetaMechanismObject[];
  actions: MetaActionObject[];
  languages: MetaLanguageObject[];
  objectTypes: MetaObjectTypeObject[];
  tagByUntagged: Map<string, MetaTagObject>;
  mechsByBareName: Map<string, MetaMechanismObject[]>;
  eventByCleanLine: Map<string, MetaEventObject>;
  actionByKey: Map<string, MetaActionObject>;
}

interface DocPagesCacheState {
  docsLookupCache: WeakMap<MetaDocsData, DocsLookupIndex>;
  restBuilders: WeakMap<SplitDocModel, () => string>;
  rootModels: WeakSet<SplitDocModel>;
  queryModelKeys: WeakMap<SplitDocModel, string>;
  cacheDocs: MetaDocsData | null;
  rootModelCache: Map<string, SplitDocModel>;
  queryModelCache: Map<string, SplitDocModel>;
  cachedQueryRestBytes: number;
}

// Kept on globalThis so App Router SSR pages (`chunks/ssr/`) and `/api/doc-rest` (`chunks/`)
// share SplitDocModel caches, lazy rest builders, and lookup indexes instead of computing every model twice.
const DOC_PAGES_KEY = Symbol.for('denizenm.docPages');
type GlobalWithDocPages = typeof globalThis & { [DOC_PAGES_KEY]?: DocPagesCacheState };

function getDocPagesState(): DocPagesCacheState {
  const g = globalThis as GlobalWithDocPages;
  if (!g[DOC_PAGES_KEY]) {
    g[DOC_PAGES_KEY] = {
      docsLookupCache: new WeakMap<MetaDocsData, DocsLookupIndex>(),
      restBuilders: new WeakMap<SplitDocModel, () => string>(),
      rootModels: new WeakSet<SplitDocModel>(),
      queryModelKeys: new WeakMap<SplitDocModel, string>(),
      cacheDocs: null,
      rootModelCache: new Map<string, SplitDocModel>(),
      queryModelCache: new Map<string, SplitDocModel>(),
      cachedQueryRestBytes: 0,
    };
  }
  return g[DOC_PAGES_KEY]!;
}

export function getDocsLookup(docs: MetaDocsData): DocsLookupIndex {
  const { docsLookupCache } = getDocPagesState();
  let idx = docsLookupCache.get(docs);
  if (idx) return idx;

  const commands = Object.values(docs.commands);
  const tags = Object.values(docs.tags);
  const events = Object.values(docs.events);
  const mechanisms = Object.values(docs.mechanisms);
  const actions = Object.values(docs.actions);
  const languages = Object.values(docs.languages);
  const objectTypes = Object.values(docs.objectTypes);

  const tagByUntagged = new Map<string, MetaTagObject>();
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    const u = t.cleanName.includes('tag.') ? t.cleanName.replace(/tag\./g, '.') : t.cleanName;
    if (!tagByUntagged.has(u)) tagByUntagged.set(u, t);
  }

  const mechsByBareName = new Map<string, MetaMechanismObject[]>();
  for (let i = 0; i < mechanisms.length; i++) {
    const m = mechanisms[i];
    const bare = m.mechName.toLowerCase();
    let list = mechsByBareName.get(bare);
    if (!list) {
      list = [];
      mechsByBareName.set(bare, list);
    }
    list.push(m);
  }

  const eventByCleanLine = new Map<string, MetaEventObject>();
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    for (let j = 0; j < e.cleanEvents.length; j++) {
      const ce = e.cleanEvents[j];
      if (!eventByCleanLine.has(ce)) eventByCleanLine.set(ce, e);
    }
  }

  const actionByKey = new Map<string, MetaActionObject>();
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    const candidates = a.cleanActions || (a.actions ? a.actions.map((s) => s.toLowerCase()) : []);
    for (let j = 0; j < candidates.length; j++) {
      const ca = candidates[j];
      if (!actionByKey.has(ca)) actionByKey.set(ca, a);
      if (ca.startsWith('on ')) {
        const stripped = ca.slice(3);
        if (!actionByKey.has(stripped)) actionByKey.set(stripped, a);
      }
    }
  }

  idx = {
    commands,
    tags,
    events,
    mechanisms,
    actions,
    languages,
    objectTypes,
    tagByUntagged,
    mechsByBareName,
    eventByCleanLine,
    actionByKey,
  };
  docsLookupCache.set(docs, idx);
  return idx;
}

export const DOC_KINDS = ['Commands', 'Tags', 'Events', 'Mechanisms', 'Actions', 'Languages', 'ObjectTypes', 'Search'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

export function isDocKind(v: string | null | undefined): v is DocKind {
  return !!v && (DOC_KINDS as readonly string[]).includes(v);
}

export const MAX_DOC_QUERY_LENGTH = 200;
const MAX_QUERY_CACHE_ENTRIES = 48;
/** Max size of one parameterized query's restHtml to keep pinned in RAM; larger dynamic queries are streamed/GC'd. */
const MAX_CACHED_QUERY_REST_ITEM_BYTES = 512 * 1024;
/** Total RAM budget for materialized restHtml across all cached parameterized queries. */
const MAX_QUERY_REST_BYTES = 8 * 1024 * 1024;

export function normalizeDocId(id: string | null | undefined): string | null {
  if (!id) return null;
  const collapsed = id.trim().replace(/\s+/g, ' ');
  if (!collapsed) return null;
  return collapsed.length > MAX_DOC_QUERY_LENGTH ? collapsed.slice(0, MAX_DOC_QUERY_LENGTH).trimEnd() : collapsed;
}
/**
 * Bump whenever the generated HTML or the head/rest split changes, so browsers never combine a
 * freshly rendered head with a rest part cached (max-age) from the previous format.
 */
export const REST_FORMAT = '16';

export function metaVersionFor(docs: MetaDocsData): string {
  return String(docs.lastReload || '0').replace(/\W/g, '');
}

const LIST_START = '<div class="doc-list">';
const LIST_END = '</div>';

export interface SplitDocModel extends DocViewModel {
  headHtml: string;
  restHtml: string;
  /** True when `/api/doc-rest` has deferred content (may be materialized lazily on first `/api/doc-rest` hit). */
  hasRest: boolean;
  /** True when `restHtml` holds collapsed related-matches cards to be loaded on toggle click. */
  restIsRelated?: boolean;
  /** Summed height features ("r,c,p,x") of `restHtml`, see card-height.ts; reserved before the rest loads. */
  restEstFeatures: string;
  /** Fixed part of the rest's height: card gaps and category headers. */
  restEstExtraPx: number;
}

function evictQueryCacheIfNeeded(): void {
  const state = getDocPagesState();
  while (state.queryModelCache.size > MAX_QUERY_CACHE_ENTRIES || state.cachedQueryRestBytes > MAX_QUERY_REST_BYTES) {
    const oldestKey = state.queryModelCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = state.queryModelCache.get(oldestKey);
    state.queryModelCache.delete(oldestKey);
    if (evicted && evicted.restHtml) {
      state.cachedQueryRestBytes = Math.max(0, state.cachedQueryRestBytes - evicted.restHtml.length);
    }
  }
}

/** Materializes `model.restHtml` lazily on first `/api/doc-rest` request so SSR never joins megabytes of off-screen HTML. */
export function getRestHtml(model: SplitDocModel): string {
  if (model.restHtml) return model.restHtml;
  const state = getDocPagesState();
  const builder = state.restBuilders.get(model);
  if (!builder) return model.restHtml;

  const html = builder();
  if (state.rootModels.has(model)) {
    state.restBuilders.delete(model);
    model.restHtml = html;
    return html;
  }

  // Only retain restHtml on cached parameterized queries when the model is still resident
  // in queryModelCache and fits our memory budget; prevents counter drift after eviction
  // and avoids pinning huge dynamic queries (e.g. broad Search `?id=e`) in heap.
  const cacheKey = state.queryModelKeys.get(model);
  if (html.length <= MAX_CACHED_QUERY_REST_ITEM_BYTES && cacheKey !== undefined && state.queryModelCache.get(cacheKey) === model) {
    state.restBuilders.delete(model);
    model.restHtml = html;
    state.cachedQueryRestBytes += html.length;
    evictQueryCacheIfNeeded();
  }
  return html;
}

const CARD_FEATURES_RE = new RegExp(`<div class="doc-card"[^>]* ${FEATURES_STYLE_RE_SRC}`, 'g');
const CATEGORY_HEADER_TOKEN = 'class="category_header_block"';

/** Mirrors DocRestLoader's chunk placeholder formula (card features + 16px gaps + 64px category headers). */
function estimateRest(rest: string): { features: string; extraPx: number } {
  const sum = [0, 0, 0, 0];
  let extraPx = 0;
  if (rest) {
    CARD_FEATURES_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CARD_FEATURES_RE.exec(rest)) !== null) {
      for (let i = 0; i < 4; i++) sum[i] += Number(m[i + 1]);
      extraPx += 16;
    }
    let at = rest.indexOf(CATEGORY_HEADER_TOKEN);
    while (at !== -1) {
      extraPx += 64;
      at = rest.indexOf(CATEGORY_HEADER_TOKEN, at + CATEGORY_HEADER_TOKEN.length);
    }
  }
  return { features: sum.join(','), extraPx };
}

// Keep root section models (at most 8) isolated from parameterized query LRU cache.

function matchInheritedTags(tagList: MetaTagObject[], cleanId: string): MetaTagObject[] | null {
  if (!cleanId.includes('.')) return null;
  const targets = expandInheritedQueries(cleanId);
  if (targets.length === 0) return null;

  const exact: MetaTagObject[] = [];
  const prefixed: MetaTagObject[] = [];
  for (const tag of tagList) {
    const untagged = tag.cleanName.replace(/tag\./g, '.');
    if (targets.some((t) => tag.cleanName === t || untagged === t)) {
      exact.push(tag);
    } else if (targets.some((t) => tag.cleanName.startsWith(t) || untagged.startsWith(t))) {
      prefixed.push(tag);
    }
  }
  const combined = [...exact, ...prefixed];
  return combined.length > 0 ? combined : null;
}

function findExactObjectType(docs: MetaDocsData, clean: string): MetaObjectTypeObject | undefined {
  return ownGet(docs.objectTypes, clean) || ownGet(docs.objectTypes, clean + 'tag');
}

function findExactMechanism(docs: MetaDocsData, lookup: DocsLookupIndex, clean: string): MetaMechanismObject | undefined {
  const direct = ownGet(docs.mechanisms, clean);
  if (direct) return direct;
  if (clean.includes('.')) {
    const dotIdx = clean.indexOf('.');
    const prefix = clean.slice(0, dotIdx);
    const mechName = clean.slice(dotIdx + 1);
    if (prefix && mechName) {
      const directOt =
        ownGet(docs.objectTypes, prefix) || (!prefix.endsWith('tag') ? ownGet(docs.objectTypes, prefix + 'tag') : undefined);
      const viaDirectOt = directOt ? ownGet(docs.mechanisms, `${directOt.cleanName}.${mechName}`) : undefined;
      if (viaDirectOt) {
        return viaDirectOt;
      }
      if (!prefix.endsWith('tag')) {
        const viaTagPrefix = ownGet(docs.mechanisms, `${prefix}tag.${mechName}`);
        if (viaTagPrefix) return viaTagPrefix;
      }
    }
    const inherited = expandInheritedQueries(clean).map((t) => ownGet(docs.mechanisms, t)).find(Boolean);
    if (inherited) return inherited;
    if (mechName) {
      const byName = lookup.mechsByBareName.get(mechName);
      if (byName && byName.length === 1) return byName[0];
    }
    return undefined;
  }
  const exactBare = lookup.mechsByBareName.get(clean);
  return exactBare && exactBare.length === 1 ? exactBare[0] : undefined;
}

function findExactAction(docs: MetaDocsData, lookup: DocsLookupIndex, clean: string): MetaActionObject | undefined {
  const actKey = normalizeScriptQuery(clean).strippedEvent;
  return (
    ownGet(docs.actions, actKey) ||
    ownGet(docs.actions, 'on ' + actKey) ||
    lookup.actionByKey.get(actKey)
  );
}

function findExactEvent(docs: MetaDocsData, lookup: DocsLookupIndex, clean: string): MetaEventObject | undefined {
  const evtKey = normalizeScriptQuery(clean).strippedEvent;
  if (!evtKey) return undefined;
  const exact = ownGet(docs.events, evtKey) || lookup.eventByCleanLine.get(evtKey);
  if (exact) return exact;

  const prefix = evtKey + ' ';
  let matched: MetaEventObject | undefined;
  for (let i = 0; i < lookup.events.length; i++) {
    const e = lookup.events[i];
    if (e.cleanEvents.some((ce) => ce.startsWith(prefix))) {
      if (matched) return undefined;
      matched = e;
    }
  }
  return matched;
}

function matchInheritedOrFallbackMechanisms(
  mechList: MetaMechanismObject[],
  cleanId: string,
  current: MetaMechanismObject[],
  exactMech?: MetaMechanismObject
): MetaMechanismObject[] | null {
  if (!cleanId.includes('.')) {
    return exactMech ? [exactMech] : null;
  }
  const targets = expandInheritedQueries(cleanId);
  const out: MetaMechanismObject[] = [];

  if (targets.length > 0) {
    for (const mech of mechList) {
      if (targets.some((t) => mech.cleanName === t || mech.cleanName.startsWith(t))) {
        out.push(mech);
      }
    }
  }

  // Fallback for stale doc cross-links like PlayerTag.view_distance -> WorldTag.view_distance
  if (current.length === 0 && out.length === 0) {
    const dot = cleanId.indexOf('.');
    const mechName = cleanId.slice(dot + 1);
    if (mechName) {
      for (const mech of mechList) {
        if (mech.mechName.toLowerCase() === mechName) {
          out.push(mech);
        }
      }
    }
  }

  if (exactMech && !out.includes(exactMech)) {
    out.unshift(exactMech);
  }
  return out.length > 0 ? out : null;
}

function emptyDocViewModel(max: number, search: string): DocViewModel {
  const emptyHtml = '<div class="doc-list"></div>';
  return {
    isAll: false,
    currentlyShown: 0,
    max,
    contentHtml: '',
    preSplitHeadHtml: emptyHtml,
    preSplitHasRest: false,
    preSplitRestFeatures: '0,0,0,0',
    preSplitRestExtraPx: 0,
    searchText: search,
    categories: [],
  };
}

function buildModel(docs: MetaDocsData, kind: DocKind, id: string | null): DocViewModel {
  const lookup = getDocsLookup(docs);
  switch (kind) {
    case 'Commands': {
      const cmdId = id ? normalizeScriptQuery(id).strippedCmd : null;
      if (id && !cmdId) return emptyDocViewModel(lookup.commands.length, id);
      return handleMetaPage(lookup.commands, cmdId);
    }
    case 'Tags': {
      const tagId = id ? cleanTag(id).trim().toLowerCase() : null;
      const tagList = lookup.tags;
      if (id && !tagId) return emptyDocViewModel(tagList.length, id);
      const extra = (current: MetaTagObject[]): MetaTagObject[] | null => {
        if (!tagId || current.some((t) => t.cleanName === tagId || t.cleanName.replace(/tag\./g, '.') === tagId)) {
          return null;
        }
        return matchInheritedTags(tagList, tagId);
      };
      return handleMetaPage(tagList, tagId, extra);
    }
    case 'Mechanisms': {
      const mechId = id ? id.trim().toLowerCase() : null;
      const mechList = lookup.mechanisms;
      const exactMech = mechId ? findExactMechanism(docs, lookup, mechId) : undefined;
      const extra = (current: MetaMechanismObject[]): MetaMechanismObject[] | null => {
        if (!mechId) return null;
        const fromInherit = matchInheritedOrFallbackMechanisms(mechList, mechId, current, exactMech) || [];
        if (exactMech && exactMech.cleanName !== mechId) {
          const otherMatches = mechList.filter((m) => m !== exactMech && !fromInherit.includes(m) && getMatchQuality(m.searchHelper, mechId) > 6);
          const combined = [...fromInherit, ...otherMatches];
          return combined.length > 0 ? combined : null;
        }
        return fromInherit.length > 0 ? fromInherit : null;
      };
      // Use exactMech.cleanName when resolved cleanly so handleMetaPage collapses to the single exact match
      return handleMetaPage(mechList, exactMech ? exactMech.cleanName : mechId, extra);
    }
    case 'Actions': {
      const clean = id ? id.trim().toLowerCase() : null;
      const exactAct = clean ? findExactAction(docs, lookup, clean) : undefined;
      const actId = exactAct ? exactAct.cleanName : (clean ? normalizeScriptQuery(clean).strippedEvent : null);
      if (id && !actId) return emptyDocViewModel(lookup.actions.length, id);
      return handleMetaPage(lookup.actions, actId);
    }
    case 'Languages':
      return handleMetaPage(lookup.languages, id);
    case 'ObjectTypes': {
      const clean = id ? id.trim().toLowerCase() : null;
      const exactOt = clean ? findExactObjectType(docs, clean) : undefined;
      if (exactOt && clean && exactOt.cleanName !== clean) {
        const otList = lookup.objectTypes;
        const related = otList.filter((o) => o !== exactOt && getMatchQuality(o.searchHelper, clean) > 6);
        return handleMetaPage(otList, exactOt.cleanName, related.length > 0 ? () => related : undefined);
      }
      return handleMetaPage(lookup.objectTypes, clean);
    }
    case 'Events': {
      const clean = id ? id.trim().toLowerCase() : null;
      const exactEvt = clean ? findExactEvent(docs, lookup, clean) : undefined;
      const evtId = exactEvt ? exactEvt.cleanName : (clean ? normalizeScriptQuery(clean).strippedEvent : null);
      const eventList = lookup.events;
      if (id && !evtId) return emptyDocViewModel(eventList.length, id);
      const extra = (current: MetaEventObject[]): MetaEventObject[] | null => {
        if (!evtId || current.some((e) => e.cleanName === evtId)) return null;

        const prepared = prepareEventQuery(evtId);
        if (prepared) {
          const patternScored: Array<{ evt: MetaEventObject; score: number }> = [];
          for (let i = 0; i < eventList.length; i++) {
            const e = eventList[i];
            let best = 0;
            for (let j = 0; j < e.events.length; j++) {
              const s = matchEventPatternPrepared(e.events[j], prepared);
              if (s > best) best = s;
            }
            if (best > 0) {
              patternScored.push({ evt: e, score: best });
            }
          }
          if (patternScored.length > 0) {
            patternScored.sort((a, b) => b.score - a.score);
            return patternScored.map((p) => p.evt);
          }
        }

        if (current.length === 0) {
          const cleanEvt = evtId.toLowerCase();
          const matches = eventList.filter((e) => e.cleanEvents.some((ce) => ce.includes(cleanEvt)));
          return matches.length > 0 ? matches : null;
        }
        return null;
      };
      return handleMetaPage(eventList, evtId, extra);
    }
    case 'Search':
      return handleGlobalSearch(docs.allObjects, id || '');
  }
}

/**
 * Splits `<div class="doc-list">...</div>` content right after a doc card (`</table></div>`) once the budget is reached.
 * Doc tables are never nested, so the end of a card is always a safe boundary — except inside
 * `.related-matches-wrapper`, which must never be sliced mid-container.
 */
function splitContent(html: string): { head: string; rest: string } {
  let inner = html;
  if (inner.startsWith(LIST_START)) inner = inner.slice(LIST_START.length);
  if (inner.endsWith(LIST_END)) inner = inner.slice(0, -LIST_END.length);

  if (inner.length <= HEAD_BUDGET_BYTES * 1.5) {
    return { head: `${LIST_START}${inner}${LIST_END}`, rest: '' };
  }
  const relatedStart = inner.indexOf('<div class="related-matches-wrapper">');
  const cut = inner.indexOf(DOC_CARD_END, HEAD_BUDGET_BYTES);
  if (cut === -1 || (relatedStart !== -1 && cut >= relatedStart)) {
    return { head: `${LIST_START}${inner}${LIST_END}`, rest: '' };
  }
  const splitAt = cut + DOC_CARD_END.length;
  return {
    head: `${LIST_START}${inner.slice(0, splitAt)}${LIST_END}`,
    rest: inner.slice(splitAt),
  };
}

export async function getDocModel(kind: DocKind, rawId: string | null): Promise<SplitDocModel> {
  const docs = await getMetaDocs();
  const state = getDocPagesState();
  if (docs !== state.cacheDocs) {
    state.rootModelCache.clear();
    state.queryModelCache.clear();
    state.cachedQueryRestBytes = 0;
    state.cacheDocs = docs;
  }
  const id = normalizeDocId(rawId);
  const isRoot = id === null;
  const key = `${kind}|${id ?? ''}`;
  const targetCache = isRoot ? state.rootModelCache : state.queryModelCache;
  const hit = targetCache.get(key);
  if (hit) {
    if (!isRoot) {
      state.queryModelCache.delete(key);
      state.queryModelCache.set(key, hit);
    }
    return hit;
  }

  const model = buildModel(docs, kind, id);
  let result: SplitDocModel;
  if (model.buildDeferredRelatedHtml || model.deferredRelatedHtml) {
    const builder = model.buildDeferredRelatedHtml;
    result = {
      ...model,
      contentHtml: '',
      deferredRelatedHtml: undefined,
      buildDeferredRelatedHtml: undefined,
      preSplitHeadHtml: undefined,
      preSplitHasRest: undefined,
      preSplitBuildRestHtml: undefined,
      headHtml: model.preSplitHeadHtml ?? model.contentHtml,
      restHtml: model.deferredRelatedHtml ?? '',
      hasRest: true,
      restIsRelated: true,
      restEstFeatures: '',
      restEstExtraPx: 0,
    };
    if (builder && !result.restHtml) state.restBuilders.set(result, builder);
  } else if (model.preSplitHeadHtml !== undefined) {
    const builder = model.preSplitBuildRestHtml;
    const hasRest = Boolean(model.preSplitHasRest);
    result = {
      ...model,
      contentHtml: '',
      deferredRelatedHtml: undefined,
      buildDeferredRelatedHtml: undefined,
      preSplitHeadHtml: undefined,
      preSplitHasRest: undefined,
      preSplitBuildRestHtml: undefined,
      headHtml: model.preSplitHeadHtml,
      restHtml: '',
      hasRest,
      restIsRelated: false,
      restEstFeatures: model.preSplitRestFeatures ?? '0,0,0,0',
      restEstExtraPx: model.preSplitRestExtraPx ?? 0,
    };
    if (builder && hasRest) state.restBuilders.set(result, builder);
  } else {
    const { head, rest } = splitContent(model.contentHtml);
    const restEst = estimateRest(rest);
    result = {
      ...model,
      contentHtml: '',
      deferredRelatedHtml: undefined,
      buildDeferredRelatedHtml: undefined,
      headHtml: head,
      restHtml: rest,
      hasRest: Boolean(rest),
      restIsRelated: false,
      restEstFeatures: restEst.features,
      restEstExtraPx: restEst.extraPx,
    };
  }

  if (isRoot) {
    state.rootModels.add(result);
    state.rootModelCache.set(key, result);
  } else if (result.restHtml.length <= MAX_CACHED_QUERY_REST_ITEM_BYTES) {
    if (result.restHtml) {
      state.cachedQueryRestBytes += result.restHtml.length;
    }
    state.queryModelKeys.set(result, key);
    state.queryModelCache.set(key, result);
    evictQueryCacheIfNeeded();
  }
  return result;
}

export function restUrlFor(kind: DocKind, id: string | null, version: string): string {
  const params = new URLSearchParams({ kind, v: version, f: REST_FORMAT });
  const normalized = normalizeDocId(id);
  if (normalized) params.set('id', normalized);
  return `/api/doc-rest?${params.toString()}`;
}

export const loadDocPage = cache(async (kind: DocKind, rawId: string | null) => {
  const id = normalizeDocId(rawId);
  const [model, docs] = await Promise.all([getDocModel(kind, id), getMetaDocs()]);
  const version = metaVersionFor(docs);
  const restUrl = model.hasRest ? restUrlFor(kind, id, version) : null;
  return { model, restUrl };
});

const INLINE_GUIDE_URL_RE =
  /https?:\/\/(?:guide\.denizenscript\.com|denizenm-guide\.middlexen\.dev|denizenm-guide\.vercel\.app)(?:[^\s<>)"']*)/gi;

export function cleanPlainSummary(raw: string | undefined, maxLen = 220): string {
  if (!raw) return '';
  const guideBase = defaultGuideUrl();
  const cleaned = stripMetaLinksToText(raw.replace(/\r/g, ''))
    .replace(INLINE_GUIDE_URL_RE, (matched) => {
      const trimmed = matched.replace(/[.,;:!?]+$/, '');
      const trailing = matched.slice(trimmed.length);
      return (rewriteGuideHref(trimmed, guideBase) || trimmed) + trailing;
    })
    .replace(/<\/?code>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen - 1).trimEnd() + '…';
}

/**
 * `canonicalPath` tells search engines which URL is the real one (the same page is reachable as /docs/..., with
 * different casing or encodings, and on preview domains). Pages that are only search results get `noindex`.
 */
function makeRichMeta(title: string, description: string, canonicalPath: string | null, indexable = true): Metadata {
  return {
    title,
    description,
    ...(canonicalPath ? { alternates: { canonical: canonicalPath } } : {}),
    ...(indexable ? {} : { robots: { index: false, follow: true } }),
    openGraph: {
      title,
      description,
      siteName: 'DenizenM Meta Documentation',
      type: 'article',
    },
    twitter: {
      card: 'summary',
      title,
      description,
    },
  };
}

export async function buildDocPageMetadata(
  kind: DocKind,
  rawId: string | null,
  sectionLabel: string
): Promise<Metadata> {
  const docs = await getMetaDocs();
  const lookup = getDocsLookup(docs);
  const id = normalizeDocId(rawId);
  const clean = id ? id.toLowerCase() : '';

  if (!clean) {
    const countMap: Record<DocKind, number> = {
      Commands: lookup.commands.length,
      Tags: lookup.tags.length,
      Events: lookup.events.length,
      Mechanisms: lookup.mechanisms.length,
      Actions: lookup.actions.length,
      Languages: lookup.languages.length,
      ObjectTypes: lookup.objectTypes.length,
      Search: docs.allObjects.length,
    };
    const count = countMap[kind];
    const title = `${sectionLabel} | DenizenM Meta Documentation`;
    const desc =
      kind === 'Search'
        ? `Search across all ${count.toLocaleString('en-US')} DenizenM commands, tags, events, mechanisms, actions, languages, and object types.`
        : `Browse all ${count.toLocaleString('en-US')} DenizenM ${sectionLabel.toLowerCase()} with syntax, async safety details, and script examples.`;
    return makeRichMeta(title, desc, `/Docs/${kind}`, kind !== 'Search');
  }

  if (kind === 'Commands') {
    const cmdKey = normalizeScriptQuery(clean).strippedCmd;
    const cmd = ownGet(docs.commands, cmdKey);
    if (cmd) {
      const asyncInfo = getCommandAsyncStatus(cmd.name);
      const asyncLabel = asyncInfo.runsAsync
        ? 'Runs Off-Thread'
        : asyncInfo.deferrable
        ? 'Deferrable'
        : 'Main Thread';
      const title = `-${cmd.name} • Command (${asyncLabel}) | DenizenM Meta`;
      const desc = cleanPlainSummary(
        `${cmd.short || cmd.description}${cmd.syntax ? ` — Syntax: ${cmd.syntax}` : ''}`
      );
      return makeRichMeta(title, desc || `DenizenM command '${cmd.name}' documentation.`, hrefForSuggestion('Command', cmd.cleanName));
    }
  } else if (kind === 'Tags') {
    const tagKey = cleanTag(clean).trim();
    let tag = tagKey
      ? ownGet(docs.tags, tagKey) || lookup.tagByUntagged.get(tagKey)
      : undefined;
    if (!tag && tagKey.includes('.')) {
      const targets = expandInheritedQueries(tagKey);
      tag = targets.map((t) => ownGet(docs.tags, t)).find(Boolean);
    }
    if (tag) {
      const asyncInfo = getTagAsyncStatus(tag.cleanedName || tag.cleanName, tag.beforeDot, tag.afterDotCleaned, tag.sourceFile);
      const asyncLabel = asyncInfo.status === 'safe' ? 'Async-Safe' : asyncInfo.status === 'unverified' ? 'Off-Thread, Unverified' : 'Main Thread';
      const ret = tag.returns ? ` → ${tag.returns}` : '';
      const title = `${tag.tagFull}${ret} (${asyncLabel}) | DenizenM Meta`;
      const desc = cleanPlainSummary(tag.description);
      return makeRichMeta(title, desc || `DenizenM tag ${tag.tagFull} documentation.`, hrefForSuggestion('Tag', tag.cleanName));
    }
  } else if (kind === 'Mechanisms') {
    const mech = findExactMechanism(docs, lookup, clean);
    if (mech) {
      const inputPart = mech.input ? ` (${mech.input})` : '';
      const title = `${mech.fullName}${inputPart} • Mechanism | DenizenM Meta`;
      const desc = cleanPlainSummary(mech.description);
      return makeRichMeta(title, desc || `DenizenM mechanism ${mech.fullName} documentation.`, hrefForSuggestion('Mechanism', mech.cleanName));
    }
  } else if (kind === 'Events') {
    const evt = findExactEvent(docs, lookup, clean);
    if (evt) {
      const title = `on ${evt.cleanName} • Event | DenizenM Meta`;
      const desc = cleanPlainSummary(
        `${evt.triggers}${evt.cancellable ? ' (Cancellable)' : ''}`
      );
      return makeRichMeta(title, desc || `DenizenM event '${evt.cleanName}' documentation.`, hrefForSuggestion('Event', evt.cleanName));
    }
  } else if (kind === 'ObjectTypes') {
    const ot = findExactObjectType(docs, clean);
    if (ot) {
      const otAsync = getObjectTypeAsyncStatus(ot.typeName || ot.cleanName, ot.sourceFile);
      const asyncLabel = otAsync.isFullSafe
        ? otAsync.mainThreadExceptions?.length
          ? `Async-Safe, ${otAsync.mainThreadExceptions.length} main-thread ${otAsync.mainThreadExceptions.length === 1 ? 'tag' : 'tags'}`
          : 'Fully Async-Safe'
        : otAsync.isPartial
        ? `Partial Async-Safe`
        : otAsync.isUnverified
        ? 'Off-Thread, Unverified'
        : 'Main Thread Only';
      const prefixLabel = ot.prefix && ot.prefix !== 'none' ? ` (${ot.prefix}@)` : '';
      const title = `${ot.name}${prefixLabel} • ObjectType (${asyncLabel}) | DenizenM Meta`;
      const desc = cleanPlainSummary(ot.description);
      return makeRichMeta(title, desc || `DenizenM object type ${ot.name} documentation.`, hrefForSuggestion('ObjectType', ot.cleanName));
    }
  } else if (kind === 'Languages') {
    const lang = ownGet(docs.languages, clean);
    if (lang) {
      const title = `${lang.name} • Language Guide | DenizenM Meta`;
      const desc = cleanPlainSummary(lang.description);
      return makeRichMeta(title, desc || `DenizenM language explanation: ${lang.name}.`, hrefForSuggestion('Language', lang.cleanName));
    }
  } else if (kind === 'Actions') {
    const act = findExactAction(docs, lookup, clean);
    if (act) {
      const title = `${act.name} • NPC Action | DenizenM Meta`;
      const desc = cleanPlainSummary(act.triggers);
      return makeRichMeta(title, desc || `DenizenM NPC action '${act.name}' documentation.`, hrefForSuggestion('Action', act.cleanName));
    }
  }

  const fallbackTitle = `Search '${id}' | ${sectionLabel} | DenizenM Meta Documentation`;
  const fallbackDesc = `${sectionLabel} matching '${id}' in DenizenM Meta Documentation.`;
  // Not an exact entry: a search-results page. Keep it out of the index; the entries themselves are in the sitemap.
  return makeRichMeta(fallbackTitle, fallbackDesc, null, false);
}
