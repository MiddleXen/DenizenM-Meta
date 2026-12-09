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

interface VercelDeployHookState {
  stateLoaded: boolean;
  stateLoadPromise: Promise<void> | null;
  lastDeployAt: number;
  lastDeployedState: string | null;
  pendingState: string | null;
  pendingForce: boolean;
  pendingSeq: number;
  inFlightHookPromise: Promise<VercelDeployHookResult> | null;
  inFlightStateKey: string | null;
  deployedStates: Map<string, number>;
}

// Kept on globalThis so `/Webhook/Reload` and `/api/check-update` always share cooldowns and in-flight locks.
const VERCEL_HOOK_KEY = Symbol.for('denizenm.vercelDeployHook');
type GlobalWithVercelHook = typeof globalThis & { [VERCEL_HOOK_KEY]?: VercelDeployHookState };

function getHookState(): VercelDeployHookState {
  const g = globalThis as GlobalWithVercelHook;
  if (!g[VERCEL_HOOK_KEY]) {
    g[VERCEL_HOOK_KEY] = {
      stateLoaded: false,
      stateLoadPromise: null,
      lastDeployAt: 0,
      lastDeployedState: null,
      pendingState: null,
      pendingForce: false,
      pendingSeq: 0,
      inFlightHookPromise: null,
      inFlightStateKey: null,
      deployedStates: new Map<string, number>(),
    };
  }
  return g[VERCEL_HOOK_KEY]!;
}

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
  const st = getHookState();
  if (st.stateLoaded || process.env.VERCEL) {
    st.stateLoaded = true;
    return;
  }
  if (!st.stateLoadPromise) {
    st.stateLoadPromise = (async () => {
      try {
        const raw = await fsp.readFile(HOOK_STATE_FILE, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedHookState>;
        if (typeof parsed.lastDeployAt === 'number' && Number.isFinite(parsed.lastDeployAt) && parsed.lastDeployAt > 0) {
          st.lastDeployAt = parsed.lastDeployAt;
        }
        if (typeof parsed.lastDeployedState === 'string' && parsed.lastDeployedState) {
          st.lastDeployedState = parsed.lastDeployedState;
          if (st.lastDeployAt > 0 && Date.now() - st.lastDeployAt <= SAME_STATE_COOLDOWN_MS) {
            st.deployedStates.set(st.lastDeployedState, st.lastDeployAt);
          }
        }
        if (typeof parsed.pendingState === 'string' && parsed.pendingState) {
          st.pendingState = parsed.pendingState;
          st.pendingForce = Boolean(parsed.pendingForce);
        }
      } catch {
        // Missing or unreadable state file on first run is expected.
      } finally {
        st.stateLoaded = true;
      }
    })();
  }
  await st.stateLoadPromise;
}

async function persistState(): Promise<void> {
  if (process.env.VERCEL) return;
  const st = getHookState();
  const payload: PersistedHookState = {
    lastDeployAt: st.lastDeployAt,
    lastDeployedState: st.lastDeployedState,
    pendingState: st.pendingState,
    ...(st.pendingForce ? { pendingForce: true } : {}),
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
  const { deployedStates } = getHookState();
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

  const st = getHookState();
  const respectSame = options?.respectSameStateCooldown ?? true;
  const respectAny = options?.respectAnyDeployCooldown ?? true;
  const now = Date.now();
  pruneDeployedStates(now);

  if (respectSame && stateKey && st.deployedStates.has(stateKey)) {
    if (st.pendingState === stateKey && !st.pendingForce) {
      st.pendingState = null;
      await persistState();
    }
    return { ok: true, configured: true, triggered: false, skippedReason: 'same-state-cooldown' };
  }

  if (respectAny && st.lastDeployAt > 0 && now - st.lastDeployAt < ANY_DEPLOY_COOLDOWN_MS) {
    if (!process.env.VERCEL && stateKey && (!respectSame || !st.deployedStates.has(stateKey))) {
      st.pendingState = stateKey;
      if (!respectSame) st.pendingForce = true;
      st.pendingSeq++;
      await persistState();
    }
    return { ok: true, configured: true, triggered: false, skippedReason: 'any-deploy-cooldown' };
  }

  if (st.inFlightHookPromise) {
    if (!process.env.VERCEL && stateKey && (stateKey !== st.inFlightStateKey || !respectSame)) {
      st.pendingState = stateKey;
      if (!respectSame) st.pendingForce = true;
      st.pendingSeq++;
      await persistState();
    }
    return { ok: true, configured: true, triggered: false, skippedReason: 'in-flight' };
  }

  const hookUrl = hook.url;
  const seqAtStart = st.pendingSeq;
  st.inFlightStateKey = stateKey;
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
      st.lastDeployAt = completedAt;
      if (stateKey) {
        st.lastDeployedState = stateKey;
        st.deployedStates.set(stateKey, completedAt);
        pruneDeployedStates(completedAt);
      }
      if (st.pendingSeq === seqAtStart) {
        st.pendingState = null;
        st.pendingForce = false;
      }
      await persistState();
      return { ok: true, configured: true, triggered: true };
    } catch (err) {
      // Never log the hook URL itself (it is a secret capability token).
      const safeErr = err instanceof Error ? err.message.replace(/https?:\/\/\S+/gi, '[redacted-url]') : 'unknown error';
      console.error('Vercel deploy hook error:', safeErr);
      if (!process.env.VERCEL && stateKey && st.pendingSeq === seqAtStart) {
        st.pendingState = stateKey;
        if (!respectSame) st.pendingForce = true;
        st.pendingSeq++;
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

  st.inFlightHookPromise = task;
  try {
    return await task;
  } finally {
    if (st.inFlightHookPromise === task) {
      st.inFlightHookPromise = null;
      st.inFlightStateKey = null;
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
  const st = getHookState();
  if (!st.pendingState) return null;

  return triggerVercelDeployHook(currentStateKey || st.pendingState, {
    respectSameStateCooldown: !st.pendingForce,
    respectAnyDeployCooldown: true,
  });
}

/** Test helper to reset in-memory state cleanly (not used in production paths). */
export function _resetVercelHookStateForTests(): void {
  const st = getHookState();
  st.stateLoaded = false;
  st.stateLoadPromise = null;
  st.lastDeployAt = 0;
  st.lastDeployedState = null;
  st.pendingState = null;
  st.pendingForce = false;
  st.pendingSeq = 0;
  st.inFlightHookPromise = null;
  st.inFlightStateKey = null;
  st.deployedStates.clear();
}
