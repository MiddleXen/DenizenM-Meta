import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Changelog, MetaStatus } from './changelog-types';

const CHANGELOG_FILE = path.join(process.cwd(), 'public', 'data', 'changelog.json');
const TTL_MS = 60_000;

interface MetaStatusState {
  cached: { at: number; value: MetaStatus | null } | null;
}

// Kept on globalThis so live reloads in Route Handlers invalidate SSR layout/home status immediately.
const META_STATUS_KEY = Symbol.for('denizenm.metaStatus');
type GlobalWithMetaStatus = typeof globalThis & { [META_STATUS_KEY]?: MetaStatusState };

function getStatusState(): MetaStatusState {
  const g = globalThis as GlobalWithMetaStatus;
  if (!g[META_STATUS_KEY]) {
    g[META_STATUS_KEY] = { cached: null };
  }
  return g[META_STATUS_KEY]!;
}

/** Clears the in-memory status cache immediately after a live meta reload writes fresh changelog.json. */
export function invalidateMetaStatusCache(): void {
  getStatusState().cached = null;
}

/** Small summary of public/data/changelog.json for the footer and the "What's new" badge (cached for a minute). */
export async function getMetaStatus(): Promise<MetaStatus | null> {
  const state = getStatusState();
  if (state.cached && Date.now() - state.cached.at < TTL_MS) return state.cached.value;
  let value: MetaStatus | null = null;
  try {
    const log = JSON.parse(await fsp.readFile(CHANGELOG_FILE, 'utf8')) as Changelog;
    value = {
      generatedAt: log.generatedAt,
      contentUpdatedAt: log.contentUpdatedAt,
      latestUpdateAt: log.updates?.[0]?.at,
      sources: log.sources || [],
      counts: log.counts,
    };
  } catch {
    value = null;
  }
  state.cached = { at: Date.now(), value };
  return value;
}
