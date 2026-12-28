import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanWhisperTranscript,
  computeAudioRms,
  formatMicDeviceLabel,
  hasAudibleSpeech,
  normalizePcmForWhisper,
  pickPreferredMicDeviceId,
} from './localSpeech.ts';

describe('localSpeech', () => {
  it('detects audible speech windows while ignoring silent or ultra-short clips', () => {
    const silence = new Float32Array(16_000 * 2);
    assert.equal(computeAudioRms(silence), 0);
    assert.equal(hasAudibleSpeech(silence), false);

    // 10s clip with a brief 0.7s spoken sentence in the middle
    const clipWithSpeech = new Float32Array(16_000 * 10);
    for (let i = 16_000 * 4; i < 16_000 * 4.7; i++) {
      clipWithSpeech[i] = Math.sin(i * 0.15) * 0.12;
    }
    assert.equal(hasAudibleSpeech(clipWithSpeech), true);

    const tooShort = new Float32Array(1600);
    tooShort.fill(0.2);
    assert.equal(hasAudibleSpeech(tooShort), false);
  });

  it('strips Whisper silence hallucinations while preserving real PT-BR trading commentary', () => {
    assert.equal(cleanWhisperTranscript(' [Música] '), '');
    assert.equal(cleanWhisperTranscript('Legendas pela comunidade Amara.org'), '');
    assert.equal(cleanWhisperTranscript('Obrigado por assistir.'), '');
    assert.equal(cleanWhisperTranscript('é é é é é'), '');
    assert.equal(
      cleanWhisperTranscript('  Entrei na absorção do ajuste, protegi no zero e fiquei tranquilo.  '),
      'Entrei na absorção do ajuste, protegi no zero e fiquei tranquilo.'
    );
  });

  it('resolves preferred mic device IDs and formats labels safely', () => {
    const devices = [
      { deviceId: 'default', label: 'Padrão - Microfone USB' },
      { deviceId: 'mic-2', label: 'Headset HyperX Cloud' },
    ];
    assert.equal(pickPreferredMicDeviceId(devices, 'mic-2'), 'mic-2');
    assert.equal(pickPreferredMicDeviceId(devices, 'disconnected-id'), '');
    assert.equal(pickPreferredMicDeviceId(devices, null), '');
    assert.equal(formatMicDeviceLabel('', 0), 'Microfone 1');
    assert.equal(formatMicDeviceLabel('Headset HyperX Cloud', 1), 'Headset HyperX Cloud');
  });

  it('normalizes quiet PCM speech for Whisper while capping gain on noise and stripping DC offset', () => {
    const quiet = new Float32Array(16_000);
    for (let i = 0; i < quiet.length; i++) {
      quiet[i] = 0.25 + Math.sin(i * 0.15) * 0.12; // heavy DC offset + quiet voice
    }
    const norm = normalizePcmForWhisper(quiet);
    let peak = 0;
    let sum = 0;
    for (let i = 2000; i < norm.length; i++) {
      peak = Math.max(peak, Math.abs(norm[i]));
      sum += norm[i];
    }
    const mean = sum / (norm.length - 2000);
    assert.ok(Math.abs(mean) < 0.02, `expected DC offset removed, got mean=${mean}`);
    assert.ok(peak > 0.7 && peak <= 1.0, `expected normalized peak near 0.85, got ${peak}`);

    // Pure ultra-quiet noise must not explode above 8x gain
    const tiny = new Float32Array(1600);
    for (let i = 0; i < tiny.length; i++) tiny[i] = Math.sin(i * 0.2) * 0.005;
    const normTiny = normalizePcmForWhisper(tiny);
    let tinyPeak = 0;
    for (let i = 0; i < normTiny.length; i++) tinyPeak = Math.max(tinyPeak, Math.abs(normTiny[i]));
    assert.ok(tinyPeak <= 0.05, `expected capped gain on tiny noise, got ${tinyPeak}`);
  });
});
