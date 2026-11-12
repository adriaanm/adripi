import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// Checked against runtime-patch.json by the local Git regression test.
export const RUNTIME_GIT_POLICY_FILES: Readonly<Record<string, string>> = Object.freeze({
  "dist/sandbox/macos-sandbox-utils.js": "92c7771ae99350bdc021a881143cbb0060aa320ce6cf189890795bdd0e5f4aaf",
  "dist/sandbox/linux-sandbox-utils.js": "212dafe7f684e42fdb9521b41ea56903bd71e022257c9ad39f473fb6fbe246cd"
});

/** Refuse a source-only deploy that would still block local Git in the OS. */
export function verifyRuntimeGitPolicy(runtimeRoot?: string): void {
  const root = runtimeRoot ?? dirname(createRequire(import.meta.url).resolve("@anthropic-ai/sandbox-runtime/package.json"));
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (manifest.version !== "0.0.74" || Object.entries(RUNTIME_GIT_POLICY_FILES).some(([file, expected]) =>
    createHash("sha256").update(readFileSync(join(root, file))).digest("hex") !== expected)) {
    throw new Error("Workspace Git runtime policy is missing or changed. Deploy adripi with ./install.sh and fully restart Pi; for local fork checks run just prepare-runtime after provisioning locked dependencies.");
  }
}
