import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { RUNTIME_GIT_POLICY_FILES, verifyRuntimeGitPolicy } from "../src/runtime-policy.ts";
import { macGetMandatoryDenyPatterns } from "../node_modules/@anthropic-ai/sandbox-runtime/dist/sandbox/macos-sandbox-utils.js";
import { loadConfig } from "../src/config.ts";
import { canRead, canWrite, canonicalizeTarget, createFilePolicy } from "../src/path-policy.ts";

it("initializes, configures and commits while retaining the credential boundary", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-git-init-"));
  try {
    const workspace = join(root, "repo"), agentDir = join(root, "agent");
    mkdirSync(workspace); mkdirSync(agentDir);
    const config = loadConfig({ cwd: workspace, agentDir, configDirName: ".pi", allowProjectConfig: false,
      globalConfig: { filesystem: { denyRead: ["~/.ssh", "~/.config/gh"], allowWrite: [workspace] } } });
    const policy = createFilePolicy({ filesystem: config.runtime.filesystem,
      mandatoryDenyRead: config.hardening.denyRead, mandatoryDenyWrite: config.hardening.mandatoryDenyWrite });
    expect(config.runtime.filesystem.allowGitConfig).toBe(true);
    for (const path of ["config", "index", "HEAD", "refs/heads/main", "objects/fixture"]) {
      expect(canWrite(join(workspace, ".git", path), workspace, policy), path).toBe(true);
    }
    expect(canWrite(join(workspace, ".git/hooks/pre-commit"), workspace, policy)).toBe(true);
    expect(canWrite(join(root, "outside"), workspace, policy)).toBe(false);
    expect(canRead(canonicalizeTarget("~/.ssh/id_ed25519", workspace), workspace, policy)).toBe(false);
    expect(canRead(canonicalizeTarget("~/.config/gh/hosts.yml", workspace), workspace, policy)).toBe(false);
    expect(config.runtime.credentials?.envVars?.find(entry => entry.name === "OPENAI_API_KEY")?.mode).toBe("deny");
    const env = { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Git Fixture", "-c", "user.email=fixture@example.invalid",
      "-c", "commit.gpgsign=false", ...args], { cwd: workspace, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    // Real Git, not a nested OS sandbox. Policy assertions above cover admission.
    git("init", "-b", "main");
    expect(existsSync(join(workspace, ".git/hooks"))).toBe(true);
    git("config", "fixture.test", "workspace setting");
    expect(git("config", "--get", "fixture.test").trim()).toBe("workspace setting");
    writeFileSync(join(workspace, "note.txt"), "fixture\n");
    git("add", "note.txt");
    git("commit", "-m", "subject\n\nDetailed body.\n");
    expect(git("log", "-1", "--format=%B")).toBe("subject\n\nDetailed body.\n\n");
    expect(git("status", "--porcelain")).toBe("");
    expect(readFileSync(join(workspace, ".git/HEAD"), "utf8")).toContain("refs/heads/main");

    const clone = join(workspace, "local-clone");
    git("clone", "--quiet", workspace, clone);
    expect(existsSync(join(clone, ".git/hooks"))).toBe(true);
    expect(existsSync(join(clone, ".git/config"))).toBe(true);

    const restricted = loadConfig({ cwd: workspace, agentDir, configDirName: ".pi", allowProjectConfig: false,
      globalConfig: { filesystem: { allowGitConfig: false } } });
    expect(restricted.runtime.filesystem.allowGitConfig).toBe(false);
    expect(restricted.hardening.mandatoryDenyWrite).toContain(join(workspace, ".git/config"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});


it("loads the verified runtime patch and distinguishes writable metadata from credentials", () => {
  const patch = JSON.parse(readFileSync(new URL("../runtime-patch.json", import.meta.url), "utf8"));
  expect(RUNTIME_GIT_POLICY_FILES).toEqual(Object.fromEntries(patch.files.map((file: any) => [file.path, file.patchedSha256])));
  expect(() => verifyRuntimeGitPolicy()).not.toThrow();
  const restricted = macGetMandatoryDenyPatterns(false), ordinary = macGetMandatoryDenyPatterns(true);
  for (const suffix of ["/.git/hooks", "/.git/config", "/.gitmodules"]) {
    expect(restricted.some(path => path.endsWith(suffix))).toBe(true);
    expect(ordinary.some(path => path.includes(suffix))).toBe(false);
  }
  expect(ordinary.some(path => path.endsWith("/.gitconfig"))).toBe(true);
  expect(ordinary.some(path => path.endsWith("/.zshrc"))).toBe(true);
});


it("refuses source-only readiness with upstream runtime bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-unpatched-runtime-"));
  try {
    mkdirSync(join(root, "dist/sandbox"), { recursive: true });
    writeFileSync(join(root, "package.json"), '{"version":"0.0.74"}');
    const patch = JSON.parse(readFileSync(new URL("../runtime-patch.json", import.meta.url), "utf8"));
    for (const entry of patch.files) {
      let upstream = readFileSync(new URL(`../node_modules/@anthropic-ai/sandbox-runtime/${entry.path}`, import.meta.url), "utf8");
      for (const edit of [...entry.replacements].reverse()) upstream = upstream.replace(edit.after, edit.before);
      writeFileSync(join(root, entry.path), upstream);
    }
    expect(() => verifyRuntimeGitPolicy(root)).toThrow("Deploy adripi with ./install.sh and fully restart Pi");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
