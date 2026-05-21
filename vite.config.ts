import { defineConfig, type Plugin } from 'vite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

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

export default defineConfig({
  plugins: [refreshFromSheetPlugin()],
});
