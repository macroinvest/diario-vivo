'use strict';

const { spawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { Readable } = require('node:stream');
const {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  Menu,
  protocol,
  screen,
  session,
  shell,
} = require('electron');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch {
  autoUpdater = null;
}

const UPDATE_CHANNEL = 'desktop:update-status';
const REPLAY_SCHEME = 'diario-replay';
const VIDEO_EXT_RE = /\.(webm|mp4|mkv|mov)$/i;
const SAFE_WS_RE = /^[a-zA-Z0-9_-]{1,128}$/;

// Prevent Windows DWM occlusion / backgrounding from freezing desktopCapturer <video> frames & OCR timers
// Keep Electron UI on the low-power integrated GPU so 100% of Dedicated GPU (NVENC/AMF) stays free for diario-vivo-connector.exe
app.commandLine.appendSwitch('force_low_power_gpu');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

// Must be registered before app.whenReady()
protocol.registerSchemesAsPrivileged([
  {
    scheme: REPLAY_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

function loadDesktopConfig() {
  const defaults = {
    appUrl: 'https://diario-vivo.ai.studio',
    allowedOrigins: [
      'https://diario-vivo.ai.studio',
      'https://ais-dev-hrtgqiatwd4nhfsky7klle-826293217569.us-east1.run.app',
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ],
    releasesUrl: '',
  };
  try {
    const cfgPath = path.join(__dirname, 'desktop.config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const appUrl = process.env.DIARIO_VIVO_APP_URL || parsed.appUrl || defaults.appUrl;
      const origins = new Set(Array.isArray(parsed.allowedOrigins) ? parsed.allowedOrigins : defaults.allowedOrigins);
      try {
        origins.add(new URL(appUrl).origin);
      } catch {
        // Ignore invalid override URL
      }
      return {
        appUrl,
        allowedOrigins: Array.from(origins),
        releasesUrl: typeof parsed.releasesUrl === 'string' ? parsed.releasesUrl : '',
      };
    }
  } catch {
    // Use defaults
  }
  return defaults;
}

const CONFIG = loadDesktopConfig();
process.env.DIARIO_VIVO_APP_VERSION = app.getVersion();

let mainWindow = null;
let updateState = {
  phase: 'idle',
  currentVersion: app.getVersion(),
};

const CONNECTOR_PORT = 8765;
const LOCAL_UI_PREFERRED_PORT = 18765;
let localUiServer = null;
let localUiBaseUrl = null;
let connectorProc = null;
let connectorStopping = false;

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

function resolveBundledWebDistDir() {
  if (process.env.DIARIO_VIVO_APP_URL) return null;
  const candidates = [];
  if (app.isPackaged && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'web-dist'));
  }
  candidates.push(path.join(__dirname, 'web-dist'));
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'index.html'))) {
        return path.resolve(dir);
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function proxyApiRequestToCloud(req, res, pathname, search) {
  let cloudOriginUrl;
  let targetUrl;
  try {
    cloudOriginUrl = new URL(CONFIG.appUrl);
    targetUrl = new URL(`${pathname}${search || ''}`, cloudOriginUrl);
    if (targetUrl.origin !== cloudOriginUrl.origin || !targetUrl.pathname.startsWith('/api/')) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Destino de API não autorizado.' }));
      return;
    }
  } catch {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'URL de nuvem inválida.' }));
    return;
  }

  const MAX_PROXY_BODY = 16 * 1024 * 1024;
  const chunks = [];
  let totalBytes = 0;
  let aborted = false;

  req.on('data', (chunk) => {
    if (aborted) return;
    totalBytes += chunk.length;
    if (totalBytes > MAX_PROXY_BODY) {
      aborted = true;
      res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Payload muito grande.' }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    if (aborted) return;
    const bodyBuf = chunks.length > 0 ? Buffer.concat(chunks) : null;
    const forwardHeaders = {};
    if (req.headers.authorization) forwardHeaders.authorization = String(req.headers.authorization);
    if (req.headers['content-type']) forwardHeaders['content-type'] = String(req.headers['content-type']);
    if (req.headers.accept) forwardHeaders.accept = String(req.headers.accept);
    if (bodyBuf && bodyBuf.length > 0) forwardHeaders['content-length'] = String(bodyBuf.length);

    const transport = targetUrl.protocol === 'https:' ? https : http;
    const upstreamReq = transport.request(
      targetUrl,
      {
        method: req.method || 'GET',
        headers: forwardHeaders,
        timeout: 45_000,
      },
      (upstreamRes) => {
        const resHeaders = {};
        if (upstreamRes.headers['content-type']) resHeaders['content-type'] = upstreamRes.headers['content-type'];
        if (upstreamRes.headers['retry-after']) resHeaders['retry-after'] = upstreamRes.headers['retry-after'];
        res.writeHead(upstreamRes.statusCode || 502, resHeaders);
        upstreamRes.pipe(res);
      }
    );

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy();
      if (!res.headersSent) {
        res.writeHead(504, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Tempo esgotado ao contactar servidor na nuvem.' }));
      }
    });

    upstreamReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Servidor de IA na nuvem indisponível no momento.' }));
      }
    });

    if (bodyBuf && bodyBuf.length > 0) {
      upstreamReq.write(bodyBuf);
    }
    upstreamReq.end();
  });
}

async function startLocalBundledUiServer() {
  const webDistDir = resolveBundledWebDistDir();
  if (!webDistDir) return null;

  const handler = (req, res) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }

    const pathname = parsedUrl.pathname || '/';
    if (pathname.startsWith('/api/')) {
      proxyApiRequestToCloud(req, res, pathname, parsedUrl.search);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }

    const rel = decodedPath.replace(/^\/+/, '') || 'index.html';
    const candidate = path.resolve(webDistDir, rel);
    const inBounds = candidate === webDistDir || candidate.startsWith(webDistDir + path.sep);
    if (!inBounds) {
      res.writeHead(403);
      res.end();
      return;
    }

    let filePath = candidate;
    let stat = null;
    try {
      stat = fs.statSync(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
        stat = fs.statSync(filePath);
      }
    } catch {
      stat = null;
    }

    // SPA fallback for client-side routes without file extension
    if (!stat && !path.basename(rel).includes('.')) {
      filePath = path.join(webDistDir, 'index.html');
      try {
        stat = fs.statSync(filePath);
      } catch {
        stat = null;
      }
    }

    if (!stat || !stat.isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const mime = STATIC_MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  };

  for (let port = LOCAL_UI_PREFERRED_PORT; port <= LOCAL_UI_PREFERRED_PORT + 10; port++) {
    const started = await new Promise((resolve) => {
      const srv = http.createServer(handler);
      srv.once('error', () => resolve(null));
      srv.listen(port, '127.0.0.1', () => resolve(srv));
    });
    if (started) {
      localUiServer = started;
      localUiBaseUrl = `http://127.0.0.1:${port}`;
      if (!CONFIG.allowedOrigins.includes(localUiBaseUrl)) {
        CONFIG.allowedOrigins.push(localUiBaseUrl);
      }
      appendConnectorLog(`Bundled local UI server listening on ${localUiBaseUrl} (${webDistDir})`);
      return localUiBaseUrl;
    }
  }
  return null;
}

function stopLocalBundledUiServer() {
  if (localUiServer) {
    try {
      localUiServer.close();
    } catch {
      // ignore
    }
    localUiServer = null;
  }
}
let connectorRestartCount = 0;
let connectorState = {
  bundled: false,
  running: false,
  external: false,
  port: CONNECTOR_PORT,
  pid: null,
  connectorVersion: null,
  error: null,
};

function resolveConnectorBinaryPath() {
  const candidates = [];
  if (app.isPackaged && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'connector', 'diario-vivo-connector', 'diario-vivo-connector.exe'));
    candidates.push(path.join(process.resourcesPath, 'connector', 'diario-vivo-connector.exe'));
  }
  candidates.push(path.join(__dirname, 'connector-bin', 'diario-vivo-connector', 'diario-vivo-connector.exe'));
  candidates.push(path.join(__dirname, 'connector-bin', 'diario-vivo-connector.exe'));
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

function probeLocalConnectorPort(timeoutMs = 700) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${CONNECTOR_PORT}/rtd`, { timeout: timeoutMs }, (res) => {
      const alive = res.statusCode >= 200 && res.statusCode < 500;
      let raw = '';
      res.on('data', (chunk) => {
        if (raw.length < 32768) raw += chunk.toString('utf8');
      });
      res.on('end', () => {
        let connectorVersion = null;
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed.connectorVersion === 'string') {
            connectorVersion = parsed.connectorVersion;
          }
        } catch {
          connectorVersion = null;
        }
        resolve({ alive, connectorVersion });
      });
    });
    req.on('error', () => resolve({ alive: false, connectorVersion: null }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ alive: false, connectorVersion: null });
    });
  });
}

function appendConnectorLog(message) {
  try {
    const logPath = path.join(app.getPath('userData'), 'connector.log');
    const line = `[${new Date().toISOString()}] ${String(message || '').trim()}\n`;
    fs.appendFile(logPath, line, 'utf8', () => undefined);
  } catch {
    // ignore logging failure
  }
}

function killStaleConnectorExecutables() {
  if (process.platform !== 'win32') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const timer = setTimeout(finish, 2600);
    try {
      execFile('taskkill', ['/IM', 'diario-vivo-connector.exe', '/T', '/F'], {
        windowsHide: true,
        timeout: 2500,
      }, () => {
        clearTimeout(timer);
        finish();
      });
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
}

async function waitForConnectorPortFree(timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const p = await probeLocalConnectorPort(220);
    if (!p.alive) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

function stopNativeConnector() {
  connectorStopping = true;
  const proc = connectorProc;
  connectorProc = null;
  if (proc && !proc.killed) {
    try {
      proc.kill();
    } catch {
      // ignore
    }
    if (process.platform === 'win32' && proc.pid) {
      try {
        execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 2000,
        }, () => undefined);
      } catch {
        // Already exited
      }
    }
  }
  connectorState = {
    ...connectorState,
    running: false,
    external: false,
    pid: null,
  };
}

async function startNativeConnector(isManualRestart = false) {
  const binPath = resolveConnectorBinaryPath();
  connectorState.bundled = Boolean(binPath);

  if (process.platform !== 'win32') {
    connectorState = {
      ...connectorState,
      running: false,
      external: false,
      pid: null,
      error: 'Conector nativo disponível apenas no Windows.',
    };
    return connectorState;
  }

  if (isManualRestart) {
    stopNativeConnector();
    connectorRestartCount = 0;
    await killStaleConnectorExecutables();
    const freed = await waitForConnectorPortFree(2000);
    if (!freed) {
      appendConnectorLog(`Warning: port ${CONNECTOR_PORT} still busy after manual restart wait`);
    }
  }

  connectorStopping = false;

  if (connectorProc && !connectorProc.killed) {
    connectorState.running = true;
    return connectorState;
  }

  const probe = await probeLocalConnectorPort(700);
  const expectedVer = app.getVersion();
  if (probe.alive) {
    const isUpToDate = probe.connectorVersion === expectedVer;
    if (isUpToDate || !binPath) {
      connectorState = {
        bundled: Boolean(binPath),
        running: true,
        external: true,
        port: CONNECTOR_PORT,
        pid: null,
        connectorVersion: probe.connectorVersion || null,
        error: null,
      };
      return connectorState;
    }
    // Stale connector from an earlier Desktop version is still hogging port 8765 — replace it cleanly!
    appendConnectorLog(`Replacing stale connector v${probe.connectorVersion || '?'} with v${expectedVer}`);
    await killStaleConnectorExecutables();
    const freed = await waitForConnectorPortFree(2200);
    if (!freed) {
      appendConnectorLog(`Warning: port ${CONNECTOR_PORT} still busy after replacing stale v${probe.connectorVersion || '?'}`);
    }
  }

  if (!binPath) {
    connectorState = {
      bundled: false,
      running: false,
      external: false,
      port: CONNECTOR_PORT,
      pid: null,
      connectorVersion: null,
      error: 'Binário do conector nativo não encontrado neste pacote.',
    };
    return connectorState;
  }

  try {
    const child = spawn(binPath, [], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      cwd: path.dirname(binPath),
      env: {
        ...process.env,
        // Windows Switchable Graphics / Optimus high-performance dGPU hint for hardware NVENC/AMF encoding
        SHIM_MCCOMPAT: '0x800000001',
      },
    });
    connectorProc = child;
    let stderrTail = '';
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-600);
      });
    }
    connectorState = {
      bundled: true,
      running: true,
      external: false,
      port: CONNECTOR_PORT,
      pid: child.pid ?? null,
      connectorVersion: expectedVer,
      error: null,
    };

    appendConnectorLog(`Spawned connector v${expectedVer} pid=${child.pid ?? '?'} path=${binPath}`);

    child.on('error', (err) => {
      if (connectorProc === child) connectorProc = null;
      const errMsg = err instanceof Error ? err.message : 'Falha ao iniciar conector nativo.';
      appendConnectorLog(`Spawn error: ${errMsg}`);
      connectorState = {
        ...connectorState,
        running: false,
        pid: null,
        error: errMsg,
      };
    });

    child.on('exit', (code) => {
      if (connectorProc === child) connectorProc = null;
      if (connectorStopping) return;
      const errMsg = stderrTail.trim() || (code != null ? `Conector encerrou (código ${code}).` : 'Conector encerrado.');
      appendConnectorLog(`Connector exited code=${code ?? 'null'} msg=${errMsg}`);
      connectorState = {
        ...connectorState,
        running: false,
        pid: null,
        error: errMsg,
      };
      if (connectorRestartCount < 2) {
        connectorRestartCount += 1;
        setTimeout(() => {
          if (!connectorStopping) void startNativeConnector(false);
        }, 2500);
      }
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Erro ao executar conector nativo.';
    appendConnectorLog(`Catch error: ${errMsg}`);
    connectorState = {
      ...connectorState,
      running: false,
      pid: null,
      error: errMsg,
    };
  }
  return connectorState;
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadSavedWindowState() {
  try {
    const raw = fs.readFileSync(getWindowStatePath(), 'utf8');
    const st = JSON.parse(raw);
    if (!st || typeof st !== 'object') return null;
    const width = Math.max(1024, Math.round(Number(st.width) || 1440));
    const height = Math.max(680, Math.round(Number(st.height) || 900));
    const x = Number.isFinite(Number(st.x)) ? Math.round(Number(st.x)) : null;
    const y = Number.isFinite(Number(st.y)) ? Math.round(Number(st.y)) : null;
    if (x == null || y == null) return { width, height, maximized: Boolean(st.maximized) };
    // Verify saved position is still on a currently connected display
    const displays = screen.getAllDisplays();
    const visible = displays.some((d) => {
      const b = d.workArea || d.bounds;
      return x + 120 >= b.x && x <= b.x + b.width - 120 && y + 80 >= b.y && y <= b.y + b.height - 80;
    });
    if (!visible) return { width, height, maximized: Boolean(st.maximized) };
    return { x, y, width, height, maximized: Boolean(st.maximized) };
  } catch {
    return null;
  }
}

let saveWindowStateTimer = null;
function scheduleSaveWindowState() {
  if (saveWindowStateTimer) clearTimeout(saveWindowStateTimer);
  saveWindowStateTimer = setTimeout(() => {
    saveWindowStateTimer = null;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      const maximized = mainWindow.isMaximized();
      const bounds = maximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
      fs.writeFileSync(
        getWindowStatePath(),
        JSON.stringify({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, maximized }),
        'utf8'
      );
    } catch {
      // Ignore write errors
    }
  }, 350);
}

function sanitizeWorkspaceId(wsId) {
  const raw = String(wsId || 'default').trim();
  if (SAFE_WS_RE.test(raw)) return raw;
  return raw.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 128) || 'default';
}

function sanitizeFileName(fileName) {
  const base = path
    .basename(String(fileName || 'replay.webm'))
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .trim();
  return (base || 'replay.webm').slice(0, 180);
}

function getReplaysRootDir() {
  const root = path.join(app.getPath('documents'), 'DiarioVivo', 'Replays');
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function getWorkspaceReplaysDir(workspaceId) {
  const root = getReplaysRootDir();
  const safeWs = sanitizeWorkspaceId(workspaceId);
  const dir = path.join(root, safeWs);
  const resolved = path.resolve(dir);
  if (!resolved.startsWith(path.resolve(root) + path.sep)) {
    throw new Error('Diretório de workspace inválido.');
  }
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

function isTrustedSenderUrl(urlStr) {
  if (!urlStr) return false;
  try {
    const u = new URL(urlStr);
    return CONFIG.allowedOrigins.includes(u.origin);
  } catch {
    return false;
  }
}

function assertTrustedIpc(event) {
  const senderUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
  if (!isTrustedSenderUrl(senderUrl)) {
    throw new Error('Origem não autorizada para IPC do Diário Vivo Desktop.');
  }
}

function isAllowedAuthPopupUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    return (
      CONFIG.allowedOrigins.includes(u.origin) ||
      h === 'accounts.google.com' ||
      h === 'apis.google.com' ||
      h.endsWith('.firebaseapp.com') ||
      h.endsWith('.web.app') ||
      h === 'appleid.apple.com'
    );
  } catch {
    return false;
  }
}

function broadcastUpdateState(patch) {
  updateState = {
    ...updateState,
    ...patch,
    currentVersion: app.getVersion(),
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(UPDATE_CHANNEL, updateState);
  }
}

function buildOfflineHtml(targetUrl, errText) {
  const safeUrl = String(targetUrl || '').replace(/[<>"']/g, '');
  const safeErr = String(errText || 'Sem conexão com a internet').replace(/[<>"']/g, '');
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Diário Vivo — Sem Conexão</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0B0F14;color:#e2e8f0;font-family:system-ui,-apple-system,Segoe UI,sans-serif}
    .card{max-width:420px;padding:28px;border-radius:14px;border:1px solid #1e293b;background:#11161E;text-align:center}
    h1{font-size:18px;margin:0 0 10px}
    p{font-size:13px;color:#94a3b8;line-height:1.5;margin:0 0 18px}
    .err{font-size:11px;font-family:monospace;color:#f59e0b;margin-bottom:18px;word-break:break-word}
    button{background:#10b981;color:#022c22;border:0;border-radius:8px;padding:10px 18px;font-weight:700;font-size:13px;cursor:pointer}
    button:hover{opacity:.92}
  </style>
</head>
<body>
  <div class="card">
    <h1>Não foi possível conectar ao Diário Vivo</h1>
    <p>Verifique sua conexão com a internet para validar sua conta e sincronizar seus workspaces na nuvem.</p>
    <div class="err">${safeErr}</div>
    <button onclick="location.href='${safeUrl}'">Tentar reconectar</button>
  </div>
</body>
</html>`)}`;
}

const replayViewerHtmlMap = new Map();
const replayPopoutWindows = new Set();

function escapeReplayHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isAllowedReplayUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol === `${REPLAY_SCHEME}:`) return true;
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true;
    return false;
  } catch {
    return false;
  }
}

function buildReplayPopoutHtml({ url, title, resolution, fps, initialTime, mosaicLayout }) {
  const safeUrl = escapeReplayHtml(url);
  const safeTitle = escapeReplayHtml(title || 'Replay — Diário Vivo');
  const metaParts = [];
  if (resolution) metaParts.push(String(resolution).trim());
  if (Number.isFinite(Number(fps)) && Number(fps) > 0) metaParts.push(`${Number(fps)} fps`);
  const safeMeta = escapeReplayHtml(metaParts.join(' · '));
  const initSec = Number.isFinite(Number(initialTime)) ? Math.max(0, Number(initialTime)) : 0;

  const validLayout =
    mosaicLayout &&
    Number(mosaicLayout.width) > 0 &&
    Number(mosaicLayout.height) > 0 &&
    Array.isArray(mosaicLayout.quadrants) &&
    mosaicLayout.quadrants.length > 1
      ? {
          width: Number(mosaicLayout.width),
          height: Number(mosaicLayout.height),
          quadrants: mosaicLayout.quadrants
            .filter((q) => q && Number(q.w) > 0 && Number(q.h) > 0)
            .map((q) => ({
              slot: Number(q.slot || 0),
              label: String(q.label || `T${q.slot || ''}`).slice(0, 32),
              x: Number(q.x || 0),
              y: Number(q.y || 0),
              w: Number(q.w || 1),
              h: Number(q.h || 1),
            })),
        }
      : null;

  const layoutJson = JSON.stringify(validLayout).replace(/</g, '\\u003c');
  const zoomButtonsHtml = validLayout
    ? `<div class="group" id="zoomGroup">
         <button type="button" class="btn active" data-zoom="ALL">Todas</button>
         ${validLayout.quadrants
           .map(
             (q) =>
               `<button type="button" class="btn" data-zoom="${escapeReplayHtml(q.slot)}">${escapeReplayHtml(q.label || `T${q.slot}`)}</button>`
           )
           .join('')}
       </div>`
    : '';

  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; background: #020617; color: #e2e8f0; font-family: system-ui, -apple-system, Segoe UI, sans-serif; overflow: hidden; display: flex; flex-direction: column; }
    header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding: 8px 14px; background: #0f172a; border-bottom: 1px solid #1e293b; font-size: 12px; }
    .title-wrap { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 46vw; }
    .meta { color: #94a3b8; font-family: ui-monospace, monospace; font-size: 11px; background: #1e293b; padding: 2px 6px; border-radius: 4px; }
    .controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .group { display: flex; align-items: center; gap: 2px; background: #020617; border: 1px solid #334155; border-radius: 6px; padding: 2px; }
    .btn { background: transparent; color: #cbd5e1; border: 0; border-radius: 4px; padding: 4px 8px; font-size: 11px; font-weight: 600; cursor: pointer; }
    .btn:hover { background: #1e293b; color: #fff; }
    .btn.active { background: #10b981; color: #020617; }
    .btn.fs { border: 1px solid #334155; padding: 4px 10px; }
    .stage { flex: 1; position: relative; background: #000; overflow: hidden; display: flex; align-items: center; justify-content: center; }
    video { width: 100%; height: 100%; object-fit: contain; background: #000; transform-origin: 0 0; transition: transform 150ms ease; }
    video.zoomed { object-fit: fill; }
  </style>
</head>
<body>
  <header>
    <div class="title-wrap">
      <span class="title" title="${safeTitle}">${safeTitle}</span>
      ${safeMeta ? `<span class="meta">${safeMeta}</span>` : ''}
    </div>
    <div class="controls">
      ${zoomButtonsHtml}
      <div class="group" id="speedGroup">
        <button type="button" class="btn" data-speed="0.5">0.5x</button>
        <button type="button" class="btn active" data-speed="1">1x</button>
        <button type="button" class="btn" data-speed="1.5">1.5x</button>
        <button type="button" class="btn" data-speed="2">2x</button>
      </div>
      <button type="button" class="btn fs" id="fsBtn">Tela cheia</button>
    </div>
  </header>
  <div class="stage" id="stage">
    <video id="v" src="${safeUrl}" controls autoplay playsinline></video>
  </div>
  <script>
    (function () {
      var layout = ${layoutJson};
      var v = document.getElementById('v');
      var stage = document.getElementById('stage');
      var fsBtn = document.getElementById('fsBtn');
      var initSec = ${initSec};

      v.addEventListener('loadedmetadata', function () {
        if (initSec > 0.1 && isFinite(v.duration)) {
          v.currentTime = Math.min(v.duration, initSec);
        }
      }, { once: true });

      var speedGroup = document.getElementById('speedGroup');
      if (speedGroup) {
        speedGroup.addEventListener('click', function (ev) {
          var btn = ev.target.closest('button[data-speed]');
          if (!btn) return;
          var s = parseFloat(btn.getAttribute('data-speed') || '1');
          v.playbackRate = s;
          speedGroup.querySelectorAll('button').forEach(function (b) { b.classList.toggle('active', b === btn); });
        });
      }

      var zoomGroup = document.getElementById('zoomGroup');
      if (zoomGroup && layout) {
        zoomGroup.addEventListener('click', function (ev) {
          var btn = ev.target.closest('button[data-zoom]');
          if (!btn) return;
          var z = btn.getAttribute('data-zoom') || 'ALL';
          zoomGroup.querySelectorAll('button').forEach(function (b) { b.classList.toggle('active', b === btn); });
          if (z === 'ALL') {
            v.classList.remove('zoomed');
            v.style.transform = '';
            return;
          }
          var q = layout.quadrants.find(function (item) { return String(item.slot) === z; });
          if (!q) return;
          var scaleX = layout.width / q.w;
          var scaleY = layout.height / q.h;
          var txPct = (-q.x / layout.width) * 100;
          var tyPct = (-q.y / layout.height) * 100;
          v.classList.add('zoomed');
          v.style.transform = 'scale(' + scaleX + ', ' + scaleY + ') translate(' + txPct + '%, ' + tyPct + '%)';
        });
      }

      if (fsBtn) {
        fsBtn.addEventListener('click', function () {
          if (document.fullscreenElement) {
            document.exitFullscreen && document.exitFullscreen().catch(function () {});
          } else {
            stage.requestFullscreen && stage.requestFullscreen().catch(function () {});
          }
        });
      }

      window.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape' && document.fullscreenElement) {
          document.exitFullscreen && document.exitFullscreen().catch(function () {});
        }
      });
    })();
  </script>
</body>
</html>`;
}

function setupReplayProtocol() {
  protocol.handle(REPLAY_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      // diario-replay://local/<workspaceId>/<fileName> or diario-replay://local/__replay_viewer__/<token>
      const parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
      if (parts[0] === '__replay_viewer__' && parts[1]) {
        const html = replayViewerHtmlMap.get(parts[1]);
        if (!html) {
          return new Response('Player expirado', { status: 404 });
        }
        return new Response(html, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      }
      if (parts.length < 2) {
        return new Response('Arquivo não especificado', { status: 400 });
      }
      const wsDir = getWorkspaceReplaysDir(parts[0]);
      const safeName = sanitizeFileName(parts[1]);
      const fullPath = path.resolve(wsDir, safeName);
      if (!fullPath.startsWith(wsDir + path.sep)) {
        return new Response('Replay não encontrado', { status: 404 });
      }

      const stat = await fs.promises.stat(fullPath).catch(() => null);
      if (!stat || !stat.isFile()) {
        return new Response('Replay não encontrado', { status: 404 });
      }
      const totalSize = stat.size;
      const ext = path.extname(fullPath).toLowerCase();
      const contentType = ext === '.mp4' ? 'video/mp4' : ext === '.mov' ? 'video/quicktime' : 'video/webm';

      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
        if (m) {
          const start = m[1] ? Number(m[1]) : 0;
          const end = m[2] ? Math.min(totalSize - 1, Number(m[2])) : totalSize - 1;
          if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) {
            return new Response(null, {
              status: 416,
              headers: { 'Content-Range': `bytes */${totalSize}` },
            });
          }
          const chunkSize = end - start + 1;
          const nodeStream = fs.createReadStream(fullPath, { start, end });
          return new Response(Readable.toWeb(nodeStream), {
            status: 206,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(chunkSize),
              'Content-Range': `bytes ${start}-${end}/${totalSize}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-store',
            },
          });
        }
      }

      const nodeStream = fs.createReadStream(fullPath);
      return new Response(Readable.toWeb(nodeStream), {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(totalSize),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        },
      });
    } catch {
      return new Response('Erro interno ao abrir replay', { status: 500 });
    }
  });
}

function setupAutoUpdater() {
  if (!autoUpdater || !app.isPackaged) {
    return;
  }
  // Critical for unsigned Windows builds (no digital code-signing certificate yet)
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.verifyUpdateCodeSignature = false;

  autoUpdater.on('checking-for-update', () => {
    broadcastUpdateState({ phase: 'checking', checkedAtMs: Date.now(), error: undefined });
  });

  autoUpdater.on('update-available', (info) => {
    broadcastUpdateState({
      phase: 'available',
      latestVersion: info?.version || '',
      releaseNotes: typeof info?.releaseNotes === 'string' ? info.releaseNotes : undefined,
      checkedAtMs: Date.now(),
      error: undefined,
    });
  });

  autoUpdater.on('update-not-available', () => {
    broadcastUpdateState({ phase: 'not-available', checkedAtMs: Date.now(), error: undefined });
  });

  autoUpdater.on('download-progress', (progress) => {
    broadcastUpdateState({
      phase: 'downloading',
      percent: Math.round(Number(progress?.percent || 0)),
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    broadcastUpdateState({
      phase: 'downloaded',
      latestVersion: info?.version || updateState.latestVersion,
      percent: 100,
    });
  });

  autoUpdater.on('error', (err) => {
    broadcastUpdateState({
      phase: 'error',
      error: err instanceof Error ? err.message : String(err || 'Erro ao verificar atualização'),
      checkedAtMs: Date.now(),
    });
  });

  // Check shortly after launch and every 4 hours while running
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => undefined);
  }, 8000);

  setInterval(() => {
    autoUpdater.checkForUpdates().catch(() => undefined);
  }, 4 * 60 * 60 * 1000);
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:get-info', (event) => {
    assertTrustedIpc(event);
    return {
      isDesktop: true,
      platform: process.platform,
      appVersion: app.getVersion(),
      replaysRootDir: getReplaysRootDir(),
      autoUpdateConfigured: Boolean(autoUpdater && app.isPackaged),
      releasesUrl: CONFIG.releasesUrl || '',
    };
  });

  ipcMain.handle('desktop:list-displays', async (event) => {
    assertTrustedIpc(event);
    const displays = screen.getAllDisplays();
    const primaryId = String(screen.getPrimaryDisplay().id);
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 320, height: 180 },
    });

    return sources.map((src, idx) => {
      const matched =
        displays.find((d) => String(d.id) === String(src.display_id || '')) ||
        displays[idx] ||
        displays[0];
      const dId = String(src.display_id || matched?.id || src.id);
      const bounds = matched?.bounds || { x: 0, y: 0, width: 1920, height: 1080 };
      const scaleFactor = Number(matched?.scaleFactor || 1);
      const physWidth = Math.round(bounds.width * scaleFactor);
      const physHeight = Math.round(bounds.height * scaleFactor);
      const label =
        matched && String(matched.id) === primaryId
          ? `Monitor ${idx + 1} (Principal)`
          : src.name && !/^entire screen$/i.test(src.name)
            ? src.name
            : `Monitor ${idx + 1}`;
      return {
        sourceId: src.id,
        displayId: dId,
        name: label,
        width: physWidth,
        height: physHeight,
        x: Math.round(bounds.x * scaleFactor),
        y: Math.round(bounds.y * scaleFactor),
        scaleFactor,
        isPrimary: Boolean(matched && String(matched.id) === primaryId),
        thumbnailDataUrl: src.thumbnail && !src.thumbnail.isEmpty() ? src.thumbnail.toDataURL() : undefined,
      };
    });
  });

  ipcMain.handle('desktop:save-replay', async (event, input) => {
    assertTrustedIpc(event);
    try {
      const wsId = sanitizeWorkspaceId(input?.workspaceId);
      const safeName = sanitizeFileName(input?.fileName);
      const dir = getWorkspaceReplaysDir(wsId);
      const filePath = path.resolve(dir, safeName);
      if (!filePath.startsWith(dir + path.sep)) {
        return { ok: false, error: 'Nome de arquivo inválido.' };
      }

      const rawBytes = input?.bytes;
      const buf = Buffer.isBuffer(rawBytes)
        ? rawBytes
        : rawBytes instanceof Uint8Array
          ? Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength)
          : Buffer.from(rawBytes || []);

      if (buf.length === 0) {
        return { ok: false, error: 'Arquivo de vídeo vazio.' };
      }

      await fs.promises.writeFile(filePath, buf);

      const meta = {
        opId: input?.opId ? String(input.opId).slice(0, 128) : null,
        slot: Number(input?.slot || 1),
        slotLabel: String(input?.slotLabel || `Tela ${input?.slot || 1}`).slice(0, 80),
        isPrimary: Boolean(input?.isPrimary),
        fileName: safeName,
        sizeBytes: buf.length,
        savedAt: Date.now(),
        resolution: input?.resolution ? String(input.resolution).slice(0, 32) : undefined,
        fps: Number.isFinite(Number(input?.fps)) ? Number(input.fps) : undefined,
      };
      await fs.promises.writeFile(`${filePath}.meta.json`, JSON.stringify(meta, null, 2), 'utf8');

      const replayUrl = `${REPLAY_SCHEME}://local/${encodeURIComponent(wsId)}/${encodeURIComponent(safeName)}`;
      return { ok: true, replayUrl, filePath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Falha ao salvar replay local.' };
    }
  });

  const replayMetaCache = new Map();

  ipcMain.handle('desktop:list-replays', async (event, workspaceId) => {
    assertTrustedIpc(event);
    try {
      const wsId = sanitizeWorkspaceId(workspaceId);
      const dir = getWorkspaceReplaysDir(wsId);
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      const videoEntries = entries.filter((entry) => entry.isFile() && VIDEO_EXT_RE.test(entry.name));

      const items = await Promise.all(
        videoEntries.map(async (entry) => {
          const filePath = path.join(dir, entry.name);
          const stat = await fs.promises.stat(filePath).catch(() => null);
          if (!stat || stat.size <= 0) return null;

          const cacheKey = `${wsId}:${entry.name}`;
          const metaPath = `${filePath}.meta.json`;
          const metaStat = await fs.promises.stat(metaPath).catch(() => null);
          const metaSig = metaStat ? `${stat.mtimeMs}:${metaStat.mtimeMs}:${metaStat.size}` : `${stat.mtimeMs}:none`;

          let meta = null;
          const cached = replayMetaCache.get(cacheKey);
          if (cached && cached.sig === metaSig) {
            meta = cached.meta;
          } else {
            if (metaStat) {
              try {
                const rawMeta = await fs.promises.readFile(metaPath, 'utf8');
                meta = JSON.parse(rawMeta);
              } catch {
                meta = null;
              }
            }
            if (replayMetaCache.size > 500) {
              replayMetaCache.clear();
            }
            replayMetaCache.set(cacheKey, { sig: metaSig, meta });
          }

          let mosaicLayout = meta?.mosaicLayout ?? null;
          if (!mosaicLayout) {
            const layoutPath = `${filePath}.layout.json`;
            try {
              const rawLayout = await fs.promises.readFile(layoutPath, 'utf8');
              mosaicLayout = JSON.parse(rawLayout);
            } catch {
              mosaicLayout = null;
            }
          }

          const replayUrl = `${REPLAY_SCHEME}://local/${encodeURIComponent(wsId)}/${encodeURIComponent(entry.name)}`;
          return {
            opId: meta?.opId ?? null,
            slot: Number(meta?.slot ?? 1),
            slotLabel: String(meta?.slotLabel ?? 'Tela 1'),
            isPrimary: meta?.isPrimary !== false,
            fileName: entry.name,
            sizeBytes: stat.size,
            savedAt: Number(meta?.savedAt ?? stat.mtimeMs),
            resolution: meta?.resolution,
            fps: meta?.fps,
            replayUrl,
            mosaicLayout,
          };
        })
      );

      const results = items.filter(Boolean);
      results.sort((a, b) => b.savedAt - a.savedAt);
      return results;
    } catch {
      return [];
    }
  });

  ipcMain.handle('desktop:delete-replay', async (event, workspaceId, opId) => {
    assertTrustedIpc(event);
    try {
      const targetOp = String(opId || '').trim();
      if (!targetOp) return { ok: false, deletedCount: 0 };
      const wsId = sanitizeWorkspaceId(workspaceId);
      const dir = getWorkspaceReplaysDir(wsId);
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      let deletedCount = 0;

      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.meta.json')) continue;
        const metaPath = path.join(dir, entry.name);
        try {
          const meta = JSON.parse(await fs.promises.readFile(metaPath, 'utf8'));
          if (meta?.opId === targetOp) {
            const videoPath = metaPath.slice(0, -'.meta.json'.length);
            await fs.promises.unlink(videoPath).catch(() => undefined);
            await fs.promises.unlink(metaPath).catch(() => undefined);
            deletedCount += 1;
          }
        } catch {
          // Skip unreadable metadata
        }
      }
      return { ok: true, deletedCount };
    } catch {
      return { ok: false, deletedCount: 0 };
    }
  });

  ipcMain.handle('desktop:open-replays-folder', async (event, workspaceId) => {
    assertTrustedIpc(event);
    const dir = workspaceId ? getWorkspaceReplaysDir(workspaceId) : getReplaysRootDir();
    await shell.openPath(dir);
    return true;
  });

  ipcMain.handle('desktop:open-replay-window', async (event, input) => {
    assertTrustedIpc(event);
    try {
      const rawUrl = typeof input?.url === 'string' ? input.url.trim() : '';
      if (!isAllowedReplayUrl(rawUrl)) {
        return { ok: false, error: 'URL de replay não autorizada.' };
      }

      const token = crypto.randomBytes(16).toString('hex');
      const html = buildReplayPopoutHtml({
        url: rawUrl,
        title: typeof input?.title === 'string' ? input.title.slice(0, 180) : 'Replay — Diário Vivo',
        resolution: typeof input?.resolution === 'string' ? input.resolution.slice(0, 32) : undefined,
        fps: input?.fps,
        initialTime: input?.initialTime,
        mosaicLayout: input?.mosaicLayout ?? null,
      });
      replayViewerHtmlMap.set(token, html);

      // Keep at most 12 open pop-out replay HTML entries in RAM
      if (replayViewerHtmlMap.size > 12) {
        const oldestKey = replayViewerHtmlMap.keys().next().value;
        if (oldestKey && oldestKey !== token) replayViewerHtmlMap.delete(oldestKey);
      }

      const popout = new BrowserWindow({
        width: 1280,
        height: 760,
        minWidth: 640,
        minHeight: 400,
        title: typeof input?.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 140) : 'Replay — Diário Vivo',
        backgroundColor: '#020617',
        autoHideMenuBar: true,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false,
        },
      });
      popout.setMenu(null);
      replayPopoutWindows.add(popout);

      popout.on('closed', () => {
        replayPopoutWindows.delete(popout);
        replayViewerHtmlMap.delete(token);
      });

      const viewerUrl = `${REPLAY_SCHEME}://local/__replay_viewer__/${token}`;
      await popout.loadURL(viewerUrl);
      popout.focus();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Falha ao abrir janela de replay.' };
    }
  });

  ipcMain.handle('desktop:get-update-status', (event) => {
    assertTrustedIpc(event);
    return updateState;
  });

  ipcMain.handle('desktop:check-updates', async (event) => {
    assertTrustedIpc(event);
    if (!autoUpdater || !app.isPackaged) {
      broadcastUpdateState({ phase: 'not-available', checkedAtMs: Date.now() });
      return updateState;
    }
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      broadcastUpdateState({
        phase: 'error',
        error: err instanceof Error ? err.message : 'Falha ao buscar atualizações.',
        checkedAtMs: Date.now(),
      });
    }
    return updateState;
  });

  ipcMain.handle('desktop:download-update', async (event) => {
    assertTrustedIpc(event);
    if (autoUpdater && app.isPackaged) {
      try {
        await autoUpdater.downloadUpdate();
      } catch (err) {
        broadcastUpdateState({
          phase: 'error',
          error: err instanceof Error ? err.message : 'Falha ao baixar atualização.',
        });
      }
    }
    return updateState;
  });

  ipcMain.handle('desktop:install-update', (event) => {
    assertTrustedIpc(event);
    if (autoUpdater && app.isPackaged && updateState.phase === 'downloaded') {
      setTimeout(() => {
        autoUpdater.quitAndInstall(false, true);
      }, 250);
      return true;
    }
    return false;
  });

  ipcMain.handle('desktop:google-sign-in', async (event) => {
    assertTrustedIpc(event);
    return startExternalGoogleSignIn();
  });

  ipcMain.handle('desktop:cancel-google-sign-in', (event) => {
    assertTrustedIpc(event);
    cancelActiveExternalGoogleSignIn();
    return true;
  });

  ipcMain.handle('desktop:get-connector-status', async (event) => {
    assertTrustedIpc(event);
    const probe = await probeLocalConnectorPort(500);
    if (probe.alive) {
      connectorState = {
        ...connectorState,
        running: true,
        connectorVersion: probe.connectorVersion || connectorState.connectorVersion || null,
        error: null,
      };
    } else if (!connectorProc || connectorProc.killed) {
      connectorState = { ...connectorState, running: false, external: false };
    }
    return { ...connectorState };
  });

  ipcMain.handle('desktop:restart-connector', async (event) => {
    assertTrustedIpc(event);
    return startNativeConnector(true);
  });

  ipcMain.handle('desktop:get-window-display', (event) => {
    assertTrustedIpc(event);
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    try {
      const bounds = mainWindow.getBounds();
      const disp = screen.getDisplayMatching(bounds);
      const primaryId = String(screen.getPrimaryDisplay().id);
      const scaleFactor = Number(disp.scaleFactor || 1);
      return {
        displayId: String(disp.id),
        isPrimary: String(disp.id) === primaryId,
        x: Math.round(disp.bounds.x * scaleFactor),
        y: Math.round(disp.bounds.y * scaleFactor),
        width: Math.round(disp.bounds.width * scaleFactor),
        height: Math.round(disp.bounds.height * scaleFactor),
      };
    } catch {
      return null;
    }
  });

  ipcMain.handle('desktop:minimize-window', (event, avoidDisplayId) => {
    assertTrustedIpc(event);
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    try {
      const targetAvoid = typeof avoidDisplayId === 'string' ? avoidDisplayId.trim() : '';
      if (targetAvoid) {
        const bounds = mainWindow.getBounds();
        const curDisp = screen.getDisplayMatching(bounds);
        // If Diário Vivo is already on another monitor (not covering the boleta), just blur focus
        // instead of OS-minimizing so Windows DWM never suspends live video decoding.
        if (curDisp && String(curDisp.id) !== targetAvoid) {
          mainWindow.blur();
          return true;
        }
      }
    } catch {
      // Fall through to standard minimize
    }
    mainWindow.minimize();
    return true;
  });
}

let activeAuthSession = null;

function cancelActiveExternalGoogleSignIn() {
  if (!activeAuthSession) return;
  const sessionToClose = activeAuthSession;
  activeAuthSession = null;
  clearTimeout(sessionToClose.timer);
  try {
    sessionToClose.server.close();
  } catch {
    // Ignore close error
  }
  sessionToClose.resolve({ ok: false, error: 'Login cancelado.' });
}

function escapeAuthHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildAuthCallbackHtml(success, message) {
  const accent = success ? '#10B981' : '#F43F5E';
  const title = success ? 'Login concluído!' : 'Falha no login';
  const body = escapeAuthHtml(message);
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Diário Vivo — ${title}</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0B0F14;color:#E2E8F0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px;}
    .card{max-width:440px;width:100%;background:#11161E;border:1px solid #1E293B;border-radius:16px;padding:32px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,.45);}
    .badge{width:48px;height:48px;border-radius:12px;background:${accent}22;color:${accent};font-weight:800;font-size:22px;display:inline-flex;align-items:center;justify-content:center;margin-bottom:16px;}
    h1{margin:0 0 10px;font-size:20px;font-weight:700;color:#F8FAFC;}
    p{margin:0;font-size:14px;line-height:1.55;color:#94A3B8;}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${success ? '✓' : '!'}</div>
    <h1>${title}</h1>
    <p>${body}</p>
  </div>
  ${success ? '<script>setTimeout(function(){try{window.close();}catch(e){}},1200);</script>' : ''}
</body>
</html>`;
}

function safeStateMatch(expectedHex, received) {
  if (typeof received !== 'string' || !expectedHex) return false;
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(received, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function startExternalGoogleSignIn() {
  cancelActiveExternalGoogleSignIn();

  return new Promise((resolve) => {
    const state = crypto.randomBytes(24).toString('hex');
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (activeAuthSession && activeAuthSession.server === server) {
        activeAuthSession = null;
      }
      clearTimeout(timer);
      try {
        server.close();
      } catch {
        // Ignore close error
      }
      focusMainWindow();
      resolve(result);
    };

    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname !== '/callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      if (req.method === 'POST') {
        const chunks = [];
        let total = 0;
        let aborted = false;

        req.on('data', (chunk) => {
          total += chunk.length;
          if (total > 64 * 1024) {
            aborted = true;
            res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Payload too large');
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });

        req.on('end', () => {
          if (aborted) return;
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const params = new URLSearchParams(rawBody);
          const gotState = params.get('state') || '';
          if (!safeStateMatch(state, gotState)) {
            res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(buildAuthCallbackHtml(false, 'Sessão de login inválida ou expirada. Volte ao Diário Vivo e tente novamente.'));
            return;
          }

          const errMsg = (params.get('error') || '').trim();
          const idToken = (params.get('idToken') || '').trim();
          const accessToken = (params.get('accessToken') || '').trim();

          if (errMsg || (!idToken && !accessToken)) {
            const msg = errMsg || 'O Google não retornou as credenciais esperadas.';
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(buildAuthCallbackHtml(false, msg));
            finish({ ok: false, error: msg });
            return;
          }

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(buildAuthCallbackHtml(true, 'Sua conta Google foi conectada com sucesso. Você já pode fechar esta aba e voltar ao Diário Vivo.'));
          finish({ ok: true, idToken: idToken || undefined, accessToken: accessToken || undefined });
        });
        return;
      }

      if (req.method === 'GET') {
        const gotState = reqUrl.searchParams.get('state') || '';
        const errMsg = (reqUrl.searchParams.get('error') || '').trim();
        if (safeStateMatch(state, gotState) && errMsg) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(buildAuthCallbackHtml(false, errMsg));
          finish({ ok: false, error: errMsg });
          return;
        }
      }

      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method not allowed');
    });

    const timer = setTimeout(() => {
      finish({ ok: false, error: 'Tempo esgotado aguardando login no navegador. Tente novamente.' });
    }, 3 * 60 * 1000);

    server.on('error', (err) => {
      finish({ ok: false, error: err instanceof Error ? err.message : 'Falha ao iniciar retorno de login local.' });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        finish({ ok: false, error: 'Porta local indisponível para autenticação.' });
        return;
      }
      activeAuthSession = { server, timer, resolve: finish };
      const authUrl = `${CONFIG.appUrl.replace(/\/+$/, '')}/?desktop_auth_port=${addr.port}&desktop_auth_state=${state}`;
      shell.openExternal(authUrl).catch((err) => {
        finish({
          ok: false,
          error: err instanceof Error ? `Não foi possível abrir o navegador: ${err.message}` : 'Não foi possível abrir o navegador padrão.',
        });
      });
    });
  });
}

function createMainWindow() {
  // Strip Electron token from User-Agent so Google Sign-In works cleanly without 403 disallowed_useragent
  const cleanUa = app.userAgentFallback
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\sdiario-vivo-desktop\/[^\s]+/gi, '');
  app.userAgentFallback = cleanUa;

  Menu.setApplicationMenu(null);

  const savedWin = loadSavedWindowState();
  mainWindow = new BrowserWindow({
    width: savedWin?.width || 1440,
    height: savedWin?.height || 900,
    ...(savedWin?.x != null && savedWin?.y != null ? { x: savedWin.x, y: savedWin.y } : {}),
    minWidth: 1024,
    minHeight: 680,
    title: 'Diário Vivo',
    backgroundColor: '#0B0F14',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  if (savedWin?.maximized) {
    mainWindow.maximize();
  }
  mainWindow.on('move', scheduleSaveWindowState);
  mainWindow.on('resize', scheduleSaveWindowState);
  mainWindow.on('close', scheduleSaveWindowState);

  // Auto-grant screen/microphone/notifications/fullscreen permissions only for trusted Diário Vivo origins
  const allowedPermissions = new Set(['media', 'display-capture', 'audioCapture', 'notifications', 'clipboard-read', 'fullscreen']);
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const url = requestingOrigin || webContents?.getURL?.() || '';
    return (isTrustedSenderUrl(url) || url.startsWith(`${REPLAY_SCHEME}://local`)) && allowedPermissions.has(permission);
  });
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents?.getURL?.() || '';
    callback((isTrustedSenderUrl(url) || url.startsWith(`${REPLAY_SCHEME}://local`)) && allowedPermissions.has(permission));
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedAuthPopupUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (typeof url === 'string' && url.startsWith('blob:')) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1280,
          height: 760,
          minWidth: 640,
          minHeight: 400,
          backgroundColor: '#020617',
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false,
          },
        },
      };
    }
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('before-input-event', (_event, input) => {
    if (
      input.type === 'keyDown' &&
      (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))
    ) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.toggleDevTools();
      }
    }
  });

  mainWindow.webContents.on('did-navigate', (_event, url, httpResponseCode, httpStatusText) => {
    if (!url || url.startsWith('data:')) return;
    if (typeof httpResponseCode === 'number' && httpResponseCode >= 400) {
      const msg =
        httpResponseCode === 404
          ? `A URL configurada (${url}) respondeu HTTP 404 (app ainda não publicado ou endereço alterado). Clique em "Publicar" no AI Studio e tente novamente.`
          : `Servidor respondeu HTTP ${httpResponseCode} ${httpStatusText || ''}`.trim();
      void mainWindow.loadURL(buildOfflineHtml(CONFIG.appUrl, msg));
    }
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    void mainWindow.loadURL(
      buildOfflineHtml(CONFIG.appUrl, `Processo gráfico encerrado (${details?.reason || 'desconhecido'}).`)
    );
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDesc, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (validatedUrl && !validatedUrl.startsWith('data:')) {
      void mainWindow.loadURL(buildOfflineHtml(CONFIG.appUrl, `${errorDesc} (${errorCode})`));
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(localUiBaseUrl || CONFIG.appUrl);
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    setupReplayProtocol();
    registerIpcHandlers();
    await startLocalBundledUiServer();
    void startNativeConnector(false);
    createMainWindow();
    setupAutoUpdater();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    cancelActiveExternalGoogleSignIn();
    stopNativeConnector();
    stopLocalBundledUiServer();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
}
