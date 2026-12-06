import { NextRequest } from 'next/server';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { getDocModel, getRestHtml, isDocKind, metaVersionFor, REST_FORMAT, SplitDocModel } from '@/lib/doc-pages';
import { getMetaDocs } from '@/lib/meta-store';
import { normalizeID } from '@/lib/util';

export const dynamic = 'force-dynamic';

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

type Encoding = 'br' | 'gzip';

/**
 * Compressed bodies are cached per model object; models are themselves cached (and dropped on meta
 * reload) in doc-pages, so this never outlives the HTML it was built from.
 * `next start` does not compress route-handler responses, and the Tags rest part is ~8 MB of raw HTML
 * (~0.2 MB with brotli), so compressing here is by far the biggest win for page load time.
 */
const compressedCache = new WeakMap<SplitDocModel, Partial<Record<Encoding, Promise<Buffer>>>>();

function compress(model: SplitDocModel, encoding: Encoding, restHtml: string): Promise<Buffer> {
  let entry = compressedCache.get(model);
  if (!entry) compressedCache.set(model, (entry = {}));
  let result = entry[encoding];
  if (!result) {
    const input = Buffer.from(restHtml, 'utf8');
    result =
      encoding === 'br'
        ? brotli(input, {
            params: {
              [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
              [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
              [zlib.constants.BROTLI_PARAM_SIZE_HINT]: input.length,
            },
          })
        : gzip(input, { level: 6 });
    result.catch(() => {
      if (entry) delete entry[encoding];
    });
    entry[encoding] = result;
  }
  return result;
}

function pickEncoding(acceptEncoding: string | null): Encoding | null {
  if (!acceptEncoding) return null;
  const accepted = acceptEncoding
    .toLowerCase()
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part && !/;\s*q=0(?:\.0*)?$/.test(part))
    .map((part) => part.split(';')[0].trim());
  if (accepted.includes('br')) return 'br';
  if (accepted.includes('gzip') || accepted.includes('*')) return 'gzip';
  return null;
}

export async function GET(req: NextRequest) {
  const kind = req.nextUrl.searchParams.get('kind');
  const id = normalizeID(req.nextUrl.searchParams.get('id'));
  if (!isDocKind(kind)) {
    return new Response('Unknown kind', { status: 400 });
  }
  const reqVersion = req.nextUrl.searchParams.get('v');
  const reqFormat = req.nextUrl.searchParams.get('f');
  const [docs, model] = await Promise.all([getMetaDocs(), getDocModel(kind, id)]);
  const isCurrentVersion = reqVersion === metaVersionFor(docs) && reqFormat === REST_FORMAT;
  const headers: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    // Only mark immutable when `v` and `f` match the active build so stale/arbitrary query strings aren't pinned at the CDN for a year.
    'Cache-Control': isCurrentVersion
      ? 'public, max-age=86400, s-maxage=31536000, stale-while-revalidate=86400, immutable'
      : 'public, max-age=300, s-maxage=300, stale-while-revalidate=3600',
    Vary: 'Accept-Encoding',
  };

  const restHtml = getRestHtml(model);
  const encoding = restHtml.length > 1024 ? pickEncoding(req.headers.get('accept-encoding')) : null;
  if (encoding) {
    try {
      const body = await compress(model, encoding, restHtml);
      headers['Content-Encoding'] = encoding;
      headers['Content-Length'] = String(body.length);
      return new Response(new Uint8Array(body), { headers });
    } catch (e) {
      console.error('doc-rest compression failed, sending uncompressed:', e);
    }
  }

  return new Response(restHtml, { headers });
}
