"use strict";

const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1280;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_PDF_CHARS = 8000;
const MAX_PDF_PAGES = 8;

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const Reader = globalThis.FileReader;
    if (typeof Reader !== "function") {
      reject(Error("当前环境不支持读取图片文件。"));
      return;
    }
    const reader = new Reader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(Error("读取图片失败，请重试。"));
    reader.readAsDataURL(file);
  });
}

function scaleImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const ImageCtor = globalThis.Image;
    const doc = globalThis.document;
    if (typeof ImageCtor !== "function" || !doc?.createElement) {
      reject(Error("不支持缩放"));
      return;
    }
    const img = new ImageCtor();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || 1;
        const h = img.naturalHeight || img.height || 1;
        const ratio = Math.min(1, MAX_IMAGE_EDGE / Math.max(w, h));
        const width = Math.max(1, Math.round(w * ratio));
        const height = Math.max(1, Math.round(h * ratio));
        const canvas = doc.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error("画布不可用");
        ctx.drawImage(img, 0, 0, width, height);
        const out = canvas.toDataURL("image/jpeg", 0.82);
        if (!out.startsWith("data:image/")) throw Error("压缩失败");
        resolve({ dataUrl: out, width, height });
      } catch (e) {
        reject(e);
      }
    };
    img.onerror = () => reject(Error("图片格式不受支持，请换一张尝试。"));
    img.src = dataUrl;
  });
}

async function compressImageFile(file) {
  if (!file || typeof file.type !== "string" || !file.type.startsWith("image/")) {
    throw Error("请选择图片文件。");
  }
  if ((file.size || 0) > MAX_IMAGE_BYTES) {
    throw Error("单张图片不能超过 15 MB。");
  }
  const rawUrl = await readAsDataUrl(file);
  let dataUrl = rawUrl;
  let width = 0;
  let height = 0;
  try {
    const scaled = await scaleImage(rawUrl);
    dataUrl = scaled.dataUrl;
    width = scaled.width;
    height = scaled.height;
  } catch {
    if (rawUrl.length > 2 * 1024 * 1024) {
      throw Error("图片过大且当前环境无法压缩，请换用更小的图片。");
    }
  }
  return {
    name: file.name || "image.jpg",
    dataUrl,
    width,
    height,
    bytes: dataUrl.length,
  };
}

function resolvePdfLoader() {
  try {
    const obs = require("obsidian");
    if (typeof obs?.loadPdfJs === "function") return obs.loadPdfJs;
  } catch {}
  if (typeof globalThis.loadPdfJs === "function") return globalThis.loadPdfJs;
  return null;
}

async function readPdfText(app, file, startPage = 1, maxPages = MAX_PDF_PAGES) {
  if (!file || file.extension?.toLowerCase() !== "pdf") {
    throw Error("请指定库内的 PDF 文件。");
  }
  if ((file.stat?.size || 0) > MAX_PDF_BYTES) {
    throw Error("PDF 文件超过 20 MB，请分段或截图处理。");
  }
  const loader = resolvePdfLoader();
  if (!loader) {
    throw Error("当前 Obsidian 版本不支持内置 PDF 文本提取。");
  }
  const pdfjs = await loader();
  const buf = await app.vault.readBinary(file);
  const task = pdfjs.getDocument({ data: new Uint8Array(buf) });
  const doc = await task.promise;
  try {
    const totalPages = Number(doc.numPages) || 0;
    const fromPage = Math.max(1, Number(startPage) || 1);
    if (!totalPages) {
      return {
        path: file.path,
        totalPages: 0,
        fromPage: 1,
        toPage: 0,
        text: "该 PDF 不包含可读取页面。",
        nextPage: null,
      };
    }
    if (fromPage > totalPages) {
      throw Error("起始页超过 PDF 总页数（共 " + totalPages + " 页）。");
    }
    const endLimit = Math.min(totalPages, fromPage + maxPages - 1);
    const chunks = [];
    let length = 0;
    let toPage = fromPage - 1;
    let truncated = false;
    for (let p = fromPage; p <= endLimit; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const pageText = (content?.items || [])
        .map((item) => {
          const str = typeof item?.str === "string" ? item.str : "";
          return item?.hasEOL ? str + "\n" : str ? str + " " : "";
        })
        .join("")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/ {2,}/g, " ")
        .trim();
      const block = "--- 第 " + p + " 页 ---\n" + (pageText || "（此页无可选文字）");
      if (chunks.length > 0 && length + block.length + 2 > MAX_PDF_CHARS) {
        truncated = true;
        break;
      }
      if (chunks.length === 0 && block.length > MAX_PDF_CHARS) {
        chunks.push(block.slice(0, MAX_PDF_CHARS) + "\n…（单页字数较多已截断）");
        length = MAX_PDF_CHARS;
        toPage = p;
        truncated = true;
        break;
      }
      chunks.push(block);
      length += block.length + 2;
      toPage = p;
    }
    const combined = chunks.join("\n\n");
    const hasReadable = chunks.some((c) => !c.endsWith("（此页无可选文字）"));
    return {
      path: file.path,
      totalPages,
      fromPage,
      toPage,
      text: hasReadable
        ? combined
        : fromPage === 1
          ? "该 PDF 未检测到可提取文字层（可能是纯图片扫描件），可截图后作为图片发给助手。"
          : combined,
      nextPage: toPage < totalPages ? toPage + 1 : null,
    };
  } finally {
    try {
      await doc.destroy?.();
    } catch {}
  }
}

module.exports = {
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  MAX_PDF_BYTES,
  MAX_PDF_CHARS,
  MAX_PDF_PAGES,
  compressImageFile,
  readPdfText,
};
