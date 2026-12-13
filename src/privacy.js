"use strict";

const EXCLUDE_KEY = "obagent.excluded.v1";
const MEMORY_KEY = "obagent.memory.v1";
const MEMORY_PATH = "obagent-skills/MEMORY.md";
const MAX_EXCLUDED = 50;
const MAX_MEMORY_CHARS = 2000;
const SCRIPT_PATTERN =
  /(?:<%|<script\b|javascript\s*:|\x00|(?:`{3,}|~{3,})\s*(?:dataviewjs|js-engine|execute-?js)\b|`\$=)/i;

function normalizeFolder(raw) {
  if (typeof raw !== "string") return "";
  const clean = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
  if (!clean) return "";
  const parts = clean.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return "";
  return clean;
}

function normalizeList(input) {
  const raw = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/\r?\n/)
      : [];
  const seen = new Set();
  const result = [];
  for (const item of raw) {
    const clean = normalizeFolder(item);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= MAX_EXCLUDED) break;
  }
  return result;
}

function excludedFolders(app) {
  try {
    return normalizeList(app?.loadLocalStorage?.(EXCLUDE_KEY));
  } catch {
    return [];
  }
}

function saveExcludedFolders(app, input) {
  const list = normalizeList(input);
  app?.saveLocalStorage?.(EXCLUDE_KEY, list.length ? list : null);
  return list;
}

function isExcluded(app, path) {
  if (typeof path !== "string" || !path) return false;
  const dirs = excludedFolders(app);
  if (!dirs.length) return false;
  const target = path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();
  if (!target) return false;
  return dirs.some((dir) => {
    const d = dir.toLowerCase();
    return target === d || target.startsWith(d + "/");
  });
}

function memoryConfig(app) {
  try {
    const raw = app?.loadLocalStorage?.(MEMORY_KEY);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { enabled: false, hash: null, mtime: null };
    }
    return {
      enabled: raw.enabled === true,
      hash: typeof raw.hash === "string" ? raw.hash : null,
      mtime: typeof raw.mtime === "number" ? raw.mtime : null,
    };
  } catch {
    return { enabled: false, hash: null, mtime: null };
  }
}

async function memoryHash(text) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const bytes = new TextEncoder().encode(String(text || ""));
  const digest = await subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

async function readMemory(app) {
  const file = app?.vault?.getAbstractFileByPath?.(MEMORY_PATH);
  if (!file || file.extension?.toLowerCase() !== "md") {
    return { exists: false, text: "", mtime: null, hash: null };
  }
  const mtime = file.stat?.mtime ?? null;
  if ((file.stat?.size || 0) > 65536) {
    return {
      exists: true,
      text: "",
      mtime,
      hash: null,
      error: "库级规则文件超过 64 KB，请精简后再启用。",
    };
  }
  const raw = await app.vault.read(file);
  const text = String(raw || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
  const trimmed = text.trim();
  if (trimmed.length > MAX_MEMORY_CHARS) {
    return {
      exists: true,
      text,
      mtime,
      hash: null,
      error: "库级规则超过 2000 字符，请精简后再启用。",
    };
  }
  if (SCRIPT_PATTERN.test(text)) {
    return {
      exists: true,
      text,
      mtime,
      hash: null,
      error: "库级规则包含不允许的可执行脚本片段。",
    };
  }
  const hash = await memoryHash(trimmed);
  return { exists: true, text, mtime, hash };
}

async function activeMemory(app) {
  const cfg = memoryConfig(app);
  if (!cfg.enabled) return { text: "", stale: false };
  const res = await readMemory(app);
  if (!res.exists || !res.text.trim()) return { text: "", stale: false };
  if (res.error) return { text: "", stale: true, reason: res.error };
  if (
    cfg.mtime !== res.mtime ||
    (res.hash && cfg.hash && res.hash !== cfg.hash)
  ) {
    return {
      text: "",
      stale: true,
      reason: "MEMORY.md 已在外部变更，请在设置中确认后继续生效。",
    };
  }
  return { text: res.text.trim(), stale: false };
}

async function saveMemory(app, text, enabled = true) {
  const clean = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (clean.length > MAX_MEMORY_CHARS) {
    throw Error("库级规则最多 2000 字符。");
  }
  if (SCRIPT_PATTERN.test(clean)) {
    throw Error("请勿在库级规则中加入可执行脚本。");
  }
  if (!clean) {
    const prev = memoryConfig(app);
    app?.saveLocalStorage?.(MEMORY_KEY, { ...prev, enabled: false });
    return { path: MEMORY_PATH, enabled: false, hash: null, mtime: null };
  }
  const vault = app.vault;
  const dir = "obagent-skills";
  if (!vault.getAbstractFileByPath(dir)) await vault.createFolder(dir);
  const existing = vault.getAbstractFileByPath(MEMORY_PATH);
  const nextText = clean + "\n";
  if (existing) {
    await vault.process(existing, () => nextText);
  } else {
    await vault.create(MEMORY_PATH, nextText);
  }
  const savedFile = vault.getAbstractFileByPath(MEMORY_PATH);
  const mtime = savedFile?.stat?.mtime ?? null;
  const hash = await memoryHash(clean);
  app?.saveLocalStorage?.(MEMORY_KEY, {
    enabled: Boolean(enabled),
    hash,
    mtime,
  });
  return { path: MEMORY_PATH, enabled: Boolean(enabled), hash, mtime };
}

async function setMemoryEnabled(app, enabled) {
  if (!enabled) {
    const prev = memoryConfig(app);
    const next = { ...prev, enabled: false };
    app?.saveLocalStorage?.(MEMORY_KEY, next);
    return next;
  }
  const res = await readMemory(app);
  if (!res.exists || !res.text.trim()) {
    throw Error("请先填写并保存库级规则内容。");
  }
  if (res.error) throw Error(res.error);
  const next = { enabled: true, hash: res.hash, mtime: res.mtime };
  app?.saveLocalStorage?.(MEMORY_KEY, next);
  return next;
}

module.exports = {
  EXCLUDE_KEY,
  MEMORY_KEY,
  MEMORY_PATH,
  MAX_MEMORY_CHARS,
  normalizeFolder,
  excludedFolders,
  saveExcludedFolders,
  isExcluded,
  memoryConfig,
  memoryHash,
  readMemory,
  activeMemory,
  saveMemory,
  setMemoryEnabled,
};
