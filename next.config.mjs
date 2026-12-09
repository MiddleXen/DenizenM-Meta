import { fileURLToPath } from 'node:url';

// Absolute path of this project. Pinning it stops Next.js from picking up an unrelated
// package-lock.json in a parent folder (e.g. ~/Downloads) as the workspace root.
const projectRoot = fileURLToPath(new URL('.', import.meta.url));

/** @type {import('next').NextConfig} */
const isProd = process.env.NODE_ENV === 'production';

const cspDirectives = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? '' : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join('; ');

const nextConfig = {
  poweredByHeader: false,
  // Nginx handles Brotli/gzip compression on self-hosted VDS (and strips upstream Accept-Encoding);
  // disabling Next.js compression there avoids redundant middleware work and duplicate Vary headers.
  compress: Boolean(process.env.VERCEL),
  images: {
    unoptimized: true,
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // Nobody may frame the site (clickjacking); link previews (Discord etc.) use meta tags, not frames.
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: cspDirectives },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
        ],
      },
      {
        source: '/data/:file(search-suggestions|changelog|meta-index).json',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=300, s-maxage=300, stale-while-revalidate=3600' },
        ],
      },
    ];
  },
  turbopack: {
    root: projectRoot,
  },
  outputFileTracingRoot: projectRoot,
  serverExternalPackages: ['adm-zip'],
  outputFileTracingIncludes: {
    '/**': ['./public/data/**'],
  },
  cacheMaxMemorySize: 20 * 1024 * 1024,
  compiler: {
    removeConsole: isProd ? { exclude: ['error', 'warn'] } : false,
  },
  experimental: {
    optimizeCss: true,
    optimizePackageImports: ['lucide-react'],
    ...(process.env.VERCEL ? {} : { isrFlushToDisk: false }),
  },
  async rewrites() {
    const docSections = [
      ['commands', 'Commands'],
      ['tags', 'Tags'],
      ['events', 'Events'],
      ['mechanisms', 'Mechanisms'],
      ['actions', 'Actions'],
      ['languages', 'Languages'],
      ['objecttypes', 'ObjectTypes'],
      ['object-types', 'ObjectTypes'],
      ['search', 'Search'],
    ];
    const sectionRewrites = docSections.flatMap(([lower, canonical]) => [
      { source: `/docs/${lower}`, destination: `/Docs/${canonical}` },
      { source: `/docs/${lower}/:path*`, destination: `/Docs/${canonical}/:path*` },
    ]);
    return [
      ...sectionRewrites,
      {
        source: '/docs',
        destination: '/Docs',
      },
      {
        source: '/docs/:path*',
        destination: '/Docs/:path*',
      },
      {
        source: '/webhook/reload',
        destination: '/Webhook/Reload',
      },
      {
        source: '/webhook/:path*',
        destination: '/Webhook/:path*',
      },
    ];
  },
};

export default nextConfig;
