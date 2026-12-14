import type { AircraftId } from './AircraftConfig';
import type { Quality } from './Atmosphere';

export interface SettingsData {
  aircraft: AircraftId;
  airportId: string;
  sensitivity: number;
  quality: Quality;
  volume: number;
  invertPitch: boolean;
}

const KEY = 'lowpoly-flight.settings.v1';

export const DEFAULT_SETTINGS: SettingsData = {
  aircraft: 'f15e',
  airportId: 'EVLM',
  sensitivity: 1,
  quality: 'medium',
  volume: 0.8,
  invertPitch: false,
};

/** Per-viewer preferences in localStorage; the game works without storage. */
export function loadSettings(): SettingsData {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SETTINGS, quality: defaultQuality() };
    const parsed = JSON.parse(raw) as Partial<SettingsData>;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS, quality: defaultQuality() };
  }
}

export function saveSettings(s: SettingsData): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable (private mode) - settings stay in memory */
  }
}

function defaultQuality(): Quality {
  const mobile = /iPad|iPhone|Android/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  return mobile ? 'medium' : 'high';
}
