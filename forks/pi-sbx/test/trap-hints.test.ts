import { describe, expect, it } from "vitest";
import { buildCredentialHint, buildTrapHint, findDeniedPaths, withTrapHint } from "../src/trap-hints.ts";

describe("findDeniedPaths", () => {
	it("finds paths from common denial messages", () => {
		expect(findDeniedPaths("touch: /Users/a/.gradle/x: Operation not permitted")).toEqual(["/Users/a/.gradle/x"]);
		expect(findDeniedPaths("mkdir: /opt/tool/logs: Permission denied")).toEqual(["/opt/tool/logs"]);
		expect(findDeniedPaths("open: '/Users/a/Library/x': Read-only file system")).toEqual([
			"/Users/a/Library/x",
		]);
	});

	it("ignores output without a denial, relative paths, and duplicates", () => {
		expect(findDeniedPaths("hello\nworld")).toEqual([]);
		expect(findDeniedPaths("touch: relative/x: Operation not permitted")).toEqual([]);
		expect(
			findDeniedPaths(
				"touch: /a: Operation not permitted\ntouch: /a: Operation not permitted\ntouch: /b: Operation not permitted",
			),
		).toEqual(["/a", "/b"]);
	});

	it("caps the number of paths", () => {
		const output = ["/a", "/b", "/c", "/d", "/e"].map((p) => `touch: ${p}: Operation not permitted`).join("\n");
		expect(findDeniedPaths(output, 2)).toEqual(["/a", "/b"]);
	});
});

describe("buildTrapHint", () => {
	it("returns undefined when nothing was denied", () => {
		expect(buildTrapHint("ok", { cwd: "/work" })).toBeUndefined();
	});

	it("skips the scratchpad", () => {
		const output = [
			"touch: /tmp/pi-sbx-scratch-x/p: Operation not permitted",
			"touch: /Users/a/.gradle/caches: Operation not permitted",
		].join("\n");
		const onlyGradle = buildTrapHint(output, { cwd: "/work", scratchDir: "/tmp/pi-sbx-scratch-x" });
		expect(onlyGradle).toContain("/Users/a/.gradle/caches");
		expect(onlyGradle).not.toContain("pi-sbx-scratch-x");
	});

	it("names the exact target and the inline parameter", () => {
		const hint = buildTrapHint("touch: /Users/a/.gradle/x: Operation not permitted", { cwd: "/work" });
		expect(hint).toContain("/Users/a/.gradle/x");
		expect(hint).toContain('sandbox_permissions: "with_additional_permissions"');
		expect(hint).toContain("additional_permissions.file_system.write");
		expect(hint).not.toContain("request_sandbox_exception");
	});

	it("appends to a tool result without touching non-text results", () => {
		const result = { content: [{ type: "text", text: "touch: /a: Operation not permitted" }], details: { x: 1 } };
		const next = withTrapHint(result, "touch: /a: Operation not permitted", { cwd: "/work" });
		expect(next.content).toHaveLength(2);
		expect(String(next.content[1].text)).toContain("sandbox_permissions");
		expect(next.details).toEqual({ x: 1 });
		expect(withTrapHint(result, "all good", { cwd: "/work" })).toBe(result);
	});
});

describe("credential failures", () => {
  it("points at a host command exception instead of a read grant", () => {
    const output = [
      "warning: failed to load config: open /Users/u/.config/gh/config.yml: operation not permitted",
      "The sandbox denied access to \"/Users/u/.config/gh/config.yml\".",
      "fatal: could not read Username for 'https://github.com': Device not configured",
    ].join("\n");
    const hint = buildTrapHint(output, { cwd: "/work" }) ?? "";
    // The credential path is never grantable, so it is not offered as a target.
    expect(hint).not.toContain("additional_permissions.file_system.write");
    expect(hint).toContain("permanently denied credential store");
    expect(hint).toContain('sandbox_permissions: "require_escalated"');
    const credential = buildCredentialHint(output) ?? "";
    expect(credential).toContain("git pull --ff-only origin main");
    expect(credential).toContain("Do not retry it in the sandbox");
  });

  it("stays quiet for ordinary failures and ordinary denials", () => {
    expect(buildCredentialHint("error: failed to compile")).toBeUndefined();
    const ordinary = buildTrapHint("touch: /data/x: Operation not permitted", { cwd: "/work" }) ?? "";
    expect(ordinary).toContain('sandbox_permissions: "with_additional_permissions"');
    expect(ordinary).not.toContain("permanently denied");
  });
});


it("explains the broad local-binding request for adb listener denials", () => {
  const hint = buildTrapHint("F adb: could not install *smartsocket* listener: Operation not permitted", { cwd: "/project" });
  expect(hint).toContain("local_binding: true");
  expect(hint).toContain("all interfaces/ports");
  expect(hint).toContain("surviving daemons");
  expect(buildTrapHint("F adb: could not install *smartsocket* listener: Address already in use", { cwd: "/project" })).toBeUndefined();
});
