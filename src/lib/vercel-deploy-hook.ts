import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

/** No second Vercel deploy for the same set of source heads within this time (covers the build of the first one). */
export const SAME_STATE_COOLDOWN_MS = 60 * 60 * 1000;
/** No two Vercel deploys closer together than this, whatever changed (newer changes stay queued in pendingState). */
export const ANY_DEPLOY_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_DEPLOYED_STATES = 64;
const HOOK_TIMEOUT_MS = 15_000;
const HOOK_STATE_FILE = path.join(process.cwd(), 'cache', 'vercel-hook-state.json');

interface PersistedHookState {
  lastDeployAt: number;
  lastDeployedState: string | null;
  pendingState: string | null;
  pendingForce?: boolean;
}

export interface VercelDeployHookResult {
  ok: boolean;
  configured: boolean;
  triggered: boolean;
  skippedReason?: 'same-state-cooldown' | 'any-deploy-cooldown' | 'in-flight' | 'archive-lagging';
  error?: string;
}

let stateLoaded = false;
let stateLoadPromise: Promise<void> | null = null;
let lastDeployAt = 0;
let lastDeployedState: string | null = null;
let pendingState: string | null = null;
let pendingForce = false;
let pendingSeq = 0;
let inFlightHookPromise: Promise<VercelDeployHookResult> | null = null;
let inFlightStateKey: string | null = null;
const deployedStates = new Map<string, number>();

export function isValidHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === 'https:';
  } catch {
    return false;
  }
}

export function getConfiguredVercelDeployHook(): { configured: boolean; valid: boolean; url: string | null } {
  const raw = (process.env.VERCEL_DEPLOY_HOOK || '').trim();
  if (!raw) return { configured: false, valid: false, url: null };
  if (!isValidHttpsUrl(raw)) return { configured: true, valid: false, url: null };
  return { configured: true, valid: true, url: raw };
}

export function buildSourceStateKey(sources: ReadonlyArray<{ repo: string; sha: string | null | undefined }>): string {
  return [...sources]
    .sort((a, b) => a.repo.localeCompare(b.repo))
    .map((s) => `${s.repo}@${s.sha || 'unknown'}`)
    .join(' ');
}

async function ensurePersistedStateLoaded(): Promise<void> {
  if (stateLoaded || process.env.VERCEL) {
    stateLoaded = true;
    return;
  }
  if (!stateLoadPromise) {
    stateLoadPromise = (async () => {
      try {
        const raw = await fsp.readFile(HOOK_STATE_FILE, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedHookState>;
        if (typeof parsed.lastDeployAt === 'number' && Number.isFinite(parsed.lastDeployAt) && parsed.lastDeployAt > 0) {
          lastDeployAt = parsed.lastDeployAt;
        }
        if (typeof parsed.lastDeployedState === 'string' && parsed.lastDeployedState) {
          lastDeployedState = parsed.lastDeployedState;
          if (lastDeployAt > 0 && Date.now() - lastDeployAt <= SAME_STATE_COOLDOWN_MS) {
            deployedStates.set(lastDeployedState, lastDeployAt);
          }
        }
        if (typeof parsed.pendingState === 'string' && parsed.pendingState) {
          pendingState = parsed.pendingState;
          pendingForce = Boolean(parsed.pendingForce);
        }
      } catch {
        // Missing or unreadable state file on first run is expected.
      } finally {
        stateLoaded = true;
      }
    })();
  }
  await stateLoadPromise;
}

async function persistState(): Promise<void> {
  if (process.env.VERCEL) return;
  const payload: PersistedHookState = {
    lastDeployAt,
    lastDeployedState,
    pendingState,
    ...(pendingForce ? { pendingForce: true } : {}),
  };
  const tmpPath = `${HOOK_STATE_FILE}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fsp.mkdir(path.dirname(HOOK_STATE_FILE), { recursive: true });
    await fsp.writeFile(tmpPath, JSON.stringify(payload), { mode: 0o600 });
    await fsp.chmod(tmpPath, 0o600);
    await fsp.rename(tmpPath, HOOK_STATE_FILE);
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    console.warn('Could not persist vercel-hook-state.json:', (err as Error)?.message || err);
  }
}

function pruneDeployedStates(now: number): void {
  for (const [key, at] of deployedStates) {
    if (now - at > SAME_STATE_COOLDOWN_MS) {
      deployedStates.delete(key);
    }
  }
  while (deployedStates.size > MAX_DEPLOYED_STATES) {
    const oldest = deployedStates.keys().next().value;
    if (oldest === undefined) break;
    deployedStates.delete(oldest);
  }
}

export async function triggerVercelDeployHook(
  stateKey: string,
  options?: {
    respectSameStateCooldown?: boolean;
    respectAnyDeployCooldown?: boolean;
  }
): Promise<VercelDeployHookResult> {
  const hook = getConfiguredVercelDeployHook();
  if (!hook.configured) {
    return { ok: false, configured: false, triggered: false, error: 'VERCEL_DEPLOY_HOOK is not configured.' };
  }
  if (!hook.valid || !hook.url) {
    return {
      ok: false,
      configured: true,
      triggered: false,
      error: 'VERCEL_DEPLOY_HOOK is not configured as an HTTPS URL.',
    };
  }

  await ensurePersistedStateLoaded();

  const respectSame = options?.respectSameStateCooldown ?? true;
  const respectAny = options?.respectAnyDeployCooldown ?? true;
  const now = Date.now();
  pruneDeployedStates(now);

  if (respectSame && stateKey && deployedStates.has(stateKey)) {
    if (pendingState === stateKey && !pendingForce) {
      pendingState = null;
      await persistState();
    }
    return { ok: true, configured: true, triggered: false, skippedReason: 'same-state-cooldown' };
  }

  if (respectAny && lastDeployAt > 0 && now - lastDeployAt < ANY_DEPLOY_COOLDOWN_MS) {
    if (!process.env.VERCEL && stateKey && (!respectSame || !deployedStates.has(stateKey))) {
      pendingState = stateKey;
      if (!respectSame) pendingForce = true;
      pendingSeq++;
      await persistState();
    }
    return { ok: true, configured: true, triggered: false, skippedReason: 'any-deploy-cooldown' };
  }

  if (inFlightHookPromise) {
    if (!process.env.VERCEL && stateKey && (stateKey !== inFlightStateKey || !respectSame)) {
      pendingState = stateKey;
      if (!respectSame) pendingForce = true;
      pendingSeq++;
      await persistState();
    }
    return { ok: true, configured: true, triggered: false, skippedReason: 'in-flight' };
  }

  const hookUrl = hook.url;
  const seqAtStart = pendingSeq;
  inFlightStateKey = stateKey;
  const task = (async (): Promise<VercelDeployHookResult> => {
    try {
      const res = await fetch(hookUrl, {
        method: 'POST',
        cache: 'no-store',
        signal: AbortSignal.timeout(HOOK_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const completedAt = Date.now();
      lastDeployAt = completedAt;
      if (stateKey) {
        lastDeployedState = stateKey;
        deployedStates.set(stateKey, completedAt);
        pruneDeployedStates(completedAt);
      }
      if (pendingSeq === seqAtStart) {
        pendingState = null;
        pendingForce = false;
      }
      await persistState();
      return { ok: true, configured: true, triggered: true };
    } catch (err) {
      // Never log the hook URL itself (it is a secret capability token).
      const safeErr = err instanceof Error ? err.message.replace(/https?:\/\/\S+/gi, '[redacted-url]') : 'unknown error';
      console.error('Vercel deploy hook error:', safeErr);
      if (!process.env.VERCEL && stateKey && pendingSeq === seqAtStart) {
        pendingState = stateKey;
        if (!respectSame) pendingForce = true;
        pendingSeq++;
        await persistState();
      }
      return {
        ok: false,
        configured: true,
        triggered: false,
        error: 'Failed to trigger the Vercel deploy hook.',
      };
    }
  })();

  inFlightHookPromise = task;
  try {
    return await task;
  } finally {
    if (inFlightHookPromise === task) {
      inFlightHookPromise = null;
      inFlightStateKey = null;
    }
  }
}

/**
 * On self-hosted VDS, retries a deferred or previously failed Vercel deploy hook trigger once
 * cooldown expires or transient errors recover. Returns null when nothing is pending.
 */
export async function retryPendingVercelDeploy(currentStateKey: string): Promise<VercelDeployHookResult | null> {
  if (process.env.VERCEL) return null;
  const hook = getConfiguredVercelDeployHook();
  if (!hook.configured || !hook.valid) return null;

  await ensurePersistedStateLoaded();
  if (!pendingState) return null;

  return triggerVercelDeployHook(currentStateKey || pendingState, {
    respectSameStateCooldown: !pendingForce,
    respectAnyDeployCooldown: true,
  });
}

/** Test helper to reset in-memory state cleanly (not used in production paths). */
export function _resetVercelHookStateForTests(): void {
  stateLoaded = false;
  stateLoadPromise = null;
  lastDeployAt = 0;
  lastDeployedState = null;
  pendingState = null;
  pendingForce = false;
  pendingSeq = 0;
  inFlightHookPromise = null;
  inFlightStateKey = null;
  deployedStates.clear();
}
