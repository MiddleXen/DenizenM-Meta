import React from 'react';
import Link from 'next/link';
import { BookOpen, Braces } from 'lucide-react';
import { defaultGuideUrl } from '@/lib/companion-url';
import { GuideLink } from './GuideLink';
import { MetaUpdatedNote } from './WhatsNew';

function GithubIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
      />
    </svg>
  );
}

function DiscordIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

export function Footer() {
  const guideBaseUrl = defaultGuideUrl();

  return (
    <footer className="w-full border-t border-[var(--table-border)] bg-[var(--card-bg)]/50 mt-10 sm:mt-16">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-6 sm:gap-8">
          {/* Brand & Info */}
          <div className="sm:col-span-2 space-y-2.5">
            <div className="flex items-center gap-2">
              <span className="font-display font-bold text-base tracking-tight text-[var(--text-page)]">
                DenizenM Meta
              </span>
            </div>
            <p className="text-xs text-[var(--text-muted)] max-w-sm leading-relaxed">
              Fast, high-performance meta-documentation explorer for DenizenM script commands, tags, events, mechanisms, and object types.
            </p>
            <p className="text-[11px] text-[var(--text-muted)] opacity-80">
              Documentation compiled from{' '}
              <a
                href="https://github.com/Energobro/DenizenM-Tjtoxshpilivili1"
                target="_blank"
                rel="noreferrer"
                className="underline hover:text-[var(--accent-primary)] transition-colors"
              >
                DenizenM-Tjtoxshpilivili1
              </a>{' '}
              &amp;{' '}
              <a
                href="https://github.com/Energobro/DenizenM-Core"
                target="_blank"
                rel="noreferrer"
                className="underline hover:text-[var(--accent-primary)] transition-colors"
              >
                DenizenM-Core
              </a>.
            </p>
          </div>

          {/* Quick Links */}
          <div className="space-y-2">
            <h4 className="font-display text-[11px] font-semibold uppercase tracking-wider text-[var(--text-page)]">
              Documentation
            </h4>
            <ul className="space-y-1.5 text-xs text-[var(--text-muted)]">
              <li>
                <Link href="/Docs/Commands" className="hover:text-[var(--accent-primary)] transition-colors">
                  Commands
                </Link>
              </li>
              <li>
                <Link href="/Docs/Tags" className="hover:text-[var(--accent-primary)] transition-colors">
                  Tags
                </Link>
              </li>
              <li>
                <Link href="/Docs/Events" className="hover:text-[var(--accent-primary)] transition-colors">
                  Events
                </Link>
              </li>
              <li>
                <Link href="/Docs/Mechanisms" className="hover:text-[var(--accent-primary)] transition-colors">
                  Mechanisms
                </Link>
              </li>
              <li>
                <Link href="/Docs/ObjectTypes" className="hover:text-[var(--accent-primary)] transition-colors">
                  Object Types
                </Link>
              </li>
              <li>
                <Link href="/Docs/Languages" className="hover:text-[var(--accent-primary)] transition-colors">
                  Languages
                </Link>
              </li>
              <li>
                <Link href="/Docs/Actions" className="hover:text-[var(--accent-primary)] transition-colors">
                  NPC Actions
                </Link>
              </li>
            </ul>
          </div>

          {/* Community & Links */}
          <div className="space-y-2">
            <h4 className="font-display text-[11px] font-semibold uppercase tracking-wider text-[var(--text-page)]">
              Community &amp; Source
            </h4>
            <ul className="space-y-1.5 text-xs text-[var(--text-muted)]">
              <li>
                <a
                  href="https://discord.gg/F2nftfP3nq"
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-[#5865F2] transition-colors inline-flex items-center gap-1.5 leading-none"
                >
                  <DiscordIcon className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="leading-none">Discord Community</span>
                </a>
              </li>
              <li>
                <GuideLink
                  defaultBaseUrl={guideBaseUrl}
                  className="hover:text-[var(--accent-primary)] transition-colors inline-flex items-center gap-1.5 leading-none"
                >
                  <BookOpen className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="leading-none">DenizenM Guide</span>
                </GuideLink>
              </li>
              <li>
                <a
                  href="https://github.com/Energobro/DenizenM-Tjtoxshpilivili1"
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-[var(--text-page)] transition-colors inline-flex items-center gap-1.5 leading-none"
                >
                  <GithubIcon className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="leading-none">GitHub Repository</span>
                </a>
              </li>
              <li>
                <a
                  href="/api/search"
                  target="_blank"
                  rel="noreferrer"
                  title="Public JSON search API, eg /api/search?q=narrate"
                  className="hover:text-[var(--accent-primary)] transition-colors inline-flex items-center gap-1.5 leading-none"
                >
                  <Braces className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="leading-none">JSON Search API</span>
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-8 pt-4 border-t border-[var(--row-border)] flex flex-col sm:flex-row items-center justify-between text-[11px] text-[var(--text-muted)] gap-2 text-center sm:text-left">
          <span>
            &copy; 2026 MiddleXen (
            <a
              href="https://github.com/MiddleXen/DenizenM-Meta/blob/main/LICENSE"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-[var(--accent-primary)] transition-colors"
            >
              MIT License
            </a>
            ) &middot; Denizen &amp; Meta &copy; The Denizen Script Team (
            <a
              href="https://github.com/DenizenScript/Denizen/blob/dev/LICENSE.txt"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-[var(--accent-primary)] transition-colors"
            >
              MIT License
            </a>
            )
          </span>
          <MetaUpdatedNote />
        </div>
      </div>
    </footer>
  );
}
