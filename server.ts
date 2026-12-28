import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  applyCostRule,
  parseBrNumber,
  parseDtToIso,
  parseSide,
  resolveBaseTicker,
  roundHalfUp,
} from './src/utils/tradingMath.ts';
import type { Operacional, Workspace } from './src/types/diario.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

const FIREBASE_PROJECT_ID = (() => {
  if (process.env.FIREBASE_PROJECT_ID?.trim()) return process.env.FIREBASE_PROJECT_ID.trim();
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
    return String(cfg.projectId || '').trim();
  } catch {
    return '';
  }
})();

let _aiClient: GoogleGenAI | null = null;
let _aiClientKey: string | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY não está configurada no ambiente do servidor.');
  }
  if (!_aiClient || _aiClientKey !== apiKey) {
    _aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    _aiClientKey = apiKey;
  }
  return _aiClient;
}

let _audioAiClient: GoogleGenAI | null = null;
let _audioAiClientKey: string | null = null;

// Pre-recorded audio transcription (gemini-3.5-transcribe) requires v1beta on @google/genai >= 3.0.
function getAudioAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY não está configurada no ambiente do servidor.');
  }
  if (!_audioAiClient || _audioAiClientKey !== apiKey) {
    _audioAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    _audioAiClientKey = apiKey;
  }
  return _audioAiClient;
}

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let _certsCache: Record<string, string> | null = null;
let _certsExpiresAt = 0;
let _certsInFlight: Promise<Record<string, string>> | null = null;

async function getGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && _certsCache && now < _certsExpiresAt) {
    return _certsCache;
  }
  if (!_certsInFlight) {
    _certsInFlight = (async () => {
      const resp = await fetch(GOOGLE_CERTS_URL, { method: 'GET' });
      if (!resp.ok) {
        throw new Error('Falha ao obter chaves públicas de autenticação.');
      }
      const data = (await resp.json()) as Record<string, string>;
      const cc = resp.headers.get('cache-control') || '';
      const maxAgeMatch = /max-age=(\d+)/i.exec(cc);
      const ttlSec = maxAgeMatch ? Math.max(300, Math.min(86400, Number(maxAgeMatch[1]))) : 3600;
      _certsCache = data;
      _certsExpiresAt = Date.now() + ttlSec * 1000;
      return data;
    })().finally(() => {
      _certsInFlight = null;
    });
  }
  return _certsInFlight;
}

interface VerifiedFirebaseToken {
  uid: string;
  email?: string;
}

function decodeBase64Url(input: string): Buffer {
  const pad = '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseToken | null> {
  if (!FIREBASE_PROJECT_ID) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
  };
  try {
    header = JSON.parse(decodeBase64Url(headerB64).toString('utf8')) as { alg?: string; kid?: string };
    payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf8')) as typeof payload;
  } catch {
    return null;
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIss = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
  if (
    payload.iss !== expectedIss ||
    payload.aud !== FIREBASE_PROJECT_ID ||
    typeof payload.sub !== 'string' ||
    payload.sub.length === 0 ||
    payload.sub.length > 128 ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec ||
    typeof payload.iat !== 'number' ||
    payload.iat > nowSec + 60
  ) {
    return null;
  }

  let certs = await getGooglePublicCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await getGooglePublicCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) return null;

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const sigBuf = decodeBase64Url(sigB64);
  if (!verifier.verify(certPem, sigBuf)) {
    return null;
  }
  return { uid: payload.sub, email: typeof payload.email === 'string' ? payload.email : undefined };
}

type AuthedRequest = Request & { firebaseUid?: string };

async function requireFirebaseAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Autenticação necessária para usar recursos de IA.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token || token.length > 8192) {
    res.status(401).json({ error: 'Token de autenticação inválido.' });
    return;
  }
  try {
    const verified = await verifyFirebaseIdToken(token);
    if (!verified) {
      res.status(401).json({ error: 'Sessão expirada ou inválida. Faça login novamente.' });
      return;
    }
    req.firebaseUid = verified.uid;
    next();
  } catch {
    res.status(401).json({ error: 'Não foi possível validar sua sessão.' });
  }
}

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_AI_MAX = 30;
const rateBuckets = new Map<string, number[]>();

function aiRateLimiter(req: AuthedRequest, res: Response, next: NextFunction): void {
  const key = req.firebaseUid ? `uid:${req.firebaseUid}` : `ip:${req.ip || 'unknown'}`;
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const list = (rateBuckets.get(key) ?? []).filter((ts) => ts >= cutoff);
  if (list.length >= RATE_LIMIT_AI_MAX) {
    res.setHeader('Retry-After', '60');
    res.status(429).json({ error: 'Muitas solicitações de IA em seguida. Aguarde um minuto e tente novamente.' });
    return;
  }
  list.push(now);
  rateBuckets.set(key, list);
  if (rateBuckets.size > 2000) {
    for (const [k, vals] of rateBuckets.entries()) {
      const fresh = vals.filter((ts) => ts >= cutoff);
      if (fresh.length === 0) rateBuckets.delete(k);
      else rateBuckets.set(k, fresh);
    }
  }
  next();
}

function extractJsonObject(text: string): Record<string, unknown> {
  const trimmed = (text ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (match) {
      return JSON.parse(match[0]) as Record<string, unknown>;
    }
    throw new Error('A IA retornou uma resposta fora do formato JSON esperado.');
  }
}

function parseDataUrl(dataUrl: string, fallbackMime = 'image/png'): { mime: string; data: string } {
  if (dataUrl.startsWith('data:') && dataUrl.includes(',')) {
    const [header, b64] = dataUrl.split(',', 2);
    const m = header.match(/data:([^;]+);/);
    return { mime: m ? m[1] : fallbackMime, data: b64 };
  }
  return { mime: fallbackMime, data: dataUrl };
}

function slugKey(name: string): string {
  return (
    String(name || 'NOVO_OP')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'NOVO_OP'
  );
}

const OCR_SYSTEM_PROMPT = `Você é um leitor de precisão de prints do Profit / Profit One (B3 — Lista de Operações / Relatório de Trades).
Extraia CADA linha de operação individual visível na tabela. Ignore cabeçalhos, totais, subtotais e resumo.
Regras rigorosas:
- Mantenha datas no formato YYYY-MM-DDTHH:MM:SS quando visível (se só houver hora e data no print, combine).
- Use números decimais com ponto (ex: -45.50, 1234.00). Converta parênteses ou vermelho de prejuízo para negativo.
- Lado deve ser "COMPRA", "VENDA" ou null. Se Qtd vier como "5 V" ou "3 C", extraia qtd=5/3 e lado="VENDA"/"COMPRA".
- Extraia sempre as colunas "MEP" (número positivo >= 0) e "MEN" (número negativo <= 0, mesmo que apareça sem sinal em vermelho no Profit/Profit One).
- Em operações de VENDA (short), preco_entrada é "Preço Venda" e preco_saida é "Preço Compra". Em COMPRA (long), preco_entrada é "Preço Compra" e preco_saida é "Preço Venda".
- Se qualquer dígito, sinal, horário ou coluna estiver borrado, cortado ou incerto, marque "duvidosa": true e explique em "motivo_duvida".
- No Profit, o resultado exibido costuma ser BRUTO. Se houver apenas uma coluna de resultado, coloque em res_bruto e deixe custos e res_liquido como null.
- Nunca invente linhas ou valores não visíveis.
Responda APENAS JSON válido:
{
  "data_referencia": "YYYY-MM-DD ou null",
  "linhas": [
    {
      "ativo": "WDOF27",
      "lado": "COMPRA|VENDA|null",
      "qtd": 1,
      "opened_at": "YYYY-MM-DDTHH:MM:SS ou HH:MM:SS ou null",
      "closed_at": "YYYY-MM-DDTHH:MM:SS ou HH:MM:SS ou null",
      "preco_entrada": 5694.5,
      "preco_saida": 5696.5,
      "res_pontos": 2.0,
      "mep": 3.5,
      "men": -1.5,
      "res_bruto": 20.0,
      "custos": 0.0,
      "res_liquido": 20.0,
      "duvidosa": false,
      "motivo_duvida": ""
    }
  ]
}`;

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '15mb' }));

// Health check (public)
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, aiConfigured: Boolean(process.env.GEMINI_API_KEY) });
});

// Protect all AI routes with Firebase ID Token (RS256) + per-uid rate limiting
app.use('/api/ai', requireFirebaseAuth, aiRateLimiter);

// 1. OCR Profit Screenshot
app.post('/api/ai/ocr-profit-print', async (req: Request, res: Response) => {
  try {
    const { imageDataUrl, workspace } = req.body as {
      imageDataUrl?: string;
      workspace?: Partial<Workspace>;
    };
    if (!imageDataUrl || typeof imageDataUrl !== 'string') {
      res.status(400).json({ error: 'Envie uma imagem válida do print.' });
      return;
    }

    const ai = getAiClient();
    const { mime, data } = parseDataUrl(imageDataUrl, 'image/png');
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: [
        { type: 'image', mime_type: mime, data },
        { type: 'text', text: OCR_SYSTEM_PROMPT },
      ],
      response_format: { type: 'text', mime_type: 'application/json' },
      store: false,
    });

    const parsed = extractJsonObject(interaction.output_text ?? '{}');
    let refDate = typeof parsed.data_referencia === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.data_referencia)
      ? parsed.data_referencia
      : new Date().toISOString().slice(0, 10);

    const rawRows = Array.isArray(parsed.linhas) ? parsed.linhas : [];
    const linhas = rawRows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
      .map((row) => {
        let duvidosa = Boolean(row.duvidosa);
        const motivos: string[] = row.motivo_duvida ? [String(row.motivo_duvida).trim()] : [];
        const ativo = String(row.ativo ?? '').toUpperCase().trim();
        if (!ativo) {
          duvidosa = true;
          motivos.push('Ativo não identificado');
        }

        let qtdVal: number | null = typeof row.qtd === 'number' ? row.qtd : parseBrNumber(row.qtd);
        let rawLado = String(row.lado ?? '');
        const mQv = String(row.qtd ?? '').trim().match(/^(\d+)\s*([CV])$/i);
        if (mQv) {
          qtdVal = Number(mQv[1]);
          if (!rawLado) rawLado = mQv[2].toUpperCase() === 'C' ? 'COMPRA' : 'VENDA';
        }
        const lado = parseSide(rawLado);
        if (!lado) {
          duvidosa = true;
          motivos.push('Lado (C/V) incerto');
        }

        const fixDt = (val: unknown): string | null => {
          if (!val) return null;
          const s = String(val).trim();
          if (/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/.test(s)) return s.replace(' ', 'T').slice(0, 19);
          if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) {
            const hhmmss = s.split(':').length === 2 ? `${s}:00` : s;
            return `${refDate}T${hhmmss.padStart(8, '0')}`;
          }
          return parseDtToIso(s, refDate) ?? s;
        };

        const openedAt = fixDt(row.opened_at);
        const closedAt = fixDt(row.closed_at);
        if (!openedAt) {
          duvidosa = true;
          motivos.push('Horário de abertura ausente');
        }

        const getNum = (k: string): number | null => {
          const v = row[k];
          if (typeof v === 'number' && Number.isFinite(v)) return v;
          return parseBrNumber(v);
        };
        const pIn = getNum('preco_entrada');
        const pOut = getNum('preco_saida');
        const pts = getNum('res_pontos');
        const rawMep = getNum('mep');
        const rawMen = getNum('men');
        const mep = rawMep != null ? roundHalfUp(Math.abs(rawMep), 2) : null;
        const men = rawMen != null ? roundHalfUp(-Math.abs(rawMen), 2) : null;
        const rawGross = getNum('res_bruto');
        const rawCosts = Math.abs(getNum('custos') ?? 0);
        const rawNet = getNum('res_liquido');
        const qtdEff = qtdVal != null && qtdVal > 0 ? (Number.isInteger(qtdVal) ? qtdVal : qtdVal) : 1;

        let gross = rawGross;
        let costs = rawCosts;
        let net = rawNet;
        if (gross == null && net == null) {
          duvidosa = true;
          motivos.push('Resultado financeiro ausente');
        } else {
          if (gross != null && net != null && costs > 0 && Math.abs(gross - costs - net) > 0.6) {
            duvidosa = true;
            motivos.push(`Conferir conta: bruto (${gross.toFixed(2)}) - custos (${costs.toFixed(2)}) ≠ líq (${net.toFixed(2)})`);
          }
          const calc = applyCostRule(ativo, qtdEff, gross, costs, net, workspace, {
            assumeGrossIfEqual: true,
            respectWsMode: true,
          });
          gross = calc.gross;
          costs = calc.costs;
          net = calc.net;
        }

        return {
          ativo,
          ativo_base: resolveBaseTicker(workspace, ativo),
          lado: lado ?? '',
          qtd: qtdEff,
          opened_at: openedAt ?? '',
          closed_at: closedAt ?? '',
          preco_entrada: pIn,
          preco_saida: pOut,
          res_pontos: pts,
          mep,
          men,
          res_bruto: gross != null ? roundHalfUp(gross, 2) : null,
          custos: roundHalfUp(costs, 2),
          res_liquido: net != null ? roundHalfUp(net, 2) : null,
          origem: 'PRINT_OCR',
          duvidosa,
          motivo_duvida: motivos.filter(Boolean).join(' | '),
        };
      });

    res.json({
      model: 'gemini-helium',
      data_referencia: refDate,
      total_lidas: linhas.length,
      duvidosas: linhas.filter((r) => r.duvidosa).length,
      linhas,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha ao ler print com a IA.';
    res.status(500).json({ error: message });
  }
});

// 2. Analyze / Auto-fill single operation
app.post('/api/ai/analyze-operation', async (req: Request, res: Response) => {
  try {
    const { operation, operacionais, transcriptText, workspace, keyframes } = req.body as {
      operation?: Record<string, unknown>;
      operacionais?: Record<string, Operacional>;
      transcriptText?: string;
      workspace?: Partial<Workspace>;
      keyframes?: Array<{
        moment?: string;
        label?: string;
        elapsedSec?: number;
        pontos?: number | null;
        resultadoAberto?: number | null;
        imageDataUrl?: string;
      }>;
    };
    if (!operation) {
      res.status(400).json({ error: 'Operação não fornecida.' });
      return;
    }

    const validKeyframes = Array.isArray(keyframes)
      ? keyframes
          .filter(
            (k): k is {
              moment?: string;
              label?: string;
              elapsedSec?: number;
              pontos?: number | null;
              resultadoAberto?: number | null;
              imageDataUrl: string;
            } => Boolean(k && typeof k.imageDataUrl === 'string' && k.imageDataUrl.length > 50)
          )
          .slice(0, 8)
      : [];

    const ai = getAiClient();
    const opsKeys = Object.keys(operacionais ?? {});
    const visualInstruction =
      validKeyframes.length > 0
        ? `\nPRINTS-CHAVE MULTI-TELA ANEXADOS (${validKeyframes.length} momentos em ordem cronológica): cada imagem pode mostrar até 4 telas (Gráfico WDO com ordens/stop/alvo, Book/VAP/Saldo Agressor, Correlação Interna WINFUT+DI1FUT e Painel Macro Externo com DXY/Emergentes/Títulos/Bolsas/Commodities). Extraia visualmente o máximo da Ficha Técnica (tendência vs contra, POI, stop atrás de, onde estava o alvo, motivador da entrada, alinhamento interno e externo, saldo de agressão, como saiu e saída por) e aponte em "divergencias_fala_execucao" se o trader falou algo diferente do que a tela mostra.`
        : '';

    const prompt = `Você é um coach técnico e comportamental de day trade (${workspace?.market ?? 'B3'} / ${workspace?.platform ?? 'Profit'}).
Analise esta operação usando EXCLUSIVAMENTE os fatos do JSON abaixo, da transcrição/notas do trader${validKeyframes.length > 0 ? ' e dos prints-chave multi-tela anexados' : ''}. Não invente resultados financeiros!${visualInstruction}

OPERAÇÃO:
${JSON.stringify(operation, null, 2)}

OPERACIONAIS CADASTRADOS (use exatamente uma das chaves ou null):
${JSON.stringify(opsKeys)}
DETALHES: ${JSON.stringify(operacionais ?? {})}

NOTAS / TRANSCRIÇÃO DO TRADER:
"""${transcriptText || String(operation.nota ?? '') || '(sem texto adicional)'}"""

Regras rígidas (use APENAS opções fechadas exatas):
- emocional_palavra: UMA palavra entre ["Tranquilo", "Confiante", "Ansioso", "Acelerado", "Impaciente", "Ganancioso", "Medo", "Frustrado"] ou null.
- sentimento_detectado: SOMENTE itens de ["Medo", "Raiva/Frustração", "Ansiedade", "Impaciência", "Ganância", "Confiança", "Nenhuma emoção intensa"].
- tipo_mercado: "Tendência" | "Contra a tendência" | null.
- alinhamento_interno: SOMENTE itens de ["DI1FUT", "WINFUT", "Saldo Agressão"].
- alinhamento_externo: SOMENTE itens de ["DXY", "Emergentes", "Títulos EUA", "Bolsas EUA", "Commodities"].
- ponto_interesse: SOMENTE itens de ["POC", "VWAP", "AJUSTE", "PTEC", "EXTREMIDADE", "OUTRA REGIÃO DE VOLUME"].
- motivador_entrada: SOMENTE itens de ["Absorção no VAP", "Defesa no Book / Lotões", "Virada do Saldo Agressor", "Alinhamento Interno/Externo", "Pullback / Bipolaridade", "Exaustão na Extremidade"].
- stop_atras_de: SOMENTE itens de ["Ponto de Interesse", "Lotões", "Ponto de volume anterior"].
- alvo_em: SOMENTE itens de ["POI / Região de Volume", "Parcial + Alvo técnico", "Enrosco / Volumão", "VWAP / Ajuste", "Sem alvo definido"].
- saida_por: SOMENTE itens de ["Alvo técnico", "Stop técnico", "Lotão absorvido", "Interno virou", "Macro virou", "Hesitação / Medo", "Não zerei a operação"].
- como_saiu: "No alvo" | "Stop gain" | "Stop loss" | "Zerada (na mão)" | null.
- nota_execucao: "A+" | "A" | "B" | "C" | "D" | null.
- Nunca pré-marque motivador como ATENDIDO sem evidência clara. Use: ATENDIDO | FALTOU | NAO_MENCIONADO.

Responda APENAS JSON válido:
{
  "resumo_curto": "1 ou 2 frases diretas do que aconteceu",
  "operacional_detectado": "CHAVE_OU_null",
  "emocional": "BOM|NEUTRO|RUIM|null",
  "emocional_palavra": "Tranquilo|Confiante|Ansioso|Acelerado|Impaciente|Ganancioso|Medo|Frustrado|null",
  "sentimento_detectado": [],
  "motivadores_status": [
    {"id": "id", "texto": "texto", "obrigatorio": true, "status": "ATENDIDO|FALTOU|NAO_MENCIONADO", "evidencia": ""}
  ],
  "ficha_tecnica": {
    "tipo_mercado": "Tendência|Contra a tendência|null",
    "saldo_agressao": "Negativo|Neutro|Positivo|null",
    "ponto_interesse": [],
    "motivador_entrada": [],
    "defesa_book": null,
    "stop_atras_de": [],
    "alvo_em": [],
    "absorcao_clara": null,
    "alinhamento_interno": [],
    "alinhamento_externo": [],
    "saida_por": [],
    "parcial": null,
    "alvo": null,
    "respeitou_horarios": null,
    "boa_operacao": null,
    "como_saiu": "No alvo|Stop gain|Stop loss|Zerada (na mão)|null",
    "nota_execucao": "A+|A|B|C|D|null",
    "emocional_palavra": "Tranquilo|Confiante|Ansioso|Acelerado|Impaciente|Ganancioso|Medo|Frustrado|null"
  },
  "aderencia_obrigatorios_pct": null,
  "armadilhas_detectadas": [],
  "divergencias_fala_execucao": [],
  "correcao_objetiva": "1 frase curta e prática",
  "proxima_pergunta_sentimento": "1 pergunta curta"
}`;

    const input:
      | string
      | Array<{ type: 'text'; text: string } | { type: 'image'; mime_type: string; data: string }> =
      validKeyframes.length > 0
        ? [
            ...validKeyframes.flatMap((kf, idx) => {
              const { mime, data } = parseDataUrl(kf.imageDataUrl, 'image/jpeg');
              const ptsTxt = kf.pontos != null ? ` | ${kf.pontos > 0 ? '+' : ''}${kf.pontos} pts` : '';
              const rsTxt = kf.resultadoAberto != null ? ` | RA=${kf.resultadoAberto}` : '';
              const secTxt = kf.elapsedSec != null ? ` | +${kf.elapsedSec}s` : '';
              return [
                {
                  type: 'text' as const,
                  text: `[Print ${idx + 1}/${validKeyframes.length} · ${kf.label || kf.moment || 'MOMENTO'}${secTxt}${ptsTxt}${rsTxt}]`,
                },
                {
                  type: 'image' as const,
                  mime_type: mime,
                  data,
                },
              ];
            }),
            { type: 'text' as const, text: prompt },
          ]
        : prompt;

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input,
      response_format: { type: 'text', mime_type: 'application/json' },
      generation_config: { thinking_level: 'low' },
      store: false,
    });

    const analysis = extractJsonObject(interaction.output_text ?? '{}');
    res.json({
      model: 'gemini-helium',
      analysis: {
        ...analysis,
        model_used: 'gemini-helium',
        analyzed_at: new Date().toISOString(),
        keyframes_count: validKeyframes.length,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha na análise com IA.';
    res.status(500).json({ error: message });
  }
});

// 3. Architect — Stress test
app.post('/api/ai/architect/stress-test', async (req: Request, res: Response) => {
  try {
    const { opDraft, workspace } = req.body as {
      opDraft?: Partial<Operacional>;
      workspace?: Partial<Workspace>;
    };
    if (!opDraft) {
      res.status(400).json({ error: 'Rascunho de operacional não enviado.' });
      return;
    }

    const ai = getAiClient();
    const prompt = `Você é um mentor sênior de trading e psicologia operacional (${workspace?.market ?? 'B3'} / ${workspace?.platform ?? 'Profit'}).
Faça um TESTE DE ESTRESSE crítico, honesto e prático neste rascunho de operacional:
${JSON.stringify(opDraft, null, 2)}

Procure contradições (ex: scalp rápido com filtros demais, falta de invalidação objetiva, médio contra, perguntas vagas) e sugira melhorias concretas.
Responda APENAS JSON válido:
{
  "nota_clareza_0_10": 8,
  "pontos_fortes": ["..."],
  "furos_ou_riscos": ["..."],
  "sugestao_pergunta_gestao": "1 pergunta técnica cirúrgica para o momento da entrada",
  "versao_refinada": {
    "nome": "...",
    "duracao_esperada_seg": 180,
    "permite_adicao": false,
    "ritmo_voz_gestao": "mudo|cirurgico|ativo",
    "motivadores": [{"id": "m1", "texto": "...", "obrigatorio": true}],
    "vetos": ["..."],
    "perguntas": {
      "entrada_tecnica": "...",
      "tempo_estourado": "...",
      "mudanca_lado": "...",
      "pos_trade_comportamento": "...",
      "pos_trade_sentimento": "..."
    },
    "armadilhas": ["..."]
  }
}`;

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      response_format: { type: 'text', mime_type: 'application/json' },
      store: false,
    });

    const review = extractJsonObject(interaction.output_text ?? '{}');
    res.json({ model: 'gemini-helium', review });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha no teste de estresse com IA.';
    res.status(500).json({ error: message });
  }
});

// 4. Architect — Dictate audio/text to structured playbook
app.post('/api/ai/architect/dictate', async (req: Request, res: Response) => {
  try {
    const { audioDataUrl, textInput, workspace } = req.body as {
      audioDataUrl?: string | null;
      textInput?: string;
      workspace?: Partial<Workspace>;
    };
    if (!audioDataUrl && !(textInput ?? '').trim()) {
      res.status(400).json({ error: 'Grave um áudio ou escreva a explicação do operacional.' });
      return;
    }

    const ai = getAiClient();
    const prompt = `Você é um arquiteto de sistemas operacionais de trading (${workspace?.market ?? 'B3'} / ${workspace?.platform ?? 'Profit'}).
O trader explicou o operacional dele (em áudio e/ou texto). Extraia e estruture um operacional limpo, direto e aplicável ao vivo (MÁXIMO 3 motivadores obrigatórios; o restante como obrigatorio=false).

TEXTO ADICIONAL:
"""${textInput || '(apenas áudio enviado)'}"""

Responda APENAS JSON válido:
{
  "transcricao": "transcrição fiel do que o trader falou ou resumo do texto",
  "codigo_sugerido": "EX_PULLBACK_VWAP",
  "operacional": {
    "nome": "Nome claro do operacional",
    "duracao_esperada_seg": 180,
    "permite_adicao": false,
    "ritmo_voz_gestao": "mudo|cirurgico|ativo",
    "motivadores": [{"id": "m1", "texto": "...", "obrigatorio": true}],
    "vetos": ["..."],
    "perguntas": {
      "entrada_tecnica": "pergunta técnica curta na entrada",
      "tempo_estourado": "pergunta técnica se passar do tempo",
      "mudanca_lado": "pergunta se virar ou mexer na mão",
      "pos_trade_comportamento": "pergunta pós-trade sobre aderência",
      "pos_trade_sentimento": "pergunta pós-trade sobre sentimento"
    },
    "armadilhas": ["..."]
  },
  "observacoes_mentor": ["1 a 3 alertas curtos caso algo tenha ficado vago ou arriscado"]
}`;

    const inputs: Array<{ type: 'text'; text: string } | { type: 'audio'; mime_type: string; data: string }> = [];
    if (audioDataUrl) {
      const { mime, data } = parseDataUrl(audioDataUrl, 'audio/webm');
      inputs.push({ type: 'audio', mime_type: mime, data });
    }
    inputs.push({ type: 'text', text: prompt });

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: inputs,
      response_format: { type: 'text', mime_type: 'application/json' },
      store: false,
    });

    const parsed = extractJsonObject(interaction.output_text ?? '{}');
    const op = (parsed.operacional ?? {}) as Partial<Operacional>;
    res.json({
      model: 'gemini-helium',
      transcricao: String(parsed.transcricao ?? textInput ?? ''),
      codigo: slugKey(String(parsed.codigo_sugerido ?? op.nome ?? 'OPERACIONAL')),
      operacional: op,
      observacoes_mentor: Array.isArray(parsed.observacoes_mentor) ? parsed.observacoes_mentor : [],
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha ao estruturar operacional por voz/texto.';
    res.status(500).json({ error: message });
  }
});

// 5. Architect — Discover from trade history
app.post('/api/ai/architect/discover', async (req: Request, res: Response) => {
  try {
    const { tradesSummary, workspace } = req.body as {
      tradesSummary?: unknown[];
      workspace?: Partial<Workspace>;
    };
    if (!Array.isArray(tradesSummary) || tradesSummary.length < 3) {
      res.json({
        insuficiente: true,
        total_registros: Array.isArray(tradesSummary) ? tradesSummary.length : 0,
        mensagem:
          'Registre pelo menos 3 operações neste workspace (idealmente 10 a 20 no modo Laboratório) para a IA extrair seu operacional real.',
      });
      return;
    }

    const ai = getAiClient();
    const compact = tradesSummary.slice(-40);
    const prompt = `Você é um analista quantitativo e comportamental de trading (${workspace?.market ?? 'B3'} / ${workspace?.platform ?? 'Profit'} / moeda ${workspace?.currency ?? 'BRL'}).
Abaixo estão as últimas ${compact.length} operações registradas:
${JSON.stringify(compact)}

Faça ENGENHARIA REVERSA dos resultados e comportamentos para propor o OPERACIONAL #1 mais promissor deste trader. Seja honesto sobre o tamanho da amostra.

Responda APENAS JSON válido:
{
  "diagnostico": "2 a 3 frases explicando o padrão encontrado",
  "aviso_amostra": "aviso honesto sobre tamanho da amostra",
  "codigo_sugerido": "MEU_SETUP_PRINCIPAL",
  "operacional": {
    "nome": "...",
    "duracao_esperada_seg": 180,
    "permite_adicao": false,
    "ritmo_voz_gestao": "mudo|cirurgico|ativo",
    "motivadores": [{"id": "d1", "texto": "...", "obrigatorio": true}],
    "vetos": ["..."],
    "perguntas": {
      "entrada_tecnica": "...",
      "tempo_estourado": "...",
      "mudanca_lado": "...",
      "pos_trade_comportamento": "...",
      "pos_trade_sentimento": "..."
    },
    "armadilhas": ["..."]
  }
}`;

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      response_format: { type: 'text', mime_type: 'application/json' },
      store: false,
    });

    const parsed = extractJsonObject(interaction.output_text ?? '{}');
    const op = (parsed.operacional ?? {}) as Partial<Operacional>;
    res.json({
      insuficiente: false,
      total_registros: tradesSummary.length,
      model: 'gemini-helium',
      diagnostico: String(parsed.diagnostico ?? ''),
      aviso_amostra: String(parsed.aviso_amostra ?? ''),
      codigo: slugKey(String(parsed.codigo_sugerido ?? op.nome ?? 'DESCOBERTO')),
      operacional: op,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha ao extrair operacional do histórico.';
    res.status(500).json({ error: message });
  }
});

const LIVE_SCREEN_SYSTEM_PROMPT = `Você é um leitor de telemetria em tempo real para day trade (Profit / Profit One / Tradovate / MT5 / TradingView).
Você pode receber UMA ou MÚLTIPLAS capturas simultâneas de monitores diferentes do trader (ex: gráfico, SuperDOM, boleta, lista de ordens/posição, times & trades).
Quando uma imagem vier marcada com [ROI ...], ela é um recorte ampliado de alta nitidez do "Olho do Sensor" configurado pelo trader — priorize esses recortes para ler números pequenos (contratos, preço médio, pontos, resultado aberto R$, MEP/MEN) e ignore tarjas pretas marcadas como "PRIVADO".
Analise TODAS as telas e recortes em conjunto e extraia o estado ATUAL da posição aberta agora (ou informe se o trader está zerado).

Regras rigorosas:
- Nunca invente números! Se um dado não estiver legível na tela, retorne null.
- "em_posicao": true somente se houver posição aberta clara (ex: indicador de posição aberta com quantidade ≠ 0, linha de preço médio no gráfico, resultado aberto variando, botão "Zerar" ativo com posição).
- "lado": "COMPRA" se comprado (verde / + / long), "VENDA" se vendido (vermelho / - / short), ou null se zerado/incerto.
- "contratos": número inteiro positivo da posição atual aberta (ex: 2). Se zerado, null.
- "preco_medio": preço médio de entrada da posição aberta (decimal com ponto), ou null. Na boleta do Profit Pro, procure o campo "Médio".
- "preco_atual": cotação atual do ativo se visível, ou null.
- "pontos_abertos": variação em pontos da posição aberta AGORA (positivo se ganhando, negativo se perdendo). Na boleta do Profit Pro, pode aparecer no campo "Resultado" (se estiver em pts) ou pode ser calculado por preço atual vs "Médio" (COMPRA: atual - médio; VENDA: médio - atual). Se incerto, null.
- "resultado_aberto": resultado financeiro aberto (em R$ ou US$, positivo para ganho, negativo para perda) exibido no campo "Res. Aberto" da boleta/posição. Nunca confunda com "Res. do Dia" ou "Total". Use ponto decimal (ex: -45.50). Se incerto, null.
- "ultimo_trade_fechado": se você vir uma linha de operação recém-encerrada na tela (ex: Lista de Operações/Relatório) com valores claros, preencha; caso contrário null.
- "observacao_ia": 1 frase curta e objetiva em PT-BR sobre o que você viu nas telas (máx. 140 caracteres).
- "confianca": "ALTA" | "MEDIA" | "BAIXA".

Responda APENAS JSON válido:
{
  "em_posicao": false,
  "ativo": "WDOF27 ou null",
  "lado": "COMPRA|VENDA|null",
  "contratos": null,
  "preco_medio": null,
  "preco_atual": null,
  "pontos_abertos": null,
  "resultado_aberto": null,
  "ultimo_trade_fechado": null,
  "observacao_ia": "Aguardando posição aberta...",
  "confianca": "MEDIA"
}`;

// 6. Live Multi-Screen AI Telemetry Read
app.post('/api/ai/live-screen-read', async (req: Request, res: Response) => {
  try {
    const { screens, workspace, activeOperacional, currentTrade } = req.body as {
      screens?: Array<{ label?: string; imageDataUrl?: string }>;
      workspace?: Partial<Workspace>;
      activeOperacional?: Partial<Operacional> | null;
      currentTrade?: {
        ativo?: string | null;
        lado?: string | null;
        contratos?: number | null;
        preco_entrada?: number | null;
        elapsed_sec?: number;
        mep?: number | null;
        men?: number | null;
      } | null;
    };

    if (!Array.isArray(screens) || screens.length === 0) {
      res.status(400).json({ error: 'Envie ao menos uma captura de tela.' });
      return;
    }

    const validScreens = screens
      .filter((s): s is { label?: string; imageDataUrl: string } =>
        Boolean(s && typeof s.imageDataUrl === 'string' && s.imageDataUrl.length > 50)
      )
      .slice(0, 16);

    if (validScreens.length === 0) {
      res.status(400).json({ error: 'Nenhuma imagem válida foi enviada.' });
      return;
    }

    const ai = getAiClient();
    const inputs: Array<{ type: 'text'; text: string } | { type: 'image'; mime_type: string; data: string }> = [];

    for (let i = 0; i < validScreens.length; i++) {
      const sc = validScreens[i];
      const { mime, data } = parseDataUrl(sc.imageDataUrl, 'image/jpeg');
      inputs.push({ type: 'text', text: `[${sc.label || `Tela ${i + 1}`}]` });
      inputs.push({ type: 'image', mime_type: mime, data });
    }

    const ctxLines = [
      `Mercado: ${workspace?.market ?? 'B3'} | Plataforma: ${workspace?.platform ?? 'Profit'} | Moeda: ${workspace?.currency ?? 'BRL'}`,
      activeOperacional?.nome
        ? `Operacional ativo: ${activeOperacional.nome} (alvo de tempo: ${activeOperacional.duracao_esperada_seg ?? 180}s)`
        : 'Operacional ativo: não selecionado',
      currentTrade && currentTrade.lado
        ? `Estado anterior conhecido: EM POSIÇÃO ${currentTrade.lado} ${currentTrade.contratos ?? '?'} ${currentTrade.ativo ?? ''} (médio ${currentTrade.preco_entrada ?? '?'}, tempo ${currentTrade.elapsed_sec ?? 0}s, MEP ${currentTrade.mep ?? 0}, MEN ${currentTrade.men ?? 0})`
        : 'Estado anterior conhecido: ZERADO',
    ];

    inputs.push({
      type: 'text',
      text: `${LIVE_SCREEN_SYSTEM_PROMPT}\n\nCONTEXTO DA SESSÃO:\n${ctxLines.join('\n')}`,
    });

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: inputs,
      generation_config: { thinking_level: 'minimal' },
      response_format: { type: 'text', mime_type: 'application/json' },
      store: false,
    });

    const parsed = extractJsonObject(interaction.output_text ?? '{}');

    const toNum = (v: unknown): number | null => {
      if (v == null || v === '') return null;
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      return parseBrNumber(v);
    };

    const ativo = typeof parsed.ativo === 'string' ? parsed.ativo.toUpperCase().trim().slice(0, 32) : '';
    const lado = parseSide(String(parsed.lado ?? ''));
    const rawCtrs = toNum(parsed.contratos);
    const contratos = rawCtrs != null && rawCtrs > 0 ? Math.round(rawCtrs) : null;
    const precoMedio = toNum(parsed.preco_medio);
    const precoAtual = toNum(parsed.preco_atual);
    let pontosAbertos = toNum(parsed.pontos_abertos);
    if (pontosAbertos == null && precoMedio != null && precoAtual != null && lado) {
      pontosAbertos = roundHalfUp(lado === 'COMPRA' ? precoAtual - precoMedio : precoMedio - precoAtual, 2);
    }
    const resultadoAberto = toNum(parsed.resultado_aberto);
    const confRaw = String(parsed.confianca ?? 'MEDIA').toUpperCase();
    const confianca = confRaw === 'ALTA' || confRaw === 'BAIXA' ? confRaw : 'MEDIA';

    res.json({
      model: 'gemini-helium',
      snapshot: {
        em_posicao: Boolean(parsed.em_posicao && (lado || (contratos != null && contratos > 0))),
        ativo: ativo || null,
        ativo_base: ativo ? resolveBaseTicker(workspace, ativo) : null,
        lado: lado ?? null,
        contratos,
        preco_medio: precoMedio,
        preco_atual: precoAtual,
        pontos_abertos: pontosAbertos != null ? roundHalfUp(pontosAbertos, 2) : null,
        resultado_aberto: resultadoAberto != null ? roundHalfUp(resultadoAberto, 2) : null,
        observacao_ia: String(parsed.observacao_ia ?? '').trim().slice(0, 180),
        confianca,
        screens_read: validScreens.length,
        read_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha na leitura ao vivo das telas.';
    res.status(500).json({ error: message });
  }
});

const PROFIT_REPORT_ROW_PROMPT = `Você é um auditor visual de altíssima precisão da janela "Relatório de Performance → Operações" do Profit Pro / Profit One (Nelogica).
Você receberá o recorte da tabela [DEPOIS] (capturado ~1,5s após o encerramento de uma operação) e, opcionalmente, o recorte [ANTES] (capturado na abertura da operação).

Sua missão:
1. Leia o CABEÇALHO das colunas visíveis na tabela (ex.: Ativo, Abertura, Fechamento, Tempo Operação, Qtd Compra/Venda/Qtd, Lado, Preço Compra, Preço Venda, Res. Operação, Res. Operação (pts), Res. Líquido, MEP, MEN, Custos). A ordem das colunas pode variar — SEMPRE alinhe cada número verticalmente com seu respectivo cabeçalho!
2. Localize a LINHA MAIS RECENTE da operação recém-encerrada:
   - Por padrão no Profit deste trader, a operação mais nova aparece na ÚLTIMA LINHA preenchida embaixo da tabela (ignore linhas em branco e ignore linha de Total/Subtotal).
   - Se a imagem [ANTES] foi enviada, compare [ANTES] vs [DEPOIS] para identificar com 100% de certeza qual linha é NOVA (seja no final ou no topo). Se nenhuma linha nova apareceu entre [ANTES] e [DEPOIS], retorne "nova_linha_detectada": false.
3. Regras rigorosas de leitura:
   - NUNCA invente números. Se uma coluna não estiver visível ou estiver coberta/borrada, retorne null.
   - Use ponto decimal (ex.: 5036.0, -2.0, 0.5, -24.55).
   - MEP é SEMPRE positivo ou zero (>= 0).
   - MEN é SEMPRE negativo ou zero (<= 0): no Profit, MEN costuma aparecer em vermelho ou com sinal "-"; converta sempre para número <= 0 (ex.: -2.0, -1.5, 0.0).
   - Lado: "C" / "Compra" -> "COMPRA"; "V" / "Venda" -> "VENDA".
   - Preço de entrada/saída: em VENDA (short), "Preço Venda" é preco_entrada e "Preço Compra" é preco_saida. Em COMPRA (long), "Preço Compra" é preco_entrada e "Preço Venda" é preco_saida.
   - Se a janela do relatório estiver coberta por outra janela, ilegível ou vazia, marque "confianca": "BAIXA" e "nova_linha_detectada": false.

Responda APENAS JSON válido:
{
  "nova_linha_detectada": true,
  "confianca": "ALTA|MEDIA|BAIXA",
  "ativo": "WDOFUT ou null",
  "lado": "COMPRA|VENDA|null",
  "qtd": 1,
  "opened_at": "YYYY-MM-DDTHH:MM:SS ou HH:MM:SS ou null",
  "closed_at": "YYYY-MM-DDTHH:MM:SS ou HH:MM:SS ou null",
  "tempo_texto": "29s ou null",
  "preco_entrada": 5036.0,
  "preco_saida": 5038.0,
  "res_pontos": -2.0,
  "mep": 0.5,
  "men": -2.0,
  "res_bruto": -20.0,
  "custos": 4.55,
  "res_liquido": -24.55,
  "motivo": ""
}`;

// 7. Camada 2 — Post-Trade Official Profit Report Row Visual Reader
app.post('/api/ai/read-profit-report-row', async (req: Request, res: Response) => {
  try {
    const { beforeImageDataUrl, afterImageDataUrl, expectedTrade, workspace } = req.body as {
      beforeImageDataUrl?: string | null;
      afterImageDataUrl?: string;
      expectedTrade?: {
        ativo?: string | null;
        lado?: string | null;
        qtd?: number | null;
        res_pontos?: number | null;
        res_bruto?: number | null;
        res_liquido?: number | null;
      } | null;
      workspace?: Partial<Workspace>;
    };

    if (!afterImageDataUrl || typeof afterImageDataUrl !== 'string' || afterImageDataUrl.length < 50) {
      res.status(400).json({ error: 'Recorte [DEPOIS] da tabela de Operações não enviado.' });
      return;
    }

    const ai = getAiClient();
    const inputs: Array<{ type: 'text'; text: string } | { type: 'image'; mime_type: string; data: string }> = [];

    if (beforeImageDataUrl && typeof beforeImageDataUrl === 'string' && beforeImageDataUrl.length > 50) {
      const before = parseDataUrl(beforeImageDataUrl, 'image/jpeg');
      inputs.push({ type: 'text', text: '[ANTES — tabela no momento em que o trade abriu]' });
      inputs.push({ type: 'image', mime_type: before.mime, data: before.data });
    }

    const after = parseDataUrl(afterImageDataUrl, 'image/jpeg');
    inputs.push({ type: 'text', text: '[DEPOIS — tabela ~1,5s após o trade encerrar (operação mais nova na última linha)]' });
    inputs.push({ type: 'image', mime_type: after.mime, data: after.data });

    const expectedHint = expectedTrade
      ? `\nPista do trade recém-encerrado (use APENAS para confirmar se a nova linha já apareceu; NUNCA copie estes números se não estiverem escritos na imagem): ativo=${expectedTrade.ativo ?? '?'}, lado=${expectedTrade.lado ?? '?'}, qtd=${expectedTrade.qtd ?? '?'}, pts≈${expectedTrade.res_pontos ?? '?'}, bruto≈${expectedTrade.res_bruto ?? '?'}, liq≈${expectedTrade.res_liquido ?? '?'}.`
      : '';

    inputs.push({
      type: 'text',
      text: `${PROFIT_REPORT_ROW_PROMPT}${expectedHint}`,
    });

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: inputs,
      generation_config: { thinking_level: 'low' },
      response_format: { type: 'text', mime_type: 'application/json' },
      store: false,
    });

    const parsed = extractJsonObject(interaction.output_text ?? '{}');
    const getNum = (k: string): number | null => {
      const v = parsed[k];
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      return parseBrNumber(v);
    };

    const ativo = typeof parsed.ativo === 'string' ? parsed.ativo.toUpperCase().trim() : '';
    const lado = parseSide(String(parsed.lado ?? ''));
    const rawQtd = getNum('qtd');
    const qtd = rawQtd != null && rawQtd > 0 ? Math.round(rawQtd) : null;
    const rawMep = getNum('mep');
    const rawMen = getNum('men');
    const mep = rawMep != null ? roundHalfUp(Math.abs(rawMep), 2) : null;
    const men = rawMen != null ? roundHalfUp(-Math.abs(rawMen), 2) : null;
    const refDate = new Date().toISOString().slice(0, 10);
    const fixDt = (val: unknown): string | null => {
      if (!val) return null;
      const s = String(val).trim();
      if (/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/.test(s)) return s.replace(' ', 'T').slice(0, 19);
      return parseDtToIso(s, refDate);
    };

    const rawGross = getNum('res_bruto');
    const rawCosts = getNum('custos');
    const rawNet = getNum('res_liquido');
    let gross = rawGross;
    let costs = rawCosts != null ? Math.abs(rawCosts) : null;
    let net = rawNet;
    if (gross != null || net != null) {
      const calc = applyCostRule(
        ativo || String(expectedTrade?.ativo ?? ''),
        qtd ?? expectedTrade?.qtd ?? 1,
        gross,
        costs ?? 0,
        net,
        workspace,
        { assumeGrossIfEqual: true, respectWsMode: true }
      );
      gross = calc.gross != null ? roundHalfUp(calc.gross, 2) : null;
      costs = roundHalfUp(calc.costs, 2);
      net = calc.net != null ? roundHalfUp(calc.net, 2) : null;
    }

    const confRaw = String(parsed.confianca ?? 'MEDIA').toUpperCase();
    const confianca = confRaw === 'ALTA' || confRaw === 'BAIXA' ? confRaw : 'MEDIA';

    res.json({
      model: 'gemini-helium',
      row: {
        nova_linha_detectada: parsed.nova_linha_detectada !== false,
        confianca,
        ativo: ativo || null,
        ativo_base: ativo ? resolveBaseTicker(workspace, ativo) : null,
        lado: lado ?? null,
        qtd,
        opened_at: fixDt(parsed.opened_at),
        closed_at: fixDt(parsed.closed_at),
        tempo_texto: typeof parsed.tempo_texto === 'string' ? parsed.tempo_texto.trim() : null,
        preco_entrada: getNum('preco_entrada'),
        preco_saida: getNum('preco_saida'),
        res_pontos: getNum('res_pontos'),
        mep,
        men,
        res_bruto: gross,
        custos: costs,
        res_liquido: net,
        motivo: typeof parsed.motivo === 'string' ? parsed.motivo.trim() : '',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha na leitura visual do relatório do Profit.';
    res.status(500).json({ error: message });
  }
});

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/wav',
  'audio/mp3',
  'audio/mpeg',
  'audio/mp4',
  'audio/m4a',
  'audio/aac',
]);

const B3_TRANSCRIBE_PROMPT = `Transcreva exatamente o que foi falado em português brasileiro (PT-BR).
O áudio é o relato operacional de um trader de mini dólar / mini índice na B3.
Considere corretamente jargões de pregão quando falados: WDO, WIN, DOL, IND, exaustão, lotão, escora, absorção, VAP, VWAP, ajuste, PTEC, parcial, stop, alvo, caixote, na pedra, zerado, compra, venda, médio, MEP, MEN, fluxo, agressão, times and trades, book, pullback, rompimento, falsa quebra, gatilho, contexto, viés, defesa.
Retorne APENAS o texto transcrito, sem comentários, sem aspas, sem prefixos. Se houver apenas silêncio ou ruído sem fala clara, retorne string vazia.`;

// 8. Low-CPU Cloud Audio Transcription (gemini-3.5-transcribe, v1beta) with B3 PT-BR glossary
app.post('/api/ai/transcribe-audio', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as { audioBase64?: unknown; mimeType?: unknown };
    const rawBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const rawMime = typeof body.mimeType === 'string' ? body.mimeType.split(';')[0].trim().toLowerCase() : 'audio/webm';

    if (!rawBase64 || rawBase64.length < 200) {
      res.status(400).json({ error: 'Áudio não enviado ou vazio.' });
      return;
    }
    // Cap decoded size at ~6 MB (well above 90s @ 48 kbps Opus = ~540 KB)
    if (rawBase64.length > 8_200_000 || !/^[A-Za-z0-9+/=\r\n]+$/.test(rawBase64)) {
      res.status(400).json({ error: 'Formato ou tamanho de áudio inválido.' });
      return;
    }
    if (!ALLOWED_AUDIO_MIMES.has(rawMime)) {
      res.status(400).json({ error: 'Formato de áudio não suportado.' });
      return;
    }

    const cleanBase64 = rawBase64.replace(/\s+/g, '');
    const audioAi = getAudioAiClient();
    const interaction = await audioAi.interactions.create({
      model: 'gemini-3.5-transcribe',
      input: [
        {
          type: 'audio',
          data: cleanBase64,
          mime_type: rawMime,
        },
        {
          type: 'text',
          text: B3_TRANSCRIBE_PROMPT,
        },
      ],
      store: false,
    });

    const text = String(interaction.output_text ?? '').trim();
    res.json({ text, model: 'gemini-3.5-transcribe' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha ao transcrever áudio.';
    res.status(500).json({ error: message });
  }
});

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Diário Vivo server running on http://localhost:${PORT}`);
  });
}

void startServer();
