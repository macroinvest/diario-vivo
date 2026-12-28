import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const TRANSIENT_MEDIA_EXTENSIONS = new Set([
  '.mp4',
  '.webm',
  '.mov',
  '.avi',
  '.mkv',
  '.wav',
  '.mp3',
  '.m4a',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
]);

const LARGE_FILE_WARN_BYTES = 2 * 1024 * 1024; // 2 MB
const DEPLOY_PAYLOAD_LIMIT_BYTES = 200 * 1024 * 1024; // Safety ceiling below 250 MB

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function safeStat(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch {
    return null;
  }
}

function getPathSize(targetPath, skipNames = new Set()) {
  const stat = safeStat(targetPath);
  if (!stat) return 0;
  if (stat.isSymbolicLink()) return 0;
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;

  let total = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(targetPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (skipNames.has(entry.name)) continue;
    total += getPathSize(path.join(targetPath, entry.name), skipNames);
  }
  return total;
}

function walkFiles(dirPath, results = []) {
  if (!fs.existsSync(dirPath)) return results;
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      walkFiles(fullPath, results);
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function removeEmptyDirs(dirPath, stopAt) {
  let current = dirPath;
  while (current && current !== stopAt && current.startsWith(stopAt)) {
    try {
      if (!fs.existsSync(current)) break;
      const entries = fs.readdirSync(current);
      if (entries.length > 0) break;
      fs.rmdirSync(current);
      current = path.dirname(current);
    } catch {
      break;
    }
  }
}

function collectSourceText() {
  const candidates = [
    path.join(ROOT_DIR, 'index.html'),
    path.join(ROOT_DIR, 'server.ts'),
    path.join(ROOT_DIR, 'vite.config.ts'),
    path.join(ROOT_DIR, 'package.json'),
    ...walkFiles(path.join(ROOT_DIR, 'src')),
  ];
  const chunks = [];
  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    try {
      chunks.push(fs.readFileSync(filePath, 'utf8'));
    } catch {
      // Ignore unreadable files
    }
  }
  return chunks.join('\n');
}

function cleanUnreferencedAiStudioPublicAssets(sourceText) {
  const aiStudioPublicDir = path.join(ROOT_DIR, 'public', 'assets', 'aistudio');
  let removedFiles = 0;
  let removedBytes = 0;

  if (fs.existsSync(aiStudioPublicDir)) {
    for (const filePath of walkFiles(aiStudioPublicDir)) {
      const fileName = path.basename(filePath);
      if (sourceText.includes(fileName)) continue;
      const stat = safeStat(filePath);
      try {
        fs.unlinkSync(filePath);
        removedFiles += 1;
        removedBytes += stat ? stat.size : 0;
      } catch {
        // Ignore locked files
      }
    }
    removeEmptyDirs(aiStudioPublicDir, path.join(ROOT_DIR, 'public'));
  }

  return { removedFiles, removedBytes };
}

function cleanTransientArtifactMedia() {
  let removedFiles = 0;
  let removedBytes = 0;

  const brainRoot = path.join(ROOT_DIR, '.aistudio', 'artifacts', 'brain');
  if (fs.existsSync(brainRoot)) {
    let sessions = [];
    try {
      sessions = fs.readdirSync(brainRoot, { withFileTypes: true });
    } catch {
      sessions = [];
    }

    for (const session of sessions) {
      if (!session.isDirectory()) continue;
      const sessionDir = path.join(brainRoot, session.name);
      const targets = [
        path.join(sessionDir, '.system_generated', 'logs', 'media'),
        path.join(sessionDir, '.tempmediaStorage'),
      ];

      for (const targetDir of targets) {
        if (!fs.existsSync(targetDir)) continue;
        for (const filePath of walkFiles(targetDir)) {
          const ext = path.extname(filePath).toLowerCase();
          if (!TRANSIENT_MEDIA_EXTENSIONS.has(ext)) continue;
          const stat = safeStat(filePath);
          try {
            fs.unlinkSync(filePath);
            removedFiles += 1;
            removedBytes += stat ? stat.size : 0;
          } catch {
            // Ignore permission errors
          }
        }
      }
    }
  }

  const playwrightDir = path.join(ROOT_DIR, '.playwright-cli');
  if (fs.existsSync(playwrightDir)) {
    removedBytes += getPathSize(playwrightDir);
    removedFiles += walkFiles(playwrightDir).length;
    try {
      fs.rmSync(playwrightDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }

  return { removedFiles, removedBytes };
}

function cleanDistSourceMapsAndEmptyDirs() {
  const distDir = path.join(ROOT_DIR, 'dist');
  let removedFiles = 0;
  let removedBytes = 0;

  if (!fs.existsSync(distDir)) return { removedFiles, removedBytes };

  for (const filePath of walkFiles(distDir)) {
    if (!filePath.endsWith('.map')) continue;
    const stat = safeStat(filePath);
    try {
      fs.unlinkSync(filePath);
      removedFiles += 1;
      removedBytes += stat ? stat.size : 0;
    } catch {
      // Ignore
    }
  }

  const distAiStudioDir = path.join(distDir, 'assets', 'aistudio');
  if (fs.existsSync(distAiStudioDir)) {
    removeEmptyDirs(distAiStudioDir, distDir);
  }

  return { removedFiles, removedBytes };
}

function auditLargeFiles(dirRelative) {
  const absDir = path.join(ROOT_DIR, dirRelative);
  if (!fs.existsSync(absDir)) return [];
  const findings = [];
  for (const filePath of walkFiles(absDir)) {
    const stat = safeStat(filePath);
    if (stat && stat.size >= LARGE_FILE_WARN_BYTES) {
      findings.push({
        file: path.relative(ROOT_DIR, filePath),
        size: stat.size,
      });
    }
  }
  return findings.sort((a, b) => b.size - a.size);
}

function auditUnusedDependencies(sourceText) {
  const pkgPath = path.join(ROOT_DIR, 'package.json');
  if (!fs.existsSync(pkgPath)) return [];
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const scriptsText = Object.values(pkg.scripts || {}).join(' ');
  const allDeps = {
    ...(pkg.dependencies || {}),
    ...(pkg.devDependencies || {}),
  };

  // Tooling/type packages referenced indirectly by TypeScript, Vite, or Tailwind CSS
  const indirectToolPackages = new Set([
    '@types/express',
    '@types/node',
    '@types/react',
    '@types/react-dom',
    'typescript',
    'tsx',
    'vite',
    'tailwindcss',
  ]);

  const suspectedUnused = [];
  for (const depName of Object.keys(allDeps)) {
    if (indirectToolPackages.has(depName)) {
      if (depName === 'tsx' && !scriptsText.includes('tsx')) {
        suspectedUnused.push(depName);
      }
      continue;
    }
    const escaped = depName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const importRegex = new RegExp(`['"\`]${escaped}(?:/[^'"\`]*)?['"\`]`);
    if (!importRegex.test(sourceText)) {
      suspectedUnused.push(depName);
    }
  }
  return suspectedUnused;
}

function run() {
  const args = new Set(process.argv.slice(2));
  const isPre = args.has('--pre');
  const isPost = args.has('--post');
  const runCleanup = isPre || (!isPre && !isPost);
  const runAudit = isPost || (!isPre && !isPost);

  const sourceText = collectSourceText();

  if (runCleanup) {
    const pubRes = cleanUnreferencedAiStudioPublicAssets(sourceText);
    const artRes = cleanTransientArtifactMedia();
    const totalFiles = pubRes.removedFiles + artRes.removedFiles;
    const totalBytes = pubRes.removedBytes + artRes.removedBytes;
    if (totalFiles > 0) {
      console.log(
        `[release-cleanup] Removed ${totalFiles} temporary/unreferenced media file(s) (${formatBytes(totalBytes)} freed).`,
      );
    }
  }

  if (runAudit) {
    const mapRes = cleanDistSourceMapsAndEmptyDirs();
    if (mapRes.removedFiles > 0) {
      console.log(
        `[release-cleanup] Stripped ${mapRes.removedFiles} source map file(s) from dist/ (${formatBytes(mapRes.removedBytes)} freed).`,
      );
    }

    const largeFiles = [...auditLargeFiles('dist'), ...auditLargeFiles('public')];
    for (const item of largeFiles) {
      console.warn(
        `[release-cleanup] Warning: large asset in production output: ${item.file} (${formatBytes(item.size)})`,
      );
    }

    const unusedDeps = auditUnusedDependencies(sourceText);
    if (unusedDeps.length > 0) {
      console.warn(
        `[release-cleanup] Warning: potentially unused package.json dependencies: ${unusedDeps.join(', ')}`,
      );
    }

    const distSize = getPathSize(path.join(ROOT_DIR, 'dist'));
    const publicSize = getPathSize(path.join(ROOT_DIR, 'public'));
    const aiStudioSize = getPathSize(path.join(ROOT_DIR, '.aistudio'));
    const workspaceWithoutNodeModules = getPathSize(ROOT_DIR, new Set(['node_modules', '.git']));
    const totalWorkspaceSize = getPathSize(ROOT_DIR, new Set(['.git']));

    console.log(
      `[release-cleanup] Size report — dist: ${formatBytes(distSize)}, public: ${formatBytes(publicSize)}, .aistudio: ${formatBytes(aiStudioSize)}, workspace(no node_modules): ${formatBytes(workspaceWithoutNodeModules)}, total: ${formatBytes(totalWorkspaceSize)}`,
    );

    if (workspaceWithoutNodeModules > DEPLOY_PAYLOAD_LIMIT_BYTES) {
      console.error(
        `[release-cleanup] ERROR: workspace payload (${formatBytes(workspaceWithoutNodeModules)}) exceeds ${formatBytes(DEPLOY_PAYLOAD_LIMIT_BYTES)} safety ceiling!`,
      );
      process.exitCode = 1;
    }
  }
}

run();
