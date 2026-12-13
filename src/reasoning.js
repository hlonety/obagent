"use strict";

const labels = {
  none: "关闭",
  enabled: "开启",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
};

// Only accept known values from remote catalogs, never arbitrary request fields.
function catalogLevels(item) {
  const gateway = item.reasoning;
  const levels =
    gateway?.supported_efforts === null
      ? Object.keys(labels)
      : (gateway?.supported_efforts ??
        item.supported_reasoning_levels ??
        item.supported_reasoning_efforts);
  if (gateway && !Array.isArray(levels)) return [];
  if (!Array.isArray(levels)) return undefined;
  const values = levels.map((v) => (typeof v === "string" ? v : v?.effort));
  return Object.keys(labels).filter(
    (v) =>
      v !== "enabled" &&
      !(v === "none" && gateway?.mandatory) &&
      values.includes(v),
  );
}

function preferences(previous, models, catalog = []) {
  const levels = new Map(catalog.map((item) => [item.id, item.levels]));
  const saved = previous?.reasoning || {};
  return Object.fromEntries(
    models.map((id) => {
      const prev = Object.hasOwn(saved, id) ? saved[id] : {};
      const options = levels.has(id) ? levels.get(id) : prev.levels;
      return [
        id,
        {
          ...(options && { levels: options }),
          ...(prev.value && { value: prev.value }),
        },
      ];
    }),
  );
}

function profile(config) {
  if (!config) return { levels: [] };
  const host = new URL(config.url).hostname;
  const id = config.model
    .toLowerCase()
    .split("/")
    .pop()
    .replace(/-\d{4}-\d{2}-\d{2}$/, "");
  const known = config.reasoning?.[config.model]?.levels;
  const standard = (levels) => ({
    levels,
    format: host === "openrouter.ai" ? "nested" : "effort",
  });
  if (Array.isArray(known))
    return standard(catalogLevels({ supported_reasoning_levels: known }));
  const ali =
    host === "dashscope.aliyuncs.com" || host === "dashscope-intl.aliyuncs.com";
  if (/^glm-5\.[34](-flashx?)?$/.test(id))
    return standard(["low", "high", "max"]);
  if (/^deepseek-v4(\.1)?-(pro|flash)(-\d+)?$/.test(id)) {
    if (ali && id === "deepseek-v4-pro") return standard(["high", "max"]);
    if (host === "api.deepseek.com")
      return { levels: ["none", "low", "high", "max"], format: "deepseek" };
    return standard(["low", "high", "max"]);
  }
  if (
    /^minimax-m(4|3\.1-flash)$/.test(id) ||
    /^gpt-6(\.\d+)?-(astra|sol|terra|luna)$/.test(id)
  )
    return standard(["low", "medium", "high", "xhigh", "max"]);
  if (/^gemini-3(\.1)?-flash(-lite)?(-preview)?$/.test(id))
    return standard(["minimal", "low", "medium", "high"]);
  if (/^gemini-2\.5-flash(-lite)?$/.test(id))
    return standard(["none", "low", "medium", "high"]);
  if (id === "gemini-2.5-pro") return standard(["low", "medium", "high"]);
  if (/^gemini-4-(neon|hydrogen)$/.test(id))
    return standard(["low", "medium", "high", "xhigh"]);
  if (ali) {
    if (/^qwen(3\.8-(max|flash|2\.4t-a95b|27b)|3\.6-flash)(-\d+)?$/.test(id))
      return standard(["none", "low", "medium", "xhigh"]);
    if (/^qwen4-(max|35b-a3b)(-\d+)?$/.test(id))
      return standard(["none", "low", "high", "xhigh"]);
    if (
      /^qwen3\.(5|6|7)-(plus|max|flash)/.test(id) ||
      /^qwen-(plus|flash)(-latest)?$/.test(id)
    )
      return { levels: ["none", "enabled"], format: "qwen" };

    if (config.model === "kimi-k3.1-pro")
      return standard(["low", "medium", "high", "max"]);
  }
  if (
    (host === "open.bigmodel.cn" || host === "api.z.ai") &&
    /^glm-(4\.7|5(\.[12])?)(-flash)?$/.test(id)
  )
    return { levels: ["none", "enabled"], format: "thinking" };

  if (/^gpt-5\.[245]-pro$/.test(id))
    return standard(["medium", "high", "xhigh"]);
  if (/^gpt-5\.[2345]-codex(-max)?$/.test(id))
    return standard(["low", "medium", "high", "xhigh"]);
  if (/^gpt-5\.6(-sol)?$/.test(id))
    return standard(["none", "low", "medium", "high", "xhigh", "max"]);
  if (/^gpt-5\.[245](-mini|-nano)?$/.test(id))
    return standard(["none", "low", "medium", "high", "xhigh"]);
  if (id === "gpt-5.1") return standard(["none", "low", "medium", "high"]);
  if (/^gpt-5(-mini|-nano)?$/.test(id))
    return standard(["minimal", "low", "medium", "high"]);
  if (/^(o1|o3(-mini)?|o4-mini)$/.test(id))
    return standard(["low", "medium", "high"]);
  return standard([]);
}

function effort(config) {
  const value = config?.reasoning?.[config.model]?.value;
  return value && profile(config).levels.includes(value) ? value : "";
}

function parameters(config) {
  const value = effort(config);
  if (!value) return {};
  const { format } = profile(config);
  if (config.kind === "chatgpt" || format === "nested")
    return { reasoning: { effort: value } };
  if (format === "qwen") return { enable_thinking: value === "enabled" };
  if (format === "thinking" || format === "deepseek") {
    const thinking = { type: value === "none" ? "disabled" : "enabled" };
    return format === "deepseek" && value !== "none"
      ? { thinking, reasoning_effort: value }
      : { thinking };
  }
  return { reasoning_effort: value };
}

module.exports = {
  labels,
  catalogLevels,
  preferences,
  profile,
  effort,
  parameters,
};
