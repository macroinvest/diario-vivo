import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUX_RECORD_BITRATE,
  AUX_RECORD_FPS,
  buildReplayFileName,
  buildSessionReplayFileName,
  buildSlotReplayFileName,
  COMPOSITE_HEIGHT,
  COMPOSITE_WIDTH,
  computeCompositeGrid,
  computeScaledDimensions,
  computeScreenRecordingProfile,
  describeMultiScreenLayout,
  pickPrimaryRecordingSlot,
  PRIMARY_RECORD_BITRATE,
  PRIMARY_RECORD_FPS,
  selectRecordingScreens,
  shouldUseDirectTrackForRecording,
} from './multiScreenCapture.ts';
import { makeSlotVideoKey, parseSlotVideoKey } from '../services/videoStore.ts';

describe('multiScreenCapture', () => {
  it('computes fixed-canvas grid rects for 1 to 4 simultaneous screens', () => {
    assert.deepEqual(computeCompositeGrid(0), []);

    const one = computeCompositeGrid(1);
    assert.equal(one.length, 1);
    assert.equal(one[0].w, COMPOSITE_WIDTH);
    assert.equal(one[0].h, COMPOSITE_HEIGHT);

    const two = computeCompositeGrid(2);
    assert.equal(two.length, 2);
    assert.equal(two[0].x, 0);
    assert.equal(two[1].x, COMPOSITE_WIDTH / 2);
    assert.equal(two[0].h, COMPOSITE_HEIGHT);

    const four = computeCompositeGrid(4);
    assert.equal(four.length, 4);
    assert.equal(four[2].x, 0);
    assert.equal(four[2].y, COMPOSITE_HEIGHT / 2);
    assert.equal(four[3].x, COMPOSITE_WIDTH / 2);
    assert.equal(four[3].y, COMPOSITE_HEIGHT / 2);
  });

  it('describes multi-screen layouts and builds clean filenames', () => {
    assert.equal(describeMultiScreenLayout(0), 'Nenhuma tela');
    assert.equal(describeMultiScreenLayout(1), '1 tela (HD)');
    assert.equal(describeMultiScreenLayout(2), '2 telas (individuais HD)');
    assert.equal(describeMultiScreenLayout(3), '3 telas (individuais HD)');
    assert.equal(describeMultiScreenLayout(4), '4 telas (individuais HD)');

    assert.equal(
      buildReplayFileName({ id: 'op1', started_at: '2026-12-24T10:45:00', operacional: 'Vwap Pullback' }),
      '2026-12-24_10-45_VwapPullback_op1.webm'
    );
    assert.equal(
      buildSlotReplayFileName('2026-12-24_10-45_VwapPullback_op1.webm', 2),
      '2026-12-24_10-45_VwapPullback_op1_T2.webm'
    );
    assert.equal(
      buildSessionReplayFileName(3, '2026-12-24T10:45:12'),
      '2026-12-24_10-45-12_sessao_3telas.webm'
    );
    assert.equal(
      buildSessionReplayFileName(1, '2026-12-24T10:45:12'),
      '2026-12-24_10-45-12_sessao_1tela.webm'
    );
  });

  it('assigns Full HD 1080p 10 FPS + audio to boleta slot and HD 720p 4 FPS to auxiliary slots', () => {
    const primarySlot = pickPrimaryRecordingSlot(
      [
        { slot: 1, rois: [{ id: 'r1', kind: 'grafico', label: 'Gráfico', x: 0, y: 0, w: 0.2, h: 0.2 }] },
        { slot: 3, rois: [{ id: 'r2', kind: 'qtd', label: 'Qtd', x: 0.1, y: 0.1, w: 0.1, h: 0.05 }] },
      ],
      [1, 2, 3, 4]
    );
    assert.equal(primarySlot, 3);
    assert.equal(pickPrimaryRecordingSlot([{ slot: 1, rois: [] }], [2, 4]), 2);

    const pMain = computeScreenRecordingProfile(3, 'T3 Boleta', true);
    assert.equal(pMain.maxWidth, 1920);
    assert.equal(pMain.maxHeight, 1080);
    assert.equal(pMain.fps, PRIMARY_RECORD_FPS);
    assert.ok(pMain.fps >= 8 && pMain.fps <= 12);
    assert.equal(pMain.videoBitsPerSecond, PRIMARY_RECORD_BITRATE);
    assert.equal(pMain.withAudio, true);

    const pAux = computeScreenRecordingProfile(2, 'T2 Gráfico', false);
    assert.equal(pAux.maxWidth, 1280);
    assert.equal(pAux.maxHeight, 720);
    assert.equal(pAux.fps, AUX_RECORD_FPS);
    assert.ok(pAux.fps >= 2 && pAux.fps <= 6);
    assert.equal(pAux.videoBitsPerSecond, AUX_RECORD_BITRATE);
    assert.equal(pAux.withAudio, false);
  });

  it('scales dimensions preserving aspect ratio with even sizes and parses multi-slot keys', () => {
    assert.deepEqual(computeScaledDimensions(1920, 1080, 1920, 1080), { width: 1920, height: 1080 });
    assert.deepEqual(computeScaledDimensions(1920, 1080, 1280, 720), { width: 1280, height: 720 });
    assert.deepEqual(computeScaledDimensions(2560, 1440, 1920, 1080), { width: 1920, height: 1080 });
    assert.deepEqual(computeScaledDimensions(1366, 768, 1280, 720), { width: 1280, height: 718 });

    const key = makeSlotVideoKey('op_abc123', 4);
    assert.equal(key, 'op_abc123__T4');
    assert.deepEqual(parseSlotVideoKey(key), { baseOpId: 'op_abc123', slot: 4 });
    assert.equal(parseSlotVideoKey('op_legacy'), null);
  });

  it('blocks 30-60 FPS direct track leak in MediaRecorder and allows exact 8-16 FPS tracks', () => {
    assert.equal(
      shouldUseDirectTrackForRecording({
        hasPrivacy: false,
        trackReady: true,
        srcW: 1920,
        srcH: 1080,
        maxWidth: 1920,
        maxHeight: 1080,
        trackFps: 60,
        targetFps: 8,
      }),
      false
    );
    assert.equal(
      shouldUseDirectTrackForRecording({
        hasPrivacy: false,
        trackReady: true,
        srcW: 1920,
        srcH: 1080,
        maxWidth: 1920,
        maxHeight: 1080,
        trackFps: null,
        targetFps: 16,
      }),
      false
    );
    assert.equal(
      shouldUseDirectTrackForRecording({
        hasPrivacy: false,
        trackReady: true,
        srcW: 1920,
        srcH: 1080,
        maxWidth: 1920,
        maxHeight: 1080,
        trackFps: 8,
        targetFps: 8,
      }),
      true
    );
    assert.equal(
      shouldUseDirectTrackForRecording({
        hasPrivacy: false,
        trackReady: true,
        srcW: 1920,
        srcH: 1080,
        maxWidth: 1920,
        maxHeight: 1080,
        trackFps: 16,
        targetFps: 16,
      }),
      true
    );
  });

  it('allows direct track cloning on Electron when frameRate is unset and selects 1 screen in light mode', () => {
    assert.equal(
      shouldUseDirectTrackForRecording({
        hasPrivacy: false,
        trackReady: true,
        srcW: 1920,
        srcH: 1080,
        maxWidth: 1920,
        maxHeight: 1080,
        trackFps: null,
        targetFps: 10,
        preferDirectOnDesktop: true,
      }),
      true
    );
    assert.equal(
      shouldUseDirectTrackForRecording({
        hasPrivacy: false,
        trackReady: true,
        srcW: 1920,
        srcH: 1080,
        maxWidth: 1920,
        maxHeight: 1080,
        trackFps: 60,
        targetFps: 10,
        preferDirectOnDesktop: true,
      }),
      false
    );
    assert.equal(
      shouldUseDirectTrackForRecording({
        hasPrivacy: true,
        trackReady: true,
        srcW: 1920,
        srcH: 1080,
        maxWidth: 1920,
        maxHeight: 1080,
        trackFps: null,
        targetFps: 10,
        preferDirectOnDesktop: true,
      }),
      false
    );

    const four = [
      { slot: 1 as const, id: 's1' },
      { slot: 2 as const, id: 's2' },
      { slot: 3 as const, id: 's3' },
      { slot: 4 as const, id: 's4' },
    ];
    assert.deepEqual(
      selectRecordingScreens(four, 2, true),
      [{ slot: 2, id: 's2' }]
    );
    assert.equal(selectRecordingScreens(four, 2, false).length, 4);
  });
});
