"use strict";
const { Modal, Notice, Platform, requestUrl, setIcon } = require("obsidian");
const {
  saveConnection,
  ask,
  providers,
  removeProvider,
  setReadAccess,
  modelCatalog,
} = require("./model");
const { providers: presetsAPI, providerFor, custom } = require("./providers");
const chatgpt = require("./chatgpt");
const {
  el,
  button,
  setButtonVisual,
  field,
  openBrowser,
} = require("./ui-dom");

function renderModelPicker(container, items, getSelected, onToggle) {
  container.replaceChildren();
  const bar = el(container, "div", "vm-row vm-picker-bar");
  const search = el(bar, "input", "vm-picker-search");
  search.type = "search";
  search.placeholder = "筛选模型名称…";
  search.setAttribute("aria-label", "筛选模型");
  search.autocomplete = "off";
  search.spellcheck = false;
  search.autocapitalize = "none";
  const count = el(bar, "span", "vm-picker-count");

  const list = el(container, "div", "vm-picker-list");
  const empty = el(list, "div", "vm-picker-empty", "没有匹配的模型");
  empty.hidden = true;

  const selected = getSelected();
  const ordered = [
    ...items.filter((item) => selected.has(item.id)),
    ...items.filter((item) => !selected.has(item.id)),
  ];
  const rows = [];
  for (const item of ordered) {
    const label = el(list, "label", "vm-choice");
    const text = item.label || item.id;
    label.dataset.search = (item.id + " " + text).toLowerCase();
    const box = el(label, "input");
    box.type = "checkbox";
    box.value = item.id;
    box.checked = selected.has(item.id);
    el(label, "span", "", text);
    box.onchange = () => {
      onToggle(item.id, box.checked);
      updateCount();
    };
    rows.push({ label, box });
  }

  function updateCount() {
    const cur = getSelected();
    let active = 0;
    for (const item of items) if (cur.has(item.id)) active++;
    count.textContent = "已选 " + active + " / 共 " + items.length;
  }

  function applyFilter() {
    const q = search.value.trim().toLowerCase();
    let visible = 0;
    for (const { label } of rows) {
      const show = !q || label.dataset.search.includes(q);
      label.hidden = !show;
      if (show) visible++;
    }
    empty.hidden = visible > 0;
  }

  search.oninput = applyFilter;
  updateCount();

  return {
    syncSelection() {
      const cur = getSelected();
      for (const { box } of rows) box.checked = cur.has(box.value);
      updateCount();
    },
  };
}

function providerList(root, plugin, refresh) {
  const entries = providers(plugin.app);
  if (!entries.length) {
    el(
      root,
      "p",
      "vm-sub vm-provider-empty",
      "尚未配置模型供应商，添加后即可通过对话整理笔记。",
    );
  }
  entries.forEach((entry, index) => {
    const active = index === 0;
    const card = button(
      root,
      "",
      () => new Connect(plugin, entry, refresh).open(),
      active ? "vm-provider is-active" : "vm-provider",
    );
    const head = el(card, "div", "vm-row vm-provider-head");
    el(head, "strong", "vm-provider-name", entry.name);
    const badges = el(head, "span", "vm-row vm-provider-badges");
    if (active) el(badges, "span", "vm-provider-badge is-active", "使用中");
    if (entry.allowReads)
      el(badges, "span", "vm-provider-badge", "已允许读取");
    const foot = el(card, "div", "vm-row vm-provider-foot");
    const total = entry.models?.length || 1;
    el(
      foot,
      "span",
      "vm-provider-meta",
      entry.model + (total > 1 ? " · 共 " + total + " 个模型" : ""),
    );
    setIcon(el(foot, "span", "vm-provider-arrow"), "chevron-right");
  });
  button(
    root,
    "添加供应商",
    () => new Connect(plugin, null, refresh).open(),
    "mod-cta",
  );
}

class Providers extends Modal {
  constructor(plugin) {
    super(plugin.app);
    this.plugin = plugin;
  }
  onOpen() {
    this.titleEl.textContent = "模型供应商";
    this.contentEl.classList.add("vm-settings");
    this.contentEl.replaceChildren();
    providerList(this.contentEl, this.plugin, () => this.onOpen());
  }
}

class Connect extends Modal {
  constructor(plugin, current = null, refresh = () => {}) {
    super(plugin.app);
    this.plugin = plugin;
    this.current = current;
    this.refresh = refresh;
  }
  onOpen() {
    this.plugin.connectionModal?.close();
    this.plugin.connectionModal = this;
    this.titleEl.textContent = this.current ? "编辑供应商" : "添加供应商";
    const root = this.contentEl;
    root.classList.add("vm-connect");
    const current = this.current;
    const desktop = Platform?.isDesktop && typeof window.require === "function";
    const saved =
      current?.kind === "chatgpt" ? "chatgpt" : providerFor(current?.url)?.name;
    el(
      root,
      "p",
      "vm-sub vm-connect-intro",
      "选择供应商，使用预设模型或改用你已开通的模型。请勿把密钥发到聊天里。",
    );
    const section = el(root, "div", "vm-field");
    el(section, "label", "vm-field-label", "模型供应商").htmlFor =
      "vm-provider";
    const wrap = el(section, "div", "vm-picker vm-select-wrap");
    const select = el(wrap, "select", "");
    select.id = "vm-provider";
    const placeholder = el(select, "option", "", "请选择供应商");
    placeholder.value = "";
    placeholder.disabled = true;
    const gpt = el(
      select,
      "option",
      "",
      desktop ? "ChatGPT 订阅 · 登录授权" : "ChatGPT 订阅 · 仅桌面",
    );
    gpt.value = "chatgpt";
    gpt.disabled = !desktop;
    for (const p of presetsAPI) el(select, "option", "", p.name).value = p.name;
    select.value = saved || "";
    select.disabled = !!current;
    setIcon(el(wrap, "span", "vm-mode-chevron"), "chevron-down");
    const panel = el(root, "div", "vm-provider-panel");
    const show = () => {
      this.controller?.abort();
      this.controller = new AbortController();
      panel.replaceChildren();
      const selected = select.value;
      if (!selected) {
        el(
          panel,
          "p",
          "vm-sub vm-connect-note",
          desktop
            ? "ChatGPT 可使用订阅登录。其他供应商只需填写 API 密钥，模型可以更换。"
            : "手机上选择供应商后只需填写 API 密钥。ChatGPT 订阅登录需要桌面版。",
        );
        return;
      }
      if (selected === "chatgpt") {
        if (desktop) this.showChatGPT(panel, current, this.controller.signal);
        else
          el(
            panel,
            "p",
            "vm-sub vm-connect-note",
            "此设备不支持本机登录回调，请在桌面登录，或改用 OpenAI API 密钥。",
          );
        return;
      }
      const provider = presetsAPI.find((p) => p.name === selected);
      this.showAPI(panel, provider, current, this.controller.signal, select);
    };
    select.onchange = show;
    show();
  }
  showAPI(root, provider, current, signal, select) {
    const name = field(
      root,
      "供应商名称",
      current?.name || (provider === custom ? "" : provider.name),
      "留空使用服务域名",
    );
    const url = field(
      root,
      "服务地址",
      current?.url || provider.base,
      "https://服务地址/v1",
      "url",
    );
    if (provider !== custom) {
      url.parentElement.remove();
      el(root, "div", "vm-sub vm-server", new URL(provider.base).host);
    }

    const keyLabel = el(root, "div", "vm-field");
    const keyId = "vm-connect-key";
    const keyTitle = el(keyLabel, "label", "vm-field-label", "API 密钥");
    keyTitle.setAttribute("for", keyId);
    const secretWrap = el(keyLabel, "div", "vm-secret-wrap");
    const key = el(secretWrap, "input", "");
    key.id = keyId;
    key.type = "password";
    key.value = "";
    key.placeholder = current
      ? "留空沿用同地址的密钥"
      : "仅保存在 Obsidian 密钥管理中";
    key.autocomplete = "off";
    key.spellcheck = false;
    key.autocapitalize = "none";
    const eye = button(
      secretWrap,
      "显示或隐藏 API 密钥",
      () => {
        const show = key.type === "password";
        key.type = show ? "text" : "password";
        setIcon(eye, show ? "eye-off" : "eye");
      },
      "vm-secret-toggle",
      "eye",
    );
    const modelBlock = el(root, "div", "vm-field");
    const modelHead = el(modelBlock, "div", "vm-field-head");
    const modelId = "vm-connect-model";
    const modelLabel = el(modelHead, "label", "vm-field-label", "模型 ID");
    modelLabel.setAttribute("for", modelId);
    const picker = el(modelBlock, "div", "vm-picker");
    picker.hidden = true;
    const setInfo = (msg, state = "") => {
      info.textContent = msg || "";
      info.hidden = !msg;
      if (state) info.dataset.state = state;
      else delete info.dataset.state;
    };
    let catalog = [];
    let pickerView = null;
    const fetchButton = button(
      modelHead,
      "获取可用模型",
      async () => {
        fetchButton.disabled = true;
        setInfo("正在向上方地址请求模型列表…", "loading");
        const target = url.value;
        try {
          const token = key.value;
          const items = await modelCatalog(
            this.app,
            target,
            token,
            requestUrl,
            current,
          );
          if (token !== key.value) return;
          if (url.value !== target || signal.aborted) return;
          catalog = items;
          pickerView = renderModelPicker(
            picker,
            items.map(({ id }) => ({ id })),
            () => new Set(modelIds()),
            (id, checked) => {
              const next = new Set(modelIds());
              if (checked) next.add(id);
              else next.delete(id);
              model.value = [...next].join("\n");
            },
          );
          picker.hidden = false;
          setButtonVisual(fetchButton, "refresh-cw", "刷新列表");
          setInfo("请选择支持聊天和 JSON 输出的模型。", "ok");
        } catch (e) {
          setInfo(e.message, "err");
        } finally {
          fetchButton.disabled = false;
        }
      },
      "vm-fetch-btn",
    );
    setButtonVisual(fetchButton, "refresh-cw", "获取可用模型");
    const model = el(modelBlock, "textarea", "vm-models");
    model.id = modelId;
    model.rows = 3;
    model.value = current?.models.join("\n") || provider.model;
    model.placeholder = "每行一个模型 ID，或获取列表后多选";
    const modelIds = () =>
      model.value
        .split("\n")
        .map((m) => m.trim())
        .filter(Boolean);
    model.oninput = () => pickerView?.syncSelection();
    model.autocomplete = "off";
    model.spellcheck = false;
    model.autocapitalize = "none";
    modelBlock.insertBefore(model, picker);
    url.oninput = key.oninput = (event) => {
      catalog = [];
      pickerView = null;
      if (event.target === url) {
        key.value = "";
        key.placeholder = "请填写当前地址的密钥";
      }
      setInfo("");
      picker.replaceChildren();
      picker.hidden = true;
      setButtonVisual(fetchButton, "refresh-cw", "获取可用模型");
    };
    const streaming = el(root, "label", "vm-choice vm-stream");
    const stream = el(streaming, "input");
    stream.type = "checkbox";
    stream.checked = current?.stream !== false;
    el(streaming, "span", "", "流式传输（服务不兼容时可关闭）");
    el(
      root,
      "p",
      "vm-sub vm-connect-note",
      "测试仅向该供应商上次选用的模型（或首个模型）发送一条问候。正式对话会发送当前笔记路径、近期对话和工具结果（含查询的设置），可能产生费用。只连接你信任的服务。",
    );
    const info = el(root, "div", "vm-info");
    info.setAttribute("role", "status");
    info.hidden = true;
    const row = el(root, "div", "vm-row vm-modal-actions");
    const save = () => {
      if (this.plugin.busy) throw Error("请先完成正在进行的任务。");
      if (signal.aborted) throw Error("当前连接已切换。");
      const c = saveConnection(
        this.app,
        url.value,
        modelIds(),
        key.value,
        name.value,
        current?.id,
        catalog,
        stream.checked,
      );
      current = c;
      select.disabled = true;
      name.value = c.name;
      this.titleEl.textContent = "编辑供应商";
      this.refresh();
      this.plugin.refresh();
      return c;
    };
    button(
      row,
      "仅保存",
      () => {
        try {
          save();
          this.close();
        } catch (e) {
          setInfo(e.message, "err");
        }
      },
      "vm-btn-secondary",
    );
    const test = button(
      row,
      "保存并测试",
      async () => {
        test.disabled = true;
        try {
          const config = save();
          key.value = "";
          key.placeholder = "留空沿用同地址的密钥";
          setInfo("测试连接中…", "loading");
          const result = await ask(
            this.app,
            config,
            [
              {
                role: "user",
                content: '请仅输出 JSON {"tool":"finish","message":"你好"}',
              },
            ],
            signal,
            requestUrl,
          );
          if (result.tool !== "finish" || !result.message)
            throw Error("模型未按指定格式回复。");
          setInfo(config.model + " 连接成功，可以开始对话。", "ok");
        } catch (e) {
          setInfo(e.message, "err");
        } finally {
          test.disabled = false;
        }
      },
      "mod-cta",
    );
    if (current?.allowReads) {
      const revoke = button(
        root,
        "撤销总是同意读取",
        () => {
          setReadAccess(this.app, current, false);
          revoke.remove();
          this.refresh();
          setInfo("下次读取时将重新询问。", "ok");
        },
        "vm-provider-action",
      );
    }
    if (current) {
      const remove = button(
        root,
        "移除供应商",
        () => {
          if (this.plugin.busy)
            return setInfo("请先完成正在进行的任务。", "err");
          if (!remove.dataset.confirm) {
            remove.dataset.confirm = "yes";
            remove.textContent = "确认移除 " + current.name;
            return;
          }
          removeProvider(this.app, current.id);
          this.plugin.refresh();
          this.refresh();
          this.close();
          new Notice("已移除。可在 Obsidian 密钥管理中移除 " + current.id);
        },
        "vm-provider-action",
      );
    }
  }
  changed() {
    this.plugin.refresh();
    this.refresh();
  }
  showChatGPT(root, current, signal) {
    el(
      root,
      "p",
      "vm-sub vm-connect-note",
      "仅限符合资格的账户。对话和工具请求会使用 ChatGPT 套餐用量或可用额度，可在 ChatGPT 设置中管理。不会自动转为 API 计费。",
    );
    const accountWrap = el(root, "div", "vm-picker vm-select-wrap");
    const user = el(accountWrap, "select", "");
    user.setAttribute("aria-label", "ChatGPT 账户");
    setIcon(el(accountWrap, "span", "vm-mode-chevron"), "chevron-down");
    const info = el(root, "div", "vm-info");
    info.setAttribute("role", "status");
    info.hidden = true;
    const tell = (msg, state = "loading") => {
      info.textContent = msg;
      info.dataset.state = state;
      info.hidden = !msg;
    };
    const choices = el(root, "div", "vm-picker");
    choices.hidden = true;
    let chosenIds = new Set();
    const selected = () => [...chosenIds];
    const revoke = button(
      root,
      "撤销总是同意读取",
      () => {
        const entry = providers(this.app).find((p) => p.id === user.value);
        if (entry) setReadAccess(this.app, entry, false);
        revoke.hidden = true;
        this.refresh();
        tell("下次读取时将重新询问。", "ok");
      },
      "vm-provider-action",
    );
    revoke.hidden = true;
    const actions = el(root, "div", "vm-row vm-modal-actions");
    let catalog = [];
    const use = button(
      actions,
      "保存所选模型",
      () => {
        try {
          if (this.plugin.busy) throw Error("请先完成正在进行的任务。");
          chatgpt.selectAccount(this.app, user.value, selected(), catalog);
          this.changed();
          this.close();
        } catch (e) {
          tell(e.message, "err");
        }
      },
      "mod-cta",
    );
    const work = async (task) => {
      user.disabled = login.disabled = logout.disabled = use.disabled = true;
      try {
        await task();
      } catch (e) {
        if (!signal.aborted) tell(e.message, "err");
      } finally {
        user.disabled = login.disabled = logout.disabled = false;
        use.disabled = !selected().length;
      }
    };
    const refreshUsers = (id) => {
      user.replaceChildren();
      el(user, "option", "", "添加 ChatGPT 账户").value = "";
      for (const a of chatgpt.accounts(this.app))
        el(
          user,
          "option",
          "",
          a.label + (a.signedIn ? "" : " · 已退出"),
        ).value = a.id;
      user.value = id || "";
      if (user.selectedIndex < 0) user.selectedIndex = 0;
      revoke.hidden = !providers(this.app).some(
        (p) => p.id === user.value && p.allowReads,
      );
      choices.hidden = true;
      choices.replaceChildren();
      chosenIds = new Set();
      actions.hidden = true;
      use.disabled = true;
      logout.hidden = !chatgpt
        .accounts(this.app)
        .some((a) => a.id === user.value && a.signedIn);
    };
    const loadModels = async () => {
      const id = user.value;
      if (!id || !chatgpt.accounts(this.app).find((a) => a.id === id)?.signedIn)
        return;
      tell("正在获取你可用的 ChatGPT 模型…");
      const items = await chatgpt.catalog(this.app, id, requestUrl, signal);
      if (signal.aborted) return;
      catalog = items;
      const saved = providers(this.app).find((p) => p.id === id);
      chosenIds = new Set(
        saved
          ? items.filter((item) => saved.models.includes(item.id)).map((x) => x.id)
          : items[0]
            ? [items[0].id]
            : [],
      );
      renderModelPicker(
        choices,
        items.map((item) => ({ id: item.id, label: item.name })),
        () => chosenIds,
        (itemId, checked) => {
          if (checked) chosenIds.add(itemId);
          else chosenIds.delete(itemId);
          use.disabled = !selected().length;
        },
      );
      choices.hidden = false;
      actions.hidden = false;
      use.disabled = !selected().length;
      tell("已授权，请选择模型。", "ok");
    };
    const login = button(
      root,
      "Continue with ChatGPT",
      () =>
        work(async () => {
          tell("请在系统浏览器完成 ChatGPT 登录。关闭此窗口会取消。");
          const id = await chatgpt.signIn(
            this.app,
            user.value,
            signal,
            openBrowser,
            requestUrl,
          );
          if (signal.aborted) return;
          refreshUsers(id);
          if (!this.app.loadLocalStorage("vaultmind.chatgpt.onboarded")) {
            this.app.saveLocalStorage("vaultmind.chatgpt.onboarded", true);
            new Notice(
              "已登录 ChatGPT。选择模型后，符合条件的请求将使用套餐用量。可在 ChatGPT 设置中管理用量。",
              9000,
            );
          }
          await loadModels();
        }),
      "vm-chatgpt-login",
    );
    const logout = button(
      root,
      "退出所选账户",
      () =>
        work(async () => {
          if (this.plugin.busy) throw Error("请先完成正在进行的任务。");
          const id = user.value;
          try {
            await chatgpt.signOut(this.app, id, requestUrl);
            tell("已退出账户。", "ok");
          } finally {
            this.changed();
            refreshUsers(id);
          }
        }),
      "vm-btn-secondary",
    );
    user.onchange = () =>
      work(async () => {
        tell("");
        refreshUsers(user.value);
        await loadModels();
      });
    try {
      refreshUsers(current?.kind === "chatgpt" ? current.id : "");
      if (user.value) void work(loadModels);
    } catch {
      tell("无法打开本机 ChatGPT 账户存储。", "err");
    }
  }
  onClose() {
    if (this.plugin.connectionModal === this)
      this.plugin.connectionModal = null;
    this.controller?.abort();
    this.contentEl.replaceChildren();
  }
}

module.exports = { providerList, Providers, Connect };
