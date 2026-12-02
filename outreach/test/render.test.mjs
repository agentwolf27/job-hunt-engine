// The PDF renderer and build-all.sh, on a made-up pool. Run: node --test outreach/test/render.test.mjs
// Uses career-ops only for its Playwright; its fact and ATS checks are stubbed, so no CV is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const RENDER = join(root, 'outreach/resume/render.mjs');
const BUILD_ALL = join(root, 'outreach/resume/build-all.sh');
const FIXTURES = join(root, 'outreach/test/fixtures/resume');
const careerOps = resolve(process.env.CAREER_OPS_DIR || join(root, 'career-ops'));

async function whyNot() {
  let chromium;
  try { ({ chromium } = createRequire(join(careerOps, 'package.json'))('playwright')); }
  catch { return `Playwright is not installed in ${careerOps}`; }
  try { await (await chromium.launch()).close(); }
  catch { return 'Playwright\'s Chromium does not start'; }
  return spawnSync('pdfinfo', ['-v']).error ? 'pdfinfo is not on PATH' : false;
}
const skip = await whyNot();

const tmp = mkdtempSync(join(tmpdir(), 'render #1 '));  // a space and a '#', which a hand-built file:// URL breaks on
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

const render = (args, env = {}) => spawnSync('node', [RENDER, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

// A folder that stands in for career-ops: the real node_modules, and checks that always pass.
function build(name, change = () => {}) {
  const dir = join(tmp, name), co = join(dir, 'career-ops'), specs = join(dir, 'specs'), out = join(dir, 'out');
  for (const d of [co, specs, out]) mkdirSync(d, { recursive: true });
  symlinkSync(join(careerOps, 'node_modules'), join(co, 'node_modules'));
  for (const f of ['verify-cv-facts.mjs', 'verify-ats.mjs']) writeFileSync(join(co, f), '');
  const spec = JSON.parse(readFileSync(join(FIXTURES, 'specs/example.json'), 'utf8'));
  const pool = JSON.parse(readFileSync(join(FIXTURES, 'pool.json'), 'utf8'));
  change(spec, pool);
  writeFileSync(join(specs, 'example.json'), JSON.stringify(spec));
  writeFileSync(join(dir, 'pool.json'), JSON.stringify(pool));
  const env = { ...process.env, CAREER_OPS_DIR: co, RESUME_POOL: join(dir, 'pool.json'), RESUME_SPECS_DIR: specs, RESUME_OUT_DIR: out };
  return { ...spawnSync('bash', [BUILD_ALL], { encoding: 'utf8', env, timeout: 120_000 }), pdf: join(out, 'Jane_Doe_Resume_Example.pdf') };
}

test('it says what is missing and exits 2', () => {
  const html = join(tmp, 'x.html');
  writeFileSync(html, '<p>x</p>');
  const noArgs = render([]);
  assert.equal(noArgs.status, 2);
  assert.match(noArgs.stderr, /usage/);
  const noFile = render([join(tmp, 'nope.html'), join(tmp, 'x.pdf')]);
  assert.equal(noFile.status, 2);
  assert.match(noFile.stderr, /no such file/);
  const noPlaywright = render([html, join(tmp, 'x.pdf')], { CAREER_OPS_DIR: join(tmp, 'empty') });
  assert.equal(noPlaywright.status, 2);
  assert.match(noPlaywright.stderr, /Playwright is not installed in .*empty.*npm --prefix/);
});

test('the example spec builds to one clean Letter page', { skip }, () => {
  const r = build('good');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /== example\npages 1\n/);
  const info = spawnSync('pdfinfo', [r.pdf], { encoding: 'utf8' }).stdout;
  assert.match(info, /Pages:\s+1\n/);
  assert.match(info, /Page size:\s+612 x 792 pts \(letter\)/);
});

test('a bullet over two lines fails the layout lint', { skip }, () => {
  const r = build('long-bullet', spec => spec.experience[0].bullets.push('acme.long'));
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /lint: [3-9] lines: •Built a reporting pipeline/);
  assert.match(r.stdout, /GATE FAILED: layout lint \(example\)/);
});

test('a skills row that wraps fails the layout lint', { skip }, () => {
  const r = build('wrapped-skill', (_, pool) => { pool.skills_presets.general[0][1] = 'Python, TypeScript, SQL, '.repeat(8); });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /lint: wrapped header\/skill: Languages/);
});

test('a resume over one page fails the build', { skip }, () => {
  const r = build('too-long', (spec, pool) => {
    for (let i = 0; i < 70; i++) {
      pool.jobs[0].bullets[`b${i}`] = `Built example service number ${i}`;
      spec.experience[0].bullets.push(`acme.b${i}`);
    }
  });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /GATE FAILED: one page \(got [2-9]\) \(example\)/);
});
