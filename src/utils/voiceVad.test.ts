import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialVoiceVadState,
  isDuplicateLiveVoiceLine,
  stepVoiceVad,
} from './voiceVad';

test('VAD ignores brief noise spikes shorter than minSpeechConfirmMs', () => {
  let state = createInitialVoiceVadState();
  let res = stepVoiceVad(state, 0.04, 1000);
  assert.equal(res.action, 'none');
  assert.equal(res.next.speaking, false);

  // Drop back to silence after 100ms (below 220ms confirm threshold)
  res = stepVoiceVad(res.next, 0.002, 1100);
  assert.equal(res.action, 'none');
  assert.equal(res.next.speaking, false);
  assert.equal(res.next.speechCandidateSinceMs, null);
});

test('VAD starts speech after confirm window and flushes after 1.5s silence pause', () => {
  let state = createInitialVoiceVadState();
  // Sustained voice for 600ms
  for (let t = 1000; t <= 1600; t += 100) {
    const r = stepVoiceVad(state, 0.05, t);
    state = r.next;
    if (t === 1300) {
      assert.equal(r.action, 'speech_started');
    }
  }
  assert.equal(state.speaking, true);

  // Silence for 1400ms -> should still wait
  let lastAction: string = 'none';
  for (let t = 1700; t <= 3100; t += 100) {
    const r = stepVoiceVad(state, 0.003, t);
    state = r.next;
    lastAction = r.action;
  }
  assert.equal(lastAction, 'none');

  // At 1500ms of silence -> flush_clip
  const flush = stepVoiceVad(state, 0.003, 3200);
  assert.equal(flush.action, 'flush_clip');
  assert.equal(flush.next.speaking, false);
});

test('VAD forces intermediate flush on continuous speech exceeding maxChunkMs', () => {
  let state = createInitialVoiceVadState();
  let flushedAt: number | null = null;
  for (let t = 0; t <= 8000; t += 100) {
    const r = stepVoiceVad(state, 0.06, t);
    state = r.next;
    if (r.action === 'flush_clip') {
      flushedAt = t;
      break;
    }
  }
  assert.ok(flushedAt !== null && flushedAt >= 6500 && flushedAt <= 6800);
});

test('isDuplicateLiveVoiceLine catches identical phrases ignoring accents/punctuation within window', () => {
  const recent = [{ text: 'Entrei vendido na absorção do ajuste!', tsMs: 10_000 }];
  assert.equal(
    isDuplicateLiveVoiceLine('entrei vendido na absorcao do ajuste', recent, 12_000),
    true
  );
  assert.equal(
    isDuplicateLiveVoiceLine('entrei vendido na absorcao do ajuste', recent, 20_000, 6000),
    false
  );
  assert.equal(
    isDuplicateLiveVoiceLine('Fiz parcial com dois pontos', recent, 12_000),
    false
  );
});
