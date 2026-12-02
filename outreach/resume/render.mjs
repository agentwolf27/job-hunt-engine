#!/usr/bin/env node
// Render a resume HTML file to a Letter PDF as it is, then lint the layout build_resume.py produces.
// Usage: node outreach/resume/render.mjs <in.html> <out.pdf>
// Prints "pages N" and one "  lint: ..." line per problem: a header or skills row that overflows or wraps,
// a bullet over two lines, a bullet whose last line is nearly empty.
// Exit 0: one page, no lint. Exit 1: more than one page, or lint. Exit 2: it could not render (says why).
// Playwright and its Chromium come from the career-ops clone (CAREER_OPS_DIR, default <repo>/career-ops).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 8.5in page less two 0.5in margins, at 96 CSS px per inch. Keep in step with @page in build_resume.py.
const CONTENT_WIDTH = 720;

function stop(message) {
  console.error(`render: ${message}`);
  process.exit(2);
}

const [input, output] = process.argv.slice(2);
if (!input || !output) stop('usage: render.mjs <in.html> <out.pdf>');
if (!existsSync(input)) stop(`no such file: ${input}`);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const careerOps = resolve(process.env.CAREER_OPS_DIR || join(root, 'career-ops'));

let chromium;
try {
  ({ chromium } = createRequire(join(careerOps, 'package.json'))('playwright'));
} catch (err) {
  if (err.code !== 'MODULE_NOT_FOUND') throw err;
  stop(`Playwright is not installed in ${careerOps}. Run: npm --prefix "${careerOps}" install`);
}

let browser;
try {
  browser = await chromium.launch();
} catch (err) {
  stop(`Chromium did not start: ${err.message.split('\n')[0]}\n`
    + `If it is not installed, run this in ${careerOps}: npx playwright install chromium`);
}

// Runs in the page.
function lintLayout() {
  const issues = [];
  const name = el => el.textContent.trim().slice(0, 50);
  for (const el of document.querySelectorAll('.contact, .row, .skill')) {
    if (el.scrollWidth > el.clientWidth + 1) issues.push(`overflow: ${name(el)}`);
  }
  for (const el of document.querySelectorAll('.row, .skill')) {
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
    if (el.getBoundingClientRect().height > lineHeight * 1.5) issues.push(`wrapped header/skill: ${name(el)}`);
  }
  for (const li of document.querySelectorAll('li')) {
    const range = document.createRange();
    range.selectNodeContents(li);
    const rects = [...range.getClientRects()];
    const tops = [...new Set(rects.map(r => Math.round(r.top)))];
    if (tops.length > 2) issues.push(`${tops.length} lines: ${name(li)}`);
    if (tops.length > 1) {
      const last = rects.filter(r => Math.round(r.top) === tops[tops.length - 1]);
      const width = Math.max(...last.map(r => r.right)) - Math.min(...last.map(r => r.left));
      if (width < li.clientWidth * 0.18) issues.push(`short last line: ${name(li)}`);
    }
  }
  return issues;
}

let lint;
try {
  const url = pathToFileURL(resolve(input)).href;
  const page = await browser.newPage();
  await page.goto(url);
  await page.pdf({ path: resolve(output), format: 'Letter', printBackground: true, preferCSSPageSize: true });

  // Lint on a second page laid out at the PDF's content width.
  const screen = await browser.newPage({ viewport: { width: CONTENT_WIDTH, height: 960 } });
  await screen.emulateMedia({ media: 'print' });
  await screen.goto(url);
  lint = await screen.evaluate(lintLayout);
} catch (err) {
  await browser.close();
  stop(err.message);
}
await browser.close();

let pages;
try {
  pages = Number(/^Pages:\s+(\d+)/m.exec(execFileSync('pdfinfo', [resolve(output)], { encoding: 'utf8' }))[1]);
} catch (err) {
  stop(err.code === 'ENOENT' ? 'pdfinfo is not on your PATH. Install poppler (brew install poppler)' : `pdfinfo: ${err.message}`);
}

console.log('pages', pages);
for (const issue of lint) console.log('  lint:', issue);
process.exitCode = pages === 1 && lint.length === 0 ? 0 : 1;
