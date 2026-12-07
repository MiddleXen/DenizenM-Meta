import type { MetaObjectTypeObject } from './types';
import { cleanTag, ownGet } from './util';

/**
 * Fallback supertype map derived from DenizenM ObjectType hierarchy (`base` + `implements`)
 * for client-side suggestion filtering when full `objectTypes` metadata isn't in memory.
 * On the server, `setObjectInheritance` replaces this with the live graph from `docs.objectTypes`.
 */
const SUPERTYPE_MAP: Record<string, readonly string[]> = {
  playertag: ['entitytag', 'flaggableobject', 'propertyholderobject', 'objecttag', 'elementtag'],
  npctag: ['entitytag', 'flaggableobject', 'propertyholderobject', 'objecttag', 'elementtag'],
  entitytag: ['flaggableobject', 'propertyholderobject', 'objecttag', 'elementtag'],
  cuboidtag: ['areaobject', 'flaggableobject', 'objecttag', 'elementtag'],
  ellipsoidtag: ['areaobject', 'flaggableobject', 'objecttag', 'elementtag'],
  polygontag: ['areaobject', 'flaggableobject', 'objecttag', 'elementtag'],
  locationtag: ['vectorobject', 'flaggableobject', 'objecttag', 'elementtag'],
  itemtag: ['flaggableobject', 'propertyholderobject', 'objecttag', 'elementtag'],
  inventorytag: ['flaggableobject', 'propertyholderobject', 'objecttag', 'elementtag'],
  materialtag: ['flaggableobject', 'propertyholderobject', 'objecttag', 'elementtag'],
  tradetag: ['propertyholderobject', 'objecttag', 'elementtag'],
  worldtag: ['flaggableobject', 'objecttag', 'elementtag'],
  chunktag: ['flaggableobject', 'objecttag', 'elementtag'],
  biometag: ['flaggableobject', 'objecttag', 'elementtag'],
  enchantmenttag: ['flaggableobject', 'objecttag', 'elementtag'],
  plugintag: ['flaggableobject', 'objecttag', 'elementtag'],
  queuetag: ['flaggableobject', 'objecttag', 'elementtag'],
  scripttag: ['flaggableobject', 'objecttag', 'elementtag'],
  timetag: ['flaggableobject', 'objecttag', 'elementtag'],
  discordbottag: ['flaggableobject', 'objecttag', 'elementtag'],
  discordchanneltag: ['flaggableobject', 'objecttag', 'elementtag'],
  discordcommandtag: ['flaggableobject', 'objecttag', 'elementtag'],
  discordgrouptag: ['flaggableobject', 'objecttag', 'elementtag'],
  discordinteractiontag: ['flaggableobject', 'objecttag', 'elementtag'],
  discordmessagetag: ['flaggableobject', 'objecttag', 'elementtag'],
  discordreactiontag: ['flaggableobject', 'objecttag', 'elementtag'],
  discordroletag: ['flaggableobject', 'objecttag', 'elementtag'],
  discordusertag: ['flaggableobject', 'objecttag', 'elementtag'],
  griefpreventionclaimtag: ['flaggableobject', 'objecttag', 'elementtag'],
  nationtag: ['flaggableobject', 'objecttag', 'elementtag'],
  towntag: ['flaggableobject', 'objecttag', 'elementtag'],
  binarytag: ['objecttag', 'elementtag'],
  colortag: ['objecttag', 'elementtag'],
  customobjecttag: ['objecttag', 'elementtag'],
  durationtag: ['objecttag', 'elementtag'],
  imagetag: ['objecttag', 'elementtag'],
  javareflectedobjecttag: ['objecttag', 'elementtag'],
  listtag: ['objecttag', 'elementtag'],
  maptag: ['objecttag', 'elementtag'],
  quaterniontag: ['objecttag', 'elementtag'],
  secrettag: ['objecttag', 'elementtag'],
  areashoptag: ['objecttag', 'elementtag'],
  bigdoorsdoortag: ['objecttag', 'elementtag'],
  discordbuttontag: ['objecttag', 'elementtag'],
  discordembedtag: ['objecttag', 'elementtag'],
  discordselectiontag: ['objecttag', 'elementtag'],
  discordtextinputtag: ['objecttag', 'elementtag'],
  factiontag: ['objecttag', 'elementtag'],
  jobsjobtag: ['objecttag', 'elementtag'],
  libsdisguisetag: ['objecttag', 'elementtag'],
  luckpermsgrouptag: ['objecttag', 'elementtag'],
  luckpermstracktag: ['objecttag', 'elementtag'],
  mobarenaarenatag: ['objecttag', 'elementtag'],
  mythicmobsmobtag: ['objecttag', 'elementtag'],
  mythicspawnertag: ['objecttag', 'elementtag'],
  partytag: ['objecttag', 'elementtag'],
  plotsquaredplottag: ['objecttag', 'elementtag'],
  pvparenaarenatag: ['objecttag', 'elementtag'],
  residencetag: ['objecttag', 'elementtag'],
  shopkeepertag: ['objecttag', 'elementtag'],
  skillapiclasstag: ['objecttag', 'elementtag'],
  vivecraftplayertag: ['objecttag', 'elementtag'],
  worldguardregiontag: ['objecttag', 'elementtag'],
  elementtag: ['objecttag'],
};

const KNOWN_TYPES = new Set<string>([
  ...Object.keys(SUPERTYPE_MAP),
  'flaggableobject',
  'areaobject',
  'vectorobject',
  'propertyholderobject',
  'objecttag',
  'server',
  'system',
  'bungee',
]);

interface InheritanceState {
  supertypeMap: Record<string, readonly string[]>;
  knownTypes: Set<string>;
}

const STATE_KEY = Symbol.for('denizenm.objectInheritance');
type GlobalWithInheritance = typeof globalThis & { [STATE_KEY]?: InheritanceState };

function getInheritanceState(): InheritanceState {
  const g = globalThis as GlobalWithInheritance;
  if (!g[STATE_KEY]) {
    g[STATE_KEY] = { supertypeMap: SUPERTYPE_MAP, knownTypes: KNOWN_TYPES };
  }
  return g[STATE_KEY]!;
}

/**
 * Rebuilds the inheritance lookup table directly from the live `objectTypes` graph
 * (`baseTypeName` + `implementsNames`), including all core and addon types.
 */
export function setObjectInheritance(objectTypes: Record<string, MetaObjectTypeObject> | null | undefined): void {
  if (!objectTypes || Object.keys(objectTypes).length === 0) return;

  const knownTypes = new Set<string>(Object.keys(objectTypes));
  const supertypeMap: Record<string, string[]> = {};

  for (const [key, rootOt] of Object.entries(objectTypes)) {
    const ordered: string[] = [];
    const seen = new Set<string>([key]);
    let reachesElement = false;

    const addParent = (pKey: string): boolean => {
      if (!pKey || pKey === 'none' || seen.has(pKey)) return false;
      seen.add(pKey);
      ordered.push(pKey);
      return true;
    };

    const visit = (ot: MetaObjectTypeObject) => {
      const base = (ot.baseTypeName || '').trim().toLowerCase();
      if (base && base !== 'none') {
        if (base === 'elementtag') {
          reachesElement = true;
        } else if (addParent(base)) {
          const baseOt = ownGet(objectTypes, base);
          if (baseOt) visit(baseOt);
        }
      }
      for (const implRaw of ot.implementsNames || []) {
        const impl = (implRaw || '').trim().toLowerCase();
        if (impl && impl !== 'none' && addParent(impl)) {
          const implOt = ownGet(objectTypes, impl);
          if (implOt) visit(implOt);
        }
      }
    };

    visit(rootOt);

    if ((key.endsWith('tag') || key.endsWith('object')) && key !== 'objecttag' && ownGet(objectTypes, 'objecttag')) {
      addParent('objecttag');
    }
    if (reachesElement && key !== 'elementtag') {
      addParent('elementtag');
    }

    if (ordered.length > 0) {
      supertypeMap[key] = ordered;
    }
  }

  (globalThis as GlobalWithInheritance)[STATE_KEY] = { supertypeMap, knownTypes };
}

export interface NormalizedScriptQuery {
  cleaned: string;
  strippedCmd: string;
  strippedEvent: string;
  tagCleaned: string;
  hasTagSyntax: boolean;
  hasEventSyntax: boolean;
  hasCmdSyntax: boolean;
}

/**
 * Normalizes real Denizen script snippets pasted into search:
 * - `- narrate "hello"` -> strippedCmd: `narrate`
 * - `on player joins:` / `after player breaks stone:` -> strippedEvent: `player joins`
 * - `<player.flag[coins]>` -> tagCleaned: `player.flag`
 */
export function normalizeScriptQuery(raw: string): NormalizedScriptQuery {
  const trimmed = raw.trim();
  const cleaned = trimmed.toLowerCase();
  const hasCmdSyntax = trimmed.startsWith('-');
  const noDash = hasCmdSyntax ? trimmed.replace(/^-\s*/, '').trim() : trimmed;
  const cmdFirstWord = noDash.split(/\s+/)[0] || '';
  const strippedCmd = (hasCmdSyntax ? cmdFirstWord : noDash).toLowerCase();

  const hasEventSyntax = /^(?:on|after)\s+/i.test(trimmed) || trimmed.endsWith(':');
  const strippedEvent = trimmed
    .replace(/^(?:on|after)\s+/i, '')
    .replace(/:+$/, '')
    .trim()
    .toLowerCase();

  const hasTagSyntax = trimmed.includes('<') || trimmed.includes('>') || trimmed.includes('[');
  const tagCleaned = cleanTag(trimmed).trim().toLowerCase();

  return {
    cleaned,
    strippedCmd,
    strippedEvent,
    tagCleaned,
    hasTagSyntax,
    hasEventSyntax,
    hasCmdSyntax,
  };
}

/**
 * Given a dot-separated tag/mechanism query (e.g. `player.flag`, `playertag.location`, `npc.health`),
 * returns inherited supertype candidate queries (`['entitytag.flag', 'flaggableobject.flag', ...]`).
 */
export function expandInheritedQueries(dotQuery: string): string[] {
  const q = cleanTag(dotQuery).trim().toLowerCase();
  const dotIdx = q.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= q.length - 1) return [];

  const prefix = q.slice(0, dotIdx);
  const rest = q.slice(dotIdx + 1);
  if (!rest) return [];

  const { supertypeMap, knownTypes } = getInheritanceState();
  let typeKey = prefix;
  if (!knownTypes.has(typeKey) && !typeKey.endsWith('tag') && !typeKey.endsWith('object')) {
    typeKey = prefix + 'tag';
  }

  const supers = ownGet(supertypeMap, typeKey);
  if (supers && supers.length > 0) {
    return supers.map((s) => `${s}.${rest}`);
  }

  if (typeKey.endsWith('tag') && knownTypes.has(typeKey)) {
    return [`objecttag.${rest}`];
  }

  return [];
}
