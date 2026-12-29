import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONNECTOR_VERSION,
  buildWindowsConnectorBat,
  buildWindowsRtdBridgeScript,
  computeTurboTargetHz,
  deriveFichaFromRtd,
  evaluateComRtdActivationGuard,
  getRtdPriceBoundsInWindow,
  parseRtdBridgePayload,
  parseRtdNumber,
  pushRtdTick,
  selectRtdQuoteForAsset,
  shouldMarkBridgeUnreachable,
  type RtdTickSample,
} from './rtdBridge.ts';

describe('rtdBridge', () => {
  it('parses Brazilian and standard numeric RTD values safely', () => {
    assert.equal(parseRtdNumber('5.040,50'), 5040.5);
    assert.equal(parseRtdNumber('-1.250'), -1.25);
    assert.equal(parseRtdNumber('+0,42%'), 0.42);
    assert.equal(parseRtdNumber(5038.5), 5038.5);
    assert.equal(parseRtdNumber('#N/D'), null);
    assert.equal(parseRtdNumber('--'), null);
    assert.equal(parseRtdNumber(''), null);
  });

  it('parses RTD payload and prioritizes Replay WDOFUT_G_0 vs Live WDOFUT_F_0 accurately', () => {
    const payload = parseRtdBridgePayload({
      ok: true,
      source: 'PROFIT_RTD',
      tsMs: 1700000000000,
      quotes: {
        WDOFUT_G_0: {
          ULT: '5.034,00',
          OCP: '5.034,00',
          OVD: '5.034,50',
          MAX: '5.046,00',
          MIN: '5.033,50',
          AJU: '5.038,00',
          FEC: '5.041,00',
          AGRSALDO: -420,
          HOR: '09:01:05',
        },
        WDOFUT_F_0: {
          ULT: '5.810,50',
          OCP: '5.810,00',
          OVD: '5.810,50',
          AGRSALDO: 310,
        },
        DI1FUT_F_0: {
          ULT: '14,25',
          VAR: '-0,35%',
        },
        WINFUT_F_0: {
          ULT: '129.400',
          VAR: '+0,60%',
        },
      },
    });

    assert.ok(payload);
    assert.equal(payload.ok, true);

    const replaySel = selectRtdQuoteForAsset(payload, 'WDO', true);
    assert.equal(replaySel?.key, 'WDOFUT_G_0');
    assert.equal(replaySel?.quote.ult, 5034);
    assert.equal(replaySel?.quote.isReplay, true);

    const liveSel = selectRtdQuoteForAsset(payload, 'WDO', false);
    assert.equal(liveSel?.key, 'WDOFUT_F_0');
    assert.equal(liveSel?.quote.ult, 5810.5);
    assert.equal(liveSel?.quote.isReplay, false);
  });

  it('auto-fills saldo_agressao, alinhamento_interno, and ponto_interesse from RTD quotes', () => {
    const payload = parseRtdBridgePayload({
      ok: true,
      tsMs: 1700000000000,
      quotes: {
        WDOFUT_G_0: {
          ULT: 5038.5,
          MAX: 5046.0,
          MIN: 5034.0,
          AJU: 5038.0,
          FEC: 5040.0,
          AGRSALDO: -680,
        },
        DI1FUT_F_0: {
          ULT: 14.1,
          VAR: -0.45, // DI1 falling -> aligns DIRETO with WDO VENDA
        },
        WINFUT_F_0: {
          ULT: 129500,
          VAR: 0.72, // WIN rising -> aligns INVERSO with WDO VENDA
        },
      },
    });

    // VENDA WDO @ 5038.50 (near AJU 5038.00 and FEC 5040.00):
    // DI1 down (DIRETO), WIN up (INVERSO), AGRSALDO negative -> all 3 internal alignments confirmed!
    const fichaSell = deriveFichaFromRtd({
      payload,
      ativoBase: 'WDO',
      lado: 'VENDA',
      entryPrice: 5038.5,
      preferReplay: true,
    });

    assert.equal(fichaSell.saldo_agressao, 'Negativo');
    assert.deepEqual(fichaSell.alinhamento_interno, ['DI1FUT', 'WINFUT', 'Saldo Agressão']);
    assert.deepEqual(fichaSell.ponto_interesse, ['AJUSTE', 'PTEC']);

    // COMPRA WDO @ 5034.50 (near MIN 5034.00 -> EXTREMIDADE): none of DI1/WIN/AGRSALDO align with COMPRA
    const fichaBuy = deriveFichaFromRtd({
      payload,
      ativoBase: 'WDO',
      lado: 'COMPRA',
      entryPrice: 5034.5,
      preferReplay: true,
    });

    assert.equal(fichaBuy.saldo_agressao, 'Negativo');
    assert.equal(fichaBuy.alinhamento_interno, undefined);
    assert.deepEqual(fichaBuy.ponto_interesse, ['EXTREMIDADE']);
  });

  it('generates a complete Windows Profit RTD bridge script with comtypes IRtdServer/IRTDUpdateEvent, raw docstring, dynamic asset support, and CORS headers', () => {
    const script = buildWindowsRtdBridgeScript(8765);
    assert.match(script, /r"""/); // Raw docstring prevents Python 3.12+ SyntaxWarning on Windows paths
    assert.match(script, /comtypes\.client\.CreateObject\("RTDTrading\.RTDServer", interface=IRtdServer\)/);
    assert.match(script, /class IRTDUpdateEvent\(IDispatch\):/);
    assert.match(script, /class IRtdServer\(IDispatch\):/);
    assert.match(script, /A43788C1-D91B-11D3-8F39-00C04F3651B8/);
    assert.match(script, /EC0E6191-DB51-11D3-8F3E-00C04F3651B8/);
    assert.doesNotMatch(script, /win32com\.server\.util\.wrap/);
    assert.match(script, /WDOFUT_G_0/);
    assert.match(script, /WDOFUT_F_0/);
    assert.match(script, /DI1FUT_F_0/);
    assert.match(script, /WINFUT_F_0/);
    assert.match(script, /expand_asset_symbols/);
    assert.match(script, /qs\.get\("asset"/);
    assert.match(script, /Access-Control-Allow-Private-Network/);
    assert.match(script, /127\.0\.0\.1/);
    assert.match(script, /\/profit-exports/);
    assert.match(script, /def call_connect_data\(/);
    assert.match(script, /def call_refresh_data\(/);
    assert.match(script, /server\.RefreshData\(0\)/);
    assert.doesNotMatch(script, /server\.RefreshData\(byref\(/);
    assert.match(script, /Primeira cotação recebida/);
    assert.match(script, /high2s/);
    assert.match(script, /low2s/);
    assert.match(script, /def clipboard_watcher_loop\(/);
    assert.match(script, /def probe_profit_uia_operations\(/);
    assert.match(script, /def looks_like_profit_operations_text\(/);
    assert.match(script, /\/profit-audit/);
    assert.match(script, /\/profit-uia/);
    assert.match(script, /def enable_dpi_awareness\(/);
    assert.match(script, /def enum_windows_monitors\(/);
    assert.match(script, /def capture_rect_rgba\(/);
    assert.match(script, /def hf_capture_loop\(/);
    assert.match(script, /timeBeginPeriod\(1\)/);
    assert.match(script, /\/hf-monitors/);
    assert.match(script, /\/hf-config/);
    assert.match(script, /\/hf-frames/);
    assert.match(script, /\/bundle-config/);
    assert.match(script, /\/bundle-status/);
    assert.match(script, /\/bundle-pop/);
    assert.match(script, /def _detect_pill_side\(/);
    assert.match(script, /def bundle_capture_loop\(/);
    assert.match(script, /BELOW_NORMAL_PRIORITY_CLASS/);
    assert.match(script, /max\(15, min\(240/);
    assert.equal(computeTurboTargetHz(false), 30);
    assert.equal(computeTurboTargetHz(true), 90);
  });

  it('tracks rolling RTD tick windows, merges bridge high2s/low2s/recentTicks, and filters glitch outliers', () => {
    const t0 = 1_700_000_000_000;
    let history: RtdTickSample[] = [];
    history = pushRtdTick(history, 5048.0, t0 - 5000, 4000); // pruned once newer ticks arrive
    history = pushRtdTick(history, 5052.5, t0 - 800, 4000);
    history = pushRtdTick(history, 5050.5, t0 - 200, 4000);
    history = pushRtdTick(history, 5050.5, t0 - 180, 4000); // deduped (<40ms same price)

    assert.equal(history.length, 2);

    const payload = parseRtdBridgePayload({
      ok: true,
      source: 'PROFIT_RTD',
      tsMs: t0,
      exportWatchDir: 'C:\\Users\\Trader\\Documents\\DiarioVivo\\ProfitExports',
      quotes: {
        WDOFUT_G_0: {
          ULT: '5.049,00',
          high2s: '5.053,00',
          low2s: '5.047,50',
          recentTicks: [
            { tsMs: t0 - 150, ult: 5047.5 },
            { tsMs: t0 - 50, ult: 9999.0 }, // outlier beyond maxDelta=60 must be ignored
          ],
        },
      },
    });

    assert.ok(payload);
    assert.equal(payload.exportWatchDir, 'C:\\Users\\Trader\\Documents\\DiarioVivo\\ProfitExports');
    const quote = payload.quotes.WDOFUT_G_0;
    assert.equal(quote.high2s, 5053);
    assert.equal(quote.low2s, 5047.5);
    assert.equal(quote.recentTicks?.length, 2);

    const bounds = getRtdPriceBoundsInWindow({
      history,
      sinceMs: t0 - 1500,
      quote,
      refPrice: 5049.0,
      maxDelta: 60,
    });
    assert.ok(bounds);
    assert.equal(bounds.min, 5047.5);
    assert.equal(bounds.max, 5053);
  });

  it('builds a self-contained 1-click Windows .bat connector that embeds the comtypes Python RTD bridge without Excel or cmd.exe paren-block bugs', () => {
    const bat = buildWindowsConnectorBat(8765);
    assert.match(bat, /@echo off/i);
    assert.match(bat, /comtypes/i);
    assert.match(bat, /LOCALAPPDATA/);
    assert.match(bat, /diario_vivo_rtd_bridge\.py/);
    assert.match(bat, /FromBase64String/i);
    // Regression guard for Video_Project_24 ("pela foi inesperado neste momento."):
    // Ensure the batch header before PAYLOAD_BASE64_START uses goto labels and never opens `if ... (` blocks
    const header = bat.split('::PAYLOAD_BASE64_START')[0];
    assert.doesNotMatch(header, /^\s*if\b.*\($/im);
  });

  it('includes /bundle-probe pixel monitor verification and never splits trades on P&L pill color flips', () => {
    const py = buildWindowsRtdBridgeScript(8765);
    assert.match(py, /\/bundle-probe/);
    assert.match(py, /_count_right_bright_px/);
    assert.doesNotMatch(py, /flip_candidate_side/);
  });

  it('tracks connector version 2.0.4, tolerates transient localhost failures, exposes pill diagnostics, detaches RTD immediately on 3-tick exit, and eliminates DWM/CPU stalls', () => {
    assert.equal(CONNECTOR_VERSION, '2.0.4');
    assert.equal(shouldMarkBridgeUnreachable(1), false);
    assert.equal(shouldMarkBridgeUnreachable(2), false);
    assert.equal(shouldMarkBridgeUnreachable(3), true);

    const py = buildWindowsRtdBridgeScript(8765);
    assert.match(py, /CONNECTOR_VERSION = "2\.0\.4"/);
    assert.match(py, /def _can_safely_activate_rtd\(/);
    assert.match(py, /rtd_armed = False/);
    assert.match(py, /class _NullStream:/);
    assert.match(py, /connector-error\.log/);
    assert.match(py, /_rtdDetached/);
    assert.match(py, /POLL_INTERVAL_IDLE_SEC = 0\.20/);
    assert.match(py, /POLL_INTERVAL_ACTIVE_SEC = 0\.025/);
    assert.match(py, /MsgWaitForMultipleObjects/);
    assert.match(py, /def _inspect_pill_metrics\(/);
    assert.match(py, /def _get_tls_gdi_cache\(/);
    assert.match(py, /CreateDCW/);
    assert.match(py, /def _virtual_screen_sig\(/);
    assert.match(py, /def capture_rect_raw_bgra\(/);
    assert.match(py, /zlib\.crc32/);
    assert.match(py, /class _UniqueBitmapTimeline/);
    assert.match(py, /uniqueBitmaps/);
    assert.match(py, /for _ in range\(1024\):/);
    assert.match(py, /def _pack_sealed_bundle_dvbd\(/);
    assert.match(py, /dvbd-zlib/);
    assert.match(py, /rtd_fusion_lock/);
    assert.match(py, /rtdTicksBySym/);
    assert.match(py, /rtdEntrySnapshot/);
    assert.match(py, /Access-Control-Expose-Headers/);
    assert.match(py, /skip_if_hash/);
    assert.match(py, /return_digest/);
    assert.match(py, /return_unchanged/);
    assert.match(py, /last_qtd_digest/);
    assert.match(py, /cached_pill_metrics/);
    assert.match(py, /bundle_idle_event/);
    assert.match(py, /bundle_wake_event/);
    assert.match(py, /_export_cache_lock/);
    assert.match(py, /class _ConnectorHttpServer\(/);
    assert.match(py, /timer_hi/);
    assert.doesNotMatch(py, /SRCCOPY \| CAPTUREBLT/);
    assert.match(py, /backoff_sec/);
    assert.match(py, /lastError/);
    assert.match(py, /lastBuyPx/);
    assert.match(py, /lastRedPx/);
    assert.match(py, /lastBrightPx/);
    assert.match(py, /roiGen/);
    assert.match(py, /d_bright_ratio < 0\.25/);
  });

  it('derives Ficha Tecnica context directly from frozen rtdEntrySnapshot when live payload is absent', () => {
    const patch = deriveFichaFromRtd({
      payload: null,
      rtdEntrySnapshot: {
        WDOFUT_G_0: {
          symbol: 'WDOFUT_G_0',
          ult: 5040.0,
          ocp: 5039.5,
          ovd: 5040.0,
          ptax: 5039.0,
          aju: 5041.0,
          fec: 5045.0,
          agrSaldo: -1250,
          isReplay: true,
        },
      },
      ativoBase: 'WDO',
      lado: 'VENDA',
      entryPrice: 5040.0,
      preferReplay: true,
    });
    assert.equal(patch.saldo_agressao, 'Negativo');
    assert.deepEqual(patch.alinhamento_interno, ['Saldo Agressão']);
    assert.deepEqual(patch.ponto_interesse, ['AJUSTE', 'PTEC']);
  });

  it('never allows COM RTD activation to auto-launch Profit or BlackArrow across all Registry & process states', () => {
    // 1. App startup (standby, not armed) -> ALWAYS blocked even if Profit is open
    const standby = evaluateComRtdActivationGuard({
      armed: false,
      localServer32: '"C:\\Users\\Trader\\AppData\\Roaming\\Nelogica\\Profit\\profitchart.exe" /automation',
      runningProcesses: [{ pid: 1001, name: 'profitchart', hasVisibleWindow: true, ageSec: 120 }],
    });
    assert.equal(standby.allow, false);
    assert.equal(standby.clsCtx, 'NONE');

    // 2. Armed, neither Profit nor BlackArrow open -> BLOCKED (zero launch)
    const closedAll = evaluateComRtdActivationGuard({
      armed: true,
      localServer32: '"C:\\Users\\Trader\\AppData\\Roaming\\Nelogica\\Profit\\profitchart.exe"',
      runningProcesses: [{ pid: 500, name: 'explorer', hasVisibleWindow: true, ageSec: 500 }],
    });
    assert.equal(closedAll.allow, false);

    // 3. Armed, ONLY Profit open, but Registry LocalServer32 points to BlackArrow.exe -> BLOCKED so BlackArrow never opens!
    const blackArrowMismatch = evaluateComRtdActivationGuard({
      armed: true,
      localServer32: '"C:\\Users\\Trader\\AppData\\Roaming\\Nelogica\\BlackArrow\\BlackArrow.exe"',
      runningProcesses: [{ pid: 2001, name: 'profitchart', hasVisibleWindow: true, ageSec: 120 }],
    });
    assert.equal(blackArrowMismatch.allow, false);
    assert.match(blackArrowMismatch.reason || '', /BlackArrow/i);

    // 4. Armed, Profit open with live window (>= 6s) and LocalServer32 points to profitchart.exe -> ALLOWED
    const profitReady = evaluateComRtdActivationGuard({
      armed: true,
      localServer32: '"C:\\Users\\Trader\\AppData\\Roaming\\Nelogica\\Profit\\profitchart.exe"',
      runningProcesses: [{ pid: 2001, name: 'profitchart', hasVisibleWindow: true, ageSec: 45 }],
    });
    assert.equal(profitReady.allow, true);
    assert.equal(profitReady.clsCtx, 'LOCAL_SERVER');
    assert.equal(profitReady.hostPid, 2001);

    // 5. Same Profit PID previously failed COM/ServerStart (RTD disabled in Profit) -> LATCHED/BLOCKED (no retry loop!)
    const latched = evaluateComRtdActivationGuard({
      armed: true,
      localServer32: '"C:\\Users\\Trader\\AppData\\Roaming\\Nelogica\\Profit\\profitchart.exe"',
      runningProcesses: [{ pid: 2001, name: 'profitchart', hasVisibleWindow: true, ageSec: 90 }],
      failedHostPid: 2001,
    });
    assert.equal(latched.allow, false);

    // 6. InprocServer32 DLL exists -> strictly uses INPROC_ONLY (never CLSCTX_LOCAL_SERVER) and only when matching platform is open
    const inprocReady = evaluateComRtdActivationGuard({
      armed: true,
      inprocServer32: 'C:\\Users\\Trader\\AppData\\Roaming\\Nelogica\\Profit\\rtdtrading.dll',
      runningProcesses: [{ pid: 3001, name: 'profitchart', hasVisibleWindow: true, ageSec: 30 }],
    });
    assert.equal(inprocReady.allow, true);
    assert.equal(inprocReady.clsCtx, 'INPROC_ONLY');
    assert.equal(inprocReady.hostPid, 3001);

    const inprocClosed = evaluateComRtdActivationGuard({
      armed: true,
      inprocServer32: 'C:\\Users\\Trader\\AppData\\Roaming\\Nelogica\\BlackArrow\\rtdtrading.dll',
      runningProcesses: [{ pid: 3001, name: 'profitchart', hasVisibleWindow: true, ageSec: 30 }],
    });
    assert.equal(inprocClosed.allow, false);
  });
});


