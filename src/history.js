"use strict";

const SESSION_KEY = "vaultmind.session.v1";
const MAX_ENTRIES = 24;
const MAX_BYTES = 32000;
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

function loadSession(app) {
  try {
    const raw = app?.loadLocalStorage?.(SESSION_KEY);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const entries = validEntries(raw.entries);
    if (!entries.length) return null;
    return {
      destination: typeof raw.destination === "string" ? raw.destination : "",
      messages: validMessages(raw.messages),
      entries,
      lastSkillPath: validSkillPath(raw.lastSkillPath),
    };
  } catch {
    return null;
  }
}

function saveSession(app, session) {
  if (!app?.saveLocalStorage) return;
  const lastSkillPath = validSkillPath(session?.lastSkillPath);
  const payload = {
    destination:
      typeof session?.destination === "string" ? session.destination : "",
    messages: validMessages(session?.messages),
    entries: validEntries(session?.entries),
    ...(lastSkillPath ? { lastSkillPath } : {}),
  };
  if (!payload.entries.length) {
    app.saveLocalStorage(SESSION_KEY, null);
    return;
  }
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
  app.saveLocalStorage(SESSION_KEY, payload);
}

function clearSession(app) {
  app?.saveLocalStorage?.(SESSION_KEY, null);
}

module.exports = {
  SESSION_KEY,
  loadSession,
  saveSession,
  clearSession,
};
