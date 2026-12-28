import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canUpgradeAuditSource,
  formatAuditSourceBadge,
  getAuditSourcePriority,
  isOfficialProfitAuditSource,
  looksLikeProfitOperationsText,
  parseProfitDurationToSec,
  validateVisualAuditMatch,
} from './profitAudit.ts';
import type { Operation, Workspace } from '../types/diario.ts';

const wsB3: Partial<Workspace> = {
  id: 'ws_b3',
  modo_custo: 'auto',
  ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
};

function makeLiveOp(overrides: Partial<Operation> = {}): Operation {
  return {
    ownerId: 'u1',
    id: 'op_1',
    workspaceId: 'ws_b3',
    kind: 'EXECUTADA',
    mode: 'TREINO',
    started_at: '2026-12-27T09:00:55',
    ended_at: '2026-12-27T09:02:07',
    side_visual: 'VENDA',
    origem: 'OCR_LOCAL',
    video_url: 'local://video.webm',
    nota: 'Segui o plano',
    corretora: {
      ativo: 'WDOFUT',
      ativo_base: 'WDO',
      lado: 'VENDA',
      qtd: 1,
      preco_entrada: 5036.0,
      preco_saida: 5038.0,
      res_pontos: -2,
      res_bruto: -20,
      custos: 4.55,
      res_liquido: -24.55,
    },
    ficha: {
      mep: 2,
      men: -2.5,
      mep_men_origem: 'OCR_TEMPO_REAL',
      emocional: 'BOM',
    },
    ...overrides,
  };
}

describe('profitAudit (3-layer MEP/MEN official audit)', () => {
  it('enforces strict confidence priority: Clipboard/CSV > UIA > Visual > Live Sensor', () => {
    assert.ok(getAuditSourcePriority('PROFIT_CLIPBOARD_CSV') > getAuditSourcePriority('PROFIT_UIA'));
    assert.ok(getAuditSourcePriority('PROFIT_UIA') > getAuditSourcePriority('PROFIT_RELATORIO_VISUAL'));
    assert.ok(getAuditSourcePriority('PROFIT_RELATORIO_VISUAL') > getAuditSourcePriority('OCR_TEMPO_REAL'));

    assert.equal(canUpgradeAuditSource('OCR_TEMPO_REAL', 'PROFIT_RELATORIO_VISUAL'), true);
    assert.equal(canUpgradeAuditSource('PROFIT_RELATORIO_VISUAL', 'PROFIT_UIA'), true);
    assert.equal(canUpgradeAuditSource('PROFIT_UIA', 'PROFIT_CLIPBOARD_CSV'), true);

    // Must NEVER downgrade!
    assert.equal(canUpgradeAuditSource('PROFIT_CLIPBOARD_CSV', 'PROFIT_RELATORIO_VISUAL'), false);
    assert.equal(canUpgradeAuditSource('PROFIT_CLIPBOARD_CSV', 'PROFIT_UIA'), false);
    assert.equal(canUpgradeAuditSource('PROFIT_UIA', 'PROFIT_RELATORIO_VISUAL'), false);
    assert.equal(canUpgradeAuditSource('CORRETORA_PROFIT', 'OCR_TEMPO_REAL'), false);

    assert.equal(isOfficialProfitAuditSource('PROFIT_CLIPBOARD_CSV'), true);
    assert.equal(isOfficialProfitAuditSource('PROFIT_UIA'), true);
    assert.equal(isOfficialProfitAuditSource('PROFIT_RELATORIO_VISUAL'), true);
    assert.equal(isOfficialProfitAuditSource('OCR_TEMPO_REAL'), false);
    assert.equal(formatAuditSourceBadge('PROFIT_RELATORIO_VISUAL').label, 'Profit Visual');
  });

  it('detects real Profit Pro Operações clipboard TSV/CSV and ignores arbitrary text', () => {
    const profitTsv = [
      'Ativo\tAbertura\tFechamento\tTempo Operação\tQtd Compra\tQtd Venda\tLado\tPreço Compra\tPreço Venda\tRes. Operação (pts)\tMEP\tMEN\tRes. Operação',
      '[R] WDOFUT\t14/10/2026 09:01:36\t14/10/2026 09:02:05\t29s\t1\t1\tV\t5.038,00\t5.036,00\t-2,00\t0,50\t-2,00\t-R$ 20,00',
    ].join('\n');

    assert.equal(looksLikeProfitOperationsText(profitTsv), true);
    assert.equal(looksLikeProfitOperationsText('https://google.com'), false);
    assert.equal(looksLikeProfitOperationsText('Ativo\tAbertura\tMEP\tMEN'), false); // header only, no data row
    assert.equal(looksLikeProfitOperationsText('Bom dia pessoal\ntudo bem?'), false);
  });

  it('parses Profit duration formats cleanly into seconds', () => {
    assert.equal(parseProfitDurationToSec('29s'), 29);
    assert.equal(parseProfitDurationToSec('1m 12s'), 72);
    assert.equal(parseProfitDurationToSec('00:01:12'), 72);
    assert.equal(parseProfitDurationToSec('1h 02m 05s'), 3725);
    assert.equal(parseProfitDurationToSec(''), null);
  });

  it('stamps official MEP/MEN from Camada 2 visual report row while preserving video/notes/ficha', () => {
    const op = makeLiveOp();
    const res = validateVisualAuditMatch(
      op,
      {
        ativo: '[R] WDOFUT',
        lado: 'VENDA',
        qtd: 1,
        opened_at: '2026-10-14T09:01:36',
        closed_at: '2026-10-14T09:02:05',
        preco_entrada: 5036.0,
        preco_saida: 5038.0,
        res_pontos: -2,
        mep: 0.5,
        men: 2.0, // Profit sometimes shows MEN in red without minus sign -> must normalize to -2
        res_bruto: -20,
        custos: 4.55,
        res_liquido: -24.55,
        nova_linha_detectada: true,
        confianca: 'ALTA',
      },
      wsB3
    );

    assert.equal(res.valid, true);
    assert.ok(res.patch);
    assert.equal(res.patch.ficha?.mep, 0.5);
    assert.equal(res.patch.ficha?.men, -2);
    assert.equal(res.patch.ficha?.mep_men_origem, 'PROFIT_RELATORIO_VISUAL');
    assert.equal(res.patch.ficha?.emocional, 'BOM'); // preserved!
    assert.equal(res.patch.video_url, undefined); // never overwrites video/notes!
    assert.equal(res.patch.nota, undefined);
  });

  it('rejects mismatched visual rows (e.g. previous trade or obscured table) without corrupting the trade', () => {
    const op = makeLiveOp(); // VENDA 1C -2 pts (-20 gross)

    // Wrong side
    const badSide = validateVisualAuditMatch(
      op,
      { ativo: 'WDOFUT', lado: 'COMPRA', qtd: 1, res_pontos: -2, mep: 0.5, men: -2, confianca: 'ALTA' },
      wsB3
    );
    assert.equal(badSide.valid, false);

    // Stale previous trade (+6 pts / +393 net vs current -2 pts / -24.55 net)
    const stalePrev = validateVisualAuditMatch(
      op,
      { ativo: 'WDOFUT', lado: 'VENDA', qtd: 1, res_pontos: 6, res_bruto: 60, mep: 10, men: -1.5, confianca: 'ALTA' },
      wsB3
    );
    assert.equal(stalePrev.valid, false);

    // Already stamped by higher-priority Clipboard/CSV layer
    const alreadyStamped = makeLiveOp({
      ficha: { mep: 0.5, men: -2, mep_men_origem: 'PROFIT_CLIPBOARD_CSV' },
    });
    const downgraded = validateVisualAuditMatch(
      alreadyStamped,
      { ativo: 'WDOFUT', lado: 'VENDA', qtd: 1, res_pontos: -2, mep: 1.0, men: -2.0, confianca: 'ALTA' },
      wsB3
    );
    assert.equal(downgraded.valid, false);
  });
});
