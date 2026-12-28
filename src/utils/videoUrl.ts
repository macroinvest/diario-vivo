export type VideoProvider = 'youtube' | 'drive' | 'loom' | 'vimeo' | 'direct' | 'invalid';

export interface ParsedVideoUrl {
  provider: VideoProvider;
  embedUrl: string | null;
  directUrl: string | null;
  originalUrl: string | null;
  label: string;
  error?: string;
}

export interface LocalVideoCandidate {
  name: string;
  relativePath?: string;
}

export interface MatchableOperation {
  id: string;
  started_at: string;
  video_label?: string | null;
  corretora?: {
    exec_id?: string | null;
    opened_at?: string | null;
  };
}

const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|ogg)$/i;
const DIRECT_URL_VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|ogg)(\?|#|$)/i;
const MAX_VIDEO_URL_LEN = 1000;

export function isVideoFileName(name: string): boolean {
  return VIDEO_EXT_RE.test((name || '').trim());
}

export function isSafeHttpUrl(raw: string): boolean {
  const s = (raw || '').trim();
  if (!s || s.length > MAX_VIDEO_URL_LEN) return false;
  try {
    const parsed = new URL(s);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function parseVideoUrl(raw: string | null | undefined): ParsedVideoUrl {
  const original = (raw || '').trim();
  if (!original) {
    return { provider: 'invalid', embedUrl: null, directUrl: null, originalUrl: null, label: '' };
  }
  if (original.length > MAX_VIDEO_URL_LEN) {
    return {
      provider: 'invalid',
      embedUrl: null,
      directUrl: null,
      originalUrl: null,
      label: '',
      error: `URL excede o limite de ${MAX_VIDEO_URL_LEN} caracteres.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(original);
  } catch {
    return {
      provider: 'invalid',
      embedUrl: null,
      directUrl: null,
      originalUrl: null,
      label: '',
      error: 'Link inválido. Use um endereço completo começando com https://',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      provider: 'invalid',
      embedUrl: null,
      directUrl: null,
      originalUrl: null,
      label: '',
      error: 'Protocolo não permitido. Use apenas links http:// ou https://.',
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname;

  // YouTube
  if (host === 'youtu.be' || host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    let id = '';
    if (host === 'youtu.be') {
      id = path.split('/').filter(Boolean)[0] ?? '';
    } else if (path === '/watch') {
      id = parsed.searchParams.get('v') ?? '';
    } else {
      const m = path.match(/^\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]+)/);
      if (m) id = m[1];
    }
    if (/^[a-zA-Z0-9_-]{6,20}$/.test(id)) {
      return {
        provider: 'youtube',
        embedUrl: `https://www.youtube-nocookie.com/embed/${id}?rel=0`,
        directUrl: null,
        originalUrl: parsed.toString(),
        label: 'YouTube',
      };
    }
    return {
      provider: 'invalid',
      embedUrl: null,
      directUrl: null,
      originalUrl: null,
      label: '',
      error: 'Link do YouTube sem identificador de vídeo válido.',
    };
  }

  // Google Drive
  if (host === 'drive.google.com') {
    let id = '';
    const fileMatch = path.match(/^\/file\/d\/([a-zA-Z0-9_-]+)/);
    if (fileMatch) {
      id = fileMatch[1];
    } else {
      id = parsed.searchParams.get('id') ?? '';
    }
    if (/^[a-zA-Z0-9_-]{10,120}$/.test(id)) {
      return {
        provider: 'drive',
        embedUrl: `https://drive.google.com/file/d/${id}/preview`,
        directUrl: null,
        originalUrl: parsed.toString(),
        label: 'Google Drive',
      };
    }
    return {
      provider: 'invalid',
      embedUrl: null,
      directUrl: null,
      originalUrl: null,
      label: '',
      error: 'Use o link de compartilhamento de um arquivo do Google Drive (/file/d/ID/view).',
    };
  }

  // Loom
  if (host === 'loom.com') {
    const m = path.match(/^\/(?:share|embed)\/([a-zA-Z0-9]+)/);
    if (m && /^[a-zA-Z0-9]{16,64}$/.test(m[1])) {
      return {
        provider: 'loom',
        embedUrl: `https://www.loom.com/embed/${m[1]}`,
        directUrl: null,
        originalUrl: parsed.toString(),
        label: 'Loom',
      };
    }
    return {
      provider: 'invalid',
      embedUrl: null,
      directUrl: null,
      originalUrl: null,
      label: '',
      error: 'Link do Loom inválido.',
    };
  }

  // Vimeo
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = path.match(/^(?:\/video)?\/(\d{5,15})(?:\/|$)/);
    if (m) {
      return {
        provider: 'vimeo',
        embedUrl: `https://player.vimeo.com/video/${m[1]}`,
        directUrl: null,
        originalUrl: parsed.toString(),
        label: 'Vimeo',
      };
    }
    return {
      provider: 'invalid',
      embedUrl: null,
      directUrl: null,
      originalUrl: null,
      label: '',
      error: 'Link do Vimeo inválido.',
    };
  }

  // Direct video file or external CDN/bucket URL (R2, S3, Firebase Storage, etc.)
  const looksLikeVideo =
    DIRECT_URL_VIDEO_EXT_RE.test(path + parsed.search) ||
    host.includes('firebasestorage.googleapis.com') ||
    host.includes('r2.cloudflarestorage.com') ||
    host.includes('r2.dev') ||
    host.includes('amazonaws.com') ||
    host.includes('b-cdn.net') ||
    host.includes('backblazeb2.com');

  if (looksLikeVideo || parsed.protocol === 'https:') {
    return {
      provider: 'direct',
      embedUrl: null,
      directUrl: parsed.toString(),
      originalUrl: parsed.toString(),
      label: looksLikeVideo ? 'Vídeo direto' : 'URL externa',
    };
  }

  return {
    provider: 'invalid',
    embedUrl: null,
    directUrl: null,
    originalUrl: null,
    label: '',
    error: 'Use HTTPS para links diretos de vídeo.',
  };
}

function normalizeToken(s: string): string {
  return (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function extractDateTimeKeys(iso: string | null | undefined): {
  dateCompact: string | null;
  timeHHMM: string | null;
} {
  if (!iso) return { dateCompact: null, timeHHMM: null };
  const m = iso.match(/(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})/);
  if (!m) return { dateCompact: null, timeHHMM: null };
  return {
    dateCompact: `${m[1]}${m[2]}${m[3]}`,
    timeHHMM: `${m[4]}${m[5]}`,
  };
}

export function matchLocalVideoIndex<T extends LocalVideoCandidate>(
  op: MatchableOperation,
  candidates: T[]
): number {
  if (!candidates.length) return -1;

  const idNorm = normalizeToken(op.id);
  const execNorm = normalizeToken(op.corretora?.exec_id ?? '');
  const labelNorm = (op.video_label ?? '').trim().toLowerCase();
  const dt = extractDateTimeKeys(op.corretora?.opened_at || op.started_at);

  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const hayRaw = `${c.relativePath ?? ''} ${c.name}`.toLowerCase();
    const hayNorm = normalizeToken(hayRaw);
    const nameLower = c.name.toLowerCase();

    let score = 0;
    if (labelNorm && (nameLower === labelNorm || nameLower.includes(labelNorm))) {
      score += 100;
    }
    if (idNorm.length >= 6 && hayNorm.includes(idNorm)) {
      score += 90;
    }
    if (execNorm.length >= 6 && hayNorm.includes(execNorm)) {
      score += 85;
    }
    if (dt.dateCompact && hayNorm.includes(dt.dateCompact)) {
      score += 30;
      if (dt.timeHHMM && hayNorm.includes(`${dt.dateCompact}${dt.timeHHMM}`)) {
        score += 45;
      } else if (dt.timeHHMM && hayRaw.includes(`${dt.timeHHMM.slice(0, 2)}:${dt.timeHHMM.slice(2)}`)) {
        score += 40;
      } else if (dt.timeHHMM && hayRaw.includes(`${dt.timeHHMM.slice(0, 2)}-${dt.timeHHMM.slice(2)}`)) {
        score += 40;
      } else if (dt.timeHHMM && hayRaw.includes(`${dt.timeHHMM.slice(0, 2)}_${dt.timeHHMM.slice(2)}`)) {
        score += 40;
      } else if (dt.timeHHMM && hayRaw.includes(`${dt.timeHHMM.slice(0, 2)}h${dt.timeHHMM.slice(2)}`)) {
        score += 40;
      }
    }

    if (score > bestScore && score >= 60) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestIdx;
}
