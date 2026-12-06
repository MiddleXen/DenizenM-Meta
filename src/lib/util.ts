import { fixKeyboardLayout } from "./keyboard-layout";

export const HEADER_LINE = "DenizenM Meta Documentation";

export function escapeForHTML(text: string): string {
  if (!text) return "";
  let res = text
    .replace(/\0/g, " ")
    .replace(/\t/g, "    ")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "");
  res = res
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return res;
}

export function escapeHtmlAttr(text: string): string {
  return escapeForHTML(text)
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function urlSafe(input: string): string {
  if (!input) return "";
  return input
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E")
    .replace(/"/g, "%22")
    .replace(/'/g, "%27");
}

export function escapeQuickSimple(content: string): string {
  return escapeForHTML(content).replace(/\n/g, "\n<br>");
}

export function cleanTag(text: string): string {
  if (!text) return "";
  let cleaned = "";
  let bracketDepth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "<" || c === ">") {
      continue;
    }
    if (c === "[") {
      bracketDepth++;
      continue;
    }
    if (c === "]") {
      if (bracketDepth > 0) bracketDepth--;
      continue;
    }
    if (bracketDepth > 0) {
      continue;
    }
    cleaned += c;
  }
  return cleaned;
}

/**
 * Replaces Denizen `<@link <type> <target>>` markup with `<target>` in plain text,
 * correctly handling nested angle brackets such as `<@link tag <PlayerTag.location>>`.
 */
export function stripMetaLinksToText(raw: string): string {
  if (!raw || !raw.includes("<@link")) return raw;
  let out = "";
  let cursor = 0;
  while (cursor < raw.length) {
    const start = raw.indexOf("<@link", cursor);
    if (start === -1) {
      out += raw.slice(cursor);
      break;
    }
    out += raw.slice(cursor, start);
    let depth = 0;
    let end = -1;
    for (let i = start + 1; i < raw.length; i++) {
      if (raw[i] === "<") depth++;
      else if (raw[i] === ">") {
        if (depth === 0) {
          end = i;
          break;
        }
        depth--;
      }
    }
    if (end === -1) {
      out += raw.slice(start);
      break;
    }
    const inner = raw.slice(start + "<@link".length, end).trim();
    const spaceIdx = inner.search(/\s/);
    out += spaceIdx === -1 ? inner : inner.slice(spaceIdx + 1).trim();
    cursor = end + 1;
  }
  return out;
}

export function normalizeID(id: string | null | undefined): string | null {
  if (!id) return null;
  // Typed with the Russian layout by mistake ("ыше" -> "sit"): the meta has no Cyrillic text to match.
  return fixKeyboardLayout(id).toLowerCase();
}

export function fixID(id: string | null | undefined): string | null {
  if (!id) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    decoded = id;
  }
  return normalizeID(decoded.replace(/%2f/gi, "/"));
}
