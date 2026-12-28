import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isVideoFileName, matchLocalVideoIndex, parseVideoUrl } from './videoUrl.ts';

describe('videoUrl', () => {
  it('converts YouTube watch, short, and youtu.be URLs to privacy-enhanced embeds', () => {
    const r1 = parseVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(r1.provider, 'youtube');
    assert.equal(r1.embedUrl, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0');

    const r2 = parseVideoUrl('https://youtu.be/AbCdEf12345?t=30');
    assert.equal(r2.provider, 'youtube');
    assert.equal(r2.embedUrl, 'https://www.youtube-nocookie.com/embed/AbCdEf12345?rel=0');

    const r3 = parseVideoUrl('https://youtube.com/shorts/XyZ_123-456');
    assert.equal(r3.provider, 'youtube');
    assert.equal(r3.embedUrl, 'https://www.youtube-nocookie.com/embed/XyZ_123-456?rel=0');
  });

  it('converts Google Drive share links to preview embeds', () => {
    const r1 = parseVideoUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/view?usp=sharing');
    assert.equal(r1.provider, 'drive');
    assert.equal(r1.embedUrl, 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/preview');

    const r2 = parseVideoUrl('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWx');
    assert.equal(r2.provider, 'drive');
    assert.equal(r2.embedUrl, 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/preview');
  });

  it('converts Loom and Vimeo links to embeds', () => {
    const loom = parseVideoUrl('https://www.loom.com/share/abcdef1234567890abcdef1234567890');
    assert.equal(loom.provider, 'loom');
    assert.equal(loom.embedUrl, 'https://www.loom.com/embed/abcdef1234567890abcdef1234567890');

    const vimeo = parseVideoUrl('https://vimeo.com/123456789');
    assert.equal(vimeo.provider, 'vimeo');
    assert.equal(vimeo.embedUrl, 'https://player.vimeo.com/video/123456789');
  });

  it('accepts direct MP4/WebM HTTPS URLs and rejects unsafe schemes', () => {
    const mp4 = parseVideoUrl('https://cdn.example.com/trades/wdo_01.mp4');
    assert.equal(mp4.provider, 'direct');
    assert.equal(mp4.directUrl, 'https://cdn.example.com/trades/wdo_01.mp4');

    const xss = parseVideoUrl('javascript:alert(1)');
    assert.equal(xss.provider, 'invalid');
    assert.equal(xss.embedUrl, null);
    assert.equal(xss.directUrl, null);

    const dataUri = parseVideoUrl('data:text/html,<script>alert(1)</script>');
    assert.equal(dataUri.provider, 'invalid');

    const tooLong = parseVideoUrl(`https://example.com/${'a'.repeat(1020)}.mp4`);
    assert.equal(tooLong.provider, 'invalid');
  });

  it('matches local video files from a mounted sessoes/ folder accurately', () => {
    assert.equal(isVideoFileName('replay_wdo.mp4'), true);
    assert.equal(isVideoFileName('meta.json'), false);

    const files = [
      { name: 'video.mp4', relativePath: 'sessoes/2026-12-20_09-15_op_demo_01/video.mp4' },
      { name: '2026-12-24_10h32_wdo.webm', relativePath: 'sessoes/2026-12-24_10h32_wdo.webm' },
      { name: 'meu_trade_especial.mp4', relativePath: 'replays/meu_trade_especial.mp4' },
    ];

    assert.equal(
      matchLocalVideoIndex({ id: 'op_demo_01', started_at: '2026-12-20T09:15:00' }, files),
      0
    );
    assert.equal(
      matchLocalVideoIndex({ id: 'op_other_99', started_at: '2026-12-24T10:32:10' }, files),
      1
    );
    assert.equal(
      matchLocalVideoIndex(
        { id: 'op_no_date', started_at: '2026-01-01T00:00:00', video_label: 'meu_trade_especial.mp4' },
        files
      ),
      2
    );
    assert.equal(
      matchLocalVideoIndex({ id: 'op_missing_01', started_at: '2025-05-05T14:20:00' }, files),
      -1
    );
  });
});
