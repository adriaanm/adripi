/**
 * Mirrored in pi-sbx/src/shell-words.ts and pi-guardian/src/sandbox/shell-words.ts.
 * These forks install independently; keep the plain-command grammar identical.
 */
/**
 * Split a command line into shell words, rejecting syntax that could run a
 * second command. A quote may contain spaces; everything outside single quotes
 * must not expand (`$`), substitute (backticks) or redirect/chains.
 */
export function parseShellWords(command: string): { ok: true; words: string[] } | { ok: false; reason: string } {
  // LF is permitted only as literal data inside quotes, checked below.
  if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(command)) {
    return { ok: false, reason: "control characters are not allowed in a host command" };
  }
  const words: string[] = [];
  let current = "";
  let hasCurrent = false;
  let quote: "'" | '"' | undefined;
  let escaped = false;

  const push = () => {
    if (!hasCurrent) return;
    words.push(current);
    current = "";
    hasCurrent = false;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (char === "\n") {
      if (!quote || escaped) return { ok: false, reason: "unquoted newlines and line continuations are not allowed in a host command" };
      current += char;
      hasCurrent = true;
      continue;
    }
    if (escaped) {
      current += char;
      escaped = false;
      hasCurrent = true;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      // Inside double quotes, backslash preserves itself before ordinary
      // characters. Only quote/backslash/dollar/backtick/LF can be escaped.
      if (quote === '"' && !['"', "\\", "$", "`", "\n"].includes(command[index + 1] ?? "")) {
        current += char;
        hasCurrent = true;
        continue;
      }
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = undefined;
      } else {
        // Single quotes are literal; a double-quoted `$` or backtick still
        // expands or substitutes, which is another program.
        if (quote === '"' && (char === "$" || char === "`")) {
          return { ok: false, reason: "shell metacharacters are not allowed in a host-command exception" };
        }
        current += char;
      }
      hasCurrent = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      hasCurrent = true;
      continue;
    }
    // Outside quotes every one of these could chain, redirect, background,
    // substitute or expand into a different program.
    if (/[;&|<>$`*?{}()[\]#~]/.test(char)) {
      return { ok: false, reason: "shell metacharacters are not allowed in a host-command exception" };
    }
    if (/\s/.test(char)) {
      push();
      continue;
    }
    current += char;
    hasCurrent = true;
  }
  if (quote) return { ok: false, reason: "unbalanced quotes in the host-command exception" };
  if (escaped) return { ok: false, reason: "a trailing escape is not a plain command" };
  push();
  return { ok: true, words };
}

