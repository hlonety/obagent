"use strict";

// Only OpenAI-compatible Chat Completions endpoints belong here.
const providers = [
  ["DeepSeek 深度求索", "https://api.deepseek.com", "deepseek-v4-flash"],
  ["智谱 GLM · 国内", "https://open.bigmodel.cn/api/paas/v4", "glm-4.7-flash"],
  [
    "通义千问 · 百炼北京",
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "qwen-plus",
  ],
  ["Kimi 月之暗面 · 国内", "https://api.moonshot.cn/v1", "kimi-k3.1-pro"],
  [
    "硅基流动 · 国内",
    "https://api.siliconflow.cn/v1",
    "deepseek-ai/DeepSeek-V4.1-Flash",
  ],
  [
    "豆包 · 火山方舟北京",
    "https://ark.cn-beijing.volces.com/api/v3",
    "doubao-seed-2-1-pro-260915",
  ],
  [
    "腾讯混元",
    "https://api.hunyuan.cloud.tencent.com/v1",
    "hunyuan-turbos-latest",
  ],
  ["百度千帆", "https://qianfan.baidubce.com/v2", "ernie-4.5-turbo-32k"],
  ["MiniMax · 国内", "https://api.minimax.cn/v1", "MiniMax-M3.1-Flash"],
  ["OpenAI · API 密钥", "https://api.openai.com/v1", "gpt-5-mini"],
  [
    "Google Gemini",
    "https://generativelanguage.googleapis.com/v1beta/openai",
    "gemini-3.1-flash-lite",
  ],
  ["Anthropic Claude", "https://api.anthropic.com/v1", "claude-haiku-4-5"],
  ["xAI Grok", "https://api.x.ai/v1", "grok-4.7"],
  ["OpenRouter", "https://openrouter.ai/api/v1", "openai/gpt-5-mini"],
  ["Poe", "https://api.poe.com/v1", "GPT-5.4"],
  ["Groq", "https://api.groq.com/openai/v1", "openai/gpt-oss-20b"],
  ["Mistral AI", "https://api.mistral.ai/v1", "mistral-small-latest"],
  [
    "NVIDIA NIM",
    "https://integrate.api.nvidia.com/v1",
    "meta/llama-3.3-70b-instruct",
  ],
  ["Z.ai GLM · 国际", "https://api.z.ai/api/paas/v4", "glm-5.4"],
  [
    "通义千问 · 百炼新加坡",
    "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    "qwen-plus",
  ],
  ["MiniMax · 国际", "https://api.minimax.io/v1", "MiniMax-M3.1-Flash"],
].map(([name, base, model]) => ({
  name,
  base,
  model,
  url: base + "/chat/completions",
}));

const custom = { name: "自定义", base: "", model: "", url: "" };
providers.push(custom);

function providerFor(url) {
  if (!url) return null;
  return providers.find((p) => p.url === url) || custom;
}

module.exports = { providers, providerFor, custom };
