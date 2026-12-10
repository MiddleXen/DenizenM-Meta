'use client';

import React, { useEffect, useState } from 'react';
import { resolveGuideUrlForHost } from '@/lib/companion-url';

interface GuideLinkProps extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  defaultBaseUrl: string;
  path?: string;
}

/**
 * Domain-aware external link to DenizenM Guide:
 * - Renders `defaultBaseUrl` passed from Server Components on SSR with zero hydration mismatch.
 * - Reconciles against `window.location.hostname` on mount so `*.vercel.app` always links to
 *   `denizenm-guide.vercel.app` and `*.middlexen.dev` always links to `denizenm-guide.middlexen.dev`.
 */
export function GuideLink({
  defaultBaseUrl,
  path = '/',
  target = '_blank',
  rel = 'noopener noreferrer',
  children,
  ...rest
}: GuideLinkProps) {
  const cleanDefault = defaultBaseUrl.replace(/\/+$/, '');
  const [baseUrl, setBaseUrl] = useState(cleanDefault);

  useEffect(() => {
    const resolved = resolveGuideUrlForHost(window.location.hostname, cleanDefault);
    if (resolved !== baseUrl) {
      setBaseUrl(resolved);
    }
  }, [cleanDefault, baseUrl]);

  const normalizedPath = !path || path === '/' ? '/' : path.startsWith('/') ? path : `/${path}`;

  return (
    <a href={`${baseUrl}${normalizedPath}`} target={target} rel={rel} {...rest}>
      {children}
    </a>
  );
}
