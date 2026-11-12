// Reproducible dependency patch. Plans admit only the pinned upstream bytes or
// our exact result. Apply rechecks every input before replacing any package file;
// atomic replacement never mutates a pnpm-store hardlink in place.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const digest = value => createHash('sha256').update(value).digest('hex');
function readFile(file) {
  if (!fs.lstatSync(file).isFile()) throw new Error(`runtime patch refuses non-regular file: ${file}`);
  return fs.readFileSync(file, 'utf8');
}
function targetFile(root, relative) {
  if (!/^dist\/sandbox\/[a-z-]+\.js$/.test(relative)) throw new Error(`invalid runtime patch path: ${relative}`);
  const file = path.join(root, relative);
  for (let parent = path.dirname(file); parent !== root; parent = path.dirname(parent)) {
    if (!fs.lstatSync(parent).isDirectory()) throw new Error(`runtime patch refuses linked directory: ${parent}`);
  }
  return file;
}

export function readRuntimePatch(patchFile) {
  const bytes = readFile(patchFile);
  const patch = JSON.parse(bytes);
  if (patch.package !== '@anthropic-ai/sandbox-runtime' || patch.version !== '0.0.74' ||
      !Array.isArray(patch.files) || patch.files.length !== 2 || new Set(patch.files.map(f => f.path)).size !== 2) {
    throw new Error('unsupported runtime patch manifest');
  }
  for (const entry of patch.files) {
    if (!/^dist\/sandbox\/(macos|linux)-sandbox-utils\.js$/.test(entry.path) ||
        !/^[a-f0-9]{64}$/.test(entry.originalSha256) || !/^[a-f0-9]{64}$/.test(entry.patchedSha256) ||
        !Array.isArray(entry.replacements) || !entry.replacements.length ||
        entry.replacements.some(edit => typeof edit.before !== 'string' || !edit.before || typeof edit.after !== 'string')) {
      throw new Error('invalid runtime patch entry');
    }
  }
  return { bytes, patch };
}

export function resolveRuntimeRoot(consumerManifest) {
  return fs.realpathSync(path.dirname(createRequire(consumerManifest).resolve('@anthropic-ai/sandbox-runtime/package.json')));
}

export function planRuntimePatch({ patchFile, runtimeRoot }) {
  const { bytes: patchBytes, patch } = readRuntimePatch(patchFile);
  const root = fs.realpathSync(runtimeRoot);
  const manifestFile = path.join(root, 'package.json');
  const manifestBytes = readFile(manifestFile), manifest = JSON.parse(manifestBytes);
  if (manifest.name !== patch.package || manifest.version !== patch.version) throw new Error('runtime patch package/version mismatch');
  const files = patch.files.map(entry => {
    const file = targetFile(root, entry.path), original = readFile(file), hash = digest(original);
    if (hash === entry.patchedSha256) return { file, original, result: original };
    if (hash !== entry.originalSha256) throw new Error(`runtime patch refuses unknown bytes: ${entry.path}`);
    let result = original;
    for (const edit of entry.replacements) {
      if (result.split(edit.before).length !== 2) throw new Error(`runtime patch selector is not unique: ${entry.path}`);
      result = result.replace(edit.before, edit.after);
    }
    if (digest(result) !== entry.patchedSha256) throw new Error(`runtime patch result digest mismatch: ${entry.path}`);
    return { file, original, result };
  });
  const assertCurrent = () => {
    if (readFile(patchFile) !== patchBytes || readFile(manifestFile) !== manifestBytes || fs.realpathSync(runtimeRoot) !== root) {
      throw new Error('runtime patch inputs changed after planning');
    }
    for (const entry of files) {
      targetFile(root, path.relative(root, entry.file));
      if (readFile(entry.file) !== entry.original) throw new Error('runtime patch target changed after planning');
    }
  };
  return {
    assertCurrent,
    apply() {
      assertCurrent();
      for (const entry of files) {
        if (entry.result === entry.original) continue;
        const temporary = `${entry.file}.adripi-${process.pid}.tmp`;
        let fd, created = false;
        try {
          fd = fs.openSync(temporary, 'wx', fs.statSync(entry.file).mode & 0o777); created = true;
          fs.writeFileSync(fd, entry.result);
          fs.closeSync(fd); fd = undefined;
          fs.renameSync(temporary, entry.file);
        } finally {
          if (fd !== undefined) fs.closeSync(fd);
          // Never unlink a pre-existing file when exclusive creation failed.
          if (created) fs.rmSync(temporary, { force: true });
        }
      }
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [patchFile, runtimeRoot] = process.argv.slice(2);
  if (!patchFile || !runtimeRoot) throw new Error('usage: node scripts/runtime-patch.mjs <patch.json> <runtime-package-root>');
  planRuntimePatch({ patchFile, runtimeRoot }).apply();
}
