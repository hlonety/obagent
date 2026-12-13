"use strict";

function splitLines(text) {
  return text ? String(text).replace(/\r?\n$/, "").split(/\r?\n/) : [];
}

function lcsOps(a, b, maxMatrix = 25000) {
  let start = 0;
  let tail = 0;
  const limit = Math.min(a.length, b.length);
  while (start < limit && a[start] === b[start]) start++;
  while (
    tail < limit - start &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const ops = [];
  for (let i = 0; i < start; i++) ops.push({ type: "same", text: a[i] });

  const midA = a.slice(start, a.length - tail);
  const midB = b.slice(start, b.length - tail);
  const m = midA.length;
  const n = midB.length;

  if (m === 0 && n === 0) {
    // Nothing in the middle.
  } else if (m === 0) {
    for (const text of midB) ops.push({ type: "add", text });
  } else if (n === 0) {
    for (const text of midA) ops.push({ type: "del", text });
  } else if (m * n > maxMatrix) {
    for (const text of midA) ops.push({ type: "del", text });
    for (const text of midB) ops.push({ type: "add", text });
  } else {
    const stride = n + 1;
    const dp = new Uint32Array((m + 1) * stride);
    for (let i = m - 1; i >= 0; i--) {
      const row = i * stride;
      const next = (i + 1) * stride;
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) dp[row + j] = dp[next + j + 1] + 1;
        else {
          const down = dp[next + j];
          const right = dp[row + j + 1];
          dp[row + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({ type: "same", text: midA[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
        ops.push({ type: "del", text: midA[i] });
        i++;
      } else {
        ops.push({ type: "add", text: midB[j] });
        j++;
      }
    }
    while (i < m) ops.push({ type: "del", text: midA[i++] });
    while (j < n) ops.push({ type: "add", text: midB[j++] });
  }

  for (let i = a.length - tail; i < a.length; i++) {
    ops.push({ type: "same", text: a[i] });
  }
  return ops;
}

function diffInline(oldLine, newLine) {
  const tokenRe = /[\u4e00-\u9fff]|[^\s\u4e00-\u9fff\p{P}]+|\s+|./gu;
  const a = String(oldLine || "").match(tokenRe) || [];
  const b = String(newLine || "").match(tokenRe) || [];
  const raw = lcsOps(a, b, 16000);
  const merged = [];
  for (const op of raw) {
    const prev = merged.at(-1);
    if (prev && prev.type === op.type) prev.text += op.text;
    else merged.push({ type: op.type, text: op.text });
  }
  return merged;
}

function attachInlineParts(ops) {
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type !== "del") {
      i++;
      continue;
    }
    const delStart = i;
    while (i < ops.length && ops[i].type === "del") i++;
    const addStart = i;
    while (i < ops.length && ops[i].type === "add") i++;
    const delLen = addStart - delStart;
    const addLen = i - addStart;
    if (delLen > 0 && delLen === addLen && delLen <= 20) {
      for (let k = 0; k < delLen; k++) {
        const dOp = ops[delStart + k];
        const aOp = ops[addStart + k];
        if (dOp.text.length <= 320 && aOp.text.length <= 320) {
          const parts = diffInline(dOp.text, aOp.text);
          dOp.parts = parts
            .filter((p) => p.type !== "add")
            .map((p) => ({ text: p.text, changed: p.type === "del" }));
          aOp.parts = parts
            .filter((p) => p.type !== "del")
            .map((p) => ({ text: p.text, changed: p.type === "add" }));
        }
      }
    }
  }
}

function collapseContext(ops, context = 2) {
  if (!ops.length) return [];
  const changed = ops.some((o) => o.type !== "same");
  if (!changed) return [];
  const keep = new Uint8Array(ops.length);
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type !== "same") {
      const lo = Math.max(0, i - context);
      const hi = Math.min(ops.length - 1, i + context);
      for (let k = lo; k <= hi; k++) keep[k] = 1;
    }
  }
  const rows = [];
  let i = 0;
  while (i < ops.length) {
    if (keep[i]) {
      rows.push(ops[i]);
      i++;
    } else {
      let count = 0;
      const start = i;
      while (i < ops.length && !keep[i]) {
        count++;
        i++;
      }
      if (count === 1) rows.push(ops[start]);
      else rows.push({ type: "skip", count });
    }
  }
  return rows;
}

function diffLines(oldText, newText, context = 2) {
  const ops = lcsOps(splitLines(oldText), splitLines(newText), 25000);
  attachInlineParts(ops);
  return collapseContext(ops, context);
}

function buildDiffSections(oldText, newText, splitFn) {
  if (typeof splitFn !== "function") {
    const rows = diffLines(oldText, newText, 2);
    return rows.length ? [{ title: "", rows }] : [];
  }
  const a = splitFn(oldText);
  const b = splitFn(newText);
  const sections = [];
  if (a.header !== b.header) {
    const rows = diffLines(a.header, b.header, 2);
    if (rows.length) sections.push({ title: "属性区", rows });
  }
  if (a.body !== b.body) {
    const rows = diffLines(a.body, b.body, 2);
    if (rows.length) sections.push({ title: "正文", rows });
  }
  return sections;
}

module.exports = {
  diffLines,
  diffInline,
  buildDiffSections,
};
