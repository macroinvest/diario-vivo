import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectAndReleaseTradeGops,
  createGopRingState,
  formatNativeVideoBadge,
  markTradeClosingInGopRing,
  parseNativeVideoStatus,
  pinTradeInGopRing,
  pushGopSegment,
  shouldUseNativeExternalRecorder,
} from './nativeVideoBridge';

test('GopRing keeps ~30s while idle and prunes older segments automatically', () => {
  let ring = createGopRingState(30_000);
  // Push 30 segments of 2s each (60 seconds total)
  for (let i = 1; i <= 30; i++) {
    ring = pushGopSegment(ring, {
      gopId: i,
      startMs: (i - 1) * 2000,
      endMs: i * 2000,
      bytes: 120_000,
    });
  }
  // Should retain ~17-18 recent segments (30s + 4s margin), pruning oldest ~12
  assert.ok(ring.segments.length >= 15 && ring.segments.length <= 19);
  assert.ok(ring.segments[0].gopId >= 12);
});

test('GopRing handles 5-minute trade without losing pre-roll and handles rapid overlapping scalps', () => {
  let ring = createGopRingState(30_000);
  // 20s idle pre-roll (gops 1..10, 0..20s)
  for (let i = 1; i <= 10; i++) {
    ring = pushGopSegment(ring, { gopId: i, startMs: (i - 1) * 2000, endMs: i * 2000, bytes: 100_000 });
  }

  // Trade 1 opens at 20s -> pins from gop 1
  ring = pinTradeInGopRing(ring, 'T1', 20_000);

  // Trade 1 closes at 26s (6s scalp!), post-trade tail until 36s
  for (let i = 11; i <= 13; i++) {
    ring = pushGopSegment(ring, { gopId: i, startMs: (i - 1) * 2000, endMs: i * 2000, bytes: 100_000 });
  }
  ring = markTradeClosingInGopRing(ring, 'T1', 26_000, 10_000);

  // Trade 2 opens 4 seconds later at 30s (overlapping with T1 post-trade tail!)
  for (let i = 14; i <= 15; i++) {
    ring = pushGopSegment(ring, { gopId: i, startMs: (i - 1) * 2000, endMs: i * 2000, bytes: 100_000 });
  }
  ring = pinTradeInGopRing(ring, 'T2', 30_000);

  // Advance to 38s -> T1 flushes cleanly while T2 stays pinned!
  for (let i = 16; i <= 19; i++) {
    ring = pushGopSegment(ring, { gopId: i, startMs: (i - 1) * 2000, endMs: i * 2000, bytes: 100_000 });
  }
  const t1Out = collectAndReleaseTradeGops(ring, 'T1', 38_000);
  assert.ok(t1Out.segments.length >= 15);
  assert.equal(t1Out.segments[0].gopId, 1);
  ring = t1Out.nextState;

  // T2 runs for 5 minutes (until 330s = gop 165) -> gops from T2's pre-roll must NEVER be pruned!
  for (let i = 20; i <= 170; i++) {
    ring = pushGopSegment(ring, { gopId: i, startMs: (i - 1) * 2000, endMs: i * 2000, bytes: 100_000 });
  }
  ring = markTradeClosingInGopRing(ring, 'T2', 330_000, 10_000);
  const t2Out = collectAndReleaseTradeGops(ring, 'T2', 340_000);
  assert.ok(t2Out.segments.length >= 160, `Expected >=160 segments for 5m trade, got ${t2Out.segments.length}`);
  // After T2 is released, old segments should immediately prune back to ~30s idle ring
  assert.ok(t2Out.nextState.segments.length <= 20);
});

test('parseNativeVideoStatus and shouldUseNativeExternalRecorder detect healthy native engine', () => {
  const parsed = parseNativeVideoStatus({
    ok: true,
    running: true,
    engineKind: 'dotnet-aot',
    connectorVersion: '2.0.0',
    encoder: 'qsv',
    encoderName: 'Intel QuickSync H.264',
    captureBackend: 'dxgi',
    boletaBackend: 'wgc_hwnd_borderless',
    windowsBuild: 22631,
    width: 2560,
    height: 1440,
    fps: 10,
    monitorCount: 4,
    ringBufferedSec: 30,
    ringRamKb: 3120,
    activePins: 0,
  });
  assert.ok(parsed);
  assert.equal(shouldUseNativeExternalRecorder({ desktopMode: true, nativeVideoStatus: parsed }), true);
  assert.equal(shouldUseNativeExternalRecorder({ desktopMode: false, nativeVideoStatus: parsed }), false);
  assert.equal(formatNativeVideoBadge(parsed), 'Vídeo Nativo 4t · 1440p@10 (QuickSync)');

  const multiHd = parseNativeVideoStatus({
    ok: true,
    running: true,
    engineKind: 'dotnet-aot',
    connectorVersion: '2.0.4',
    encoder: 'mf_hw',
    encoderName: 'Hardware H.264 MFT (1 GPU)',
    captureBackend: 'dxgi',
    boletaBackend: 'dxgi_crop',
    windowsBuild: 22631,
    width: 1920,
    height: 1080,
    fps: 24,
    monitorCount: 4,
    ringBufferedSec: 12,
    ringRamKb: 9800,
    activePins: 1,
  });
  assert.ok(multiHd);
  assert.equal(formatNativeVideoBadge(multiHd), 'Vídeo Nativo 4t · 1080p@24 + HD@10 (GPU Win)');

  const dedicatedNvidia = parseNativeVideoStatus({
    ok: true,
    running: true,
    engineKind: 'dotnet-aot',
    connectorVersion: '2.0.5',
    encoder: 'nvenc',
    encoderName: 'NVIDIA GeForce RTX 3050 Laptop GPU (GPU Dedicada · NVENC)',
    captureBackend: 'dxgi',
    boletaBackend: 'dxgi_crop',
    windowsBuild: 22631,
    width: 1920,
    height: 1080,
    fps: 24,
    monitorCount: 4,
    ringBufferedSec: 8,
    ringRamKb: 92_000,
    activePins: 1,
    gpuName: 'NVIDIA GeForce RTX 3050 Laptop GPU',
    dedicatedGpu: true,
    activeEncoderCount: 2,
    gpuColorConvert: true,
  });
  assert.ok(dedicatedNvidia);
  assert.equal(dedicatedNvidia.dedicatedGpu, true);
  assert.equal(dedicatedNvidia.gpuName, 'NVIDIA GeForce RTX 3050 Laptop GPU');
  assert.equal(dedicatedNvidia.activeEncoderCount, 2);
  assert.equal(dedicatedNvidia.gpuColorConvert, true);
  assert.equal(
    formatNativeVideoBadge(dedicatedNvidia),
    'Vídeo Nativo 4t · 1080p@24 + HD@10 (GPU Dedicada · NVENC)'
  );
});
