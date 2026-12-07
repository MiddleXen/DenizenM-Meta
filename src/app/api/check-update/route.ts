import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import type { Changelog } from '@/lib/changelog-types';
import { siteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';

/**
 * GET /api/check-update - redeploys the site as soon as DenizenM, DenizenM-Core or an addon gets a new commit.
 *
 * Compares the source commits this deployment was built from (/data/changelog.json, written at build time) with
 * the current heads of those branches, and calls VERCEL_DEPLOY_HOOK only when they differ. Meant to be pinged by
 * a free external cron (e.g. cron-job.org, every 5 minutes): GitHub's own `schedule:` trigger runs only every few
 * hours on a quiet repository, so .github/workflows/sync.yml stays only as a fallback.
 *
 * Requires the RELOAD_WEBHOOK_TOKEN secret (`Authorization: Bearer <secret>` or `X-Webhook-Token: <secret>`), so
 * strangers cannot make it hit GitHub or pile up builds; without that env var the endpoint is off. Even with the
 * secret it deploys only when a source really changed, and the cool-downs below hold back repeated pings while that
 * new build is still running.
 */

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

function isAuthorized(req: NextRequest, secret: string): boolean {
  const auth = req.headers.get('authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ') && safeEqual(auth.slice(7).trim(), secret)) return true;
  const token = req.headers.get('x-webhook-token');
  return Boolean(token && safeEqual(token.trim(), secret));
}

/** No second deploy for the same set of source heads within this time (covers the build of the first one). */
const SAME_STATE_COOLDOWN_MS = 60 * 60 * 1000;
/** No two deploys from this instance closer together than this, whatever changed. */
const ANY_DEPLOY_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_DEPLOYED_STATES = 64;
const VALID_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VALID_BRANCH_RE = /^[A-Za-z0-9_./-]+$/;

function isValidRepo(repo: string): boolean {
  if (!VALID_REPO_RE.test(repo) || repo.includes('..')) return false;
  const [owner, name] = repo.split('/');
  return Boolean(owner && name && owner !== '.' && name !== '.');
}

function isValidHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === 'https:';
  } catch {
    return false;
  }
}

let lastDeployAt = 0;
const deployedStates = new Map<string, number>();

/** Head commit of a branch via git's smart-HTTP ref listing: no token and no REST API rate limit. */
async function branchHead(repo: string, branch: string): Promise<string | null> {
  if (!isValidRepo(repo) || !VALID_BRANCH_RE.test(branch) || branch.includes('..')) {
    throw new Error('Invalid repository or branch identifier');
  }
  const res = await fetch(`https://github.com/${repo}.git/info/refs?service=git-upload-pack`, {
    headers: { 'User-Agent': 'git/2.45 denizenm-meta-update-check' },
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${repo}: HTTP ${res.status}`);
  const text = await res.text();
  const ref = `refs/heads/${branch}`;
  for (const line of text.split('\n')) {
    const m = /([0-9a-f]{40}) (\S+)/.exec(line);
    if (m && m[2].replace(/\0.*$/, '') === ref) return m[1];
  }
  return null;
}

export async function GET(req: NextRequest) {
  const noStore = { 'Cache-Control': 'no-store' };

  const secret = process.env.RELOAD_WEBHOOK_TOKEN;
  if (!secret) {
    return NextResponse.json({ ok: false, error: 'Not configured.' }, { status: 404, headers: noStore });
  }
  if (!isAuthorized(req, secret)) {
    return NextResponse.json({ ok: false, error: 'Invalid token.' }, { status: 401, headers: noStore });
  }

  let changelog: Changelog;
  try {
    const localPath = path.join(process.cwd(), 'public', 'data', 'changelog.json');
    try {
      changelog = JSON.parse(await fsp.readFile(localPath, 'utf8')) as Changelog;
    } catch (localErr) {
      // Only fetch over HTTPS on Vercel serverless where static files may not be traced locally;
      // use the trusted configured siteUrl() rather than attacker-controlled req.nextUrl.origin.
      if (!process.env.VERCEL) throw localErr;
      const res = await fetch(`${siteUrl()}/data/changelog.json`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      changelog = (await res.json()) as Changelog;
    }
  } catch (err) {
    console.error('check-update could not read changelog.json:', err);
    return NextResponse.json(
      { ok: false, error: 'Could not read deployment changelog.' },
      { status: 502, headers: noStore }
    );
  }

  const sources = await Promise.all(
    (changelog.sources || []).map(async (s) => {
      try {
        const latest = await branchHead(s.repo, s.branch);
        return { repo: s.repo, branch: s.branch, deployed: s.sha, latest, changed: Boolean(latest && latest !== s.sha) };
      } catch (err) {
        console.error(`check-update failed for ${s.repo}:`, err);
        return { repo: s.repo, branch: s.branch, deployed: s.sha, latest: null, changed: false, error: 'Source check failed.' };
      }
    })
  );

  const changed = sources.filter((s) => s.changed);
  const base = { ok: true, builtAt: changelog.generatedAt, sources };
  if (changed.length === 0) {
    return NextResponse.json({ ...base, upToDate: true, deployTriggered: false }, { headers: noStore });
  }

  const state = sources.map((s) => `${s.repo}@${s.latest ?? s.deployed}`).join(' ');
  const now = Date.now();
  for (const [key, at] of deployedStates) if (now - at > SAME_STATE_COOLDOWN_MS) deployedStates.delete(key);
  if (deployedStates.has(state) || now - lastDeployAt < ANY_DEPLOY_COOLDOWN_MS) {
    return NextResponse.json(
      { ...base, upToDate: false, deployTriggered: false, message: 'A redeploy for this change was already triggered; waiting for it to go live.' },
      { headers: noStore }
    );
  }

  const hook = process.env.VERCEL_DEPLOY_HOOK;
  if (!hook || !isValidHttpsUrl(hook)) {
    return NextResponse.json(
      { ...base, upToDate: false, deployTriggered: false, error: 'VERCEL_DEPLOY_HOOK is not configured as an HTTPS URL.' },
      { status: 501, headers: noStore }
    );
  }

  try {
    const res = await fetch(hook, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`deploy hook answered HTTP ${res.status}`);
  } catch (err) {
    console.error('check-update deploy hook error:', err);
    return NextResponse.json(
      { ...base, upToDate: false, deployTriggered: false, error: 'Failed to trigger the deploy hook.' },
      { status: 502, headers: noStore }
    );
  }
  lastDeployAt = now;
  deployedStates.set(state, now);
  while (deployedStates.size > MAX_DEPLOYED_STATES) {
    const oldest = deployedStates.keys().next().value;
    if (oldest === undefined) break;
    deployedStates.delete(oldest);
  }
  return NextResponse.json(
    {
      ...base,
      upToDate: false,
      deployTriggered: true,
      message: `New commits in ${changed.map((s) => s.repo).join(', ')}; redeploy started (live in a few minutes).`,
    },
    { headers: noStore }
  );
}
