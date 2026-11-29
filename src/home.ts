// Text in the gist names the home dir by a token, so one gist serves machines whose homes differ.

import { decodeUtf8 } from "./codec.ts";

export const HOME_TOKEN = "{{pi-gist-sync:home}}";

const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

// Another user's or machine's home that the placeholder could not cover.
const FOREIGN_HOME = /(?<![\p{L}\p{N}_.~:-])\/(?:Users|home)\/[\p{L}\p{N}_][\p{L}\p{N}_.-]*/u;

function bytesOf(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "utf8"));
}

// POSIX homes only: a Windows home would need backslash and drive handling this does not do.
function normalized(home: string): string | undefined {
  const h = home.replace(/\/+$/, "");
  return h.startsWith("/") && h.length > 1 ? h : undefined;
}

// Not glued to a longer name on either side (any script), so `/Users/bob` never matches inside `/Users/bobby`
// or `/Users/bobé`. Before it: no name character, `:` (`C:/Users/bob`) or `/` (`//Users/bob`), except the
// third slash of `file:///`. After it, a single trailing dot is allowed: it ends a sentence far more often
// than it starts an extension. A combining mark after the name is part of it.
function homePattern(home: string): RegExp | undefined {
  const h = normalized(home);
  if (h === undefined) return undefined;
  const before = "(?<![\\p{L}\\p{N}\\p{M}_.~:-])(?:(?<=file:\\/\\/)|(?<!\\/))";
  const after = "(?![\\p{L}\\p{N}\\p{M}_-]|\\.[\\p{L}\\p{N}\\p{M}_-])";
  return new RegExp(`${before}${h.replace(REGEX_SPECIALS, "\\$&")}${after}`, "gu");
}

/** True when the home can be put behind the token (a POSIX absolute path longer than `/`). */
export function usableHome(home: string): boolean {
  return normalized(home) !== undefined;
}

/** True when the text already holds the token, so rewriting it could not be undone. */
export function hasHomeToken(bytes: Uint8Array): boolean {
  return decodeUtf8(bytes)?.includes(HOME_TOKEN) ?? false;
}

function abstractText(text: string, home: string): string {
  const re = homePattern(home);
  return re === undefined ? text : text.replace(re, () => HOME_TOKEN);
}

/** Push side: the local home becomes the token. Bytes that are not UTF-8 text come back as they are. */
export function abstractHome(bytes: Uint8Array, home: string): Uint8Array {
  const text = decodeUtf8(bytes);
  if (text === undefined) return bytes;
  const out = abstractText(text, home);
  return out === text ? bytes : bytesOf(out);
}

/**
 * Pull side: the token becomes this machine's home. Undefined when the result would not push back as the
 * same bytes (the receiving home already appears literally, the token sits inside a longer name, or the
 * home cannot hold the token), because that file would sit permanently out of sync and could corrupt the
 * next push.
 */
export function concreteHome(bytes: Uint8Array, home: string): Uint8Array | undefined {
  const text = decodeUtf8(bytes);
  if (text === undefined) return bytes;
  const h = normalized(home);
  const expanded = h !== undefined && text.includes(HOME_TOKEN) ? text.replaceAll(HOME_TOKEN, () => h) : text;
  if (abstractText(expanded, home) !== text) return undefined;
  if (h === undefined && text.includes(HOME_TOKEN)) return undefined;
  return expanded === text ? bytes : bytesOf(expanded);
}

/** True when text still names a home dir (`/Users/x`, `/home/x`) after the rewrite, so it will break elsewhere. */
export function hasForeignHome(bytes: Uint8Array): boolean {
  const text = decodeUtf8(bytes);
  return text !== undefined && FOREIGN_HOME.test(text);
}
