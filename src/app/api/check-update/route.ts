import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import type { Changelog } from '@/lib/changelog-types';
import { parseGitHubSourceUrl } from '@/lib/changelog';
import { DEFAULT_SOURCES } from '@/lib/meta-loader';
import { getLastReloadAt, getMetaDocs, isReloadInFlight, reloadMetaDocs } from '@/lib/meta-store';
import { siteUrl } from '@/lib/site-url';
import { ownGet } from '@/lib/util';

export const dynamic = 'force-dynamic';

/**
 * GET /api/check-update - updates the site automatically whenever DenizenM, DenizenM-Core or an addon gets a new commit.
 *
 * Compares the deployed source commits (in-memory meta docs + /data/changelog.json) with the current GitHub branch
 * heads via git's smart-HTTP ref listing (no GitHub token, no REST API rate limit).
 *  - Self-hosted (`!process.env.VERCEL`): reloads meta docs, search suggestions, meta-index.json and changelog.json
 *    in place and revalidates Next.js routes immediately (driven by a local systemd timer or cron, no GitHub webhook needed).
 *  - On Vercel (`process.env.VERCEL`): triggers VERCEL_DEPLOY_HOOK with cooldown guards.
 *
 * Requires the RELOAD_WEBHOOK_TOKEN secret (`Authorization: Bearer <secret>` or `X-Webhook-Token: <secret>`).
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

/** No second Vercel deploy for the same set of source heads within this time (covers the build of the first one). */
const SAME_STATE_COOLDOWN_MS = 60 * 60 * 1000;
/** No two Vercel deploys from this instance closer together than this, whatever changed. */
const ANY_DEPLOY_COOLDOWN_MS = 10 * 60 * 1000;
/** Minimum gap between self-hosted in-place reloads triggered via /api/check-update. */
const SELF_HOSTED_RELOAD_COOLDOWN_MS = 60 * 1000;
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

async function readLocalOrVercelChangelog(isVercel: boolean): Promise<Changelog | null> {
  const localPath = path.join(process.cwd(), 'public', 'data', 'changelog.json');
  try {
    return JSON.parse(await fsp.readFile(localPath, 'utf8')) as Changelog;
  } catch (localErr) {
    if (!isVercel) return null;
    // Only fetch over HTTPS on Vercel serverless where static files may not be traced locally;
    // use the trusted configured siteUrl() rather than attacker-controlled req.nextUrl.origin.
    const res = await fetch(`${siteUrl()}/data/changelog.json`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw localErr;
    return (await res.json()) as Changelog;
  }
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

  const isVercel = Boolean(process.env.VERCEL);

  let changelog: Changelog | null = null;
  try {
    changelog = await readLocalOrVercelChangelog(isVercel);
  } catch (err) {
    console.error('check-update could not read changelog.json:', err);
    if (isVercel) {
      return NextResponse.json(
        { ok: false, error: 'Could not read deployment changelog.' },
        { status: 502, headers: noStore }
      );
    }
  }

  const currentDocs = isVercel ? null : await getMetaDocs();
  const changelogShaByRepoBranch = new Map<string, string>();
  for (const s of changelog?.sources || []) {
    if (s.repo && s.branch && s.sha) {
      changelogShaByRepoBranch.set(`${s.repo}@${s.branch}`, s.sha);
    }
  }

  interface TrackedSource {
    url: string | null;
    repo: string;
    branch: string;
    metaSha: string | null;
    changelogSha: string | null;
  }

  const tracked: TrackedSource[] = [];
  if (isVercel) {
    for (const s of changelog?.sources || []) {
      tracked.push({ url: null, repo: s.repo, branch: s.branch, metaSha: null, changelogSha: s.sha || null });
    }
  } else {
    for (const url of DEFAULT_SOURCES) {
      const parsed = parseGitHubSourceUrl(url);
      if (!parsed) continue;
      const metaSha = currentDocs?.sourceCommits ? ownGet(currentDocs.sourceCommits, url) ?? null : null;
      const changelogSha = changelogShaByRepoBranch.get(`${parsed.repo}@${parsed.branch}`) ?? null;
      tracked.push({ url, repo: parsed.repo, branch: parsed.branch, metaSha, changelogSha });
    }
  }

  const checked = await Promise.all(
    tracked.map(async (s) => {
      const deployed = s.changelogSha ?? s.metaSha;
      try {
        const latest = await branchHead(s.repo, s.branch);
        const differsFromDeployed = Boolean(latest && latest !== deployed);
        const differsFromMeta = Boolean(!isVercel && latest && s.metaSha && latest !== s.metaSha);
        const differsFromChangelog = Boolean(!isVercel && latest && s.changelogSha && latest !== s.changelogSha);
        const changed = differsFromDeployed || differsFromMeta || differsFromChangelog;
        return {
          url: s.url,
          repo: s.repo,
          branch: s.branch,
          deployed,
          latest,
          changed,
        };
      } catch (err) {
        console.error(`check-update failed for ${s.repo}:`, err);
        return {
          url: s.url,
          repo: s.repo,
          branch: s.branch,
          deployed,
          latest: null,
          changed: false,
          error: 'Source check failed.',
        };
      }
    })
  );

  const publicSources = checked.map(({ url: _url, ...rest }) => rest);
  const changed = checked.filter((s) => s.changed);
  const builtAt = changelog?.generatedAt ?? currentDocs?.lastReload ?? null;
  const mode = isVercel ? 'redeploy' : 'reload';
  const base = { ok: true, mode, builtAt, sources: publicSources };

  if (changed.length === 0) {
    return NextResponse.json({ ...base, upToDate: true, deployTriggered: false, reloaded: false }, { headers: noStore });
  }

  if (!isVercel) {
    const now = Date.now();
    const inFlight = isReloadInFlight();
    if (inFlight || now - getLastReloadAt() < SELF_HOSTED_RELOAD_COOLDOWN_MS) {
      return NextResponse.json(
        {
          ...base,
          upToDate: false,
          deployTriggered: false,
          reloaded: false,
          cooldown: true,
          message: inFlight
            ? 'A meta documentation reload is already in progress.'
            : 'Meta documentation was reloaded very recently; waiting for cooldown before rechecking.',
        },
        { status: 202, headers: noStore }
      );
    }

    try {
      const updatedDocs = await reloadMetaDocs();
      try {
        revalidatePath('/', 'layout');
      } catch {
        // Normal in standalone / dev contexts
      }

      const updatedSources = checked.map((s) => {
        const afterSha = s.url && updatedDocs.sourceCommits ? ownGet(updatedDocs.sourceCommits, s.url) ?? null : null;
        return {
          repo: s.repo,
          branch: s.branch,
          deployed: afterSha ?? s.deployed,
          previous: s.deployed,
          latest: s.latest,
          changed: s.changed,
          synced: Boolean(!s.changed || (s.latest && afterSha === s.latest)),
          ...(s.error ? { error: s.error } : {}),
        };
      });
      const allSynced = updatedSources.every((s) => s.synced);

      return NextResponse.json(
        {
          ok: true,
          mode: 'reload',
          builtAt: updatedDocs.lastReload,
          upToDate: allSynced,
          deployTriggered: false,
          reloaded: true,
          totalEntries: updatedDocs.allObjects.length,
          sources: updatedSources,
          message: allSynced
            ? `New commits in ${changed.map((s) => s.repo).join(', ')}; meta documentation reloaded in place.`
            : `Reloaded meta documentation for ${changed.map((s) => s.repo).join(', ')}, but one or more upstream archives lagged behind git refs; will recheck on next poll.`,
        },
        { headers: noStore }
      );
    } catch (err) {
      console.error('check-update in-place reload error:', err);
      return NextResponse.json(
        {
          ...base,
          ok: false,
          upToDate: false,
          deployTriggered: false,
          reloaded: false,
          error: 'Failed to reload meta documentation.',
        },
        { status: 502, headers: noStore }
      );
    }
  }

  const state = checked.map((s) => `${s.repo}@${s.latest ?? s.deployed}`).join(' ');
  const now = Date.now();
  for (const [key, at] of deployedStates) if (now - at > SAME_STATE_COOLDOWN_MS) deployedStates.delete(key);
  if (deployedStates.has(state) || now - lastDeployAt < ANY_DEPLOY_COOLDOWN_MS) {
    return NextResponse.json(
      { ...base, upToDate: false, deployTriggered: false, reloaded: false, message: 'A redeploy for this change was already triggered; waiting for it to go live.' },
      { headers: noStore }
    );
  }

  const hook = process.env.VERCEL_DEPLOY_HOOK;
  if (!hook || !isValidHttpsUrl(hook)) {
    return NextResponse.json(
      { ...base, upToDate: false, deployTriggered: false, reloaded: false, error: 'VERCEL_DEPLOY_HOOK is not configured as an HTTPS URL.' },
      { status: 501, headers: noStore }
    );
  }

  try {
    const res = await fetch(hook, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`deploy hook answered HTTP ${res.status}`);
  } catch (err) {
    console.error('check-update deploy hook error:', err);
    return NextResponse.json(
      { ...base, upToDate: false, deployTriggered: false, reloaded: false, error: 'Failed to trigger the deploy hook.' },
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
      reloaded: false,
      message: `New commits in ${changed.map((s) => s.repo).join(', ')}; redeploy started (live in a few minutes).`,
    },
    { headers: noStore }
  );
}
