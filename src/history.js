"use strict";

const SESSION_KEY = "vaultmind.session.v1";
const SESSIONS_KEY = "obagent.sessions.v1";
const MAX_SESSIONS = 20;
const MAX_ENTRIES = 24;
const MAX_BYTES = 32000;
const MAX_TOTAL_BYTES = 160000;
const SKILL_PATH_RE = /^obagent-skills\/[^/]+\/SKILL\.md$/i;

function validSkillPath(path) {
  return typeof path === "string" && SKILL_PATH_RE.test(path) ? path : null;
}

function validMessages(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (m) =>
        m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content,
    )
    .slice(-6)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 1500) }));
}

function validEntries(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (e) =>
        e &&
        (e.role === "user" || e.role === "reply") &&
        typeof e.text === "string" &&
        e.text,
    )
    .slice(-MAX_ENTRIES)
    .map((e) => ({
      role: e.role,
      text: e.text,
      ...(e.role === "reply" && typeof e.page === "string" && e.page
        ? { page: e.page }
        : {}),
      ...(e.role === "reply" && validSkillPath(e.skillPath)
        ? { skillPath: e.skillPath }
        : {}),
    }));
}

function deriveTitle(entries, fallback = "新对话") {
  const firstUser = entries.find((e) => e.role === "user")?.text || "";
  const cleaned = firstUser
    .replace(/^◆ [^\n]*\n?/, "")
    .replace(/^[^\n]*\n(?=请求：|$)/, "");
  const line = (cleaned.split(/\r?\n/).find((l) => l.trim()) || "").trim();
  if (!line) return fallback;
  return line.length > 28 ? line.slice(0, 28) + "…" : line;
}

function newId() {
  return (
    "s-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7)
  );
}

function trimSessionPayload(raw) {
  const entries = validEntries(raw?.entries);
  if (!entries.length) return null;
  const lastSkillPath = validSkillPath(raw?.lastSkillPath);
  const payload = {
    destination: typeof raw?.destination === "string" ? raw.destination : "",
    messages: validMessages(raw?.messages),
    entries,
    ...(lastSkillPath ? { lastSkillPath } : {}),
  };
  while (
    payload.entries.length > 1 &&
    JSON.stringify(payload).length > MAX_BYTES
  ) {
    payload.entries.shift();
  }
  if (JSON.stringify(payload).length > MAX_BYTES) {
    payload.messages = [];
    while (
      payload.entries.length > 1 &&
      JSON.stringify(payload).length > MAX_BYTES
    ) {
      payload.entries.shift();
    }
    if (JSON.stringify(payload).length > MAX_BYTES) {
      payload.entries[0].text = payload.entries[0].text.slice(0, 4000);
    }
  }
  return payload;
}

function normalizeRecord(raw) {
  const trimmed = trimSessionPayload(raw);
  if (!trimmed) return null;
  return {
    id: typeof raw?.id === "string" && raw.id ? raw.id : newId(),
    title:
      typeof raw?.title === "string" && raw.title.trim()
        ? raw.title.trim().slice(0, 40)
        : deriveTitle(trimmed.entries),
    updatedAt:
      typeof raw?.updatedAt === "number" && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : Date.now(),
    ...trimmed,
  };
}

function loadStore(app) {
  try {
    const rawStore = app?.loadLocalStorage?.(SESSIONS_KEY);
    if (
      rawStore &&
      typeof rawStore === "object" &&
      !Array.isArray(rawStore) &&
      Array.isArray(rawStore.sessions)
    ) {
      const sessions = rawStore.sessions
        .map(normalizeRecord)
        .filter(Boolean)
        .slice(0, MAX_SESSIONS);
      const activeId =
        typeof rawStore.activeId === "string" &&
        sessions.some((s) => s.id === rawStore.activeId)
          ? rawStore.activeId
          : null;
      return { activeId, sessions };
    }
    const legacy = app?.loadLocalStorage?.(SESSION_KEY);
    if (legacy && typeof legacy === "object" && !Array.isArray(legacy)) {
      const rec = normalizeRecord(legacy);
      if (rec) return { activeId: rec.id, sessions: [rec] };
    }
  } catch {}
  return { activeId: null, sessions: [] };
}

function writeStore(app, store) {
  if (!app?.saveLocalStorage) return;
  const sessions = store.sessions.slice(0, MAX_SESSIONS);
  const payload = {
    activeId:
      store.activeId && sessions.some((s) => s.id === store.activeId)
        ? store.activeId
        : null,
    sessions,
  };
  while (
    payload.sessions.length > 1 &&
    JSON.stringify(payload).length > MAX_TOTAL_BYTES
  ) {
    const idx = payload.sessions.findLastIndex(
      (s) => s.id !== payload.activeId,
    );
    if (idx < 0) break;
    payload.sessions.splice(idx, 1);
  }
  app.saveLocalStorage(
    SESSIONS_KEY,
    payload.sessions.length || payload.activeId ? payload : null,
  );
  const active = payload.activeId
    ? payload.sessions.find((s) => s.id === payload.activeId)
    : null;
  if (!active) {
    app.saveLocalStorage(SESSION_KEY, null);
  } else {
    const mirror = trimSessionPayload(active);
    app.saveLocalStorage(SESSION_KEY, mirror);
  }
}

function loadSession(app) {
  try {
    const store = loadStore(app);
    if (!store.activeId) return null;
    const active = store.sessions.find((s) => s.id === store.activeId);
    if (!active) return null;
    return {
      id: active.id,
      title: active.title,
      updatedAt: active.updatedAt,
      destination: active.destination,
      messages: active.messages,
      entries: active.entries,
      lastSkillPath: active.lastSkillPath || null,
    };
  } catch {
    return null;
  }
}

function saveSession(app, session) {
  if (!app?.saveLocalStorage) return null;
  const store = loadStore(app);
  const targetId =
    (typeof session?.id === "string" && session.id) || store.activeId || newId();
  const trimmed = trimSessionPayload(session);
  const rest = store.sessions.filter((s) => s.id !== targetId);
  if (!trimmed) {
    writeStore(app, { activeId: null, sessions: rest });
    return null;
  }
  const prev = store.sessions.find((s) => s.id === targetId);
  const record = {
    id: targetId,
    title:
      typeof session?.title === "string" && session.title.trim()
        ? session.title.trim().slice(0, 40)
        : deriveTitle(trimmed.entries, prev?.title || "新对话"),
    updatedAt: Date.now(),
    ...trimmed,
  };
  writeStore(app, {
    activeId: record.id,
    sessions: [record, ...rest].slice(0, MAX_SESSIONS),
  });
  return record.id;
}

function clearSession(app) {
  if (!app?.saveLocalStorage) return;
  const store = loadStore(app);
  const rest = store.activeId
    ? store.sessions.filter((s) => s.id !== store.activeId)
    : store.sessions;
  writeStore(app, { activeId: null, sessions: rest });
  app.saveLocalStorage(SESSION_KEY, null);
}

function startNewSession(app) {
  if (!app?.saveLocalStorage) return;
  const store = loadStore(app);
  writeStore(app, { activeId: null, sessions: store.sessions });
}

function listSessions(app) {
  const store = loadStore(app);
  return store.sessions
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((s) => ({
      id: s.id,
      title: s.title,
      updatedAt: s.updatedAt,
      count: s.entries.length,
      active: s.id === store.activeId,
    }));
}

function switchSession(app, id) {
  const store = loadStore(app);
  const target = store.sessions.find((s) => s.id === id);
  if (!target) return null;
  writeStore(app, { activeId: target.id, sessions: store.sessions });
  return loadSession(app);
}

function deleteSession(app, id) {
  const store = loadStore(app);
  const remaining = store.sessions.filter((s) => s.id !== id);
  const nextActive =
    store.activeId === id ? remaining[0]?.id || null : store.activeId;
  writeStore(app, { activeId: nextActive, sessions: remaining });
  return loadSession(app);
}

function formatSessionMarkdown(entries, title = "obagent 对话记录") {
  const lines = ["# " + (title || "obagent 对话记录"), ""];
  for (const item of entries || []) {
    if (!item?.text) continue;
    lines.push(item.role === "user" ? "## 提问" : "## 回复", "", item.text, "");
  }
  return lines.join("\n").trimEnd() + "\n";
}

module.exports = {
  SESSION_KEY,
  SESSIONS_KEY,
  loadSession,
  saveSession,
  clearSession,
  startNewSession,
  listSessions,
  switchSession,
  deleteSession,
  formatSessionMarkdown,
};
