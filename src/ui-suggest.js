"use strict";

const { Notice, parseYaml, setIcon } = require("obsidian");
const { el } = require("./ui-dom");
const { builtins, files: skillFiles, readSkill } = require("./skills");
const { trusted } = require("./skill-runtime");
const { pathAllowed } = require("./notes");
const { isExcluded } = require("./privacy");

function collectPaths(app, query) {
  const q = query.toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const vault = app.vault;
  const items = [];
  const seen = new Set();

  const pushItem = (path, kind) => {
    if (!path || seen.has(path)) return;
    if (!pathAllowed(vault, path) || isExcluded(app, path)) return;
    const lower = path.toLowerCase();
    if (terms.length && !terms.every((t) => lower.includes(t))) return;
    seen.add(path);
    const name = path.split("/").pop() || path;
    const score = !q
      ? 0
      : name.toLowerCase().startsWith(q)
        ? 3
        : name.toLowerCase().includes(q)
          ? 2
          : 1;
    items.push({ kind, path, name, score });
  };

  for (const f of vault.getMarkdownFiles?.() || []) {
    pushItem(f.path, "file");
  }
  for (const f of vault.getFiles?.() || []) {
    if (f.extension?.toLowerCase() === "pdf") pushItem(f.path, "pdf");
  }
  for (const f of vault.getAllLoadedFiles?.() || []) {
    if (Array.isArray(f.children) && f.path && f.path !== "/") {
      pushItem(f.path, "folder");
    }
  }

  return items
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 12);
}

function collectSkills(app, query) {
  const q = query.toLowerCase();
  const entries = trusted(app);
  const custom = skillFiles(app.vault)
    .filter((f) => !isExcluded(app, f.path))
    .map((file) => {
      const fmName = app.metadataCache?.getFileCache?.(file)?.frontmatter?.name;
      const name =
        typeof fmName === "string" && fmName.trim()
          ? fmName.trim()
          : file.path.split("/")[1];
      const entry = entries.find((e) => e.path === file.path);
      return {
        kind: "skill",
        name,
        path: file.path,
        badge: entry ? "已开启" : "自定义",
        file,
      };
    });
  const all = [
    ...builtins.map((b) => ({
      kind: "skill",
      name: b.name,
      description: b.description,
      badge: "内置",
      builtin: b,
    })),
    ...custom,
  ];
  return all
    .filter(
      (s) =>
        !q ||
        s.name.toLowerCase().includes(q) ||
        (s.path && s.path.toLowerCase().includes(q)),
    )
    .slice(0, 12);
}

function attachSuggest(app, input, host, { onPickAttachment, onPickSkill }) {
  const popup = el(host, "div", "vm-suggest");
  popup.hidden = true;
  popup.setAttribute("role", "listbox");
  popup.onmousedown = (e) => e.preventDefault();

  let state = null;
  let activeIndex = 0;
  let forceFile = false;

  const close = () => {
    state = null;
    forceFile = false;
    popup.hidden = true;
    popup.replaceChildren();
  };

  const render = () => {
    if (!state || !state.items.length) {
      popup.hidden = true;
      popup.replaceChildren();
      return;
    }
    if (activeIndex >= state.items.length) activeIndex = 0;
    popup.replaceChildren();
    state.items.forEach((item, index) => {
      const row = el(
        popup,
        "button",
        "vm-suggest-item" + (index === activeIndex ? " is-active" : ""),
      );
      row.type = "button";
      row.setAttribute("role", "option");
      const iconName =
        item.kind === "skill"
          ? "sparkles"
          : item.kind === "folder"
            ? "folder-open"
            : "file-text";
      setIcon(el(row, "span", "vm-suggest-icon"), iconName);
      const label = el(row, "span", "vm-suggest-text");
      el(
        label,
        "span",
        "vm-suggest-name",
        item.kind === "skill" ? item.name : item.path,
      );
      const tag =
        item.kind === "skill"
          ? item.badge
          : item.kind === "pdf"
            ? "PDF"
            : item.kind === "folder"
              ? "文件夹"
              : "笔记";
      el(row, "span", "vm-suggest-tag", tag);
      row.onclick = () => void choose(index);
    });
    popup.hidden = false;
  };

  const choose = async (index) => {
    const cur = state;
    const item = cur?.items?.[index];
    if (!item) return;
    if (cur.mode === "skill") {
      if (cur.range) {
        const val = input.value;
        input.value = (
          val.slice(0, cur.range[0]) + val.slice(cur.range[1])
        ).replace(/^\s+/, "");
      }
      close();
      input.dispatchEvent(new Event("input"));
      try {
        const picked = item.builtin
          ? item.builtin
          : await readSkill(app.vault, item.file, parseYaml);
        onPickSkill?.(picked);
      } catch (e) {
        new Notice(e.message);
      }
      input.focus();
      return;
    }
    if (cur.range) {
      const val = input.value;
      const before = val.slice(0, cur.range[0]).replace(/[ \t]+$/, "");
      const after = val.slice(cur.range[1]).replace(/^[ \t]+/, "");
      input.value = before && after ? before + " " + after : before + after;
      const caret = before.length;
      input.setSelectionRange?.(caret, caret);
    }
    close();
    input.dispatchEvent(new Event("input"));
    onPickAttachment?.({ path: item.path, kind: item.kind });
    input.focus();
  };

  const evaluate = () => {
    const val = input.value;
    const pos = input.selectionStart ?? val.length;
    const before = val.slice(0, pos);

    const atMatch = before.match(/(?:^|\s)@([^\s@]{0,60})$/);
    if (atMatch) {
      forceFile = false;
      const start = before.length - atMatch[1].length - 1;
      const items = collectPaths(app, atMatch[1]);
      state = items.length ? { mode: "file", range: [start, pos], items } : null;
      activeIndex = 0;
      render();
      return;
    }

    if (forceFile) {
      const items = collectPaths(app, "");
      state = items.length ? { mode: "file", range: null, items } : null;
      activeIndex = 0;
      render();
      return;
    }

    if (pos === val.length && !/\s/.test(before)) {
      const skillMatch = before.match(/^[/\$]([^\s]*)$/u);
      if (skillMatch) {
        const items = collectSkills(app, skillMatch[1]);
        state = items.length
          ? { mode: "skill", range: [0, pos], items }
          : null;
        activeIndex = 0;
        render();
        return;
      }
    }

    close();
  };

  const onKeyDown = (e) => {
    if (popup.hidden || !state?.items?.length) return false;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % state.items.length;
      render();
      return true;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      activeIndex = (activeIndex - 1 + state.items.length) % state.items.length;
      render();
      return true;
    }
    if (
      (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.isComposing) ||
      e.key === "Tab"
    ) {
      e.preventDefault();
      void choose(activeIndex);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return true;
    }
    return false;
  };

  const onDocPointer = (e) => {
    if (!host.contains(e.target)) close();
  };
  host.ownerDocument.addEventListener("pointerdown", onDocPointer);

  return {
    evaluate,
    onKeyDown,
    close,
    openFilePicker() {
      if (!popup.hidden && state?.mode === "file" && !state?.range) {
        close();
        return;
      }
      forceFile = true;
      evaluate();
      input.focus();
    },
    destroy() {
      close();
      host.ownerDocument.removeEventListener("pointerdown", onDocPointer);
    },
  };
}

module.exports = { attachSuggest };
