import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  defaultGuideUrl,
  GUIDE_URL_MIDDLEXEN,
  GUIDE_URL_VERCEL,
  normalizeGuidePath,
  resolveGuideUrlForHost,
  rewriteGuideHref,
  rewriteGuideHrefForHost,
} from '../src/lib/companion-url';
import { parseLinksHelper } from '../src/lib/highlighter';
import { cleanPlainSummary } from '../src/lib/doc-pages';

function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    prev[key] = process.env[key];
    const val = overrides[key];
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
  try {
    fn();
  } finally {
    for (const [key, val] of Object.entries(prev)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  }
}

test('companion-url resolves and rewrites Guide links between Vercel and MiddleXen domains', () => {
  assert.equal(resolveGuideUrlForHost('denizenm-meta.vercel.app'), GUIDE_URL_VERCEL);
  assert.equal(resolveGuideUrlForHost('denizenm-meta-git-main.vercel.app'), GUIDE_URL_VERCEL);
  assert.equal(resolveGuideUrlForHost('denizenm-meta.middlexen.dev'), GUIDE_URL_MIDDLEXEN);
  assert.equal(resolveGuideUrlForHost('localhost:8098', GUIDE_URL_VERCEL), GUIDE_URL_VERCEL);

  assert.equal(normalizeGuidePath(''), '/');
  assert.equal(normalizeGuidePath('/'), '/');
  assert.equal(normalizeGuidePath('/guides/basics/flags.html'), '/guides/basics/flags');
  assert.equal(normalizeGuidePath('/guides/basics/index.html#sec'), '/guides/basics#sec');
  assert.equal(normalizeGuidePath('/guides/basics/if-command.html?q=1#op'), '/guides/basics/if-command?q=1#op');

  assert.equal(
    rewriteGuideHref('https://guide.denizenscript.com/guides/basics/flags.html', GUIDE_URL_VERCEL),
    'https://denizenm-guide.vercel.app/guides/basics/flags'
  );
  assert.equal(
    rewriteGuideHref('http://guide.denizenscript.com/guides/basics/loops.html', GUIDE_URL_MIDDLEXEN),
    'https://denizenm-guide.middlexen.dev/guides/basics/loops'
  );
  assert.equal(
    rewriteGuideHrefForHost('https://denizenm-guide.middlexen.dev/guides/basics/if-command', 'denizenm-meta.vercel.app'),
    'https://denizenm-guide.vercel.app/guides/basics/if-command'
  );
  assert.equal(
    rewriteGuideHrefForHost('https://denizenm-guide.vercel.app/guides/basics/if-command', 'denizenm-meta.middlexen.dev'),
    'https://denizenm-guide.middlexen.dev/guides/basics/if-command'
  );
  assert.equal(rewriteGuideHref('https://github.com/MiddleXen/DenizenM-Meta', GUIDE_URL_VERCEL), null);
  assert.equal(rewriteGuideHref('https://denizenm-guide.middlexen.dev.evil.com/guides', GUIDE_URL_VERCEL), null);

  withEnv(
    {
      NEXT_PUBLIC_SITE_URL: undefined,
      NEXT_PUBLIC_GUIDE_URL: undefined,
      VERCEL: '1',
      VERCEL_PROJECT_PRODUCTION_URL: 'denizenm-meta.vercel.app',
      VERCEL_URL: undefined,
    },
    () => {
      assert.equal(defaultGuideUrl(), GUIDE_URL_VERCEL);
    }
  );

  withEnv(
    {
      NEXT_PUBLIC_SITE_URL: 'https://denizenm-meta.middlexen.dev',
      NEXT_PUBLIC_GUIDE_URL: undefined,
      VERCEL: undefined,
      VERCEL_PROJECT_PRODUCTION_URL: undefined,
      VERCEL_URL: undefined,
    },
    () => {
      assert.equal(defaultGuideUrl(), GUIDE_URL_MIDDLEXEN);
    }
  );
});

test('highlighter and cleanPlainSummary rewrite HTTPS and HTTP Guide links while blocking unsafe schemes', () => {
  withEnv(
    {
      NEXT_PUBLIC_SITE_URL: undefined,
      NEXT_PUBLIC_GUIDE_URL: undefined,
      VERCEL: '1',
      VERCEL_PROJECT_PRODUCTION_URL: 'denizenm-meta.vercel.app',
      VERCEL_URL: undefined,
    },
    () => {
      const httpsLink = parseLinksHelper('See <@link url https://guide.denizenscript.com/guides/basics/flags.html>.');
      assert.match(httpsLink, /href="https:\/\/denizenm-guide\.vercel\.app\/guides\/basics\/flags"/);
      assert.doesNotMatch(httpsLink, /guide\.denizenscript\.com/);

      const httpGuideLink = parseLinksHelper('See <@link url http://guide.denizenscript.com/guides/basics/loops.html>.');
      assert.match(httpGuideLink, /href="https:\/\/denizenm-guide\.vercel\.app\/guides\/basics\/loops"/);
      assert.doesNotMatch(httpGuideLink, /Link Blocked/);

      const unsafeHttp = parseLinksHelper('See <@link url http://example.com/test>.');
      assert.match(unsafeHttp, /Link Blocked/);

      const unsafeJs = parseLinksHelper('See <@link url javascript:alert(1)>.');
      assert.match(unsafeJs, /Link Blocked/);

      const summary = cleanPlainSummary(
        'See also the guide page at <@link url https://guide.denizenscript.com/guides/basics/flags.html>.',
        260
      );
      assert.equal(summary, 'See also the guide page at https://denizenm-guide.vercel.app/guides/basics/flags.');
    }
  );
});

test('UI components enforce disabled ligatures, dual MIT licenses, and dynamic Guide link reconciliation', () => {
  const cssSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/globals.css'), 'utf8');
  assert.match(cssSrc, /--default-mono-font-feature-settings:\s*"liga" 0,\s*"calt" 0/);
  assert.match(cssSrc, /font-variant-ligatures:\s*none/);
  assert.match(cssSrc, /"calt"\s*0/);

  const footerSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/Footer.tsx'), 'utf8');
  assert.match(footerSrc, /MiddleXen\/DenizenM-Meta\/blob\/main\/LICENSE/);
  assert.match(footerSrc, /DenizenScript\/Denizen\/blob\/dev\/LICENSE\.txt/);

  const navbarSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/Navbar.tsx'), 'utf8');
  assert.doesNotMatch(navbarSrc, /Beginner's Guide/);
  assert.match(navbarSrc, /DenizenM Guide/);

  const restLoaderSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/DocRestLoader.tsx'), 'utf8');
  assert.match(restLoaderSrc, /reconcileGuideLinksIn\(/);

  const flasherSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/flasher.ts'), 'utf8');
  assert.match(flasherSrc, /reconcileGuideLinksIn\(/);
});
