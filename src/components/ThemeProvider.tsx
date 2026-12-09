'use client';

import React, { createContext, useContext, useEffect, useState, useMemo, useCallback } from 'react';

export type Theme = 'dark' | 'black' | 'graphite' | 'light';

interface ThemeContextType {
  theme: Theme;
  toggleTheme: () => void;
  setTheme: (t: Theme) => void;
}

const ThemeContext = createContext<ThemeContextType>({
  theme: 'black',
  toggleTheme: () => {},
  setTheme: () => {},
});

export function ThemeProvider({
  children,
  initialTheme = 'black',
}: {
  children: React.ReactNode;
  initialTheme?: Theme;
}) {
  const [theme, setThemeState] = useState<Theme>(initialTheme);

  const applyTheme = useCallback((t: Theme) => {
    if (typeof document !== 'undefined') {
      const root = document.documentElement;

      // Disable all CSS transitions for the duration of the switch, otherwise the browser
      // animates colors on every element of huge pages (Tags) which takes seconds.
      root.classList.add('theme-switching');

      root.classList.remove('dark', 'theme-black', 'theme-graphite');
      if (t === 'black') {
        root.classList.add('dark', 'theme-black');
      } else if (t === 'graphite') {
        root.classList.add('dark', 'theme-graphite');
      } else if (t === 'dark') {
        root.classList.add('dark');
      }
      root.setAttribute('data-theme', t);
      root.style.colorScheme = t === 'light' ? 'light' : 'dark';

      // Re-enable transitions after the new styles have been applied and painted.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => root.classList.remove('theme-switching'));
      });

      try {
        const secureFlag = window.location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `cookie_theme=${t}; path=/; max-age=31536000; SameSite=Lax${secureFlag}`;
      } catch (_) {}
      try {
        localStorage.setItem('theme', t);
      } catch (_) {}
    }
    setThemeState(t);
  }, []);

  useEffect(() => {
    let resolved: Theme = initialTheme;
    let cookieTheme: string | null = null;
    try {
      const match = document.cookie.match(/(?:^|; )cookie_theme=([^;]*)/);
      if (match) {
        try {
          cookieTheme = decodeURIComponent(match[1]);
        } catch {
          cookieTheme = match[1];
        }
      }
    } catch (_) {}

    if (cookieTheme === 'dark' || cookieTheme === 'black' || cookieTheme === 'graphite' || cookieTheme === 'light') {
      resolved = cookieTheme;
    } else {
      try {
        const saved = localStorage.getItem('theme') as Theme | null;
        if (saved === 'dark' || saved === 'black' || saved === 'graphite' || saved === 'light') {
          resolved = saved;
        }
      } catch (_) {}
    }

    const root = document.documentElement;
    if (root.getAttribute('data-theme') === resolved) {
      const expectedScheme = resolved === 'light' ? 'light' : 'dark';
      if (root.style.colorScheme !== expectedScheme) {
        root.style.colorScheme = expectedScheme;
      }
      setThemeState(resolved);
      return;
    }
    applyTheme(resolved);
  }, [applyTheme, initialTheme]);

  const toggleTheme = useCallback(() => {
    const nextTheme: Theme = theme === 'light' ? 'black' : 'light';
    applyTheme(nextTheme);
  }, [theme, applyTheme]);

  const value = useMemo(() => ({
    theme,
    toggleTheme,
    setTheme: applyTheme,
  }), [theme, toggleTheme, applyTheme]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
