import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { reloadMetaDocs } from '@/lib/meta-store';
import { revalidatePath } from 'next/cache';

export const dynamic = 'force-dynamic';

/**
 * POST /webhook/reload - refresh the meta documentation.
 *
 * Auth (secret = RELOAD_WEBHOOK_TOKEN): `Authorization: Bearer <secret>`, `X-Webhook-Token: <secret>`,
 * or a GitHub webhook signed with that secret (`X-Hub-Signature-256`). Tokens in the URL are not accepted,
 * because URLs end up in access logs.
 *
 * On Vercel an in-memory reload would only refresh the one serverless instance that got the request (and the
 * filesystem is read-only), so there the webhook triggers a full redeploy via VERCEL_DEPLOY_HOOK instead.
 * Self-hosted (`npm start`), it reloads the meta in place.
 */

const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024; // 1 MiB cap for GitHub webhook HMAC verification
const RELOAD_COOLDOWN_MS = 15_000;
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

let lastReloadAt = 0;
let reloadInFlight = false;

function isValidHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === 'https:';
  } catch {
    return false;
  }
}

function safeEqual(a: string, b: string): boolean {
  // Compare SHA-256 digests so timing never leaks secret length.
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

function isHeaderAuthorized(req: NextRequest, secret: string): boolean {
  const authHeader = req.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    if (safeEqual(authHeader.slice(7).trim(), secret)) return true;
  }
  const headerToken = req.headers.get('x-webhook-token');
  if (headerToken && safeEqual(headerToken.trim(), secret)) return true;
  return false;
}

class BodyTooLargeError extends Error {}

async function readBoundedBuffer(req: NextRequest, maxBytes: number): Promise<Buffer> {
  const contentLength = Number(req.headers.get('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new BodyTooLargeError();
  }
  const body = req.body;
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new BodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

const isVercel = () => Boolean(process.env.VERCEL);

export async function POST(req: NextRequest) {
  const secret = process.env.RELOAD_WEBHOOK_TOKEN;
  if (!secret) {
    return NextResponse.json(
      { success: false, error: 'Webhook reload token is not configured on the server.' },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  let authorized = isHeaderAuthorized(req, secret);
  if (!authorized) {
    const signature = req.headers.get('x-hub-signature-256');
    if (signature) {
      let rawBody: Buffer;
      try {
        rawBody = await readBoundedBuffer(req, MAX_WEBHOOK_BODY_BYTES);
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          return NextResponse.json(
            { success: false, error: 'Webhook payload too large.' },
            { status: 413, headers: NO_STORE_HEADERS }
          );
        }
        return NextResponse.json(
          { success: false, error: 'Could not read webhook body.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
      authorized = safeEqual(signature.trim(), expected);
    }
  }

  if (!authorized) {
    return NextResponse.json({ success: false, error: 'Invalid token.' }, { status: 401, headers: NO_STORE_HEADERS });
  }

  if (req.headers.get('x-github-event') === 'ping') {
    return NextResponse.json({ success: true, message: 'pong' }, { headers: NO_STORE_HEADERS });
  }

  if (isVercel()) {
    const hook = process.env.VERCEL_DEPLOY_HOOK;
    if (!hook || !isValidHttpsUrl(hook)) {
      return NextResponse.json(
        {
          success: false,
          error: 'On Vercel this webhook redeploys the site, but VERCEL_DEPLOY_HOOK is not configured as an HTTPS URL.',
        },
        { status: 501, headers: NO_STORE_HEADERS }
      );
    }
    try {
      const res = await fetch(hook, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`Deploy hook answered ${res.status}`);
      return NextResponse.json(
        {
          success: true,
          mode: 'redeploy',
          message: 'Redeploy triggered; the new meta goes live when the build finishes (usually 1-3 minutes).',
          timestamp: new Date().toISOString(),
        },
        { headers: NO_STORE_HEADERS }
      );
    } catch (err: unknown) {
      console.error('Webhook redeploy error:', err);
      return NextResponse.json(
        { success: false, error: 'Failed to trigger the Vercel deploy hook.' },
        { status: 502, headers: NO_STORE_HEADERS }
      );
    }
  }

  const now = Date.now();
  if (reloadInFlight || now - lastReloadAt < RELOAD_COOLDOWN_MS) {
    return NextResponse.json(
      {
        success: true,
        mode: 'reload',
        cooldown: true,
        message: reloadInFlight
          ? 'A meta documentation reload is already in progress.'
          : 'Meta documentation was reloaded very recently; skipping duplicate trigger.',
        timestamp: new Date().toISOString(),
      },
      { status: 202, headers: NO_STORE_HEADERS }
    );
  }

  reloadInFlight = true;
  try {
    const updatedDocs = await reloadMetaDocs();
    lastReloadAt = Date.now();

    try {
      revalidatePath('/', 'layout');
    } catch {
      // Normal in standalone / dev contexts
    }

    return NextResponse.json(
      {
        success: true,
        mode: 'reload',
        message: 'Denizen meta documentation reloaded and revalidated successfully.',
        timestamp: new Date().toISOString(),
        totalEntries: updatedDocs.allObjects.length,
        counts: {
          commands: Object.keys(updatedDocs.commands).length,
          tags: Object.keys(updatedDocs.tags).length,
          events: Object.keys(updatedDocs.events).length,
          mechanisms: Object.keys(updatedDocs.mechanisms).length,
          objectTypes: Object.keys(updatedDocs.objectTypes).length,
          languages: Object.keys(updatedDocs.languages).length,
          actions: Object.keys(updatedDocs.actions).length,
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    console.error('Webhook reload error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to reload meta documentation.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  } finally {
    reloadInFlight = false;
  }
}

export function GET() {
  return NextResponse.json(
    { success: false, error: 'Use POST. The token goes in the Authorization or X-Webhook-Token header.' },
    { status: 405, headers: { Allow: 'POST', ...NO_STORE_HEADERS } }
  );
}
