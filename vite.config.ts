import { defineConfig, type Plugin } from 'vite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));

function refreshFromSheetPlugin(): Plugin {
  return {
    name: 'refresh-from-sheet',
    configureServer(server) {
      server.middlewares.use('/api/refresh-from-sheet', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end('Method Not Allowed');
          return;
        }
        const script = resolve(__dirname, 'scripts/import-guests.py');
        const child = spawn('python3', [script], { cwd: __dirname });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (b) => { stdout += b.toString(); });
        child.stderr.on('data', (b) => { stderr += b.toString(); });
        child.on('close', (code) => {
          if (code === 0) {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true, stdout }));
          } else {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, code, stdout, stderr }));
          }
        });
      });
    },
  };
}

function exportLockedClustersPlugin(): Plugin {
  return {
    name: 'export-locked-clusters',
    configureServer(server) {
      server.middlewares.use('/api/export-locked-clusters', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end('Method Not Allowed');
          return;
        }

        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf-8');
          let payload: unknown;
          try {
            payload = JSON.parse(body);
          } catch {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body' }));
            return;
          }

          // Write payload to a temp file so the Python script (which expects
          // --input <path>) can read it without us bothering with stdin piping.
          const dir = mkdtempSync(resolve(tmpdir(), 'locked-clusters-'));
          const inputPath = resolve(dir, 'locked-clusters.json');
          writeFileSync(inputPath, JSON.stringify(payload), 'utf-8');

          const script = resolve(__dirname, 'scripts/export-locked-clusters.py');
          const child = spawn('python3', [script, '--input', inputPath], { cwd: __dirname });
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (b) => { stdout += b.toString(); });
          child.stderr.on('data', (b) => { stderr += b.toString(); });
          child.on('close', (code) => {
            try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
            res.setHeader('Content-Type', 'application/json');
            if (code === 0) {
              res.end(JSON.stringify({ ok: true, stdout }));
            } else {
              res.statusCode = 500;
              res.end(JSON.stringify({ ok: false, code, stdout, stderr }));
            }
          });
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [refreshFromSheetPlugin(), exportLockedClustersPlugin()],
  // Lock to port 5173 so localStorage (which is keyed by origin) is always at
  // the same URL. If 5173 is taken, fail loudly instead of silently picking
  // a different port — otherwise the user opens a different origin and sees
  // an empty graph because their saved state is on the original port.
  server: {
    port: 5173,
    strictPort: true,
  },
});
