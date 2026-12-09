'use client';

import React, { useEffect, useState, useMemo, useRef, useDeferredValue } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, BookOpen, Code, Tag, Zap, Cpu, Terminal, FileCode } from 'lucide-react';
import { SearchSuggestion, filterSuggestions, parseSuggestionsPayload, warmSuggestionsIndex } from '@/lib/suggestions';
import { encodePathSegment } from '@/lib/util';

interface SearchAutocompleteProps {
  query: string;
  isOpen: boolean;
  onClose: () => void;
  onSelect?: (item?: SearchSuggestion) => void;
  activeIndex: number;
  setActiveIndex: React.Dispatch<React.SetStateAction<number>>;
  categoryFilter?: string;
  basePath?: string;
  className?: string;
  inline?: boolean;
}

let memorySuggestions: SearchSuggestion[] | null = null;
let fetchPromise: Promise<SearchSuggestion[]> | null = null;
let suggestionsVersion = '';
let loadedVersion = '';

export function setSuggestionsVersion(version?: string | null): void {
  const clean = version ? String(version).replace(/\W/g, '') : '';
  if (clean && clean !== suggestionsVersion) {
    suggestionsVersion = clean;
    if (loadedVersion !== clean) {
      memorySuggestions = null;
      fetchPromise = null;
    }
  }
}

async function getSuggestionsData(): Promise<SearchSuggestion[]> {
  if (memorySuggestions) return memorySuggestions;
  if (fetchPromise) return fetchPromise;

  const ver = suggestionsVersion;
  const url = ver ? `/data/search-suggestions.json?v=${encodeURIComponent(ver)}` : '/data/search-suggestions.json';
  const cacheMode: RequestCache = ver ? 'force-cache' : 'no-cache';

  const currentFetch = (async () => {
    try {
      const res = await fetch(url, { cache: cacheMode });
      if (res.ok) {
        const raw = await res.json();
        const data = parseSuggestionsPayload(raw);
        warmSuggestionsIndex(data);
        if (!suggestionsVersion || suggestionsVersion === ver) {
          memorySuggestions = data;
          loadedVersion = ver;
        }
        return data;
      }
    } catch (e) {
      console.warn('Failed to load search suggestions json:', e);
    }
    if (fetchPromise === currentFetch) fetchPromise = null;
    return [];
  })();

  fetchPromise = currentFetch;
  return currentFetch;
}

export function preloadSuggestions(): void {
  if (!memorySuggestions) void getSuggestionsData();
}

function buildHighlightTokens(rawQuery: string): { regex: RegExp; lowerSet: Set<string> } | null {
  const clean = rawQuery.trim().slice(0, 200).replace(/^<|>$/g, '');
  if (!clean) return null;

  // Split on whitespace and also include dot-separated sub-tokens (so `player.name` highlights `Player` and `name` in `<PlayerTag.name>`)
  const rawTokens = clean
    .split(/[\s.[\]]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (rawTokens.length === 0) return null;

  // Sort longest first so multi-char tokens match before single-char prefixes
  const unique = Array.from(new Set(rawTokens))
    .sort((a, b) => b.length - a.length)
    .slice(0, 20);
  const escaped = unique.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return {
    regex: new RegExp(`(${escaped.join('|')})`, 'gi'),
    lowerSet: new Set(unique.map((u) => u.toLowerCase())),
  };
}

export function SearchAutocomplete({
  query,
  isOpen,
  onClose,
  onSelect,
  activeIndex,
  setActiveIndex,
  categoryFilter,
  basePath,
  className = '',
  inline = false,
}: SearchAutocompleteProps) {
  const router = useRouter();
  const deferredQuery = useDeferredValue(query);
  const [allSuggestions, setAllSuggestions] = useState<SearchSuggestion[] | null>(memorySuggestions);
  const [loadFailed, setLoadFailed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const visible = isOpen && query.trim().length > 0;

  useEffect(() => {
    if (!visible || allSuggestions) return;
    let alive = true;
    setLoadFailed(false);
    getSuggestionsData().then((data) => {
      if (!alive) return;
      if (data && data.length > 0) setAllSuggestions(data);
      else setLoadFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [visible, allSuggestions]);

  const matches = useMemo(() => {
    if (!visible || !allSuggestions) return [];
    return filterSuggestions(allSuggestions, deferredQuery, 25, categoryFilter);
  }, [visible, allSuggestions, deferredQuery, categoryFilter]);

  const highlighter = useMemo(() => buildHighlightTokens(deferredQuery), [deferredQuery]);

  useEffect(() => {
    if (activeIndex > -1 && activeIndex >= matches.length) {
      setActiveIndex(matches.length - 1);
    }
  }, [activeIndex, matches.length, setActiveIndex]);

  useEffect(() => {
    itemRefs.current = itemRefs.current.slice(0, matches.length);
  }, [matches.length]);

  useEffect(() => {
    if (activeIndex >= 0 && itemRefs.current[activeIndex]) {
      itemRefs.current[activeIndex]?.scrollIntoView({
        block: 'nearest',
        behavior: 'smooth',
      });
    }
  }, [activeIndex]);

  useEffect(() => {
    const handleKeyDownCapture = (e: KeyboardEvent) => {
      if (!isOpen) return;
      if (e.key === 'Enter' && activeIndex >= 0 && matches[activeIndex]) {
        e.preventDefault();
        e.stopPropagation();
        const selectedItem = matches[activeIndex];
        onClose();
        if (onSelect) onSelect(selectedItem);
        if (typeof window !== 'undefined' && selectedItem.href !== window.location.pathname) {
          window.dispatchEvent(new CustomEvent('agy:nav-start'));
        }
        router.push(selectedItem.href);
      }
    };
    window.addEventListener('keydown', handleKeyDownCapture, true);
    return () => window.removeEventListener('keydown', handleKeyDownCapture, true);
  }, [isOpen, activeIndex, matches, onClose, onSelect, router]);

  if (!isOpen || !query.trim()) {
    return null;
  }

  const getTypeBadge = (type: SearchSuggestion['type']) => {
    switch (type) {
      case 'Command':
        return (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold leading-none bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
            <Terminal className="w-2.5 h-2.5" />
            <span>CMD</span>
          </span>
        );
      case 'Tag':
        return (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold leading-none bg-sky-500/15 text-sky-600 dark:text-sky-400 border border-sky-500/30">
            <Tag className="w-2.5 h-2.5" />
            <span>TAG</span>
          </span>
        );
      case 'Event':
        return (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold leading-none bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30">
            <Zap className="w-2.5 h-2.5" />
            <span>EVENT</span>
          </span>
        );
      case 'Mechanism':
        return (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold leading-none bg-purple-500/15 text-purple-600 dark:text-purple-400 border border-purple-500/30">
            <Cpu className="w-2.5 h-2.5" />
            <span>MECH</span>
          </span>
        );
      case 'ObjectType':
        return (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold leading-none bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30">
            <Code className="w-2.5 h-2.5" />
            <span>TYPE</span>
          </span>
        );
      case 'Language':
        return (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold leading-none bg-teal-500/15 text-teal-600 dark:text-teal-400 border border-teal-500/30">
            <BookOpen className="w-2.5 h-2.5" />
            <span>LANG</span>
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold leading-none bg-[var(--accent-soft)] text-[var(--text-muted)] border border-[var(--table-border)]">
            <FileCode className="w-2.5 h-2.5" />
            <span>{type}</span>
          </span>
        );
    }
  };

  const renderHighlighted = (text: string) => {
    if (!highlighter) return text;
    const parts = text.split(highlighter.regex);
    return (
      <>
        {parts.map((part, i) =>
          highlighter.lowerSet.has(part.toLowerCase()) ? (
            <span key={i} className="font-bold text-[var(--accent-primary)]">
              {part}
            </span>
          ) : (
            part
          )
        )}
      </>
    );
  };

  const handleItemClick = (item: SearchSuggestion) => {
    onClose();
    if (onSelect) onSelect(item);
    if (typeof window !== 'undefined' && item.href !== window.location.pathname) {
      window.dispatchEvent(new CustomEvent('agy:nav-start'));
    }
    router.push(item.href);
  };

  const positionClass = inline
    ? 'relative mt-2 w-full'
    : 'absolute left-0 right-0 w-full max-w-full top-full mt-2 z-[100]';

  return (
    <div
      className={`search-autocomplete-panel @container ${positionClass} rounded-xl bg-[var(--card-bg)] border border-[var(--table-border)] shadow-xl overflow-hidden text-left box-border ${className}`}
    >
      <div className="px-3.5 py-2 text-[11px] font-semibold text-[var(--text-muted)] uppercase tracking-wider flex items-center justify-between border-b border-[var(--row-border)] bg-[var(--primary-row-bg)]">
        <div className="flex items-center gap-1.5 min-w-0 whitespace-nowrap">
          <span className="truncate">{categoryFilter ? `${categoryFilter} Suggestions` : 'Suggestions'}</span>
          {matches.length > 0 && (
            <span className="flex-shrink-0 px-1.5 py-0.5 inline-flex items-center justify-center leading-none rounded-full text-[10px] font-bold bg-[var(--accent-soft)] text-[var(--accent-primary)]">
              {matches.length}
            </span>
          )}
        </div>
        {/* Only when the panel itself is wide enough (container query), so it can never collide with the count. */}
        <span className="hidden @[24rem]:inline-block flex-shrink-0 ml-3 whitespace-nowrap normal-case tracking-normal text-[10px] text-[var(--text-muted)] opacity-75 font-mono">
          ↑↓ navigate &bull; ↵ select
        </span>
      </div>

      <div
        ref={listRef}
        className="max-h-[50dvh] sm:max-h-[440px] overflow-y-auto overscroll-contain divide-y divide-[var(--row-border)] py-1"
        style={{ contentVisibility: 'auto' }}
      >
        {!allSuggestions && !loadFailed ? (
          <div className="px-4 py-5 text-xs text-center text-[var(--text-muted)]">Loading suggestions&hellip;</div>
        ) : matches.length > 0 ? (
          matches.map((item, idx) => {
            const isSelected = activeIndex === idx;
            return (
              <div
                key={item.href}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                onMouseMove={() => setActiveIndex(idx)}
                onClick={() => handleItemClick(item)}
                className={`px-3.5 py-3 sm:py-2.5 flex items-center justify-between gap-3 cursor-pointer transition-colors duration-100 ${
                  isSelected
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                    : 'text-[var(--text-page)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-primary)]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  {getTypeBadge(item.type)}
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-xs font-semibold truncate">
                      {renderHighlighted(item.name)}
                    </div>
                    {item.description && (
                      <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                        {item.description}
                      </div>
                    )}
                  </div>
                </div>

                <ArrowRight
                  className={`w-3.5 h-3.5 flex-shrink-0 transition-transform ${
                    isSelected ? 'translate-x-1 text-[var(--accent-primary)]' : 'text-[var(--text-muted)] opacity-45'
                  }`}
                />
              </div>
            );
          })
        ) : loadFailed ? (
          <div className="px-4 py-5 text-xs text-center text-[var(--text-muted)]">
            Could not load suggestions. Press{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-[var(--code-bg)] font-mono text-[10px] border border-[var(--code-border)]">
              Enter
            </kbd>{' '}
            to search full documentation.
          </div>
        ) : (
          <div className="px-4 py-5 text-xs text-center text-[var(--text-muted)]">
            No direct matches for &ldquo;<strong>{query}</strong>&rdquo;. Press{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-[var(--code-bg)] font-mono text-[10px] border border-[var(--code-border)]">
              Enter
            </kbd>{' '}
            to search full documentation.
          </div>
        )}
      </div>

      {/* Footer link to full search */}
      <div className="p-2 border-t border-[var(--row-border)] bg-[var(--primary-row-bg)]">
        <Link
          href={
            categoryFilter && basePath
              ? `${basePath}/${encodePathSegment(query.trim())}`
              : `/Docs/Search/${encodePathSegment(query.trim())}`
          }
          onClick={() => {
            onClose();
            if (onSelect) onSelect();
          }}
          className="w-full px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium text-[var(--text-muted)] hover:text-[var(--accent-primary)] hover:bg-[var(--accent-soft)] flex items-center justify-between gap-2 transition-colors no-underline hover:no-underline min-w-0"
        >
          <span className="flex items-center gap-1.5 truncate min-w-0 flex-1">
            <span className="flex-shrink-0">
              {categoryFilter ? `Search in ${categoryFilter}s for` : 'Search all for'}
            </span>
            <span className="font-bold text-[var(--text-page)] truncate">
              &ldquo;{query}&rdquo;
            </span>
          </span>
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--code-bg)] border border-[var(--code-border)] text-[var(--text-muted)] flex-shrink-0">
            ↵ Enter
          </span>
        </Link>
      </div>
    </div>
  );
}
