import type { SensorSlotConfig } from '../types/diario.ts';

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
  getUpdateStatus: () => Promise<DesktopUpdateState>;
  checkForUpdates: () => Promise<DesktopUpdateState>;
  downloadUpdate: () => Promise<DesktopUpdateState>;
  installUpdateNow: () => Promise<boolean>;
  startGoogleSignIn?: () => Promise<DesktopGoogleSignInResult>;
  cancelGoogleSignIn?: () => Promise<boolean>;
  getConnectorStatus?: () => Promise<DesktopConnectorStatus>;
  restartConnector?: () => Promise<DesktopConnectorStatus>;
  getWindowDisplay?: () => Promise<DesktopWindowDisplayInfo | null>;
  minimizeWindow?: () => Promise<boolean>;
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
 * 2. Exact physical bounds match (x, y, width, height) — resilient across driver updates
 * 3. Saved displayName match (when unique or unused)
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
    const byBounds = available.find(
      (d) =>
        Math.abs(d.x - b.x) <= 8 &&
        Math.abs(d.y - b.y) <= 8 &&
        Math.abs(d.width - b.width) <= 8 &&
        Math.abs(d.height - b.height) <= 8
    );
    if (byBounds) return byBounds;
  }

  const savedName = (slot.desktopDisplayName || '').trim().toLowerCase();
  if (savedName) {
    const byName = available.find((d) => d.name.trim().toLowerCase() === savedName);
    if (byName) return byName;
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
 * with ZERO system popup dialog and up to 60 FPS for primary trading/OCR slots.
 */
export async function captureDesktopDisplayStream(
  display: DesktopDisplaySource,
  options: { isPrimaryOcr: boolean }
): Promise<MediaStream> {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    throw new Error('Captura nativa indisponível neste ambiente.');
  }

  const maxFrameRate = options.isPrimaryOcr ? 15 : 4;
  const maxWidth = options.isPrimaryOcr ? Math.max(1920, display.width || 1920) : Math.min(1280, display.width || 1280);
  const maxHeight = options.isPrimaryOcr ? Math.max(1080, display.height || 1080) : Math.min(720, display.height || 720);

  // Electron desktopCapturer requires legacy Chromium mandatory constraints for silent monitor streams
  const constraints = {
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: display.sourceId,
        minWidth: 640,
        maxWidth,
        minHeight: 360,
        maxHeight,
        maxFrameRate,
      },
    },
  } as unknown as MediaStreamConstraints;

  return navigator.mediaDevices.getUserMedia(constraints);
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
