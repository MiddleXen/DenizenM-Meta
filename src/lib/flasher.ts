/**
 * Flasher and smooth scroll utility for Denizen Meta documentation
 */

import { reconcileGuideLinksIn } from './companion-url';
import { ensureAnyRestAnchorMounted } from './doc-rest-registry';

declare global {
  interface Window {
    doFlashFor?: (elementId: string, e?: Event | React.MouseEvent | MouseEvent) => void;
    autoflash?: () => void;
  }
}

/** Offset so the table header is cleanly below the sticky top navbar. */
const NAVBAR_OFFSET = 72;
let scrollToken = 0;
let pendingFlashId: string | null = null;
let pendingFlashPath: string | null = null;
let lastFlashedKey: string | null = null;
let autoflashTimer: ReturnType<typeof setTimeout> | null = null;

function flashKey(id: string): string {
  return (typeof window !== 'undefined' ? window.location.pathname : '') + '#' + id;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function clampScrollY(y: number): number {
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  return Math.min(Math.max(0, y), maxScroll);
}

function targetTop(target: HTMLElement): number {
  return Math.max(0, target.getBoundingClientRect().top + (window.scrollY || window.pageYOffset || 0) - NAVBAR_OFFSET);
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function resolveAnchorElement(rawId: string): HTMLElement | null {
  if (!rawId || typeof document === 'undefined') return null;
  const decoded = safeDecode(rawId);
  const encoded = encodeURIComponent(decoded);
  const decodedLow = decoded.toLowerCase();
  const encodedLow = encodeURIComponent(decodedLow);

  const candidates = Array.from(
    new Set([
      rawId,
      decoded,
      encoded,
      decodedLow,
      encodedLow,
      `category-${decoded}`,
      `category-${encoded}`,
      `category-${decodedLow}`,
      `category-${encodedLow}`,
    ])
  );

  const findInDom = (): HTMLElement | null => {
    for (const id of candidates) {
      const el = document.getElementById(id);
      if (el) return el;
    }
    return null;
  };

  const found = findInDom();
  if (found) return found;

  if (ensureAnyRestAnchorMounted(...candidates)) {
    return findInDom();
  }
  return null;
}

/** If the user starts scrolling manually during a programmatic glide, stop immediately. */
function attachUserAbort(token: number, startedAt: number): () => void {
  const cancel = () => {
    if (performance.now() - startedAt < 24) return;
    if (token === scrollToken) {
      scrollToken++;
      pendingFlashId = null;
    }
  };
  const userEvents = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const;
  userEvents.forEach((type) => window.addEventListener(type, cancel, { once: true, passive: true }));
  return () => userEvents.forEach((type) => window.removeEventListener(type, cancel));
}

/**
 * Temporarily disables `content-visibility: auto` on cards right around `target` so jumping near
 * `target` from hundreds of thousands of pixels away renders real cards on the very first frame.
 */
function unlockNearbyCards(target: HTMLElement): () => void {
  const unlocked: HTMLElement[] = [];
  const unlock = (el: Element | null) => {
    if (el instanceof HTMLElement && el.classList.contains('doc-card') && !el.style.contentVisibility) {
      el.style.contentVisibility = 'visible';
      unlocked.push(el);
    }
  };
  const anchorBox = target.closest('.doc-card') || target.closest('.category_header_block') || target.closest('.category_title') || target;
  unlock(anchorBox);
  let prev = anchorBox.previousElementSibling;
  for (let i = 0; i < 10 && prev; i++, prev = prev.previousElementSibling) unlock(prev);
  let next = anchorBox.nextElementSibling;
  for (let i = 0; i < 10 && next; i++, next = next.nextElementSibling) unlock(next);

  return () => {
    requestAnimationFrame(() => {
      for (const el of unlocked) el.style.contentVisibility = '';
    });
  };
}

export function smoothScrollToTop(): void {
  if (typeof window === 'undefined') return;
  pendingFlashId = null;
  const token = ++scrollToken;
  let startY = window.scrollY || window.pageYOffset || 0;
  if (startY <= 0) return;

  if (prefersReducedMotion()) {
    window.scrollTo(0, 0);
    return;
  }

  const maxGlide = Math.max(1200, Math.round(window.innerHeight * 2.4));
  if (startY > maxGlide) {
    window.scrollTo({ top: maxGlide, behavior: 'instant' as ScrollBehavior });
    startY = maxGlide;
  }

  const startedAt = performance.now();
  const duration = Math.min(420, Math.max(220, startY * 0.18));
  const cleanup = attachUserAbort(token, startedAt);

  const step = (now: number) => {
    if (token !== scrollToken) {
      cleanup();
      return;
    }
    const p = Math.min(1, (now - startedAt) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    window.scrollTo(0, Math.round(startY * (1 - eased)));
    if (p < 1) {
      requestAnimationFrame(step);
    } else {
      cleanup();
    }
  };

  requestAnimationFrame(step);
}

function scrollToTarget(target: HTMLElement): void {
  const token = ++scrollToken;
  const restoreCards = unlockNearbyCards(target);
  const desired = clampScrollY(targetTop(target));
  let startY = window.scrollY || window.pageYOffset || 0;

  if (Math.abs(desired - startY) <= 2) {
    restoreCards();
    return;
  }

  if (prefersReducedMotion()) {
    window.scrollTo(0, desired);
    restoreCards();
    return;
  }

  const maxGlide = Math.max(1200, Math.round(window.innerHeight * 2.2));
  if (Math.abs(desired - startY) > maxGlide) {
    const direction = desired > startY ? 1 : -1;
    const approachY = clampScrollY(desired - direction * maxGlide);
    window.scrollTo({ top: approachY, behavior: 'instant' as ScrollBehavior });
    startY = window.scrollY || window.pageYOffset || approachY;
  }

  const startedAt = performance.now();
  const distance = Math.abs(clampScrollY(targetTop(target)) - startY);
  const duration = Math.min(420, Math.max(220, distance * 0.18));
  const cleanup = attachUserAbort(token, startedAt);

  const finish = () => {
    cleanup();
    restoreCards();
  };

  const step = (now: number) => {
    if (token !== scrollToken || !target.isConnected) {
      finish();
      return;
    }
    const p = Math.min(1, (now - startedAt) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    const liveDesired = clampScrollY(targetTop(target));
    window.scrollTo(0, Math.round(startY + (liveDesired - startY) * eased));
    if (p < 1) {
      requestAnimationFrame(step);
    } else {
      finish();
    }
  };

  requestAnimationFrame(step);
}

const relatedLoadPromises = new WeakMap<HTMLElement, Promise<boolean>>();

/** Keeps `.related-matches-toggle` button label, `aria-expanded`, and `.is-open` synced with `.related-matches-body`. */
export function syncRelatedToggleState(wrapper: Element | null, isOpen: boolean): void {
  if (!wrapper) return;
  const btn = wrapper.querySelector('button[data-related-toggle]') as HTMLButtonElement | null;
  if (!btn) return;
  btn.setAttribute('aria-expanded', String(isOpen));
  btn.classList.toggle('is-open', isOpen);
  const labelSpan = btn.querySelector('span');
  if (!labelSpan) return;
  if (!btn.dataset.closedLabelHtml) {
    btn.dataset.closedLabelHtml = labelSpan.innerHTML;
  }
  if (isOpen) {
    const count = Number(btn.dataset.relatedCount || 0);
    const noun = count === 1 ? 'entry' : 'entries';
    labelSpan.textContent = count > 0 ? `Hide ${count} other matching ${noun}` : 'Hide other matching entries';
  } else if (btn.dataset.closedLabelHtml) {
    labelSpan.innerHTML = btn.dataset.closedLabelHtml;
  }
}

/**
 * Fetches deferred `.related-matches-body` HTML once and injects it into `body` (leaving `body.hidden` untouched
 * so callers decide whether to expand it — e.g. user click always expands, deep `#hash` only expands on hit).
 */
export async function ensureDeferredRelatedLoaded(wrapper: Element): Promise<boolean> {
  const body = wrapper.querySelector('.related-matches-body') as HTMLElement | null;
  if (!body || body.dataset.relatedDeferred !== '1') return true;

  const existing = relatedLoadPromises.get(body);
  if (existing) return existing;

  const root = wrapper.closest('[data-related-rest-url]') as HTMLElement | null;
  const restUrl = root?.dataset.relatedRestUrl;
  if (!restUrl) return false;

  const btn = wrapper.querySelector('button[data-related-toggle]') as HTMLButtonElement | null;
  const labelSpan = btn?.querySelector('span') || null;
  if (btn && labelSpan && !btn.dataset.closedLabelHtml) {
    btn.dataset.closedLabelHtml = labelSpan.innerHTML;
  }
  body.dataset.relatedLoading = '1';
  if (labelSpan) labelSpan.textContent = 'Loading other matching entries…';

  const task = (async () => {
    try {
      const res = await fetch(restUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      if (!body.isConnected) return false;
      body.innerHTML = html;
      reconcileGuideLinksIn(body);
      delete body.dataset.relatedDeferred;
      delete body.dataset.relatedLoading;
      if (btn && labelSpan && btn.dataset.closedLabelHtml && body.hidden) {
        labelSpan.innerHTML = btn.dataset.closedLabelHtml;
      }
      return true;
    } catch {
      delete body.dataset.relatedLoading;
      if (btn && labelSpan && btn.dataset.closedLabelHtml) {
        labelSpan.innerHTML = btn.dataset.closedLabelHtml;
      }
      return false;
    } finally {
      relatedLoadPromises.delete(body);
    }
  })();

  relatedLoadPromises.set(body, task);
  return task;
}

function flashAndScrollElement(flashable: HTMLElement, allowReset = true): void {
  // Unhide if target happens to be inside a collapsed related-matches section
  const hiddenParent = flashable.closest('.related-matches-body[hidden]') as HTMLElement | null;
  if (hiddenParent) {
    hiddenParent.hidden = false;
    syncRelatedToggleState(hiddenParent.closest('.related-matches-wrapper'), true);
  }

  // If an active DocFilterBar filter currently hides this card/category (or its .doc-rest-chunk), auto-reset before scrolling.
  if (allowReset) {
    const cardOrCat = (flashable.closest('.doc-card') || flashable.closest('.category_header_block')) as HTMLElement | null;
    if (cardOrCat && (getComputedStyle(cardOrCat).display === 'none' || cardOrCat.getClientRects().length === 0)) {
      window.dispatchEvent(new CustomEvent('agy:reset-doc-filters'));
      let attempts = 0;
      const waitUntilVisible = () => {
        if (!flashable.isConnected) return;
        if (cardOrCat.getClientRects().length > 0 && getComputedStyle(cardOrCat).display !== 'none') {
          flashAndScrollElement(flashable, false);
          return;
        }
        if (attempts++ < 30) {
          requestAnimationFrame(waitUntilVisible);
        }
      };
      requestAnimationFrame(waitUntilVisible);
      return;
    }
  }

  const target = (flashable.closest('table') || flashable.closest('.category_title') || flashable) as HTMLElement;
  target.classList.remove('flash');
  void target.offsetWidth;
  target.classList.add('flash');

  scrollToTarget(target);
}

export function doFlashFor(
  elementId: string,
  e?: Event | React.MouseEvent | MouseEvent,
  updateHash = true
): void {
  if (e && 'preventDefault' in e && typeof e.preventDefault === 'function') {
    e.preventDefault();
  }

  if (!elementId || typeof document === 'undefined') return;
  const decoded = safeDecode(elementId);

  if (autoflashTimer) {
    clearTimeout(autoflashTimer);
    autoflashTimer = null;
  }

  // Always update URL hash immediately so even deferred DocRestLoader chunks know where to jump.
  if (updateHash && window.history && window.history.pushState) {
    const cleanHash = '#' + encodeURIComponent(decoded);
    if (window.location.hash !== cleanHash) {
      window.history.pushState(null, '', cleanHash);
    }
  }

  const flashable = resolveAnchorElement(decoded);
  if (!flashable) {
    // Target may still be streaming in via DocRestLoader or inside a deferred related-matches section.
    pendingFlashId = decoded;
    pendingFlashPath = window.location.pathname;
    const deferredBody = document.querySelector('.related-matches-body[data-related-deferred="1"]');
    const deferredWrapper = deferredBody?.closest('.related-matches-wrapper');
    if (deferredWrapper) {
      void ensureDeferredRelatedLoaded(deferredWrapper).then((ok) => {
        if (ok && pendingFlashId === decoded) {
          tryFlushPendingFlash();
        }
      });
    }
    return;
  }

  pendingFlashId = null;
  pendingFlashPath = null;
  lastFlashedKey = flashKey(decoded);
  flashAndScrollElement(flashable);
}

/**
 * Called by DocRestLoader as chunks arrive and by DocFilterBar when a streamed DocPageLayout mounts,
 * so clicking a category chip or opening a deep `#hash` jumps as soon as that card/category enters
 * the DOM (even if RootLayout/FlasherInit hydrated before the page streamed in).
 */
export function tryFlushPendingFlash(): boolean {
  if (typeof window === 'undefined') return false;
  if (pendingFlashPath && pendingFlashPath !== window.location.pathname) {
    pendingFlashId = null;
    pendingFlashPath = null;
  }
  const hashCandidate = window.location.hash.length > 1 ? safeDecode(window.location.hash.slice(1)) : null;
  const candidate =
    pendingFlashId || (hashCandidate && flashKey(hashCandidate) !== lastFlashedKey ? hashCandidate : null);
  if (!candidate) return false;

  const el = resolveAnchorElement(candidate);
  if (!el) {
    const deferredBody = document.querySelector('.related-matches-body[data-related-deferred="1"]');
    const deferredWrapper = deferredBody?.closest('.related-matches-wrapper');
    if (deferredWrapper) {
      pendingFlashId = candidate;
      pendingFlashPath = window.location.pathname;
      void ensureDeferredRelatedLoaded(deferredWrapper).then((ok) => {
        if (ok && pendingFlashId === candidate) {
          tryFlushPendingFlash();
        }
      });
    }
    return false;
  }

  if (autoflashTimer) {
    clearTimeout(autoflashTimer);
    autoflashTimer = null;
  }
  pendingFlashId = null;
  pendingFlashPath = null;
  lastFlashedKey = flashKey(candidate);
  flashAndScrollElement(el);
  return true;
}

export function clearPendingFlash(): void {
  const curPath = typeof window !== 'undefined' ? window.location.pathname : null;
  if (!pendingFlashPath || pendingFlashPath !== curPath) {
    pendingFlashId = null;
    pendingFlashPath = null;
  }
  if (lastFlashedKey && curPath && !lastFlashedKey.startsWith(curPath + '#')) {
    lastFlashedKey = null;
  }
  if (autoflashTimer) {
    clearTimeout(autoflashTimer);
    autoflashTimer = null;
  }
}

export function autoflash(): void {
  if (typeof window === 'undefined') return;
  const hash = window.location.hash;
  if (!hash || hash.length < 2) return;
  const targetId = safeDecode(hash.substring(1));
  if (autoflashTimer) clearTimeout(autoflashTimer);
  autoflashTimer = setTimeout(() => {
    autoflashTimer = null;
    if (lastFlashedKey === flashKey(targetId) && !pendingFlashId) return;
    doFlashFor(targetId, undefined, false);
  }, 60);
}

export function initFlasher(): () => void {
  if (typeof window === 'undefined') return () => {};

  window.doFlashFor = doFlashFor;
  window.autoflash = autoflash;

  const onHashChange = () => {
    lastFlashedKey = null;
    autoflash();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoflash, { once: true });
  } else {
    autoflash();
  }

  window.addEventListener('hashchange', onHashChange);

  return () => {
    window.removeEventListener('hashchange', onHashChange);
    if (autoflashTimer) {
      clearTimeout(autoflashTimer);
      autoflashTimer = null;
    }
  };
}
