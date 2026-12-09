import crypto from 'node:crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import {
  AnyMetaObject,
  AsyncFilterCounts,
  BaseMetaObject,
  DocViewModel,
  MetaDocsData,
  MetaEventObject,
  MetaObjectTypeObject,
  MetaTagObject,
  PluginFilterOption,
} from './types';
import {
  enhanceDocCardHtml,
  getMatchQuality,
  hydrateMetaDocs,
  loadAllMetaDocs,
  serializeMetaDocs,
  DEFAULT_SOURCES,
} from './meta-loader';
import {
  getCommandAsyncStatus,
  getObjectTypeAsyncStatus,
  getTagAsyncStatus,
  setAsyncSafetyData,
} from './async-safety';
import { matchEventPatternPrepared, prepareEventQuery } from './meta-data';
import { expandInheritedQueries, normalizeScriptQuery, setObjectInheritance } from './object-inheritance';
import { buildSuggestionsFromDocs, serializeSuggestions } from './suggestions';
import { buildChangelog, buildMetaIndex, loadPreviousState } from './changelog';
import { invalidateMetaStatusCache } from './meta-status';
import { escapeForHTML, escapeHtmlAttr } from './util';
import { estimateCardFeatures, featuresStyle, type HeightFeatures } from './card-height';

export const SEARCH_QUALITY_NAMES = [
  'Not Matched', // 0
  'Just Barely Matched', // 1
  'Backup Match', // 2
  'Semi-Decent Match', // 3
  'Decent Match', // 4
  'Semi-Strong Match', // 5
  'Strong Match', // 6
  'Partial Synonym Match', // 7
  'Perfect Synonym Match', // 8
  'Partial Name Match', // 9
  'Perfect Name Match', // 10
];

interface CachedFilterMeta {
  plugin: { slug: string; label: string };
  asyncTokens: string | null;
  features: HeightFeatures;
}

interface MetaStoreState {
  globalMetaDocs: MetaDocsData | null;
  initLoadPromise: Promise<MetaDocsData> | null;
  activeReloadPromise: Promise<MetaDocsData> | null;
  lastReloadAt: number;
  filterMetaCache: WeakMap<AnyMetaObject, CachedFilterMeta>;
  wrappedCardCache: WeakMap<AnyMetaObject, string>;
  untaggedCleanCache: WeakMap<AnyMetaObject, string>;
}

// Kept on globalThis so Route Handlers (`chunks/`) and App Router SSR pages (`chunks/ssr/`)
// share a single MetaDocsData instance, WeakMap card/filter caches, and atomic live reloads.
const META_STORE_KEY = Symbol.for('denizenm.metaStore');
type GlobalWithMetaStore = typeof globalThis & { [META_STORE_KEY]?: MetaStoreState };

function getStoreState(): MetaStoreState {
  const g = globalThis as GlobalWithMetaStore;
  if (!g[META_STORE_KEY]) {
    g[META_STORE_KEY] = {
      globalMetaDocs: null,
      initLoadPromise: null,
      activeReloadPromise: null,
      lastReloadAt: 0,
      filterMetaCache: new WeakMap<AnyMetaObject, CachedFilterMeta>(),
      wrappedCardCache: new WeakMap<AnyMetaObject, string>(),
      untaggedCleanCache: new WeakMap<AnyMetaObject, string>(),
    };
  }
  return g[META_STORE_KEY]!;
}

const CACHE_FILE = path.join(process.cwd(), 'cache', 'meta-docs.json');
const DATA_DIR = path.join(process.cwd(), 'public', 'data');
const PRESET_FILE = path.join(DATA_DIR, 'denizen-meta.json');
const SUGGESTIONS_FILE = path.join(DATA_DIR, 'search-suggestions.json');
const META_INDEX_FILE = path.join(DATA_DIR, 'meta-index.json');
const CHANGELOG_FILE = path.join(DATA_DIR, 'changelog.json');

export function isReloadInFlight(): boolean {
  return getStoreState().activeReloadPromise !== null;
}

export function getLastReloadAt(): number {
  return getStoreState().lastReloadAt;
}

async function statMtime(filePath: string): Promise<number> {
  try {
    const st = await fsp.stat(filePath);
    return st.mtimeMs;
  } catch {
    return 0;
  }
}

async function writeAtomic(filePath: string, data: string, mode = 0o644): Promise<void> {
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fsp.writeFile(tmpPath, data, { mode });
    await fsp.chmod(tmpPath, mode);
    await fsp.rename(tmpPath, filePath);
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function fetchParseAndPersist(forceReload: boolean): Promise<MetaDocsData> {
  const store = getStoreState();
  const prevDocs = store.globalMetaDocs;
  const isVercel = Boolean(process.env.VERCEL);
  let rawDocs: MetaDocsData;
  let suggestionsStr: string;
  let jsonStr: string;
  let metaIndex: ReturnType<typeof buildMetaIndex> | null = null;

  try {
    rawDocs = await loadAllMetaDocs(DEFAULT_SOURCES, forceReload, { failOnPartialError: forceReload });

    const partialFailureOnReload = forceReload && DEFAULT_SOURCES.length > 0 && rawDocs.loadErrors.length > 0;
    const totalFailure =
      rawDocs.allObjects.length === 0 || (DEFAULT_SOURCES.length > 0 && rawDocs.loadErrors.length >= DEFAULT_SOURCES.length);
    if (totalFailure || partialFailureOnReload) {
      throw new Error(
        partialFailureOnReload
          ? `Partial upstream load failure (${rawDocs.loadErrors.join('; ')}); keeping existing dataset.`
          : 'Failed to load meta documentation from upstream sources; keeping existing dataset.'
      );
    }

    // Build all artifacts that need build-only fields (rawValues) and the new asyncSafety/objectInheritance
    // globals synchronously before restoring prevDocs globals for the async I/O phase below.
    suggestionsStr = serializeSuggestions(buildSuggestionsFromDocs(rawDocs));
    jsonStr = serializeMetaDocs(rawDocs);
    if (fs.existsSync(DATA_DIR)) {
      metaIndex = buildMetaIndex(rawDocs);
    }
  } finally {
    // Restore live globals while prevDocs is still active so concurrent visitors never see half-swapped
    // asyncSafety / objectInheritance during buildChangelog() network I/O or on any error path.
    if (prevDocs) {
      setAsyncSafetyData(prevDocs.asyncSafety);
      setObjectInheritance(prevDocs.objectTypes);
    }
  }

  let metaIndexStr: string | null = null;
  let changelogStr: string | null = null;
  if (metaIndex) {
    try {
      const prev = await loadPreviousState(DATA_DIR, { localOnly: !isVercel });
      const { changelog } = await buildChangelog(rawDocs, metaIndex, prev);
      metaIndexStr = JSON.stringify(metaIndex);
      changelogStr = JSON.stringify(changelog);
    } catch (err) {
      console.warn('Could not rebuild meta-index/changelog during reload:', err);
      if (forceReload && !isVercel) {
        throw new Error(`Failed to rebuild meta-index/changelog during reload: ${(err as Error)?.message || err}`);
      }
    }
  }

  // Persist atomically without blocking the event loop; write changelog.json + cache/meta-docs.json LAST
  // as the commit point and ONLY if all sibling public/data artifacts persisted cleanly.
  const persistErrors: string[] = [];

  if (fs.existsSync(DATA_DIR)) {
    const dataWrites: Array<Promise<void>> = [
      writeAtomic(PRESET_FILE, jsonStr, 0o644).catch((err) => {
        const msg = `denizen-meta.json: ${err?.message || err}`;
        console.warn('Could not write', msg);
        persistErrors.push(msg);
      }),
      writeAtomic(SUGGESTIONS_FILE, suggestionsStr, 0o644).catch((err) => {
        const msg = `search-suggestions.json: ${err?.message || err}`;
        console.warn('Could not write', msg);
        persistErrors.push(msg);
      }),
    ];
    if (metaIndexStr) {
      dataWrites.push(
        writeAtomic(META_INDEX_FILE, metaIndexStr, 0o644).catch((err) => {
          const msg = `meta-index.json: ${err?.message || err}`;
          console.warn('Could not write', msg);
          persistErrors.push(msg);
        })
      );
    }
    await Promise.all(dataWrites);

    if (persistErrors.length === 0 && changelogStr) {
      await writeAtomic(CHANGELOG_FILE, changelogStr, 0o644).catch((err) => {
        const msg = `changelog.json: ${err?.message || err}`;
        console.warn('Could not write', msg);
        persistErrors.push(msg);
      });
    }

    if (persistErrors.length > 0 && forceReload && !isVercel) {
      throw new Error(`Failed to persist updated meta data (${persistErrors.join('; ')}); keeping existing dataset.`);
    }
  }

  if (persistErrors.length === 0) {
    await fsp.mkdir(path.dirname(CACHE_FILE), { recursive: true }).catch(() => {});
    await writeAtomic(CACHE_FILE, jsonStr, 0o600).catch((err) => {
      console.warn('Could not write CACHE_FILE (read-only fs on serverless is expected):', err?.message || err);
    });
  }

  // Atomically rehydrate slim docs (updating asyncSafety + objectInheritance globals synchronously)
  // and swap globalMetaDocs with zero awaits in between.
  const parsedSlim = JSON.parse(jsonStr);
  const slimDocs = hydrateMetaDocs(parsedSlim);
  store.globalMetaDocs = slimDocs;
  invalidateMetaStatusCache();
  if (forceReload) {
    store.lastReloadAt = Date.now();
  }
  return slimDocs;
}

export async function getMetaDocs(forceReload = false): Promise<MetaDocsData> {
  if (forceReload) {
    return reloadMetaDocs();
  }

  const store = getStoreState();

  // Fast in-memory path: zero filesystem syscalls per request once loaded.
  if (store.globalMetaDocs) {
    return store.globalMetaDocs;
  }

  if (store.initLoadPromise) {
    return store.initLoadPromise;
  }

  const task = (async (): Promise<MetaDocsData> => {
    const [presetMtime, cacheMtime] = await Promise.all([
      statMtime(PRESET_FILE),
      statMtime(CACHE_FILE),
    ]);
    const candidates: string[] = [];
    if (cacheMtime > presetMtime && cacheMtime > 0) {
      candidates.push(CACHE_FILE);
      if (presetMtime > 0) candidates.push(PRESET_FILE);
    } else if (presetMtime > 0) {
      candidates.push(PRESET_FILE);
      if (cacheMtime > 0) candidates.push(CACHE_FILE);
    }

    for (const candidate of candidates) {
      try {
        const rawStr = await fsp.readFile(candidate, 'utf8');
        const hydrated = hydrateMetaDocs(JSON.parse(rawStr));
        store.globalMetaDocs = hydrated;
        return hydrated;
      } catch (e) {
        console.error(`Failed to read meta docs file (${candidate}):`, e);
      }
    }

    // Vercel serverless CDN fallback if local file wasn't traced onto disk
    if (process.env.VERCEL || process.env.VERCEL_URL || process.env.NEXT_PUBLIC_VERCEL_URL) {
      const host =
        process.env.VERCEL_PROJECT_PRODUCTION_URL ||
        process.env.VERCEL_URL ||
        process.env.NEXT_PUBLIC_VERCEL_URL ||
        'denizenm-meta.vercel.app';
      const cdnUrl = host.startsWith('http')
        ? `${host}/data/denizen-meta.json`
        : `https://${host}/data/denizen-meta.json`;
      try {
        const res = await fetch(cdnUrl, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
        if (res.ok) {
          const hydrated = hydrateMetaDocs(await res.json());
          store.globalMetaDocs = hydrated;
          return hydrated;
        }
      } catch (cdnErr) {
        console.warn('CDN fetch fallback error:', cdnErr);
      }
    }

    return fetchParseAndPersist(false);
  })();

  store.initLoadPromise = task;
  try {
    return await task;
  } finally {
    if (store.initLoadPromise === task) {
      store.initLoadPromise = null;
    }
  }
}

export async function reloadMetaDocs(): Promise<MetaDocsData> {
  const store = getStoreState();
  if (store.activeReloadPromise) {
    return store.activeReloadPromise;
  }

  const task = (async (): Promise<MetaDocsData> => {
    // Wait for any in-flight cold-start load first so it cannot overwrite the reload result.
    if (store.initLoadPromise) {
      await store.initLoadPromise.catch(() => {});
    }
    return fetchParseAndPersist(true);
  })();

  store.activeReloadPromise = task;
  try {
    return await task;
  } finally {
    if (store.activeReloadPromise === task) {
      store.activeReloadPromise = null;
    }
  }
}

export function sortMetaObjects<T extends BaseMetaObject>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const aPlugin = a.plugin ? 1 : 0;
    const bPlugin = b.plugin ? 1 : 0;
    if (aPlugin !== bPlugin) return aPlugin - bPlugin;

    const aWarn = a.warnings ? a.warnings.length : 0;
    const bWarn = b.warnings ? b.warnings.length : 0;
    if (aWarn !== bWarn) return aWarn - bWarn;

    const aGroup = a.group || '';
    const bGroup = b.group || '';
    if (aGroup !== bGroup) {
      if (!aGroup) return -1;
      if (!bGroup) return 1;
      const grpCmp = aGroup.localeCompare(bGroup);
      if (grpCmp !== 0) return grpCmp;
    }

    return a.cleanName.localeCompare(b.cleanName);
  });
}

export function getPluginBucket(pluginRaw?: string, sourceFile?: string): { slug: string; label: string } {
  if (!pluginRaw || !pluginRaw.trim()) {
    // Some addon entries leave out `@plugin`; the repository they come from still tells where they belong.
    const src = (sourceFile || '').toLowerCase();
    if (src.includes('github.com/denizenscript/depenizen/')) return { slug: 'depenizen', label: 'Depenizen' };
    if (src.includes('github.com/denizenscript/ddiscordbot/')) return { slug: 'ddiscordbot', label: 'dDiscordBot' };
    return { slug: 'core', label: 'Core' };
  }
  const low = pluginRaw.toLowerCase();
  if (low.includes('depenizen')) return { slug: 'depenizen', label: 'Depenizen' };
  if (low.includes('ddiscordbot')) return { slug: 'ddiscordbot', label: 'dDiscordBot' };
  if (low.includes('citizens')) return { slug: 'citizens', label: 'Citizens' };
  if (low.includes('vault')) return { slug: 'vault', label: 'Vault' };
  return { slug: 'other', label: 'Other Addons' };
}

export function getAsyncTokens(obj: AnyMetaObject): string | null {
  if (obj.type === 'Command') {
    const info = getCommandAsyncStatus(obj.name);
    if (info.runsAsync && info.deferrable) return 'safe defer';
    if (info.runsAsync) return 'safe';
    if (info.deferrable) return 'defer';
    return 'main';
  }
  if (obj.type === 'Tag') {
    const tag = obj as MetaTagObject;
    const info = getTagAsyncStatus(tag.cleanedName || tag.cleanName, tag.beforeDot, tag.afterDotCleaned, tag.sourceFile);
    return info.status;
  }
  if (obj.type === 'ObjectType') {
    const ot = obj as MetaObjectTypeObject;
    const info = getObjectTypeAsyncStatus(ot.typeName || ot.cleanName, ot.sourceFile);
    if (info.isFullSafe) return 'safe';
    if (info.isPartial) return 'defer';
    if (info.isUnverified) return 'unverified';
    return 'main';
  }
  return null;
}

/** Marks the end of one entry; also used as the safe place to split a page into chunks. */
export const DOC_CARD_END = '</table></div>';
/** Size of server-rendered HTML before the rest is deferred to the client. */
export const HEAD_BUDGET_BYTES = 120_000;

function getUntaggedCleanName(obj: AnyMetaObject): string {
  const { untaggedCleanCache } = getStoreState();
  let cached = untaggedCleanCache.get(obj);
  if (cached === undefined) {
    cached = obj.cleanName.includes('tag.') ? obj.cleanName.replace(/tag\./g, '.') : obj.cleanName;
    untaggedCleanCache.set(obj, cached);
  }
  return cached;
}

function getFilterMeta(obj: AnyMetaObject): CachedFilterMeta {
  const { filterMetaCache } = getStoreState();
  let meta = filterMetaCache.get(obj);
  if (meta === undefined) {
    const plugin = getPluginBucket(obj.plugin, obj.sourceFile);
    const asyncTokens = getAsyncTokens(obj);
    let features = obj.cardFeatures;
    if (features === undefined) {
      const enhanced = obj.htmlContent.includes('doc-card-actions')
        ? obj.htmlContent
        : enhanceDocCardHtml(obj.htmlContent);
      features = estimateCardFeatures(enhanced);
    }
    meta = { plugin, asyncTokens, features };
    filterMetaCache.set(obj, meta);
  }
  return meta;
}

export function wrapDocCard(obj: AnyMetaObject): string {
  const { wrappedCardCache } = getStoreState();
  let wrapped = wrappedCardCache.get(obj);
  if (wrapped === undefined) {
    const { plugin, asyncTokens, features } = getFilterMeta(obj);
    const enhanced = obj.htmlContent.includes('doc-card-actions')
      ? obj.htmlContent
      : enhanceDocCardHtml(obj.htmlContent);
    const asyncAttr = asyncTokens ? ` data-async="${asyncTokens}"` : '';
    wrapped = `<div class="doc-card"${asyncAttr} data-plugin="${plugin.slug}" style="${featuresStyle(features)}">${enhanced}</div>`;
    wrappedCardCache.set(obj, wrapped);
  }
  return wrapped;
}

function summarizeFilters(items: AnyMetaObject[]): {
  asyncCounts?: AsyncFilterCounts;
  pluginOptions?: PluginFilterOption[];
} {
  let hasAsync = false;
  const asyncCounts: AsyncFilterCounts = { safe: 0, defer: 0, main: 0, unverified: 0 };
  const pluginMap = new Map<string, PluginFilterOption>();

  for (let i = 0; i < items.length; i++) {
    const { asyncTokens: tokens, plugin: bucket } = getFilterMeta(items[i]);
    if (tokens) {
      hasAsync = true;
      if (tokens === 'safe') asyncCounts.safe++;
      else if (tokens === 'defer') asyncCounts.defer++;
      else if (tokens === 'safe defer') {
        asyncCounts.safe++;
        asyncCounts.defer++;
      } else if (tokens === 'main') asyncCounts.main++;
      else if (tokens === 'unverified') asyncCounts.unverified++;
    }
    let entry = pluginMap.get(bucket.slug);
    if (!entry) {
      entry = { slug: bucket.slug, label: bucket.label, count: 0 };
      pluginMap.set(bucket.slug, entry);
    }
    entry.count++;
  }

  const pluginOrder = ['core', 'depenizen', 'ddiscordbot', 'citizens', 'vault', 'other'];
  const pluginOptions = Array.from(pluginMap.values()).sort(
    (a, b) => pluginOrder.indexOf(a.slug) - pluginOrder.indexOf(b.slug)
  );

  return {
    asyncCounts: hasAsync ? asyncCounts : undefined,
    pluginOptions: pluginOptions.length > 1 ? pluginOptions : undefined,
  };
}

interface StreamSplitResult {
  headHtml: string;
  hasRest: boolean;
  buildRestHtml?: () => string;
  restFeatures: string;
  restExtraPx: number;
}

const WRAP_OVERHEAD_EST = 110;

function renderGroupedCardsSplit<T extends AnyMetaObject>(
  toDisplay: T[],
  categories: string[],
  allowSplit: boolean
): StreamSplitResult {
  const headParts: string[] = [];
  const restItems: Array<string | T> = [];
  let headBytes = 0;
  let restBytes = 0;
  let inRest = false;
  const restSum: [number, number, number, number] = [0, 0, 0, 0];
  let restExtraPx = 0;

  const pushHeader = (hdr: string) => {
    if (inRest) {
      restItems.push(hdr);
      restBytes += hdr.length + 1;
      restExtraPx += 64;
    } else {
      headParts.push(hdr);
      headBytes += hdr.length + 1;
    }
  };

  const pushCard = (obj: T) => {
    if (inRest) {
      restItems.push(obj);
      restBytes += obj.htmlContent.length + WRAP_OVERHEAD_EST;
      const features = obj.cardFeatures ?? getFilterMeta(obj).features;
      restSum[0] += features[0];
      restSum[1] += features[1];
      restSum[2] += features[2];
      restSum[3] += features[3];
      restExtraPx += 16;
    } else {
      const wrapped = wrapDocCard(obj);
      headParts.push(wrapped);
      headBytes += wrapped.length + 1;
      if (allowSplit && headBytes >= HEAD_BUDGET_BYTES) {
        inRest = true;
      }
    }
  };

  if (categories.length > 1) {
    const entryIds = new Set<string>();
    for (let i = 0; i < toDisplay.length; i++) {
      const cn = toDisplay[i].cleanName;
      entryIds.add(cn);
      entryIds.add(encodeURIComponent(cn));
    }
    const categoryAnchor = (cat: string) => {
      const low = cat.toLowerCase();
      const linkable = encodeURIComponent(low);
      return entryIds.has(linkable) || entryIds.has(low) ? `category-${linkable}` : linkable;
    };

    const isCollapsible = categories.length > 10;
    let chipsHtml = `<div class="categories_wrapper${isCollapsible ? ' categories_collapsible' : ''}">\n`;
    chipsHtml += `  <div class="categories_header"><span class="categories_title">Categories</span><span class="categories_badge">${categories.length}</span></div>\n`;
    chipsHtml += '  <div class="categories_container">\n';
    chipsHtml += categories
      .map((cat) => {
        const linkable = categoryAnchor(cat);
        const attrId = escapeHtmlAttr(linkable);
        return `    <a href="#${attrId}" data-category-chip="${attrId}" class="category_chip">${escapeForHTML(cat)}</a>`;
      })
      .join('\n');
    chipsHtml += '\n  </div>\n';
    if (isCollapsible) {
      chipsHtml += `  <button type="button" class="categories_toggle_btn" data-categories-toggle="1" aria-expanded="false">Show all ${categories.length} categories</button>\n`;
    }
    chipsHtml += '</div>';
    headParts.push(chipsHtml);
    headBytes += chipsHtml.length + 1;

    const byCategory = new Map<string, T[]>();
    for (let i = 0; i < toDisplay.length; i++) {
      const obj = toDisplay[i];
      const grp = obj.groupingString || '(ERROR MISSING GROUP)';
      let list = byCategory.get(grp);
      if (!list) byCategory.set(grp, (list = []));
      list.push(obj);
    }

    for (let c = 0; c < categories.length; c++) {
      const cat = categories[c];
      const linkable = categoryAnchor(cat);
      const attrId = escapeHtmlAttr(linkable);
      pushHeader(
        `<div class="category_header_block" data-category-header="${attrId}"><hr class="category_divider"><h4 class="category_title">Category: <a id="${attrId}" href="#${attrId}">${escapeForHTML(cat)}</a></h4></div>`
      );
      const catObjs = byCategory.get(cat) || [];
      const seenKeys = new Set<string>();
      for (let j = 0; j < catObjs.length; j++) {
        const obj = catObjs[j];
        if (seenKeys.has(obj.cleanName)) continue;
        seenKeys.add(obj.cleanName);
        pushCard(obj);
      }
    }
  } else {
    for (let i = 0; i < toDisplay.length; i++) {
      pushCard(toDisplay[i]);
    }
  }

  if (restItems.length === 0 || headBytes + restBytes <= HEAD_BUDGET_BYTES * 1.5) {
    if (restItems.length > 0) {
      for (let i = 0; i < restItems.length; i++) {
        const it = restItems[i];
        headParts.push(typeof it === 'string' ? it : wrapDocCard(it));
      }
    }
    return {
      headHtml: `<div class="doc-list">\n${headParts.join('\n')}\n</div>`,
      hasRest: false,
      restFeatures: '0,0,0,0',
      restExtraPx: 0,
    };
  }

  return {
    headHtml: `<div class="doc-list">\n${headParts.join('\n')}</div>`,
    hasRest: true,
    buildRestHtml: () => {
      const out = new Array<string>(restItems.length);
      for (let i = 0; i < restItems.length; i++) {
        const it = restItems[i];
        out[i] = typeof it === 'string' ? it : wrapDocCard(it);
      }
      return out.join('\n');
    },
    restFeatures: `${restSum[0]},${restSum[1]},${restSum[2]},${restSum[3]}`,
    restExtraPx,
  };
}

const MAX_SEARCH_WORDS = 16;

function splitBoundedWords(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const w of text.split(/\s+/)) {
    if (!w || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
    if (out.length >= MAX_SEARCH_WORDS) break;
  }
  if (out.length > 1) {
    out.sort((a, b) => b.length - a.length);
  }
  return out;
}

export function handleMetaPage<T extends AnyMetaObject>(
  objects: T[],
  search: string | null | undefined,
  extraResults?: (current: T[]) => T[] | null
): DocViewModel {
  // Objects from `docs.*` dictionaries are already pre-sorted at build/hydration time.
  const cleanSearch = search ? search.trim().toLowerCase() : null;

  let toDisplay: T[];
  let scored: Array<{ obj: T; quality: number }> | null = null;
  if (!cleanSearch) {
    toDisplay = objects;
  } else {
    const searchWords = splitBoundedWords(cleanSearch);
    scored = [];
    for (const o of objects) {
      const quality = getMatchQuality(o.searchHelper, cleanSearch, searchWords);
      if (quality > 0) scored.push({ obj: o, quality });
    }
    toDisplay = scored.filter((s) => s.quality > 6).map((s) => s.obj);
  }

  if (extraResults) {
    const extra = extraResults(toDisplay);
    if (extra && extra.length > 0) {
      const existing = new Set(toDisplay);
      const uniqueExtra = extra.filter((x) => !existing.has(x));
      if (uniqueExtra.length > 0) {
        toDisplay = [...uniqueExtra, ...toDisplay];
      }
    }
  }

  // Tiered quality fallback only when strict (> 6) + extraResults found nothing
  if (cleanSearch && toDisplay.length === 0 && scored && scored.length > 0) {
    const med = scored
      .filter((s) => s.quality > 4)
      .sort((a, b) => b.quality - a.quality)
      .map((s) => s.obj);
    if (med.length > 0) {
      toDisplay = med;
    } else {
      toDisplay = scored.sort((a, b) => b.quality - a.quality).map((s) => s.obj);
    }
  }

  let relatedMatches: T[] = [];
  if (cleanSearch && toDisplay.length > 1) {
    const inheritedExact = cleanSearch.includes('.') ? new Set(expandInheritedQueries(cleanSearch)) : null;
    const exactMatch = toDisplay.find((o) => {
      if (o.cleanName === cleanSearch) return true;
      if (inheritedExact && inheritedExact.has(o.cleanName)) return true;
      if (o.type === 'Tag' || o.type === 'Mechanism') {
        const untagged = getUntaggedCleanName(o);
        if (untagged === cleanSearch) return true;
        if (inheritedExact && inheritedExact.has(untagged)) return true;
      }
      return false;
    });
    if (exactMatch) {
      relatedMatches = toDisplay.filter((o) => o !== exactMatch);
      toDisplay = [exactMatch];
    }
  }

  const categories: string[] = [];
  const categorySet = new Set<string>();
  for (let i = 0; i < toDisplay.length; i++) {
    const grp = toDisplay[i].groupingString || '(ERROR MISSING GROUP)';
    if (!categorySet.has(grp)) {
      categorySet.add(grp);
      categories.push(grp);
    }
  }

  const filterSummary = toDisplay.length > 3 ? summarizeFilters(toDisplay) : {};

  if (relatedMatches.length > 0) {
    const baseCards = toDisplay.map((o) => wrapDocCard(o)).join('\n');
    const previewNames = relatedMatches
      .slice(0, 4)
      .map((m) => escapeForHTML(m.name))
      .join(', ');
    const moreSuffix = relatedMatches.length > 4 ? ', …' : '';
    let estRelatedBytes = 0;
    for (let i = 0; i < relatedMatches.length; i++) {
      estRelatedBytes += relatedMatches[i].htmlContent.length + WRAP_OVERHEAD_EST;
    }
    const shouldDeferRelated = estRelatedBytes > 40_000;
    let outText = `<div class="doc-list">\n${baseCards}\n<div class="related-matches-wrapper">\n`;
    outText += `  <button type="button" class="related-matches-toggle" data-related-toggle="true" data-related-count="${relatedMatches.length}" aria-expanded="false">`;
    outText += `<span>Showing exact match &bull; Show <strong>${relatedMatches.length}</strong> other matching ${relatedMatches.length === 1 ? 'entry' : 'entries'} (${previewNames}${moreSuffix})</span>`;
    outText += `</button>\n`;
    let buildDeferredRelatedHtml: (() => string) | undefined;
    if (shouldDeferRelated) {
      outText += `  <div class="related-matches-body" hidden data-related-deferred="1"></div>\n</div>\n</div>`;
      const relatedRef = relatedMatches;
      buildDeferredRelatedHtml = () => relatedRef.map((o) => wrapDocCard(o)).join('\n');
    } else {
      const relatedCardsHtml = relatedMatches.map((o) => wrapDocCard(o)).join('\n');
      outText += `  <div class="related-matches-body" hidden>\n${relatedCardsHtml}\n  </div>\n</div>\n</div>`;
    }
    return {
      isAll: !cleanSearch,
      currentlyShown: toDisplay.length,
      max: objects.length,
      contentHtml: outText,
      preSplitHeadHtml: outText,
      preSplitHasRest: false,
      preSplitRestFeatures: '0,0,0,0',
      preSplitRestExtraPx: 0,
      searchText: search || null,
      categories,
      relatedMatchesCount: relatedMatches.length,
      buildDeferredRelatedHtml,
      ...filterSummary,
    };
  }

  const split = renderGroupedCardsSplit(toDisplay, categories, true);

  return {
    isAll: !cleanSearch,
    currentlyShown: toDisplay.length,
    max: objects.length,
    contentHtml: '',
    preSplitHeadHtml: split.headHtml,
    preSplitHasRest: split.hasRest,
    preSplitBuildRestHtml: split.buildRestHtml,
    preSplitRestFeatures: split.restFeatures,
    preSplitRestExtraPx: split.restExtraPx,
    searchText: search || null,
    categories,
    ...filterSummary,
  };
}

export interface GlobalSearchMatch {
  quality: number;
  obj: AnyMetaObject;
}

/** Ranked matches across every entry type (shared by the Search page and /api/search). */
export function searchAllObjects(allObjects: AnyMetaObject[], query: string): GlobalSearchMatch[] {
  const q = query.trim();
  if (!q) return [];
  const searchLow = q.toLowerCase();
  const nq = normalizeScriptQuery(q);
  const primarySearch =
    nq.hasTagSyntax && nq.tagCleaned
      ? nq.tagCleaned
      : nq.hasEventSyntax && nq.strippedEvent
      ? nq.strippedEvent
      : nq.hasCmdSyntax && nq.strippedCmd
      ? nq.strippedCmd
      : nq.cleaned;

  const primaryWords = splitBoundedWords(primarySearch);
  const searchLowWords = primarySearch !== searchLow ? splitBoundedWords(searchLow) : primaryWords;
  // If searchLow strictly refines primarySearch (e.g. "on player breaks block" vs "player breaks block"),
  // any object scoring 0 on primarySearch is mathematically guaranteed to score 0 on searchLow as well.
  const needSearchLowFallback =
    primarySearch !== searchLow &&
    !(
      searchLow.includes(primarySearch) &&
      primaryWords.length <= 16 &&
      searchLowWords.length <= 16 &&
      primaryWords.every((pw) => searchLowWords.some((sw) => sw.includes(pw)))
    );
  const inheritedTargets = primarySearch.includes('.') ? expandInheritedQueries(primarySearch) : [];
  const inheritedSet = inheritedTargets.length > 0 ? new Set(inheritedTargets) : null;
  const preparedEventQuery = primarySearch.includes(' ') ? prepareEventQuery(primarySearch) : null;

  const matches: GlobalSearchMatch[] = [];

  for (let i = 0; i < allObjects.length; i++) {
    const obj = allObjects[i];
    let quality = getMatchQuality(obj.searchHelper, primarySearch, primaryWords);
    if (quality === 0 && needSearchLowFallback) {
      quality = getMatchQuality(obj.searchHelper, searchLow, searchLowWords);
    }

    if (quality < 10 && primarySearch.includes('.') && (obj.type === 'Tag' || obj.type === 'Mechanism')) {
      const untagged = getUntaggedCleanName(obj);
      if (untagged === primarySearch) {
        quality = 10;
      } else if (quality < 9 && untagged.startsWith(primarySearch)) {
        quality = 9;
      }
      if (quality < 9 && inheritedSet) {
        if (inheritedSet.has(obj.cleanName) || inheritedSet.has(untagged)) {
          quality = 9;
        } else if (quality < 8) {
          for (let t = 0; t < inheritedTargets.length; t++) {
            const target = inheritedTargets[t];
            if (obj.cleanName.startsWith(target) || untagged.startsWith(target)) {
              quality = 8;
              break;
            }
          }
        }
      }
    }

    if (quality < 8 && preparedEventQuery && obj.type === 'Event') {
      const evt = obj as MetaEventObject;
      for (let e = 0; e < evt.events.length; e++) {
        const pScore = matchEventPatternPrepared(evt.events[e], preparedEventQuery);
        if (pScore > quality) quality = pScore;
      }
    }

    if (quality > 0) {
      matches.push({ quality, obj });
    }
  }

  matches.sort((a, b) => {
    if (a.quality !== b.quality) {
      return b.quality - a.quality;
    }
    if (a.obj.type !== b.obj.type) {
      return a.obj.type < b.obj.type ? -1 : 1;
    }
    return a.obj.cleanName < b.obj.cleanName ? -1 : a.obj.cleanName > b.obj.cleanName ? 1 : 0;
  });

  return matches;
}

export function handleGlobalSearch(allObjects: AnyMetaObject[], query: string | null | undefined): DocViewModel {
  const q = (query || '').trim();
  if (!q) {
    return {
      isAll: false,
      currentlyShown: 0,
      max: allObjects.length,
      contentHtml: '<div class="doc-list"></div>',
      searchText: '',
      categories: [],
    };
  }

  const matches = searchAllObjects(allObjects, q);

  if (matches.length === 0) {
    const emptyHtml = `<div class="doc-list"><div class="my-8 px-6 py-8 rounded-xl bg-[var(--card-bg)] border border-[var(--table-border)] text-[var(--text-muted)] shadow-sm text-sm font-medium text-center max-w-md mx-auto">
      No documentation entries found matching &ldquo;<strong>${escapeForHTML(q)}</strong>&rdquo;.
    </div></div>`;
    return {
      isAll: false,
      currentlyShown: 0,
      max: allObjects.length,
      contentHtml: emptyHtml,
      preSplitHeadHtml: emptyHtml,
      preSplitHasRest: false,
      preSplitRestFeatures: '0,0,0,0',
      preSplitRestExtraPx: 0,
      searchText: q,
      categories: [],
    };
  }

  const headParts: string[] = [];
  const restItems: Array<string | AnyMetaObject> = [];
  let headBytes = 0;
  let restBytes = 0;
  let inRest = false;
  const restSum: [number, number, number, number] = [0, 0, 0, 0];
  let restExtraPx = 0;

  let lastQuality = -1;
  let lastType = '';
  const matchedObjs: AnyMetaObject[] = new Array(matches.length);

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    matchedObjs[i] = match.obj;
    if (match.quality !== lastQuality) {
      lastQuality = match.quality;
      lastType = '';
      const qualityName = SEARCH_QUALITY_NAMES[match.quality] || 'Matched';
      const qHdr = `<div class="category_header_block" data-category-header="q${match.quality}"><h4 class="category_title mt-4 mb-2">${qualityName} Results</h4></div>`;
      if (inRest) {
        restItems.push(qHdr);
        restBytes += qHdr.length;
        restExtraPx += 64;
      } else {
        headParts.push(qHdr);
        headBytes += qHdr.length;
      }
    }
    if (match.obj.type !== lastType) {
      lastType = match.obj.type;
      const tHdr = `<div class="category_header_block" data-category-header="q${match.quality}-${lastType}"><h4 class="category_title mt-3 mb-2">${lastType}</h4></div>`;
      if (inRest) {
        restItems.push(tHdr);
        restBytes += tHdr.length;
        restExtraPx += 64;
      } else {
        headParts.push(tHdr);
        headBytes += tHdr.length;
      }
    }
    if (inRest) {
      restItems.push(match.obj);
      restBytes += match.obj.htmlContent.length + WRAP_OVERHEAD_EST;
      const features = match.obj.cardFeatures ?? getFilterMeta(match.obj).features;
      restSum[0] += features[0];
      restSum[1] += features[1];
      restSum[2] += features[2];
      restSum[3] += features[3];
      restExtraPx += 16;
    } else {
      const wrapped = wrapDocCard(match.obj);
      headParts.push(wrapped);
      headBytes += wrapped.length;
      if (headBytes >= HEAD_BUDGET_BYTES) {
        inRest = true;
      }
    }
  }

  const filterSummary = matchedObjs.length > 3 ? summarizeFilters(matchedObjs) : {};
  const shouldSplit = restItems.length > 0 && headBytes + restBytes > HEAD_BUDGET_BYTES * 1.5;

  if (!shouldSplit && restItems.length > 0) {
    for (let i = 0; i < restItems.length; i++) {
      const it = restItems[i];
      headParts.push(typeof it === 'string' ? it : wrapDocCard(it));
    }
  }

  return {
    isAll: false,
    currentlyShown: matches.length,
    max: allObjects.length,
    contentHtml: '',
    preSplitHeadHtml: `<div class="doc-list">${headParts.join('')}</div>`,
    preSplitHasRest: shouldSplit,
    preSplitBuildRestHtml: shouldSplit
      ? () => {
          const out = new Array<string>(restItems.length);
          for (let i = 0; i < restItems.length; i++) {
            const it = restItems[i];
            out[i] = typeof it === 'string' ? it : wrapDocCard(it);
          }
          return out.join('');
        }
      : undefined,
    preSplitRestFeatures: shouldSplit ? `${restSum[0]},${restSum[1]},${restSum[2]},${restSum[3]}` : '0,0,0,0',
    preSplitRestExtraPx: shouldSplit ? restExtraPx : 0,
    searchText: q,
    categories: [],
    ...filterSummary,
  };
}
