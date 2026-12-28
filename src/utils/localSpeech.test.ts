import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanWhisperTranscript,
  computeAudioRms,
  formatMicDeviceLabel,
  hasAudibleSpeech,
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
});
