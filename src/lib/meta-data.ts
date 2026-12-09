import fs from 'fs';
import path from 'path';
import { load } from 'js-yaml';
import { ownGet } from './util';

export interface ExtraDataSets {
  biomes: Set<string>;
  blocks: Set<string>;
  enchantments: Set<string>;
  effects: Set<string>;
  potion_effects: Set<string>;
  sounds: Set<string>;
  entities: Set<string>;
  potions: Set<string>;
  attributes: Set<string>;
  particles: Set<string>;
  items: Set<string>;
  gamerules: Set<string>;
  statistics: Set<string>;
  itemArray: string[];
  blockArray: string[];
  entityArray: string[];
}

interface MetaDataState {
  cachedExtraData: ExtraDataSets | null;
  parsedEventLineCache: Map<string, ParsedEventLine>;
  cachedEventValidators: Record<string, (word: string, precise: boolean) => number> | null;
}

// Kept on globalThis so Route Handlers and App Router SSR pages share minecraft.fds & compiled event lines.
const META_DATA_KEY = Symbol.for('denizenm.metaData');
type GlobalWithMetaData = typeof globalThis & { [META_DATA_KEY]?: MetaDataState };

function getMetaDataState(): MetaDataState {
  const g = globalThis as GlobalWithMetaData;
  if (!g[META_DATA_KEY]) {
    g[META_DATA_KEY] = {
      cachedExtraData: null,
      parsedEventLineCache: new Map<string, ParsedEventLine>(),
      cachedEventValidators: null,
    };
  }
  return g[META_DATA_KEY]!;
}

const SpecialEntityMatchables = new Set([
  'entity',
  'npc',
  'player',
  'living',
  'vehicle',
  'fish',
  'projectile',
  'hanging',
  'monster',
  'mob',
  'animal',
]);

const ItemCouldMatchPrefixes = new Set([
  'item_flagged',
  'vanilla_tagged',
  'item_enchanted',
  'material_flagged',
  'raw_exact',
]);

const InventoryMatchers = new Set([
  'inventory',
  'notable',
  'note',
  'npc',
  'player',
  'crafting',
  'enderchest',
  'workbench',
  'entity',
  'location',
  'generic',
  'chest',
  'dispenser',
  'dropper',
  'furnace',
  'workbench',
  'crafting',
  'enchanting',
  'brewing',
  'player',
  'creative',
  'merchant',
  'ender_chest',
  'anvil',
  'smithing',
  'beacon',
  'hopper',
  'shulker_box',
  'barrel',
  'blast_furnace',
  'lectern',
  'smoker',
  'loom',
  'cartography',
  'grindstone',
  'stonecutter',
  'composter',
]);

const SpecialEntityArray = Array.from(SpecialEntityMatchables);
const InventoryMatcherArray = Array.from(InventoryMatchers);

/** Deterministic PRNG (FNV-1a hash + Mulberry32) so generated examples are stable across builds. */
export function createSeededRng(seed: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomPick<T>(arr: T[], rng: () => number = Math.random): T {
  return arr[Math.floor(rng() * arr.length)];
}

/** Fast parser for simple `key:\n- item` lists like minecraft.fds; returns null on complex YAML so js-yaml handles it. */
function parseSimpleFdsLists(content: string): Record<string, string[]> | null {
  const out: Record<string, string[]> = {};
  let current: string[] | null = null;
  let pos = 0;
  const len = content.length;
  while (pos < len) {
    let end = content.indexOf('\n', pos);
    if (end === -1) end = len;
    let lineEnd = end;
    if (lineEnd > pos && content.charCodeAt(lineEnd - 1) === 13) lineEnd--;
    if (lineEnd > pos) {
      const first = content.charCodeAt(pos);
      if (first === 35 /* # */) {
        // comment line
      } else if (first === 45 /* - */ && pos + 1 < lineEnd && content.charCodeAt(pos + 1) === 32) {
        if (!current) return null;
        const val = content.slice(pos + 2, lineEnd).trim();
        if (!val || val.startsWith('"') || val.startsWith("'") || val.startsWith('[') || val.startsWith('{')) {
          return null;
        }
        current.push(val);
      } else if (content.charCodeAt(lineEnd - 1) === 58 /* : */ && first !== 32 && first !== 9) {
        const key = content.slice(pos, lineEnd - 1).trim();
        if (!key) return null;
        current = [];
        out[key.toLowerCase()] = current;
      } else {
        const trimmed = content.slice(pos, lineEnd).trim();
        if (trimmed) return null;
      }
    }
    pos = end + 1;
  }
  return out;
}

export function loadExtraData(): ExtraDataSets {
  const state = getMetaDataState();
  if (state.cachedExtraData) {
    return state.cachedExtraData;
  }

  const fdsPath = path.join(process.cwd(), 'public', 'data', 'minecraft.fds');
  let raw: Record<string, string[]> = {};
  try {
    if (fs.existsSync(fdsPath)) {
      const content = fs.readFileSync(fdsPath, 'utf8');
      raw = parseSimpleFdsLists(content) || ((load(content) as Record<string, string[]>) || {});
    }
  } catch (err) {
    console.error('Failed to load minecraft.fds:', err);
  }

  const getSet = (key: string): Set<string> => {
    const list = ownGet(raw, key.toLowerCase()) || [];
    return new Set(list.map((s) => String(s).toLowerCase()));
  };

  const biomes = getSet('biomes');
  const blocks = getSet('blocks');
  const enchantments = getSet('enchantments');
  const effects = getSet('effects');
  const potion_effects = getSet('potion_effects');
  const sounds = getSet('sounds');
  const entities = getSet('entities');
  const potions = getSet('potions');
  const attributes = getSet('attributes');
  const particles = getSet('particles');
  const items = getSet('items');
  const gamerules = getSet('gamerules');
  const statistics = getSet('statistics');

  const itemArray = Array.from(items);
  const blockArray = Array.from(blocks);
  const entityArray = Array.from(entities);

  state.cachedExtraData = {
    biomes,
    blocks,
    enchantments,
    effects,
    potion_effects,
    sounds,
    entities,
    potions,
    attributes,
    particles,
    items,
    gamerules,
    statistics,
    itemArray: itemArray.length > 0 ? itemArray : ['stone', 'diamond_sword'],
    blockArray: blockArray.length > 0 ? blockArray : ['stone', 'dirt'],
    entityArray: entityArray.length > 0 ? entityArray : ['zombie', 'skeleton'],
  };

  return state.cachedExtraData;
}

export function suggestExampleFor(type: string, data: ExtraDataSets, rng: () => number = Math.random): string {
  if (type.startsWith("'") && type.endsWith("'")) {
    return type.slice(1, -1);
  }
  if (rng() > 0.7) {
    return type;
  }
  switch (type.toLowerCase()) {
    case 'entity':
      return rng() > 0.5 ? randomPick(SpecialEntityArray, rng) : randomPick(data.entityArray, rng);
    case 'projectile':
      return randomPick(['projectile', 'arrow', 'snowball'], rng);
    case 'vehicle':
      return randomPick(['vehicle', 'minecart', 'horse'], rng);
    case 'item':
      return randomPick(data.itemArray, rng);
    case 'block':
      return randomPick(data.blockArray, rng);
    case 'material':
      return rng() > 0.5 ? randomPick(data.blockArray, rng) : randomPick(data.itemArray, rng);
    case 'area':
      return randomPick(['area', 'cuboid', 'polygon'], rng);
    case 'inventory':
      return randomPick(InventoryMatcherArray, rng);
    case 'world':
      return randomPick(['world', 'world_nether', 'world_the_end', 'space', 'survivalland'], rng);
    default:
      return type;
  }
}

export function createValidators(data: ExtraDataSets): Record<string, (word: string, precise: boolean) => number> {
  const matchEntity = (word: string, _precise: boolean) => {
    if (
      word.startsWith('entity_flagged:') ||
      word.startsWith('player_flagged:') ||
      word.startsWith('npc_flagged:') ||
      SpecialEntityMatchables.has(word) ||
      data.entities.has(word)
    ) {
      return 10;
    }
    if (data.blocks.has(word) || data.items.has(word)) {
      return 0;
    }
    return 1;
  };

  const matchItem = (word: string, _precise: boolean) => {
    if (word === 'block') return 0;
    const prefix = word.includes(':') ? word.slice(0, word.indexOf(':')) : word;
    if (ItemCouldMatchPrefixes.has(prefix) || word === 'item' || word === 'potion' || data.items.has(word)) {
      return 10;
    }
    if (data.blocks.has(word) || data.entities.has(word)) return 0;
    return 1;
  };

  const matchBlock = (word: string, _precise: boolean) => {
    if (word === 'item') return 0;
    if (
      word === 'material' ||
      word === 'block' ||
      word.startsWith('vanilla_tagged:') ||
      word.startsWith('material_flagged:') ||
      data.blocks.has(word)
    ) {
      return 10;
    }
    if (data.items.has(word) || data.entities.has(word)) return 0;
    return 1;
  };

  const matchMaterial = (word: string, precise: boolean) => {
    return Math.max(matchBlock(word, precise), matchItem(word, precise));
  };

  const matchInventory = (word: string, _precise: boolean) => {
    if (InventoryMatchers.has(word) || word.startsWith('inventory_flagged:')) {
      return 10;
    }
    if (data.blocks.has(word) || data.items.has(word) || data.entities.has(word)) return 0;
    return 1;
  };

  const matchArea = (word: string, _precise: boolean) => {
    if (
      word === 'area' ||
      word === 'cuboid' ||
      word === 'polygon' ||
      word === 'ellipsoid' ||
      word.startsWith('area_flagged:') ||
      word.startsWith('biome:')
    ) {
      return 10;
    }
    if (data.items.has(word) || data.blocks.has(word) || data.entities.has(word)) return 0;
    return 1;
  };

  const matchWorld = (_word: string, _precise: boolean) => 1;

  return {
    entity: matchEntity,
    projectile: matchEntity,
    hanging: matchEntity,
    vehicle: matchEntity,
    item: matchItem,
    inventory: matchInventory,
    block: matchBlock,
    material: matchMaterial,
    area: matchArea,
    world: matchWorld,
  };
}

interface ParsedEventToken {
  possessive: boolean;
  kind: 'placeholder' | 'literalPlaceholder' | 'pipe' | 'exact';
  value: string;
  pipeOptions?: string[];
}

interface ParsedEventSegment {
  optional: boolean;
  tokens: ParsedEventToken[];
}

interface ParsedEventLine {
  segments: ParsedEventSegment[];
  minTokens: number;
  maxTokens: number;
  maxSegToks: number;
  hasOptional: boolean;
  requiredExact: string[];
  requiredPipe: string[][];
}

export interface PreparedEventQuery {
  qWords: string[];
  qWordSet: Set<string>;
}

function getEventValidators() {
  const state = getMetaDataState();
  if (!state.cachedEventValidators) {
    state.cachedEventValidators = createValidators(loadExtraData());
  }
  return state.cachedEventValidators;
}

function compileEventToken(rawToken: string): ParsedEventToken {
  let cleanTok = rawToken;
  let possessive = false;
  if (cleanTok.endsWith("'s")) {
    possessive = true;
    cleanTok = cleanTok.slice(0, -2);
  }
  if (cleanTok.startsWith('<') && cleanTok.endsWith('>')) {
    const inner = cleanTok.slice(1, -1);
    if (inner.startsWith("'") && inner.endsWith("'")) {
      return { possessive, kind: 'literalPlaceholder', value: inner.slice(1, -1) };
    }
    return { possessive, kind: 'placeholder', value: inner };
  }
  if (cleanTok.includes('|')) {
    const opts = cleanTok.split('|').map((opt) => opt.replace(/[<>']/g, ''));
    return { possessive, kind: 'pipe', value: cleanTok, pipeOptions: opts };
  }
  return { possessive, kind: 'exact', value: cleanTok };
}

function parseEventLine(eventLine: string): ParsedEventLine {
  const { parsedEventLineCache } = getMetaDataState();
  const cached = parsedEventLineCache.get(eventLine);
  if (cached) return cached;

  const lineLow = eventLine.toLowerCase().trim();
  const cachedLow = lineLow !== eventLine ? parsedEventLineCache.get(lineLow) : undefined;
  if (cachedLow) {
    parsedEventLineCache.set(eventLine, cachedLow);
    return cachedLow;
  }

  const segments: ParsedEventSegment[] = [];
  let minTokens = 0;
  let maxTokens = 0;
  let maxSegToks = 1;
  let hasOptional = false;
  const requiredExact: string[] = [];
  const requiredPipe: string[][] = [];

  let i = 0;
  const n = lineLow.length;

  while (i < n) {
    while (i < n && lineLow[i] === ' ') i++;
    if (i >= n) break;

    if (lineLow[i] === '(') {
      let depth = 1;
      let j = i + 1;
      while (j < n && depth > 0) {
        if (lineLow[j] === '(') depth++;
        else if (lineLow[j] === ')') depth--;
        j++;
      }
      const inner = lineLow.slice(i + 1, j - (lineLow[j - 1] === ')' ? 1 : 0));
      const innerTokens = inner
        .replace(/[()]/g, '')
        .split(/\s+/)
        .filter(Boolean);
      if (innerTokens.length > 0) {
        const compiled = innerTokens.map(compileEventToken);
        segments.push({ optional: true, tokens: compiled });
        hasOptional = true;
        maxTokens += compiled.length;
        if (compiled.length > maxSegToks) maxSegToks = compiled.length;
      }
      i = j;
    } else {
      let j = i;
      while (j < n && lineLow[j] !== ' ' && lineLow[j] !== '(') j++;
      const tok = lineLow.slice(i, j).replace(/[()]/g, '');
      if (tok) {
        const compiled = compileEventToken(tok);
        segments.push({ optional: false, tokens: [compiled] });
        minTokens += 1;
        maxTokens += 1;
        if (compiled.kind === 'exact') {
          requiredExact.push(compiled.possessive ? compiled.value + "'s" : compiled.value);
        } else if (compiled.kind === 'pipe' && compiled.pipeOptions) {
          requiredPipe.push(
            compiled.possessive ? compiled.pipeOptions.map((o) => o + "'s") : compiled.pipeOptions
          );
        }
      }
      i = j;
    }
  }

  const parsed: ParsedEventLine = {
    segments,
    minTokens,
    maxTokens,
    maxSegToks,
    hasOptional,
    requiredExact,
    requiredPipe,
  };
  parsedEventLineCache.set(lineLow, parsed);
  if (lineLow !== eventLine) {
    parsedEventLineCache.set(eventLine, parsed);
  }
  return parsed;
}

function scoreCompiledToken(
  token: ParsedEventToken,
  qWord: string,
  validators: Record<string, (word: string, precise: boolean) => number>
): number {
  let cleanQ = qWord;
  if (token.possessive) {
    if (!cleanQ.endsWith("'s")) return 0;
    cleanQ = cleanQ.slice(0, -2);
  }

  switch (token.kind) {
    case 'exact':
      return token.value === cleanQ ? 10 : 0;
    case 'pipe': {
      const opts = token.pipeOptions!;
      for (let i = 0; i < opts.length; i++) {
        if (opts[i] === cleanQ) return 10;
      }
      return 0;
    }
    case 'literalPlaceholder':
      return token.value === cleanQ ? 10 : 1;
    case 'placeholder': {
      const validator = ownGet(validators, token.value);
      return validator ? validator(cleanQ, false) : 1;
    }
  }
}

/** Pre-parses a user event query once so scanning hundreds of event patterns avoids repeated regex/token work. */
export function prepareEventQuery(rawQuery: string): PreparedEventQuery | null {
  const cleaned = rawQuery
    .trim()
    .replace(/^(?:on|after)\s+/i, '')
    .replace(/:+$/, '')
    .trim()
    .toLowerCase();

  if (!cleaned) return null;

  // Strip event switches containing `:` (e.g. `flagged:vip`, `in:spawn`)
  const qWords = cleaned.split(/\s+/).filter((w) => w.length > 0 && !w.includes(':'));
  if (qWords.length < 2 || qWords.length > 64) return null;

  return { qWords, qWordSet: new Set(qWords) };
}

export function matchEventPatternPrepared(eventLine: string, prepared: PreparedEventQuery): number {
  const { qWords, qWordSet } = prepared;
  const parsed = parseEventLine(eventLine);
  const segLen = parsed.segments.length;
  if (segLen === 0) return 0;

  const qLen = qWords.length;
  if (qLen < parsed.minTokens || qLen > parsed.maxTokens) return 0;

  for (let i = 0; i < parsed.requiredExact.length; i++) {
    if (!qWordSet.has(parsed.requiredExact[i])) return 0;
  }
  for (let i = 0; i < parsed.requiredPipe.length; i++) {
    const opts = parsed.requiredPipe[i];
    let found = false;
    for (let j = 0; j < opts.length; j++) {
      if (qWordSet.has(opts[j])) {
        found = true;
        break;
      }
    }
    if (!found) return 0;
  }

  const validators = getEventValidators();
  const segments = parsed.segments;

  // Fast linear pass when there are no optional segments (exact token count already verified)
  if (!parsed.hasOptional) {
    let minScore = 10;
    let qi = 0;
    for (let s = 0; s < segLen; s++) {
      const toks = segments[s].tokens;
      for (let t = 0; t < toks.length; t++) {
        const tokScore = scoreCompiledToken(toks[t], qWords[qi++], validators);
        if (tokScore === 0) return 0;
        if (tokScore < minScore) minScore = tokScore;
      }
    }
    return minScore >= 10 ? 10 : 7;
  }

  const qStride = qLen + 1;
  const tokStride = parsed.maxSegToks + 1;
  const memo = new Int8Array((segLen + 1) * tokStride * qStride).fill(-1);

  const solve = (segIdx: number, tokIdx: number, qIdx: number): number => {
    if (segIdx === segLen) {
      return qIdx === qLen ? 10 : 0;
    }
    const key = (segIdx * tokStride + tokIdx) * qStride + qIdx;
    const prev = memo[key];
    if (prev !== -1) return prev;

    const seg = segments[segIdx];
    let best = 0;

    if (seg.optional && tokIdx === 0) {
      best = solve(segIdx + 1, 0, qIdx);
    }

    if (tokIdx === seg.tokens.length) {
      const nextScore = solve(segIdx + 1, 0, qIdx);
      if (nextScore > best) best = nextScore;
    } else if (qIdx < qLen) {
      const tokScore = scoreCompiledToken(seg.tokens[tokIdx], qWords[qIdx], validators);
      if (tokScore > 0) {
        const rest = solve(segIdx, tokIdx + 1, qIdx + 1);
        if (rest > 0) {
          const combined = tokScore < rest ? tokScore : rest;
          if (combined > best) best = combined;
        }
      }
    }

    memo[key] = best;
    return best;
  };

  const score = solve(0, 0, 0);
  if (score >= 10) return 10;
  if (score > 0) return 7;
  return 0;
}

/**
 * Matches a Denizen script event line (`on player breaks diamond_ore:` or `player enters area`)
 * against an event specification pattern (`player breaks (<material>)`, `<entity> enters|exits <area>`).
 * Returns 10 on strong typed match, 7 on generic placeholder match, or 0 if no match.
 */
export function matchEventPattern(eventLine: string, rawQuery: string): number {
  const prepared = prepareEventQuery(rawQuery);
  if (!prepared) return 0;
  return matchEventPatternPrepared(eventLine, prepared);
}
