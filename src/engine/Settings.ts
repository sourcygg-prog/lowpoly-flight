import type { AircraftId } from './AircraftConfig';
import type { Quality } from './Atmosphere';

export interface SettingsData {
  aircraft: AircraftId;
  airportId: string;
  sensitivity: number;
  quality: Quality;
  volume: number;
  invertPitch: boolean;
  /** stream aerial photos (Geobasis NRW) over the terrain */
  photos: boolean;
}

const KEY = 'lowpoly-flight.settings.v1';

export const DEFAULT_SETTINGS: SettingsData = {
  aircraft: 'f15e',
  airportId: 'EDLE',
  sensitivity: 1,
  quality: 'medium',
  volume: 0.8,
  invertPitch: false,
  photos: true,
};

/** Per-viewer preferences in localStorage; the game works without storage. */
export function loadSettings(): SettingsData {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SETTINGS, quality: defaultQuality() };
    const parsed = JSON.parse(raw) as Partial<SettingsData>;
    // saves from before aerial photos and forests: pick the quality again, since the
    // world got heavier and integrated graphics should start on MEDIUM
    if (parsed.photos === undefined) parsed.quality = defaultQuality();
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

/** Graphics chip name, when the browser reveals it (empty otherwise). */
function gpuName(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return '';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch {
    return '';
  }
}

function defaultQuality(): Quality {
  const mobile = /iPad|iPhone|Android/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  if (mobile) return 'medium';
  // integrated graphics (Intel UHD / Iris, AMD Vega in APUs, software renderers) start on MEDIUM
  const gpu = gpuName();
  if (/Intel|UHD|Iris|SwiftShader|llvmpipe|Microsoft Basic|Radeon\(TM\) Graphics|Vega \d+ Graphics/i.test(gpu)) return 'medium';
  return 'high';
}
