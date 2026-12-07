import { NextRequest } from 'next/server';
import {
  getDocModel,
  getRestHtml,
  isDocKind,
  MAX_DOC_QUERY_LENGTH,
  metaVersionFor,
  normalizeDocId,
  REST_FORMAT,
} from '@/lib/doc-pages';
import { getMetaDocs } from '@/lib/meta-store';
import { normalizeID } from '@/lib/util';

export const dynamic = 'force-dynamic';

/**
 * Serves deferred documentation HTML for large pages.
 * Note: Next.js 16.5+ strips `Content-Encoding` on Node Route Handler responses (`FORBIDDEN_HEADERS`
 * in send-response.js), so compression must be left to the reverse proxy (Nginx) / CDN (Cloudflare/Vercel).
 */
export async function GET(req: NextRequest) {
  const kind = req.nextUrl.searchParams.get('kind');
  if (!isDocKind(kind)) {
    return new Response('Unknown kind', { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const rawId = req.nextUrl.searchParams.get('id');
  if (rawId && rawId.length > MAX_DOC_QUERY_LENGTH) {
    return new Response(`Query too long (max ${MAX_DOC_QUERY_LENGTH} characters)`, {
      status: 400,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  const id = normalizeDocId(normalizeID(rawId));
  if (rawId && !id) {
    return new Response('Invalid id', { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const reqVersion = req.nextUrl.searchParams.get('v');
  const reqFormat = req.nextUrl.searchParams.get('f');
  const [docs, model] = await Promise.all([getMetaDocs(), getDocModel(kind, id)]);
  const isCurrentVersion = reqVersion === metaVersionFor(docs) && reqFormat === REST_FORMAT;
  const headers: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    // Only mark immutable when `v` and `f` match the active build so stale/arbitrary query strings aren't pinned at the CDN for a year.
    'Cache-Control': isCurrentVersion
      ? 'public, max-age=86400, s-maxage=31536000, stale-while-revalidate=86400, immutable'
      : 'public, max-age=300, s-maxage=300, stale-while-revalidate=3600',
    Vary: 'Accept-Encoding',
  };

  const restHtml = getRestHtml(model);
  return new Response(restHtml, { headers });
}
