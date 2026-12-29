import type { SensorSlotConfig } from '../types/diario.ts';
import type { MosaicVideoLayout } from './mosaicPlayer.ts';

export interface DesktopDisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopDisplaySource {
  sourceId: string;
  displayId: string;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
  scaleFactor: number;
  isPrimary: boolean;
  thumbnailDataUrl?: string;
}

export interface DesktopReplayFileRecord {
  opId: string | null;
  slot: number;
  slotLabel: string;
  isPrimary: boolean;
  fileName: string;
  sizeBytes: number;
  savedAt: number;
  resolution?: string;
  fps?: number;
  replayUrl: string;
  mosaicLayout?: MosaicVideoLayout | null;
}

export interface DesktopSaveReplayInput {
  workspaceId: string;
  opId: string | null;
  slot: number;
  slotLabel: string;
  isPrimary: boolean;
  fileName: string;
  bytes: Uint8Array;
  resolution?: string;
  fps?: number;
}

export type DesktopUpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface DesktopReplayWindowInput {
  url: string;
  title?: string;
  resolution?: string;
  fps?: number;
  initialTime?: number;
  mosaicLayout?: MosaicVideoLayout | null;
}

export interface DesktopUpdateState {
  phase: DesktopUpdatePhase;
  currentVersion: string;
  latestVersion?: string;
  percent?: number;
  releaseNotes?: string;
  error?: string;
  checkedAtMs?: number;
}

export interface DesktopAppInfo {
  isDesktop: true;
  platform: string;
  appVersion: string;
  replaysRootDir: string;
  autoUpdateConfigured: boolean;
  releasesUrl?: string;
}

export interface DesktopGoogleSignInResult {
  ok: boolean;
  idToken?: string;
  accessToken?: string;
  error?: string;
}

export interface DesktopConnectorStatus {
  bundled: boolean;
  running: boolean;
  external: boolean;
  port: number;
  pid: number | null;
  connectorVersion?: string | null;
  error: string | null;
}

export interface DesktopWindowDisplayInfo {
  displayId: string;
  isPrimary: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiarioDesktopAPI {
  isDesktop: true;
  platform: string;
  appVersion: string;
  getInfo: () => Promise<DesktopAppInfo>;
  listDisplays: () => Promise<DesktopDisplaySource[]>;
  saveReplayFile: (input: DesktopSaveReplayInput) => Promise<{ ok: boolean; replayUrl?: string; filePath?: string; error?: string }>;
  listReplayFiles: (workspaceId: string) => Promise<DesktopReplayFileRecord[]>;
  deleteReplayFiles: (workspaceId: string, opId: string) => Promise<{ ok: boolean; deletedCount: number }>;
  openReplaysFolder: (workspaceId?: string) => Promise<boolean>;
  openReplayWindow?: (input: DesktopReplayWindowInput) => Promise<{ ok: boolean; error?: string }>;
  getUpdateStatus: () => Promise<DesktopUpdateState>;
  checkForUpdates: () => Promise<DesktopUpdateState>;
  downloadUpdate: () => Promise<DesktopUpdateState>;
  installUpdateNow: () => Promise<boolean>;
  startGoogleSignIn?: () => Promise<DesktopGoogleSignInResult>;
  cancelGoogleSignIn?: () => Promise<boolean>;
  getConnectorStatus?: () => Promise<DesktopConnectorStatus>;
  restartConnector?: () => Promise<DesktopConnectorStatus>;
  getWindowDisplay?: () => Promise<DesktopWindowDisplayInfo | null>;
  minimizeWindow?: (avoidDisplayId?: string) => Promise<boolean>;
  onUpdateStatus: (cb: (state: DesktopUpdateState) => void) => () => void;
}

declare global {
  interface Window {
    diarioDesktop?: DiarioDesktopAPI;
  }
}

export function getDesktopApi(): DiarioDesktopAPI | null {
  if (typeof window === 'undefined') return null;
  const api = window.diarioDesktop;
  return api && api.isDesktop === true ? api : null;
}

export function isDesktopApp(): boolean {
  return getDesktopApi() !== null;
}

/**
 * Formats a concise human-readable label for a Windows monitor in dropdowns and slot badges.
 */
export function formatDesktopDisplayLabel(d: DesktopDisplaySource, index = 0): string {
  const num = index + 1;
  const cleanName = (d.name || '').trim();
  const base = cleanName && !/^screen\s*\d+$/i.test(cleanName) ? cleanName : `Monitor ${num}`;
  const dims = d.width > 0 && d.height > 0 ? `${d.width}×${d.height}` : '';
  const tag = d.isPrimary ? 'Principal' : '';
  return [base, dims, tag].filter(Boolean).join(' · ');
}

/**
 * Matches a persisted SensorSlotConfig against the live list of Windows monitors.
 * Priority:
 * 1. Exact Electron displayId match
 * 2. Physical bounds match (x, y, width, height) — resilient across driver/DPI updates
 * 3. Saved displayName match (when unique or unused)
 * 4. Primary monitor fallback when the saved binding clearly referenced the primary display
 */
export function matchDesktopDisplayForSlot(
  slot: Pick<SensorSlotConfig, 'desktopDisplayId' | 'desktopDisplayName' | 'desktopBounds'>,
  displays: DesktopDisplaySource[],
  excludeDisplayIds?: Set<string>
): DesktopDisplaySource | null {
  if (!displays || displays.length === 0) return null;
  const available = excludeDisplayIds
    ? displays.filter((d) => !excludeDisplayIds.has(d.displayId))
    : displays;
  if (available.length === 0) return null;

  const savedId = (slot.desktopDisplayId || '').trim();
  if (savedId) {
    const byId = available.find((d) => d.displayId === savedId);
    if (byId) return byId;
  }

  const b = slot.desktopBounds;
  if (b && Number.isFinite(b.width) && Number.isFinite(b.height) && b.width > 0 && b.height > 0) {
    const byTightBounds = available.find(
      (d) =>
        Math.abs(d.x - b.x) <= 8 &&
        Math.abs(d.y - b.y) <= 8 &&
        Math.abs(d.width - b.width) <= 8 &&
        Math.abs(d.height - b.height) <= 8
    );
    if (byTightBounds) return byTightBounds;

    const byRelaxedBounds = available.find(
      (d) =>
        Math.abs(d.x - b.x) <= 32 &&
        Math.abs(d.y - b.y) <= 32 &&
        Math.abs(d.width - b.width) <= 32 &&
        Math.abs(d.height - b.height) <= 32
    );
    if (byRelaxedBounds) return byRelaxedBounds;
  }

  const savedName = (slot.desktopDisplayName || '').trim().toLowerCase();
  if (savedName) {
    const byName = available.find((d) => d.name.trim().toLowerCase() === savedName);
    if (byName) return byName;
  }

  // Fallback for primary monitor if Windows reassigned displayId/DPI after reboot/driver update
  const looksPrimary =
    (savedName && savedName.includes('principal')) ||
    (b != null && b.x === 0 && b.y === 0);
  if (looksPrimary) {
    const primaryAvail = available.find((d) => d.isPrimary);
    if (primaryAvail) return primaryAvail;
  }

  return null;
}

/**
 * Builds the Slot -> Display auto-connect plan for a workspace without duplicate monitor claims.
 */
export function resolveWorkspaceDesktopAssignments(
  slots: SensorSlotConfig[],
  displays: DesktopDisplaySource[]
): Array<{ slot: SensorSlotConfig; display: DesktopDisplaySource }> {
  const plan: Array<{ slot: SensorSlotConfig; display: DesktopDisplaySource }> = [];
  const claimed = new Set<string>();

  for (const slot of slots) {
    if (!slot.enabled) continue;
    const hasSavedBinding = Boolean(
      slot.desktopDisplayId || slot.desktopBounds || slot.desktopDisplayName
    );
    if (!hasSavedBinding) continue;

    const matched = matchDesktopDisplayForSlot(slot, displays, claimed);
    if (matched) {
      claimed.add(matched.displayId);
      plan.push({ slot, display: matched });
    }
  }

  return plan;
}

/**
 * Captures a Windows monitor directly inside Electron using chromeMediaSource='desktop'
 * with ZERO system popup dialog (16 FPS primary / 8 FPS auxiliary in Full HD).
 * Automatically retries once with minimal constraints if Chromium rejects explicit resolution/FPS bounds.
 */
export async function captureDesktopDisplayStream(
  display: DesktopDisplaySource,
  options: { isPrimaryOcr: boolean }
): Promise<MediaStream> {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    throw new Error('Captura nativa indisponível neste ambiente.');
  }

  const maxFrameRate = options.isPrimaryOcr ? 4 : 2;
  const maxWidth = options.isPrimaryOcr
    ? Math.min(1920, Math.max(640, display.width || 1920))
    : Math.min(1280, Math.max(640, display.width || 1280));
  const maxHeight = options.isPrimaryOcr
    ? Math.min(1080, Math.max(360, display.height || 1080))
    : Math.min(720, Math.max(360, display.height || 720));

  const enforceTrackFps = async (stream: MediaStream): Promise<MediaStream> => {
    const vTrack = stream.getVideoTracks()[0];
    if (vTrack && typeof vTrack.applyConstraints === 'function') {
      try {
        await vTrack.applyConstraints({
          frameRate: { ideal: maxFrameRate, max: maxFrameRate },
        });
      } catch {
        // Ignore driver-specific constraint rejections; recorder path still enforces exact FPS
      }
    }
    return stream;
  };

  // Electron desktopCapturer requires legacy Chromium mandatory constraints for silent monitor streams
  const preferredConstraints = {
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: display.sourceId,
        maxWidth,
        maxHeight,
        maxFrameRate,
      },
    },
  } as unknown as MediaStreamConstraints;

  try {
    const stream = await navigator.mediaDevices.getUserMedia(preferredConstraints);
    return await enforceTrackFps(stream);
  } catch {
    // Brief pause then retry with minimal desktop source constraints (resilient across Windows WGC/DPI quirks)
    await new Promise((resolve) => setTimeout(resolve, 180));
    const fallbackConstraints = {
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: display.sourceId,
        },
      },
    } as unknown as MediaStreamConstraints;
    const stream = await navigator.mediaDevices.getUserMedia(fallbackConstraints);
    return await enforceTrackFps(stream);
  }
}

/**
 * Sanitizes a replay file name identically on client and Electron main process.
 */
export function sanitizeDesktopReplayFileName(fileName: string): string {
  const base = String(fileName || 'replay.webm')
    .replace(/[/\\]+/g, '_')
    .replace(/[<>:"|?*\x00-\x1f]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .trim();
  if (!base) return 'replay.webm';
  return base.slice(0, 180);
}

export const DEFAULT_DESKTOP_RELEASES_URL = 'https://github.com/macroinvest/diario-vivo/releases/latest';

/**
 * Resolves the configured download URL for the Windows Desktop installer (GitHub Releases).
 */
export function getDesktopDownloadUrl(overrideUrl?: string | null): string {
  if (overrideUrl && /^https?:\/\//i.test(overrideUrl.trim())) {
    return overrideUrl.trim();
  }
  const envUrl =
    typeof import.meta !== 'undefined' && (import.meta as unknown as { env?: Record<string, string> }).env
      ? (import.meta as unknown as { env: Record<string, string> }).env.VITE_DESKTOP_RELEASES_URL
      : '';
  if (envUrl && /^https?:\/\//i.test(envUrl.trim())) {
    return envUrl.trim();
  }
  return DEFAULT_DESKTOP_RELEASES_URL;
}

export interface DesktopAuthHandoffParams {
  port: number;
  state: string;
}

/**
 * Parses and strictly validates the Electron desktop loopback OAuth handoff query params.
 * Accepts only unprivileged TCP ports (1024..65535) and hex state tokens (32..128 chars).
 */
export function parseDesktopAuthHandoffParams(search: string): DesktopAuthHandoffParams | null {
  try {
    const params = new URLSearchParams(search || '');
    const rawPort = (params.get('desktop_auth_port') || '').trim();
    const state = (params.get('desktop_auth_state') || '').trim();
    if (!/^\d{4,5}$/.test(rawPort)) return null;
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
    if (!/^[a-f0-9]{32,128}$/i.test(state)) return null;
    return { port, state };
  } catch {
    return null;
  }
}
