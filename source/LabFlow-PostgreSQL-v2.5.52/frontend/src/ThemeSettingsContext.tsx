import React, { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { ThemeSettings } from './types';

export const THEME_CACHE_KEY = 'labflow_theme_cache';

export function readCachedTheme(): ThemeSettings | null {
  try {
    const raw = localStorage.getItem(THEME_CACHE_KEY);
    return raw ? (JSON.parse(raw) as ThemeSettings) : null;
  } catch {
    return null;
  }
}

export function writeCachedTheme(settings: ThemeSettings | null): void {
  try {
    if (settings) {
      localStorage.setItem(THEME_CACHE_KEY, JSON.stringify(settings));
    } else {
      localStorage.removeItem(THEME_CACHE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
}

interface ThemeSettingsContextValue {
  themeSettings: ThemeSettings | null;
  applyThemeSettings: (settings: ThemeSettings | null) => void;
  refreshThemeSettings: () => Promise<ThemeSettings | null>;
}

const ThemeSettingsContext = createContext<ThemeSettingsContextValue>({
  themeSettings: null,
  applyThemeSettings: () => {},
  refreshThemeSettings: async () => null,
});

export async function fetchThemeSettings(): Promise<ThemeSettings | null> {
  try {
    const res = await fetch('/api/settings/theme', { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const json = await res.json();
    const raw = json?.data?.value;
    if (raw) {
      return typeof raw === 'string' ? (JSON.parse(raw) as ThemeSettings) : (raw as ThemeSettings);
    }
    if (json?.data && typeof json.data === 'object') {
      return json.data as ThemeSettings;
    }
  } catch {
    // Fall back to cached or default theme settings.
  }
  return null;
}

export const ThemeSettingsProvider: React.FC<{
  initialSettings: ThemeSettings | null;
  onUpdate: (settings: ThemeSettings) => void;
  children: ReactNode;
}> = ({ initialSettings, onUpdate, children }) => {
  const [themeSettings, setThemeSettings] = useState<ThemeSettings | null>(initialSettings);

  const applyThemeSettings = useCallback((settings: ThemeSettings | null) => {
    setThemeSettings(settings);
    writeCachedTheme(settings);
    if (settings) onUpdate(settings);
  }, [onUpdate]);

  const refreshThemeSettings = useCallback(async () => {
    const fetched = await fetchThemeSettings();
    if (fetched) applyThemeSettings(fetched);
    return fetched;
  }, [applyThemeSettings]);

  const value = useMemo(
    () => ({ themeSettings, applyThemeSettings, refreshThemeSettings }),
    [themeSettings, applyThemeSettings, refreshThemeSettings],
  );

  return (
    <ThemeSettingsContext.Provider value={value}>
      {children}
    </ThemeSettingsContext.Provider>
  );
};

export const useThemeSettings = () => useContext(ThemeSettingsContext);
