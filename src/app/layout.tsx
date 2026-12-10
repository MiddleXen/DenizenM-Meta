import type { Metadata, Viewport } from 'next';
import { Plus_Jakarta_Sans, Space_Grotesk, JetBrains_Mono } from 'next/font/google';
import { ThemeProvider } from '@/components/ThemeProvider';
import { Navbar } from '@/components/Navbar';
import { Footer } from '@/components/Footer';
import { SearchProvider } from '@/components/SearchContext';
import { BackToTop } from '@/components/BackToTop';
import { NavigationProgressBar } from '@/components/NavigationProgressBar';
import { FlasherInit } from '@/components/FlasherInit';
import { WhatsNewProvider } from '@/components/WhatsNew';
import { getMetaStatus } from '@/lib/meta-status';
import { defaultGuideUrl } from '@/lib/companion-url';
import { siteUrl } from '@/lib/site-url';
import { Suspense } from 'react';
import './globals.css';

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  variable: '--font-plus-jakarta',
  display: 'swap',
});

const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  variable: '--font-space-grotesk',
  display: 'swap',
});

const jetBrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

const FONT_VARS_CLASS = `${plusJakartaSans.variable} ${spaceGrotesk.variable} ${jetBrainsMono.variable}`;

const THEME_INIT_SCRIPT =
  "(function(){try{var v=function(x){return x==='dark'||x==='black'||x==='graphite'||x==='light'};var t='';var m=null;try{m=document.cookie.match(/(?:^|; )cookie_theme=([^;]*)/)}catch(e){}if(m){try{t=decodeURIComponent(m[1])}catch(e){t=m[1]}}if(!v(t)){try{t=localStorage.getItem('theme')||''}catch(e){}}if(v(t)&&t!=='black'){var r=document.documentElement;r.classList.remove('dark','theme-black','theme-graphite');if(t==='graphite')r.classList.add('dark','theme-graphite');else if(t==='dark')r.classList.add('dark');r.setAttribute('data-theme',t);r.style.colorScheme=t==='light'?'light':'dark';}}catch(e){}})();";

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
  const metaStatus = await getMetaStatus();
  const guideBaseUrl = defaultGuideUrl();

  return (
    <html
      lang="en"
      className={`${FONT_VARS_CLASS} dark theme-black`}
      data-theme="black"
      style={{ colorScheme: 'dark' }}
      suppressHydrationWarning
    >
      <head>
        <meta name="color-scheme" content="dark light" />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen flex flex-col antialiased selection:bg-[var(--accent-soft)] selection:text-[var(--accent-primary)]">
        <ThemeProvider initialTheme="black">
          <Suspense fallback={null}>
            <NavigationProgressBar />
          </Suspense>
          <SearchProvider>
            <WhatsNewProvider status={metaStatus}>
              <Navbar defaultGuideUrl={guideBaseUrl} />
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
