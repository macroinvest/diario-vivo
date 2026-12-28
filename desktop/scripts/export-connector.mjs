import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWindowsRtdBridgeScript } from '../../src/utils/rtdBridge.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outDir = path.resolve(__dirname, '..', 'connector');
const outFile = path.join(outDir, 'diario_vivo_connector.py');

fs.mkdirSync(outDir, { recursive: true });
const source = buildWindowsRtdBridgeScript(8765);
fs.writeFileSync(outFile, source, 'utf8');
console.log(`[export-connector] Wrote ${outFile} (${source.length} bytes)`);
