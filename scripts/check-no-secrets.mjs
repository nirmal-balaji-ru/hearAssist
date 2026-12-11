import fs from 'node:fs';
import path from 'node:path';

const SCAN_DIRS = ['src', 'dist', 'android/app/src/main/assets/public'];
const SECRET_PATTERNS = [
  { name: 'Groq API Key', regex: /\bgsk_[A-Za-z0-9]{20,}\b/g },
  { name: 'Sarvam/Provider Secret Key', regex: /\bsk_[A-Za-z0-9_]{20,}\b/g },
  { name: 'Google/Gemini API Key', regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g },
  { name: 'Twilio Account SID', regex: /\bAC[a-f0-9]{32}\b/g },
  { name: 'Client-exposed VITE secret var', regex: /\bVITE_(?:GROQ|SARVAM|GEMINI|TWILIO)_[A-Z0-9_]*\b/g },
];

const TEXT_EXTS = new Set(['.js', '.mjs', '.ts', '.tsx', '.css', '.html', '.json', '.env']);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (TEXT_EXTS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

let findings = 0;
for (const dir of SCAN_DIRS) {
  for (const file of walk(dir)) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pat of SECRET_PATTERNS) {
      pat.regex.lastIndex = 0;
      if (pat.regex.test(content)) {
        console.error(`SECRET LEAK DETECTED [${pat.name}] in ${file}`);
        findings++;
      }
    }
  }
}

if (findings > 0) {
  console.error(`Security check FAILED: ${findings} secret exposure(s) found.`);
  process.exit(1);
}
console.log('Security check PASSED: 0 exposed API secrets in src/, dist/, or Android web assets.');
