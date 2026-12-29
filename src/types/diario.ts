export type ThemeMode = 'dark' | 'light';
export type CostMode = 'auto' | 'workspace' | 'profit';
export type SessionMode = 'TREINO' | 'GESTAO' | 'REGISTRO';
export type OperationKind = 'EXECUTADA' | 'IMPULSO' | 'CORREU_ATRAS' | 'NA_PEDRA' | 'DESISTENCIA';
export type EmotionalState = 'BOM' | 'NEUTRO' | 'RUIM';
export type RitmoVoz = 'mudo' | 'cirurgico' | 'ativo';
export type TradeSide = 'COMPRA' | 'VENDA';
export type TabId = 'live' | 'analytics' | 'operations' | 'replays' | 'ops' | 'ws' | 'ajustes';

export interface Motivador {
  id: string;
  texto: string;
  obrigatorio: boolean;
}

export interface Operacional {
  nome: string;
  duracao_esperada_seg: number;
  permite_adicao: boolean;
  ritmo_voz_gestao: RitmoVoz;
  motivadores: Motivador[];
  vetos: string[];
  perguntas: {
    entrada_tecnica: string;
    tempo_estourado: string;
    mudanca_lado: string;
    pos_trade_comportamento: string;
    pos_trade_sentimento: string;
  };
  armadilhas: string[];
}

export interface AssetConfig {
  ticker: string;
  nome: string;
  tick: number;
  valor_ponto: number;
  custo_contrato: number;
}

export interface SymbolRule {
  pattern: string;
  target: string;
}

export interface OcoLeg {
  pct: number;
  gain_ticks: number;
  loss_ticks: number;
}

export interface OcoPreset {
  id: string;
  nome: string;
  ativo: string;
  tick: number;
  pernas: OcoLeg[];
}

export interface ImportTemplate {
  id: string;
  nome: string;
  delim: string;
  cols: Record<string, string>;
}

export type SensorRoiKind =
  | 'qtd'
  | 'medio'
  | 'bid_ask'
  | 'res_aberto'
  | 'res_dia'
  | 'ultimo'
  | 'relatorio_ops'
  | 'posicao'
  | 'resultado'
  | 'superdom'
  | 'grafico'
  | 'times'
  | 'privacidade';

export interface SensorRoiRect {
  id: string;
  label: string;
  kind: SensorRoiKind;
  /** Normalized 0..1 coordinates relative to the captured monitor video frame */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SensorSlotConfig {
  slot: 1 | 2 | 3 | 4;
  name: string;
  enabled: boolean;
  rois: SensorRoiRect[];
  /** Saved Windows monitor binding for zero-click auto-connect in Diário Vivo Desktop */
  desktopDisplayId?: string;
  desktopDisplayName?: string;
  desktopBounds?: { x: number; y: number; width: number; height: number };
}

export interface Workspace {
  ownerId: string;
  id: string;
  name: string;
  market: string;
  platform?: string;
  currency: string;
  currency_symbol: string;
  timezone?: string;
  modo_custo: CostMode;
  default_mode: SessionMode;
  sensor_mode?: string;
  sensor_slots?: SensorSlotConfig[];
  risk_per_r?: number;
  capital_ref?: number;
  max_loss_day?: number;
  goal_day?: number;
  max_ops_day?: number;
  stop_on_goal?: boolean;
  min_sample?: number;
  confluencia_min_pct?: number;
  exigir_stop?: boolean;
  nao_contra_vies?: boolean;
  exigir_protocolo_verbal?: boolean;
  profit_taxa_sim_ct?: number;
  janelas_proibidas?: string[];
  ativos?: AssetConfig[];
  fatores?: string[];
  symbol_rules?: SymbolRule[];
  ocos?: OcoPreset[];
  import_templates?: ImportTemplate[];
  matriz_op_fator?: Record<string, Record<string, string>>;
  matriz_ativo_fator?: Record<string, Record<string, string>>;
  operacionais?: Record<string, Operacional>;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CorretoraData {
  exec_id?: string | null;
  ativo?: string | null;
  ativo_base?: string | null;
  lado?: string | null;
  qtd?: number | null;
  qtd_total_girada?: number | null;
  opened_at?: string | null;
  closed_at?: string | null;
  preco_entrada?: number | null;
  preco_saida?: number | null;
  res_pontos?: number | null;
  res_bruto?: number | null;
  custos?: number | null;
  res_liquido?: number | null;
  delta_res_dia?: number | null;
  profit_custo_detectado?: number | null;
  fee_detect_source?: string | null;
  match_diff_seg?: number | null;
}

export interface FichaTecnica {
  tipo_mercado?: string | null;
  saldo_agressao?: string | null;
  ponto_interesse?: string[];
  defesa_book?: boolean | null;
  stop_atras_de?: string[];
  alvo_em?: string[];
  motivador_entrada?: string[];
  absorcao_clara?: boolean | null;
  alinhamento_interno?: string[];
  alinhamento_externo?: string[];
  saida_por?: string[];
  parcial?: boolean | null;
  alvo?: boolean | null;
  respeitou_horarios?: boolean | null;
  boa_operacao?: boolean | null;
  emocional?: EmotionalState | null;
  emocional_palavra?: string | null;
  sentimentos?: string[];
  mep?: number | null;
  men?: number | null;
  posicao_caixote?: string | null;
  como_saiu?: string | null;
  nota_execucao?: string | null;
  leitura_fluxo?: string | null;
  mep_men_origem?: string | null;
  ficha_origem?: 'AUTO_IA' | 'REVISADA' | 'MANUAL' | null;
}

export interface MotivadorStatus {
  id: string;
  texto: string;
  obrigatorio: boolean;
  status: 'ATENDIDO' | 'FALTOU' | 'NAO_MENCIONADO';
  evidencia?: string;
}

export interface AiAnalysis {
  resumo_curto?: string;
  operacional_detectado?: string | null;
  emocional?: EmotionalState | null;
  emocional_palavra?: string | null;
  sentimento_detectado?: string[];
  motivadores_status?: MotivadorStatus[];
  ficha_tecnica?: Partial<FichaTecnica>;
  aderencia_obrigatorios_pct?: number | null;
  armadilhas_detectadas?: string[];
  divergencias_fala_execucao?: string[];
  correcao_objetiva?: string;
  proxima_pergunta_sentimento?: string;
  model_used?: string;
  analyzed_at?: string;
  keyframes_count?: number;
}

export interface TranscriptLine {
  time: string;
  role: 'trader' | 'ia' | 'sistema';
  text: string;
}

export interface Operation {
  ownerId: string;
  id: string;
  workspaceId: string;
  kind: OperationKind;
  mode: SessionMode;
  operacional?: string | null;
  started_at: string;
  ended_at?: string | null;
  side_visual?: string | null;
  protocolo_verbal?: boolean;
  lado_bateu?: boolean;
  origem?: string;
  nota?: string;
  library_tag?: string | null;
  video_url?: string | null;
  video_label?: string | null;
  corretora?: CorretoraData;
  ficha?: FichaTecnica;
  analysis?: AiAnalysis;
  live_transcript?: TranscriptLine[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExecutionRow {
  ownerId?: string;
  exec_id: string;
  workspaceId?: string;
  ativo: string;
  ativo_base: string;
  lado: string | null;
  qtd: number | null;
  opened_at: string | null;
  closed_at: string | null;
  preco_entrada: number | null;
  preco_saida: number | null;
  res_pontos: number | null;
  mep: number | null;
  men: number | null;
  res_bruto: number | null;
  custos: number;
  res_liquido: number | null;
  origem: string;
  matched_op_id?: string | null;
  match_diff_seg?: number | null;
  duvidosa?: boolean;
  motivo_duvida?: string;
  createdAt?: unknown;
}

export interface Checkin {
  ownerId: string;
  id: string;
  workspaceId: string;
  date: string;
  emocional: EmotionalState;
  dormiuBem?: boolean;
  problemaRecente?: boolean;
  noticiaBoaRecente?: boolean;
  noticiaRuimRecente?: boolean;
  nota?: string;
  createdAt?: unknown;
}

export interface UserProfile {
  ownerId: string;
  displayName: string;
  email?: string;
  activeWorkspaceId?: string;
  theme: ThemeMode;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StressAlert {
  nivel: 'ok' | 'dica' | 'aviso' | 'erro';
  msg: string;
}

// ---- Closed Option Lists (Synced with guia_ia.json & ai_coach.py) ----
export const EMOCIONAL_PALAVRA_OPTIONS = [
  'Tranquilo',
  'Confiante',
  'Ansioso',
  'Acelerado',
  'Impaciente',
  'Ganancioso',
  'Medo',
  'Frustrado',
] as const;

export type EmocionalPalavra = (typeof EMOCIONAL_PALAVRA_OPTIONS)[number];

export const SENTIMENTOS_FECHADOS = [
  'Medo',
  'Raiva/Frustração',
  'Ansiedade',
  'Impaciência',
  'Ganância',
  'Confiança',
  'Nenhuma emoção intensa',
] as const;

export const POI_OPTIONS = [
  'POC',
  'VWAP',
  'AJUSTE',
  'PTEC',
  'EXTREMIDADE',
  'OUTRA REGIÃO DE VOLUME',
] as const;

export const STOP_ATRAS_OPTIONS = [
  'Ponto de Interesse',
  'Lotões',
  'Ponto de volume anterior',
] as const;

export const ALVO_EM_OPTIONS = [
  'POI / Região de Volume',
  'Parcial + Alvo técnico',
  'Enrosco / Volumão',
  'VWAP / Ajuste',
  'Sem alvo definido',
] as const;

export const MOTIVADOR_ENTRADA_OPTIONS = [
  'Absorção no VAP',
  'Defesa no Book / Lotões',
  'Virada do Saldo Agressor',
  'Alinhamento Interno/Externo',
  'Pullback / Bipolaridade',
  'Exaustão na Extremidade',
] as const;

export const SAIDA_POR_OPTIONS = [
  'Alvo técnico',
  'Stop técnico',
  'Lotão absorvido',
  'Interno virou',
  'Macro virou',
  'Hesitação / Medo',
  'Não zerei a operação',
] as const;

export const ALINHAMENTO_INTERNO_OPTIONS = ['DI1FUT', 'WINFUT', 'Saldo Agressão'] as const;
export const ALINHAMENTO_EXTERNO_OPTIONS = ['DXY', 'Emergentes', 'Títulos EUA', 'Bolsas EUA', 'Commodities'] as const;
export const TIPO_MERCADO_OPTIONS = ['Tendência', 'Contra a tendência'] as const;
export const SALDO_AGRESSAO_OPTIONS = ['Negativo', 'Neutro', 'Positivo'] as const;
export const POSICAO_CAIXOTE_OPTIONS = ['Topo', 'Fundo', 'Meio', 'Fora'] as const;
export const COMO_SAIU_OPTIONS = ['No alvo', 'Stop gain', 'Stop loss', 'Zerada (na mão)'] as const;
export const NOTA_EXECUCAO_OPTIONS = ['A+', 'A', 'B', 'C', 'D'] as const;
export const LEITURA_FLUXO_OPTIONS = ['Excelente', 'Boa', 'Regular', 'Confusa', 'Contra o fluxo'] as const;
export const LIBRARY_TAG_OPTIONS = ['OBRA_PRIMA', 'ERRO_CLASSICO'] as const;

export const DEFAULT_ATIVOS_B3: AssetConfig[] = [
  { ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10.0, custo_contrato: 2.5 },
  { ticker: 'WIN', nome: 'Mini Índice', tick: 5.0, valor_ponto: 0.2, custo_contrato: 0.5 },
  { ticker: 'DOL', nome: 'Dólar Cheio', tick: 0.5, valor_ponto: 50.0, custo_contrato: 0.0 },
];

export const DEFAULT_FATORES_B3: string[] = [
  'DI1FUT',
  'WINFUT',
  'DXY',
  'Emergentes',
  'Títulos EUA',
  'Bolsas',
  'VWAP',
  'POC',
  'Ajuste',
  'PTEC',
  'Defesa no Book (Lotões)',
  'Absorção Clara',
  'Saldo Agressão',
];

export const DEFAULT_SYMBOL_RULES: SymbolRule[] = [
  { pattern: '^WDO[FGHJKMNQUVXZ]\\d{2}$', target: 'WDO' },
  { pattern: '^DOL[FGHJKMNQUVXZ]\\d{2}$', target: 'DOL' },
  { pattern: '^WIN[FGHJKMNQUVXZ]\\d{2}$', target: 'WIN' },
  { pattern: '^IND[FGHJKMNQUVXZ]\\d{2}$', target: 'IND' },
  { pattern: '^DI1[FGHJKMNQUVXZ]\\d{2}$', target: 'DI1' },
  { pattern: '^NQ[HMUZ]\\d{2}$', target: 'NQ' },
  { pattern: '^ES[HMUZ]\\d{2}$', target: 'ES' },
];

export const DEFAULT_ATIVO_FATOR_B3: Record<string, Record<string, string>> = {
  WDO: {
    DI1FUT: 'DIRETO',
    WINFUT: 'INVERSO',
    DXY: 'DIRETO',
    Emergentes: 'DIRETO',
    'Títulos EUA': 'DIRETO',
    Bolsas: 'INVERSO',
  },
  WIN: {
    DI1FUT: 'INVERSO',
    DXY: 'INVERSO',
    'Títulos EUA': 'INVERSO',
    Bolsas: 'DIRETO',
  },
};

export const DEFAULT_OCOS_B3: OcoPreset[] = [
  {
    id: 'oco_wdo_padrao',
    nome: 'WDO Parcial 50/50',
    ativo: 'WDO',
    tick: 0.5,
    pernas: [
      { pct: 50, gain_ticks: 6, loss_ticks: 8 },
      { pct: 50, gain_ticks: 14, loss_ticks: 8 },
    ],
  },
];

export const WORKSPACE_TEMPLATES: Record<
  string,
  {
    label: string;
    market: string;
    platform: string;
    currency: string;
    currency_symbol: string;
    timezone: string;
    risk_per_r: number;
    min_sample: number;
    default_operacionais: Record<string, Operacional>;
  }
> = {
  b3_futuros: {
    label: 'B3 Futuros (WDO/WIN - Profit)',
    market: 'B3',
    platform: 'Profit One',
    currency: 'BRL',
    currency_symbol: 'R$',
    timezone: 'America/Sao_Paulo',
    risk_per_r: 100,
    min_sample: 10,
    default_operacionais: {
      ABERTURA: {
        nome: 'Operacional de Abertura',
        duracao_esperada_seg: 180,
        permite_adicao: false,
        ritmo_voz_gestao: 'cirurgico',
        motivadores: [
          { id: 'ab1', texto: 'Gap, ajuste ou leilão mapeado', obrigatorio: true },
          { id: 'ab2', texto: 'Fluxo inicial confirmado', obrigatorio: true },
          { id: 'ab3', texto: 'Stop ajustado para volatilidade da abertura', obrigatorio: true },
        ],
        vetos: ['Não entrar no ruído inicial sem fluxo claro'],
        perguntas: {
          entrada_tecnica: 'Motivo e stop?',
          tempo_estourado: 'Tempo estourou. Ainda faz sentido?',
          mudanca_lado: 'Virada planejada?',
          pos_trade_comportamento: 'Seguiu o plano?',
          pos_trade_sentimento: 'Seguiu o plano e como ficou emocionalmente?',
        },
        armadilhas: ['pressa_abertura', 'stop_largo', 'impulso'],
      },
      GIRO: {
        nome: 'Operacional de Giro',
        duracao_esperada_seg: 90,
        permite_adicao: false,
        ritmo_voz_gestao: 'mudo',
        motivadores: [
          { id: 'gi1', texto: 'Região curta/range definido', obrigatorio: true },
          { id: 'gi2', texto: 'Agressão ou defesa pontual', obrigatorio: true },
          { id: 'gi3', texto: 'Alvo curto cobrindo custos', obrigatorio: true },
        ],
        vetos: ['Não transformar giro em médio contra'],
        perguntas: {
          entrada_tecnica: 'Alvo e stop definidos?',
          tempo_estourado: 'Giro estourado. Por que ainda aberto?',
          mudanca_lado: 'Virada no giro: regra ou impulso?',
          pos_trade_comportamento: 'Saída rápida respeitada?',
          pos_trade_sentimento: 'Seguiu o plano e como ficou emocionalmente?',
        },
        armadilhas: ['overtrading', 'segurar_giro', 'medio_contra'],
      },
      PULLBACK: {
        nome: 'Pullback (Retorno)',
        duracao_esperada_seg: 240,
        permite_adicao: false,
        ritmo_voz_gestao: 'cirurgico',
        motivadores: [
          { id: 'pb1', texto: 'Tendência principal clara', obrigatorio: true },
          { id: 'pb2', texto: 'Retorno até região de interesse', obrigatorio: true },
          { id: 'pb3', texto: 'Absorção/exaustão do contra-movimento', obrigatorio: true },
        ],
        vetos: ['Não antecipar antes de testar a região'],
        perguntas: {
          entrada_tecnica: 'Confirmou absorção?',
          tempo_estourado: 'Tempo estourou. Tese ainda viva?',
          mudanca_lado: 'Virada estava no plano?',
          pos_trade_comportamento: 'Esperou os motivadores?',
          pos_trade_sentimento: 'Seguiu o plano e como ficou emocionalmente?',
        },
        armadilhas: ['antecipacao', 'correu_atras_pedra', 'hesitacao'],
      },
      CONTRA_TENDENCIA: {
        nome: 'Contra a Tendência',
        duracao_esperada_seg: 150,
        permite_adicao: false,
        ritmo_voz_gestao: 'ativo',
        motivadores: [
          { id: 'ct1', texto: 'Extremidade ou região forte de defesa', obrigatorio: true },
          { id: 'ct2', texto: 'Exaustão clara com absorção relevante', obrigatorio: true },
          { id: 'ct3', texto: 'Stop curto e ponto exato de invalidação', obrigatorio: true },
        ],
        vetos: ['Nunca adivinhar topo/fundo sem absorção', 'Nunca segurar se fluxo retomar contra'],
        perguntas: {
          entrada_tecnica: 'Onde invalida esse contra?',
          tempo_estourado: 'Tempo estourou contra. Ainda é exaustão?',
          mudanca_lado: 'Mudança contra a tendência: por quê?',
          pos_trade_comportamento: 'Saiu rápido ou teimou?',
          pos_trade_sentimento: 'Seguiu o plano e como ficou emocionalmente?',
        },
        armadilhas: ['adivinhar_topo_fundo', 'teimosia', 'segurar_perdedor'],
      },
    },
  },
  us_futures: {
    label: 'EUA Futuros (NQ/ES/CL - Ninja/Tradovate)',
    market: 'CME',
    platform: 'Tradovate / NinjaTrader',
    currency: 'USD',
    currency_symbol: 'US$',
    timezone: 'America/New_York',
    risk_per_r: 150,
    min_sample: 10,
    default_operacionais: {
      ABERTURA: {
        nome: 'NY Open / ORB',
        duracao_esperada_seg: 300,
        permite_adicao: false,
        ritmo_voz_gestao: 'cirurgico',
        motivadores: [
          { id: 'ny1', texto: 'Pre-market high/low e notícias EUA mapeados', obrigatorio: true },
          { id: 'ny2', texto: 'Rompimento ou rejeição com volume na abertura NY', obrigatorio: true },
        ],
        vetos: ['Não operar nos primeiros 2 min sem direção clara'],
        perguntas: {
          entrada_tecnica: 'Risco/stop está dentro do seu 1R em USD?',
          tempo_estourado: 'Passou de 5 min sem evolução. A tese segue válida?',
          mudanca_lado: 'Virada no índice EUA — foi regra ou impulso?',
          pos_trade_comportamento: 'Respeitou o plano de NY Open?',
          pos_trade_sentimento: 'Como você está se sentindo agora?',
        },
        armadilhas: ['impulso', 'stop_largo', 'fomo'],
      },
    },
  },
  crypto_forex: {
    label: 'Crypto / Forex (TradingView / MT5)',
    market: 'GLOBAL',
    platform: 'TradingView / MT5',
    currency: 'USD',
    currency_symbol: 'US$',
    timezone: 'UTC',
    risk_per_r: 50,
    min_sample: 10,
    default_operacionais: {
      BREAKOUT: {
        nome: 'Breakout / Momentum',
        duracao_esperada_seg: 900,
        permite_adicao: false,
        ritmo_voz_gestao: 'cirurgico',
        motivadores: [
          { id: 'bk1', texto: 'Consolidação clara e volume acima da média', obrigatorio: true },
          { id: 'bk2', texto: 'Invalidação técnica clara abaixo/acima da caixa', obrigatorio: true },
        ],
        vetos: ['Não perseguir candle esticado'],
        perguntas: {
          entrada_tecnica: 'Entrou no rompimento limpo ou esticado?',
          tempo_estourado: 'Passou de 15 min sem seguir. Risco de falso rompimento?',
          mudanca_lado: 'Reversão baseada em regra?',
          pos_trade_comportamento: 'Geriu risco conforme o 1R?',
          pos_trade_sentimento: 'Como você está se sentindo agora?',
        },
        armadilhas: ['fomo', 'alavancagem_excessiva'],
      },
    },
  },
  custom: {
    label: 'Personalizado (Livre)',
    market: 'CUSTOM',
    platform: 'Outra plataforma',
    currency: 'BRL',
    currency_symbol: 'R$',
    timezone: 'America/Sao_Paulo',
    risk_per_r: 100,
    min_sample: 10,
    default_operacionais: {},
  },
};

export interface LibraryPlaybook {
  id: string;
  market: string;
  key: string;
  desc: string;
  op: Operacional;
}

export const PLAYBOOK_LIBRARY: LibraryPlaybook[] = [
  {
    id: 'eb_abertura_cme',
    market: 'EBOOK WDO',
    key: 'ABERTURA_CME',
    desc: 'Cap. 5.1 — Arbitragem 09h00 vs Preço Justo CME (6L1! >= 250 ctrs + Emergentes + Filtro 09h).',
    op: {
      nome: 'E-book 1 · Abertura CME (6L1!)',
      duracao_esperada_seg: 180,
      permite_adicao: false,
      ritmo_voz_gestao: 'cirurgico',
      motivadores: [
        { id: 'eb1_1', texto: 'Volume CME (6L1!) na madrugada >= 250 contratos', obrigatorio: true },
        { id: 'eb1_2', texto: 'Inclinação da CME alinhada aos Emergentes (USDMXN/USDZAR/AUDUSD)', obrigatorio: true },
        { id: 'eb1_3', texto: 'Distorção real do leilão B3 vs Preço Justo CME', obrigatorio: true },
        { id: 'eb1_4', texto: 'Indicador das 09h00 confirmou a direção prévia', obrigatorio: false },
      ],
      vetos: [
        'Cancelar se CME tiver menos de 250 contratos',
        'Cancelar se CME divergir dos Emergentes',
        'Se dado das 09h vier contra, abortar e não virar a mão',
        'Proibido operar com Book Branco',
      ],
      perguntas: {
        entrada_tecnica: 'CME bateu 250 contratos e stop está atrás do caixote?',
        tempo_estourado: 'Passou de 3 min sem convergir ao Preço Justo CME. O motivador ainda vive?',
        mudanca_lado: 'Virada na abertura — regra proíbe virar contra dado das 09h!',
        pos_trade_comportamento: 'Respeitou os 3 filtros da CME e o alvo no Preço Justo?',
        pos_trade_sentimento: 'Como você está se sentindo após fechar a abertura?',
      },
      armadilhas: ['ignorar_volume_cme', 'vender_no_suporte', 'virar_mao_noticia_09h', 'book_branco'],
    },
  },
  {
    id: 'eb_preco_vol',
    market: 'EBOOK WDO',
    key: 'PRECO_VOLUME_PULLBACK',
    desc: 'Cap. 5.2 — Pullback/Bipolaridade + Regra do Enrosco (>=1:1) + VAP 1m + Saldo Agressor 1m.',
    op: {
      nome: 'E-book 2 · Preço & Volume (Pullback)',
      duracao_esperada_seg: 240,
      permite_adicao: false,
      ritmo_voz_gestao: 'cirurgico',
      motivadores: [
        { id: 'eb2_1', texto: 'Preço em Região de Volume, Bipolaridade, VWAP, Ajuste ou Spot+FRP0', obrigatorio: true },
        { id: 'eb2_2', texto: 'Regra do Enrosco: distância até 1º Enrosco >= Stop Técnico (1:1)', obrigatorio: true },
        { id: 'eb2_3', texto: 'Absorção no VAP (1m) + Virada do Saldo Agressor com Macro/DI1 alinhados', obrigatorio: true },
        { id: 'eb2_4', texto: 'Confluência de Fibonacci (38,2%-50%-61,8%) ou Paridade FRP0', obrigatorio: false },
      ],
      vetos: [
        'Proibido apregoar ordem cega na pedra em mercado direcional',
        'Vetar trade se o 1º Enrosco não pagar 1:1',
        'Não entrar se Painel Macro e DI1FUT divergirem',
        'Proibido recuar stop ou enforcar Stop Gain',
      ],
      perguntas: {
        entrada_tecnica: '1º Enrosco paga 1:1 e houve absorção no VAP 1m + virada do Saldo?',
        tempo_estourado: 'Passou de 4 min sem deslocar. O motivador ainda está vivo?',
        mudanca_lado: 'Houve alteração de mão — está respeitando Anti-Martingale?',
        pos_trade_comportamento: 'Fez parcial no 1º Enrosco e alvo no Volumão?',
        pos_trade_sentimento: 'Sentiu algum gatilho fisiológico durante o trade?',
      },
      armadilhas: ['apregoar_cego_tendencia', 'ignorar_enrosco', 'medalha_de_prata', 'divergencia_macro_di1'],
    },
  },
  {
    id: 'eb_caixote_giro',
    market: 'EBOOK WDO',
    key: 'CAIXOTE_GIRO',
    desc: 'Cap. 5.3 — Tampo=Venda / Fundo=Compra (nunca meio!), Payoff <= Meio, Giro só a favor.',
    op: {
      nome: 'E-book 3 · Caixote & Giro',
      duracao_esperada_seg: 120,
      permite_adicao: true,
      ritmo_voz_gestao: 'cirurgico',
      motivadores: [
        { id: 'eb3_1', texto: 'Paredes de absorção confirmadas no VAP filtrado', obrigatorio: true },
        { id: 'eb3_2', texto: 'Entrada na borda com Payoff 1:1 pago antes do Meio', obrigatorio: true },
        { id: 'eb3_3', texto: 'Para Giro (1 a 2 pts): estritamente a favor da tendência/saldo do dia', obrigatorio: true },
      ],
      vetos: [
        'Proibido entrar no meio do caixote',
        'Não operar rompimento de caixote no Dólar (exceto Payroll)',
        'Contra a tendência: proibido girar e proibido esticar',
      ],
      perguntas: {
        entrada_tecnica: 'Entrou na borda (não no meio) e 1:1 paga antes da metade?',
        tempo_estourado: 'Consolidação travou. Macro e DI1 ainda sustentam o giro?',
        mudanca_lado: 'Renovação a favor da tendência ou tentando girar contrinha?',
        pos_trade_comportamento: 'Respeitou a regra do Meio do Caixote?',
        pos_trade_sentimento: 'Ficou tranquilo ou acelerado querendo girar demais?',
      },
      armadilhas: ['entrar_meio_caixote', 'girar_contrinha', 'operar_rompimento_wdo', 'overtrading'],
    },
  },
  {
    id: 'eb_exaustao_lotao',
    market: 'EBOOK WDO',
    key: 'EXAUSTAO_LOTAO',
    desc: 'Cap. 5.4 — Scalp na frente de Calçador Gigante (>=200 DOL / >=5k WDO), stop 0,5pt atrás.',
    op: {
      nome: 'E-book 4 · Exaustão na Frente do Lotão',
      duracao_esperada_seg: 60,
      permite_adicao: false,
      ritmo_voz_gestao: 'mudo',
      motivadores: [
        { id: 'eb4_1', texto: 'Esticada rápida no vácuo sem acumular volume no perfil', obrigatorio: true },
        { id: 'eb4_2', texto: 'Exaustão encostando no calçador gigante (>=200 DOL / >=5.000 WDO)', obrigatorio: true },
        { id: 'eb4_3', texto: 'Stop curto (1,0 a 1,5 pt) meio ponto atrás do lotão', obrigatorio: true },
      ],
      vetos: [
        'Nunca colocar stop exatamente no preço do lotão',
        'Não entrar se houver volume consumindo o lotão',
        'Não segurar além do scalp rápido de 1,0 a 1,5 pt',
      ],
      perguntas: {
        entrada_tecnica: 'Stop está meio ponto atrás do lotão?',
        tempo_estourado: 'Passou de 60s em scalp de exaustão. Por que ainda posicionado?',
        mudanca_lado: 'Alterou mão em scalp de exaustão — fora da regra!',
        pos_trade_comportamento: 'Saiu no retorno rápido ou esticou por ganância?',
        pos_trade_sentimento: 'Como ficou após esse scalp rápido?',
      },
      armadilhas: ['stop_no_preco_lotao', 'segurar_scalp', 'entrar_lotao_consumido'],
    },
  },
  {
    id: 'lib_us_orb',
    market: 'CME',
    key: 'NY_OPEN_ORB',
    desc: 'Opening Range Breakout na abertura de Nova York (NQ / ES / CL).',
    op: {
      nome: 'NY Open ORB (EUA)',
      duracao_esperada_seg: 300,
      permite_adicao: false,
      ritmo_voz_gestao: 'cirurgico',
      motivadores: [
        { id: 'us1', texto: 'Pre-market High/Low e range inicial (5-15m) marcados', obrigatorio: true },
        { id: 'us2', texto: 'Rompimento ou reteste com volume real', obrigatorio: true },
        { id: 'us3', texto: 'Risco limitado a 1R em USD', obrigatorio: true },
      ],
      vetos: ['Não operar nos primeiros 2 min no ruído', 'Respeitar notícias 08:30/10:00 ET'],
      perguntas: {
        entrada_tecnica: 'Stop técnico cabe dentro do seu 1R em USD?',
        tempo_estourado: 'Passou de 5 min sem andar. Risco de falso rompimento?',
        mudanca_lado: 'Virada no índice americano — planejada?',
        pos_trade_comportamento: 'Respeitou o range de abertura?',
        pos_trade_sentimento: 'Como você está se sentindo agora?',
      },
      armadilhas: ['fomo', 'stop_largo', 'antecipacao'],
    },
  },
  {
    id: 'lib_global_sweep',
    market: 'GLOBAL',
    key: 'LIQUIDITY_SWEEP',
    desc: 'Captura de liquidez (stop hunt) em topo/fundo com rejeição rápida (Crypto/Forex).',
    op: {
      nome: 'Liquidity Sweep / Reversão',
      duracao_esperada_seg: 600,
      permite_adicao: false,
      ritmo_voz_gestao: 'cirurgico',
      motivadores: [
        { id: 'sw1', texto: 'Varredura clara de liquidez em máxima/mínima anterior', obrigatorio: true },
        { id: 'sw2', texto: 'Fechamento/rejeição forte de volta para dentro da faixa', obrigatorio: true },
        { id: 'sw3', texto: 'Stop técnico fora da mecha de varredura', obrigatorio: true },
      ],
      vetos: ['Não entrar antes da rejeição fechar', 'Não alavancar acima do 1R'],
      perguntas: {
        entrada_tecnica: 'A rejeição já fechou ou está tentando adivinhar o fundo?',
        tempo_estourado: 'Passou de 10 min sem deslocar. A liquidez falhou?',
        mudanca_lado: 'Inversão baseada em regra?',
        pos_trade_comportamento: 'Esperou a confirmação do sweep?',
        pos_trade_sentimento: 'Como está o emocional após sair?',
      },
      armadilhas: ['antecipacao', 'alavancagem_excessiva', 'teimosia'],
    },
  },
  {
    id: 'lib_lab',
    market: 'GLOBAL',
    key: 'LABORATORIO',
    desc: 'Para quem ainda está descobrindo seu edge: narre 15-20 trades e extraia seu padrão depois.',
    op: {
      nome: 'Laboratório (Modo Descoberta)',
      duracao_esperada_seg: 300,
      permite_adicao: false,
      ritmo_voz_gestao: 'cirurgico',
      motivadores: [
        { id: 'lb1', texto: 'Expliquei o motivo real do clique antes de entrar', obrigatorio: true },
        { id: 'lb2', texto: 'Defini um stop claro antes ou ao clicar', obrigatorio: true },
      ],
      vetos: ['Não operar sem registrar o motivo da entrada'],
      perguntas: {
        entrada_tecnica: 'O que exatamente te chamou atenção na tela para clicar?',
        tempo_estourado: 'Faz 5 min posicionado. O motivo inicial ainda existe?',
        mudanca_lado: 'O que mudou na sua leitura?',
        pos_trade_comportamento: 'Se pudesse repetir esse cenário 20 vezes, faria o mesmo clique?',
        pos_trade_sentimento: 'Como você está se sentindo agora?',
      },
      armadilhas: ['impulso', 'overtrading', 'hesitacao'],
    },
  },
];
