import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { matchesAny, matchGlob } from "./globs.ts";
import { type CredentialMode, GistSyncError, type RootConfig, type SyncConfig, type SyncState } from "./types.ts";

export const CONFIG_FILE = "gist-sync.json";
export const STATE_FILE = "gist-sync.state.json";
export const BACKUP_DIR = "gist-sync-backups";

export const DEFAULT_INCLUDE: readonly string[] = Object.freeze([
  "settings.json",
  "keybindings.json",
  "mcp.json",
  "models.json",
  "AGENTS.md",
  "AGENTS.override.md",
  "AGENTS.MD",
  "CLAUDE.md",
  "CLAUDE.MD",
  "SYSTEM.md",
  "APPEND_SYSTEM.md",
  "extensions/**",
  "skills/**",
  "prompts/**",
  "themes/**",
  "agents/**",
  "bin/**",
  // helpers that extensions import with a relative path such as ../lib/x.ts
  "lib/**",
  // third-party extension config such as mcp-adapter.json
  "*.json",
  "*.md",
  // per-extension settings such as mf-plan/settings.json
  "*/settings.json",
]);

// Junk that is never worth syncing from any directory; applies to every root on top of its own exclude.
export const PORTABLE_EXCLUDE: readonly string[] = Object.freeze([
  "**/node_modules/**",
  "**/.git/**",
  "**/.DS_Store",
  "**/*.bak",
  "**/*.bak-*",
  "**/*.log",
  "**/*.jsonl",
  "**/*.tmp",
  "**/__pycache__/**",
  "**/.ruff_cache/**",
]);

/** Two sync tools on one machine fight over the same files. */
export const DEFAULT_BLOCKED_PACKAGES: readonly string[] = Object.freeze(["npm:@narumitw/pi-sync"]);

export const DEFAULT_EXCLUDE: readonly string[] = Object.freeze([
  ...PORTABLE_EXCLUDE,
  "*-cache.json",
  "*-store.json",
  // Pi downloads these per platform
  "bin/fd",
  "bin/rg",
  "bin/fd.exe",
  "bin/rg.exe",
  // per-machine state
  "**/last-seen-version.json",
  "**/changelog-state.json",
  "sessions/**",
  "subagents/**",
  "checkpoints/**",
  "jobs/**",
  "tmp/**",
  "npm/**",
  "git/**",
  "memory-archive/**",
  // extension runtime data
  "ayu/**",
  "pi-herdsman/**",
  "missions/**",
  "pi-warden/**",
  "pi-sync/**",
  "pi-cache-optimizer-stats.d/**",
  "pi-pretty/**",
  "memory/recovery/**",
  "memory/daily/**",
]);

// Matched case-insensitively at any depth: extensions keep tokens in nested dirs, and macOS ignores case.
export const CREDENTIAL_GLOBS: readonly string[] = Object.freeze([
  "**/auth.json",
  "**/*-auth.json",
  "**/oauth.json",
  "**/*credentials*.json",
  "**/*token*.json",
  "**/.env",
  "**/.env.*",
  // common credential stores a root under ~ or ~/.config can reach
  "**/.netrc",
  "**/_netrc",
  "**/.pgpass",
  "**/.npmrc",
  "**/.pypirc",
  "**/.git-credentials",
  "**/{.,}docker/config.json",
  "**/{.,}kube/config",
  "**/*.{pem,key,p12,pfx}",
  "**/id_{rsa,dsa,ecdsa,ed25519}*",
  "**/gh/hosts.yml",
]);

export function isCredentialPath(path: string): boolean {
  return matchesAny(CREDENTIAL_GLOBS, path.toLowerCase());
}

// macOS and Windows disks usually ignore case, so `bin/RG` there is the file `bin/rg`.
export const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";

/** Exclude match; folds case where the disk does, so a case variant cannot slip past an exclude. */
export function isExcludedBy(globs: readonly string[], path: string, fold: boolean = CASE_INSENSITIVE_FS): boolean {
  if (!fold) return matchesAny(globs, path);
  const lower = path.toLowerCase();
  return globs.some((g) => matchGlob(g.toLowerCase(), lower));
}

// Pi's own per-machine files: trust grants name absolute project paths, so a synced one would widen trust.
const NEVER_SYNCED_TOP_LEVEL: ReadonlySet<string> = new Set(["trust.json", "oauth.json", "crashes.json"]);

/** Paths no config can opt into, in either direction. Lowercased because macOS and Windows ignore case. */
export function isAlwaysExcluded(path: string): boolean {
  const lower = path.toLowerCase();
  if (lower === CONFIG_FILE || lower === STATE_FILE || NEVER_SYNCED_TOP_LEVEL.has(lower)) return true;
  if (lower === BACKUP_DIR || lower.startsWith(`${BACKUP_DIR}/`)) return true;
  return lower.split("/").some((seg) => seg === ".git" || seg === "node_modules");
}

const DEFAULT_MAX_FILE_BYTES = 1048576;

// Same rule as Pi's own getAgentDir so both always point at one directory.
export function resolveAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME || env.USERPROFILE || homedir();
  const override = env.PI_CODING_AGENT_DIR;
  if (override) {
    if (override === "~") return home;
    if (override.startsWith("~/") || (process.platform === "win32" && override.startsWith("~\\"))) {
      return join(home, override.slice(2));
    }
    return override;
  }
  return join(home, ".pi", "agent");
}

export function defaultConfig(): SyncConfig {
  return {
    roots: {},
    include: [...DEFAULT_INCLUDE],
    exclude: [...DEFAULT_EXCLUDE],
    homeExclude: [],
    blockedPackages: [...DEFAULT_BLOCKED_PACKAGES],
    credentials: "skip",
    maxFileBytes: DEFAULT_MAX_FILE_BYTES,
    checkOnStart: false,
  };
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNotFound(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

// A malformed entry is dropped; the name is checked later by resolveRoots so `roots` can report it.
function parseRoots(raw: unknown): Record<string, RootConfig> {
  if (!isRecord(raw)) return {};
  const out: [string, RootConfig][] = [];
  for (const [name, entry] of Object.entries(raw)) {
    if (!isRecord(entry) || typeof entry.dir !== "string" || !isStringArray(entry.include)) continue;
    if (entry.exclude !== undefined && !isStringArray(entry.exclude)) continue;
    out.push([name, { dir: entry.dir, include: [...entry.include], exclude: entry.exclude ? [...entry.exclude] : [] }]);
  }
  // fromEntries defines own properties, so a `__proto__` name stays data and fails ROOT_NAME later
  return Object.fromEntries(out);
}

// A config or state that cannot be read must stop the run, not read as empty: a missing `gistId` makes the
// next `init` create a second gist, `roots add` overwrite the file with defaults, and a lost base turn every
// file into a conflict. The error names the file; nothing is rewritten. ENOENT is a normal first run.
function badFile(name: string, path: string, why: string, cause?: unknown): GistSyncError {
  return new GistSyncError("BAD_CONFIG", `${name} ${why}. Fix or delete ${path}; nothing was changed.`, { cause });
}

async function readJsonObject(agentDir: string, name: string): Promise<Record<string, unknown> | undefined> {
  const path = join(agentDir, name);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if (isNotFound(err)) return undefined;
    // EACCES, EISDIR and the like: the file exists, so it must not read as a first run either.
    throw badFile(name, path, `cannot be read (${(err as NodeJS.ErrnoException).code ?? "read error"})`, err);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw badFile(name, path, "is not valid JSON", err);
  }
  if (!isRecord(raw)) throw badFile(name, path, "must hold a JSON object");
  return raw;
}

export async function loadConfig(agentDir: string): Promise<SyncConfig> {
  const cfg = defaultConfig();
  const raw = await readJsonObject(agentDir, CONFIG_FILE);
  if (!raw) return cfg;

  if (raw.gistId !== undefined) {
    // Dropping a wrong-typed id would unlink the gist, and the next init would create a second one.
    if (typeof raw.gistId !== "string" || raw.gistId.length === 0) {
      throw badFile(CONFIG_FILE, join(agentDir, CONFIG_FILE), "has an invalid gistId");
    }
    cfg.gistId = raw.gistId;
  }
  cfg.roots = parseRoots(raw.roots);
  if (isStringArray(raw.include)) cfg.include = raw.include;
  if (isStringArray(raw.exclude)) cfg.exclude = raw.exclude;
  if (isStringArray(raw.homeExclude)) cfg.homeExclude = raw.homeExclude;
  if (isStringArray(raw.blockedPackages)) cfg.blockedPackages = raw.blockedPackages;
  if (raw.credentials === "skip" || raw.credentials === "encrypt") {
    cfg.credentials = raw.credentials as CredentialMode;
  }
  if (typeof raw.maxFileBytes === "number" && Number.isFinite(raw.maxFileBytes) && raw.maxFileBytes > 0) {
    cfg.maxFileBytes = Math.floor(raw.maxFileBytes);
  }
  if (typeof raw.checkOnStart === "boolean") cfg.checkOnStart = raw.checkOnStart;
  return cfg;
}

// Temp file in the same dir so rename is atomic; 0600 because state and config name the gist.
async function writeAtomic(agentDir: string, name: string, text: string): Promise<void> {
  await mkdir(agentDir, { recursive: true });
  const tmp = join(agentDir, `.${name}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const fh = await open(tmp, "wx", 0o600);
    try {
      await fh.writeFile(text, "utf8");
      await fh.chmod(0o600);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, join(agentDir, name));
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function saveConfig(agentDir: string, cfg: SyncConfig): Promise<void> {
  // Whitelist fields so stray properties never reach disk
  const roots = Object.fromEntries(
    Object.entries(cfg.roots ?? {}).map(([name, r]) => [name, { dir: r.dir, include: r.include, exclude: r.exclude ?? [] }]),
  );
  const out: SyncConfig = {
    roots,
    include: cfg.include,
    exclude: cfg.exclude,
    homeExclude: cfg.homeExclude,
    blockedPackages: cfg.blockedPackages,
    credentials: cfg.credentials,
    maxFileBytes: cfg.maxFileBytes,
    checkOnStart: cfg.checkOnStart,
  };
  if (cfg.gistId !== undefined) out.gistId = cfg.gistId;
  await writeAtomic(agentDir, CONFIG_FILE, `${JSON.stringify(out, null, 2)}\n`);
}

export async function loadState(agentDir: string): Promise<SyncState | undefined> {
  const raw = await readJsonObject(agentDir, STATE_FILE);
  if (!raw) return undefined;
  const { gistId, revision, files, syncedAt, signed } = raw;
  const bad = (why: string): GistSyncError => badFile(STATE_FILE, join(agentDir, STATE_FILE), why);
  if (typeof gistId !== "string" || gistId.length === 0) throw bad("has no gistId");
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 0) throw bad("has an invalid revision");
  if (typeof syncedAt !== "string") throw bad("has an invalid syncedAt");
  if (!isRecord(files) || !Object.values(files).every((digest) => typeof digest === "string")) throw bad("has an invalid files map");
  // fromEntries defines own properties, so a `__proto__` key cannot rewrite the prototype
  const state: SyncState = { gistId, revision, files: Object.fromEntries(Object.entries(files)) as Record<string, string>, syncedAt };
  if (signed === true) state.signed = true;
  return state;
}

export async function saveState(agentDir: string, st: SyncState): Promise<void> {
  const out: SyncState = { gistId: st.gistId, revision: st.revision, files: st.files, syncedAt: st.syncedAt };
  if (st.signed) out.signed = true;
  await writeAtomic(agentDir, STATE_FILE, `${JSON.stringify(out, null, 2)}\n`);
}

export async function clearState(agentDir: string): Promise<void> {
  try {
    await unlink(join(agentDir, STATE_FILE));
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
}
