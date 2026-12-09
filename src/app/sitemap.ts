import type { MetadataRoute } from 'next';
import { getMetaDocs } from '@/lib/meta-store';
import { hrefForSuggestion, type SuggestionType } from '@/lib/suggestions';
import { siteUrl } from '@/lib/site-url';
import type { MetaDocsData } from '@/lib/types';

// Dynamically generated from the active in-memory meta docs (memoized per docs instance,
// cached at Nginx for 10m) so live reloads update sitemap.xml without rebuilding the app.
export const dynamic = 'force-dynamic';

const SECTIONS = ['Commands', 'Tags', 'Events', 'Mechanisms', 'ObjectTypes', 'Languages', 'Actions'];

let cachedDocs: MetaDocsData | null = null;
let cachedSitemap: MetadataRoute.Sitemap | null = null;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const docs = await getMetaDocs();
  if (cachedDocs === docs && cachedSitemap) {
    return cachedSitemap;
  }

  const base = siteUrl();
  const parsedReload = docs.lastReload ? Date.parse(docs.lastReload) : NaN;
  const lastModified = Number.isFinite(parsedReload) && parsedReload > 0 ? new Date(parsedReload) : new Date();

  const entries: MetadataRoute.Sitemap = [
    { url: `${base}/`, lastModified, changeFrequency: 'daily', priority: 1 },
    ...SECTIONS.map((s) => ({
      url: `${base}/Docs/${s}`,
      lastModified,
      changeFrequency: 'daily' as const,
      priority: 0.8,
    })),
  ];

  const seen = new Set<string>();
  for (const obj of docs.allObjects) {
    const href = hrefForSuggestion(obj.type as SuggestionType, obj.cleanName);
    if (href.startsWith('/Docs/Search/') || seen.has(href)) continue;
    seen.add(href);
    entries.push({
      url: base + href,
      changeFrequency: 'weekly',
      priority: obj.type === 'Command' || obj.type === 'Event' ? 0.6 : 0.5,
    });
  }

  cachedDocs = docs;
  cachedSitemap = entries;
  return entries;
}
