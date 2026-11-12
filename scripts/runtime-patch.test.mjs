import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { planRuntimePatch, readRuntimePatch } from './runtime-patch.mjs';
import { runForkCommand } from './deploy-fork.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-patch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtimeRoot = path.join(root, 'npm/node_modules/@anthropic-ai/sandbox-runtime');
  fs.mkdirSync(path.join(runtimeRoot, 'dist/sandbox'), { recursive: true });
  fs.writeFileSync(path.join(runtimeRoot, 'package.json'), JSON.stringify({ name: '@anthropic-ai/sandbox-runtime', version: '0.0.74' }));
  const files = ['macos', 'linux'].map(platform => ({ path: `dist/sandbox/${platform}-sandbox-utils.js`,
    originalSha256: hash('original'), patchedSha256: hash('patched'), replacements: [{ before: 'original', after: 'patched' }] }));
  for (const entry of files) fs.writeFileSync(path.join(runtimeRoot, entry.path), 'original');
  const patchFile = path.join(root, 'patch.json');
  fs.writeFileSync(patchFile, JSON.stringify({ package: '@anthropic-ai/sandbox-runtime', version: '0.0.74', files }));
  return { root, runtimeRoot, patchFile, files, plan: () => planRuntimePatch({ patchFile, runtimeRoot }) };
}

test('runtime patch is idempotent and replaces hardlinks without altering the shared inode', t => {
  const f = fixture(t), first = path.join(f.runtimeRoot, f.files[0].path), shared = path.join(f.root, 'shared');
  fs.linkSync(first, shared);
  f.plan().apply(); f.plan().apply();
  assert.equal(fs.readFileSync(first, 'utf8'), 'patched');
  assert.equal(fs.readFileSync(shared, 'utf8'), 'original');
});

test('unknown bytes or version skew refuse before any target changes', t => {
  const f = fixture(t), first = path.join(f.runtimeRoot, f.files[0].path), last = path.join(f.runtimeRoot, f.files[1].path);
  fs.writeFileSync(last, 'tampered');
  assert.throws(f.plan, /unknown bytes/);
  assert.equal(fs.readFileSync(first, 'utf8'), 'original');
  fs.writeFileSync(last, 'original');
  fs.writeFileSync(path.join(f.runtimeRoot, 'package.json'), '{"name":"@anthropic-ai/sandbox-runtime","version":"0.0.75"}');
  assert.throws(f.plan, /version mismatch/);
});

for (const changed of ['patch', 'target', 'package']) test(`runtime patch rechecks changed ${changed} at apply`, t => {
  const f = fixture(t), plan = f.plan();
  const file = changed === 'patch' ? f.patchFile : changed === 'package' ? path.join(f.runtimeRoot, 'package.json') : path.join(f.runtimeRoot, f.files[1].path);
  fs.appendFileSync(file, ' ');
  assert.throws(() => plan.apply(), /changed after planning/);
  assert.equal(fs.readFileSync(path.join(f.runtimeRoot, f.files[0].path), 'utf8'), 'original');
});

for (const linked of ['file', 'directory', 'patch']) test(`runtime patch refuses symlinked ${linked}`, t => {
  const f = fixture(t);
  const file = linked === 'patch' ? f.patchFile : linked === 'directory' ? path.join(f.runtimeRoot, 'dist/sandbox') : path.join(f.runtimeRoot, f.files[0].path);
  fs.renameSync(file, `${file}.real`); fs.symlinkSync(`${file}.real`, file);
  assert.throws(f.plan, /non-regular|linked directory/);
});

test('a failed exclusive temporary-file create preserves an existing file', t => {
  const f = fixture(t), file = path.join(f.runtimeRoot, `${f.files[0].path}.adripi-${process.pid}.tmp`);
  fs.writeFileSync(file, 'existing');
  assert.throws(() => f.plan().apply(), /EEXIST/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing');
});

test('runtime admission participates in all-fork planning before any source overlay', async t => {
  const f = fixture(t), npmRoot = path.join(f.root, 'npm/node_modules');
  const fork = path.join(f.root, 'fork'), target = path.join(npmRoot, 'pi-sbx');
  fs.mkdirSync(path.join(fork, 'src'), { recursive: true }); fs.mkdirSync(path.join(target, 'src'), { recursive: true });
  for (const root of [fork, target]) fs.writeFileSync(path.join(root, 'package.json'), '{"name":"pi-sbx","version":"0.1.3"}');
  fs.writeFileSync(path.join(fork, 'src/index.ts'), 'new'); fs.writeFileSync(path.join(target, 'src/index.ts'), 'old');
  fs.copyFileSync(f.patchFile, path.join(fork, 'runtime-patch.json'));
  const forksFile = path.join(f.root, 'forks.txt'); fs.writeFileSync(forksFile, 'pi-sbx|fork|source\n');
  fs.writeFileSync(path.join(f.runtimeRoot, f.files[1].path), 'tampered');
  await assert.rejects(runForkCommand({ command: 'deploy', forksFile, npmRoot, log() {}, logError() {} }), /unknown bytes/);
  assert.equal(fs.readFileSync(path.join(target, 'src/index.ts'), 'utf8'), 'old');
  fs.writeFileSync(path.join(f.runtimeRoot, f.files[1].path), 'original');
  await runForkCommand({ command: 'deploy', forksFile, npmRoot, log() {}, logError() {} });
  assert.equal(fs.readFileSync(path.join(target, 'src/index.ts'), 'utf8'), 'new');
  for (const entry of f.files) assert.equal(fs.readFileSync(path.join(f.runtimeRoot, entry.path), 'utf8'), 'patched');
});

test('shipped runtime patch has valid paths, pins and edits without requiring installed dependencies', () => {
  readRuntimePatch(new URL('../forks/pi-sbx/runtime-patch.json', import.meta.url));
});
