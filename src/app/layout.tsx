import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import { ThemeProvider, Theme } from '@/components/ThemeProvider';
import { Navbar } from '@/components/Navbar';
import { Footer } from '@/components/Footer';
import { SearchProvider } from '@/components/SearchContext';
import { BackToTop } from '@/components/BackToTop';
import { NavigationProgressBar } from '@/components/NavigationProgressBar';
import { FlasherInit } from '@/components/FlasherInit';
import { WhatsNewProvider } from '@/components/WhatsNew';
import { getMetaStatus } from '@/lib/meta-status';
import { siteUrl } from '@/lib/site-url';
import { Suspense } from 'react';
import './globals.css';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f7f9f8' },
    { media: '(prefers-color-scheme: dark)', color: '#020303' },
  ],
};

// Preview deployments (and local builds on Vercel previews) must not compete with the real site in search results.
const isPreviewDeployment = !!process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  ...(isPreviewDeployment ? { robots: { index: false, follow: false } } : {}),
  // Google Search Console "HTML tag" verification: put the content="..." value into GOOGLE_SITE_VERIFICATION.
  ...(process.env.GOOGLE_SITE_VERIFICATION ? { verification: { google: process.env.GOOGLE_SITE_VERIFICATION } } : {}),
  title: 'DenizenM Meta Documentation',
  description: 'Fast, high-performance meta-documentation explorer for DenizenM script commands, tags, events, mechanisms, and object types.',
  keywords: ['DenizenM', 'Denizen', 'DenizenScript', 'Minecraft', 'Scripting', 'Tags', 'Commands', 'Mechanisms', 'Events'],
  openGraph: {
    title: 'DenizenM Meta Documentation',
    description: 'Fast, high-performance meta-documentation explorer for DenizenM script commands, tags, events, mechanisms, and object types.',
    siteName: 'DenizenM Meta Documentation',
    type: 'website',
  },
  twitter: {
    card: 'summary',
    title: 'DenizenM Meta Documentation',
    description: 'Fast, high-performance meta-documentation explorer for DenizenM script commands, tags, events, mechanisms, and object types.',
  },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/icon-32.png', sizes: '32x32', type: 'image/png' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    shortcut: '/favicon.ico',
    apple: [
      { url: '/apple-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [cookieStore, metaStatus] = await Promise.all([cookies(), getMetaStatus()]);
  const themeCookie = cookieStore.get('cookie_theme')?.value;
  const initialTheme: Theme =
    themeCookie === 'dark' ? 'dark' :
    themeCookie === 'graphite' ? 'graphite' :
    themeCookie === 'light' ? 'light' : 'black';
  const htmlClass =
    initialTheme === 'black' ? 'dark theme-black' :
    initialTheme === 'graphite' ? 'dark theme-graphite' :
    initialTheme === 'dark' ? 'dark' : '';

  const colorScheme = initialTheme === 'light' ? 'light' : 'dark';

  return (
    <html lang="en" className={htmlClass} data-theme={initialTheme} style={{ colorScheme }} suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="dark light" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap"
        />
      </head>
      <body className="min-h-screen flex flex-col antialiased selection:bg-[var(--accent-soft)] selection:text-[var(--accent-primary)]">
        <ThemeProvider initialTheme={initialTheme}>
          <Suspense fallback={null}>
            <NavigationProgressBar />
          </Suspense>
          <SearchProvider>
            <WhatsNewProvider status={metaStatus}>
              <Navbar />
              <main className="flex-1 w-full flex flex-col relative z-10">
                {children}
              </main>
              <Footer />
              <BackToTop />
            </WhatsNewProvider>
          </SearchProvider>
          <FlasherInit />
        </ThemeProvider>
      </body>
    </html>
  );
}
