import { siteUrl } from './site-url';

export const GUIDE_URL_MIDDLEXEN = 'https://denizenm-guide.middlexen.dev';
export const GUIDE_URL_VERCEL = 'https://denizenm-guide.vercel.app';

const GUIDE_ORIGIN_RE =
  /^https?:\/\/(?:guide\.denizenscript\.com|denizenm-guide\.middlexen\.dev|denizenm-guide\.vercel\.app)(?=[/?#]|$)/i;

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/**
 * Picks the matching DenizenM Guide origin for the active Meta hostname:
 * - `*.vercel.app` -> `https://denizenm-guide.vercel.app`
 * - `*.middlexen.dev` -> `https://denizenm-guide.middlexen.dev`
 * - anything else (e.g. localhost) -> `fallback`
 */
export function resolveGuideUrlForHost(
  hostname: string | null | undefined,
  fallback: string = GUIDE_URL_MIDDLEXEN
): string {
  const host = (hostname || '').trim().toLowerCase().replace(/:\d+$/, '');
  if (host === 'vercel.app' || host.endsWith('.vercel.app')) {
    return GUIDE_URL_VERCEL;
  }
  if (host === 'middlexen.dev' || host.endsWith('.middlexen.dev')) {
    return GUIDE_URL_MIDDLEXEN;
  }
  return normalizeBaseUrl(fallback) || GUIDE_URL_MIDDLEXEN;
}

/**
 * Server/build-time default DenizenM Guide base URL derived from the deployment's canonical host.
 */
export function defaultGuideUrl(): string {
  const envGuide = normalizeBaseUrl(process.env.NEXT_PUBLIC_GUIDE_URL || '');
  const fallback = envGuide || GUIDE_URL_MIDDLEXEN;

  try {
    const currentHost = new URL(siteUrl()).hostname.toLowerCase();
    if (currentHost === 'vercel.app' || currentHost.endsWith('.vercel.app')) {
      return GUIDE_URL_VERCEL;
    }
    if (currentHost === 'middlexen.dev' || currentHost.endsWith('.middlexen.dev')) {
      return GUIDE_URL_MIDDLEXEN;
    }
  } catch {
    // Fall through to env checks
  }

  if (process.env.VERCEL && !envGuide) {
    return GUIDE_URL_VERCEL;
  }

  return fallback;
}

/**
 * Cleans legacy Sphinx `.html` / `/index.html` endings on guide paths while preserving query and hash.
 */
export function normalizeGuidePath(rawSuffix: string): string {
  if (!rawSuffix) return '/';
  const hashIdx = rawSuffix.indexOf('#');
  const hash = hashIdx !== -1 ? rawSuffix.slice(hashIdx) : '';
  const withoutHash = hashIdx !== -1 ? rawSuffix.slice(0, hashIdx) : rawSuffix;
  const queryIdx = withoutHash.indexOf('?');
  const query = queryIdx !== -1 ? withoutHash.slice(queryIdx) : '';
  let pathname = queryIdx !== -1 ? withoutHash.slice(0, queryIdx) : withoutHash;

  if (!pathname || pathname === '/') {
    return `/${query}${hash}`;
  }
  if (!pathname.startsWith('/')) {
    pathname = `/${pathname}`;
  }
  pathname = pathname.replace(/\/index\.html$/i, '').replace(/\.html$/i, '');
  if (!pathname) pathname = '/';
  return `${pathname}${query}${hash}`;
}

/**
 * Rewrites any Denizen Guide URL (`guide.denizenscript.com`, `denizenm-guide.middlexen.dev`,
 * `denizenm-guide.vercel.app`) to the target `guideBaseUrl`, normalizing `.html` suffixes and
 * preserving path, query, and hash. Returns `null` if `href` does not target a Guide origin.
 */
export function rewriteGuideHref(href: string, guideBaseUrl: string): string | null {
  const match = GUIDE_ORIGIN_RE.exec(href);
  if (!match) return null;
  const base = normalizeBaseUrl(guideBaseUrl) || GUIDE_URL_MIDDLEXEN;
  const suffix = href.slice(match[0].length);
  const cleanSuffix = normalizeGuidePath(suffix);
  return cleanSuffix === '/' ? `${base}/` : `${base}${cleanSuffix}`;
}

/**
 * Rewrites any Denizen Guide URL to match the active browser `hostname`.
 */
export function rewriteGuideHrefForHost(
  href: string,
  hostname: string | null | undefined,
  fallback: string = GUIDE_URL_MIDDLEXEN
): string | null {
  return rewriteGuideHref(href, resolveGuideUrlForHost(hostname, fallback));
}

const GUIDE_ANCHOR_SELECTOR = 'a[href*="guide.denizenscript.com"], a[href*="denizenm-guide."]';

/**
 * Rewrites a single Guide anchor's `href` (and matching plain-URL text) for the active hostname.
 */
export function reconcileGuideAnchor(anchor: HTMLAnchorElement, hostname?: string): void {
  const rawHref = anchor.getAttribute('href');
  if (!rawHref) return;
  const host = hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '');
  const rewritten = rewriteGuideHrefForHost(rawHref, host);
  if (rewritten && rewritten !== rawHref) {
    anchor.setAttribute('href', rewritten);
    if (anchor.childElementCount === 0 && anchor.textContent?.trim() === rawHref) {
      anchor.textContent = rewritten;
    }
  }
}

/**
 * Reconciles all Guide links inside a DOM subtree (used on route mount, DocRestLoader chunks,
 * and deferred related-matches injections).
 */
export function reconcileGuideLinksIn(root: ParentNode | null | undefined, hostname?: string): void {
  if (!root || typeof window === 'undefined') return;
  const host = hostname ?? window.location.hostname;
  const anchors = root.querySelectorAll<HTMLAnchorElement>(GUIDE_ANCHOR_SELECTOR);
  for (const anchor of anchors) {
    reconcileGuideAnchor(anchor, host);
  }
}
