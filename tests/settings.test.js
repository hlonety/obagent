"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { settingsTool, settingsHelp } = require("../src/settings");

function vaultFixture() {
  const config = {
    showLineNumber: false,
    readableLineLength: true,
    useMarkdownLinks: false,
    newFileLocation: "root",
    newFileFolderPath: "",
    attachmentFolderPath: "/",
    alwaysUpdateLinks: false,
    apiKey: "excluded-value",
  };
  const writes = [];
  const folders = new Set([
    "收件箱",
    "资料/附件",
    "node",
    ".private",
    "Config",
  ]);
  const vault = {
    configDir: "Config",
    getConfig(key) {
      return config[key];
    },
    setConfig(key, value) {
      writes.push([key, value]);
      config[key] = value;
    },
    getAbstractFileByPath(path) {
      if (folders.has(path)) return { path, children: [] };
      return path === "test.md" ? { path, extension: "md" } : null;
    },
  };
  const app = { vault };
  const change = (values) =>
    settingsTool(app, { tool: "change_settings", values });
  return { app, config, vault, writes, change, folders };
}

test("inspect lists only supported keys, Chinese names and no secrets", async () => {
  const { app, writes } = vaultFixture();
  const { result } = await settingsTool(app, { tool: "inspect_settings" });
  assert.match(result, /行号/);
  assert.match(result, /附件/);
  assert.doesNotMatch(result, /apiKey|excluded-value|undefined/);
  assert.match(settingsHelp, /change_settings/);
  assert.equal(await settingsTool(app, { tool: "list_notes" }), null);
  assert.equal(writes.length, 0);
});

test("batch review is side-effect free and confirmed writes are verified and reversible", async () => {
  const { config, writes, change } = vaultFixture();
  const before = { ...config };
  const plan = await change({
    showLineNumber: true,
    alwaysUpdateLinks: true,
    readableLineLength: true,
  });
  assert.match(plan.preview, /行号/);
  assert.match(plan.preview, /链接/);
  assert.equal(plan.risk, "sensitive");
  assert.equal(writes.length, 0);
  const { result, undo } = await plan.apply();
  assert.equal(config.showLineNumber, true);
  assert.equal(config.alwaysUpdateLinks, true);
  assert.match(result, /行号/);
  assert.equal(writes.length, 2);
  await undo();
  assert.deepEqual(config, before);
  assert.ok((await change({ showLineNumber: false })).result);
});

test("rejects unsupported settings and malformed values as a whole", async () => {
  const { change, writes } = vaultFixture();
  for (const values of [
    {},
    { showLineNumber: "true" },
    { showLineNumber: true, restrictedMode: false },
    { unknown: 1 },
    { newFileLocation: "outside" },
    JSON.parse('{"__proto__":123}'),
    [],
    null,
  ]) {
    await assert.rejects(change(values));
  }
  assert.equal(writes.length, 0);
});

test("vault-relative paths must point to visible folders and stay valid through approval", async () => {
  const { change, writes, folders, config } = vaultFixture();
  for (const path of [
    "/outside",
    "../node",
    "Config",
    "config/x",
    ".private",
    "node/../node",
    "C:/temp",
    "test.md",
    "missing",
    "node\\x",
  ]) {
    await assert.rejects(change({ attachmentFolderPath: path }));
  }
  const stale = await change({ attachmentFolderPath: "资料/附件" });
  folders.delete("资料/附件");
  await assert.rejects(stale.apply());
  assert.equal(writes.length, 0);
  const { undo } = await (
    await change({ newFileLocation: "folder", newFileFolderPath: "收件箱" })
  ).apply();
  assert.equal(config.newFileLocation, "folder");
  await undo();
  assert.equal(config.newFileLocation, "root");
});

test("settings changed by the user after preview or after saving are not overwritten", async () => {
  const { config, change, writes } = vaultFixture();
  const plan = await change({ showLineNumber: true, alwaysUpdateLinks: true });
  config.showLineNumber = true;
  await assert.rejects(plan.apply());
  assert.equal(writes.length, 0);
  config.showLineNumber = false;
  const { undo } = await plan.apply();
  config.alwaysUpdateLinks = false;
  await assert.rejects(undo());
  assert.equal(config.showLineNumber, true);
});

test("a failed setter or failed verification rolls back the prior changes", async () => {
  for (const failure of ["noop", "after-write", "before-write"]) {
    const { vault, config, change } = vaultFixture();
    const before = { ...config };
    const write = vault.setConfig;
    let n = 0;
    vault.setConfig = async (key, value) => {
      if (++n !== 2) return write(key, value);
      if (failure === "noop") return;
      if (failure === "after-write") write(key, value);
      throw new Error("setter failure");
    };
    await assert.rejects(
      (await change({ showLineNumber: true, alwaysUpdateLinks: true })).apply(),
    );
    assert.deepEqual(config, before);
  }
});

test("inactive or missing configuration APIs do not fall back to file writes", async () => {
  const { app, vault, change } = vaultFixture();
  delete vault.setConfig;
  await assert.rejects(change({ showLineNumber: true }));
  assert.match(
    (await settingsTool(app, { tool: "inspect_settings" })).result,
    /行号/,
  );
  delete vault.getConfig;
  await assert.rejects(change({ showLineNumber: true }));
});
