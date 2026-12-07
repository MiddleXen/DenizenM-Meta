import { fixKeyboardLayout } from "./keyboard-layout";

export const HEADER_LINE = "DenizenM Meta Documentation";

/** Own-property lookup that never resolves Object.prototype keys like `constructor` or `__proto__`. */
export function ownGet<T>(record: Record<string, T> | null | undefined, key: string): T | undefined {
  if (!record || !Object.prototype.hasOwnProperty.call(record, key)) return undefined;
  return record[key];
}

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
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E")
    .replace(/"/g, "%22")
    .replace(/'/g, "%27")
    .replace(/`/g, "%60")
    .replace(/\s+/g, "%20");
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

export function encodePathSegment(segment: string): string {
  // WHATWG URL parsers collapse bare `.` / `..` AND single-encoded `%2E` / `%2E%2E` as dot-segments.
  // Double-encoding survives URL resolution and is decoded cleanly by `fixID` and `decodePathSegment`.
  if (segment === ".") return "%252E";
  if (segment === "..") return "%252E%252E";
  return encodeURIComponent(segment);
}

export function decodePathSegment(segment: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return segment;
  }
  const low = decoded.toLowerCase();
  if (low === "%2e") return ".";
  if (low === "%2e%2e") return "..";
  return decoded;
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
