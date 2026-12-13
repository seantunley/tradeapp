import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

export function safe(source) {
  return typeof source === 'string' && source.length <= 30000 &&
    !/%%\{|^---|\bclick\b|\bhref\b|https?:\/\/|<\s*\/?\s*[a-zA-Z]|@\{/m.test(source) &&
    /^(?:flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|erDiagram)\b/.test(source.trim());
}

export async function render(diagrams, options = {}) {
  if (!Array.isArray(diagrams) || diagrams.length > 500) throw new Error('Invalid render manifest');
  const browser = await puppeteer.launch({
    headless: true, executablePath: process.env.DOCS_CHROMIUM || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking', '--js-flags=--max-old-space-size=256'],
  });
  const errors = [];
  try {
    for (const item of diagrams) {
      const label = `${item.path} block ${item.block}`;
      if (!safe(item.source)) { errors.push(`${label}: unsafe/unsupported diagram`); continue; }
      const page = await browser.newPage();
      let timer;
      try {
        await page.setRequestInterception(true);
        page.on('request', request => request.abort()); // No network, including loopback, file or remote assets.
        await page.setOfflineMode(true);
        await page.setContent('<!doctype html><html><body></body></html>');
        await page.addScriptTag({content: await fs.readFile(new URL('./node_modules/mermaid/dist/mermaid.min.js', import.meta.url), 'utf8')});
        await Promise.race([
          page.evaluate(async (source) => {
            mermaid.initialize({startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
              maxTextSize: 30000, maxEdges: 200, flowchart: {htmlLabels: false},
              secure: ['securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'htmlLabels', 'themeCSS', 'themeVariables']});
            const result = await mermaid.render('diagram', source);
            if (!result.svg.includes('<svg')) throw new Error('No SVG');
          }, item.source),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Render timeout')), options.timeout ?? 15000); }),
        ]);
      } catch {
        // Mermaid errors may echo the source; report only its safe location.
        errors.push(`${label}: render failed or timed out`);
      } finally {
        clearTimeout(timer);
        await page.close();
      }
    }
  } finally { await browser.close(); }
  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = await render(JSON.parse(await fs.readFile(process.argv[2], 'utf8')));
  for (const error of errors) console.error(error);
  console.log(`Mermaid validation: ${errors.length} failures`);
  process.exitCode = errors.length ? 1 : 0;
}
