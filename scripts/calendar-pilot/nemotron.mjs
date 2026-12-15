import { createCanvas } from "@napi-rs/canvas";
import { htmlText } from "../../lib/sources/connectors/academic-tables.ts";
import { loadPdfDocument, parsePdfPages } from "../../lib/sources/connectors/pdf.ts";

const maxPages = 12;

function markdownLines(markdown) {
  return markdown.replace(/<\/(?:tr|p|div|li|h[1-6])\s*>/gi, "$&\n")
    .replace(/<\/(?:td|th)\s*>/gi, " | ")
    .split(/\r?\n/)
    .map(line => htmlText(line).replace(/^#+\s+/, "").replace(/^\s*\|\s*|\s*\|\s*$/g, ""))
    .filter(line => line && !/^[-\s:|]+$/.test(line))
    .join("\n");
}

export function configuredNemotron() {
  const value = process.env.NEMOTRON_PARSE_URL?.trim();
  if (!value) throw new Error("Pro --nemotron nastavte NEMOTRON_PARSE_URL na adresu služby Nemotron /v1/parse.");
  const url = new URL(value);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password
      || !url.pathname.endsWith("/v1/parse")) {
    throw new Error("Nemotron musí mít HTTPS adresu /v1/parse nebo běžet na místní smyčce.");
  }
  url.searchParams.set("mode", "single");
  url.searchParams.set("temperature", "0");
  url.searchParams.set("repetition_penalty", "1");
  return { url, token: process.env.NEMOTRON_PARSE_API_KEY?.trim() };
}

export async function readWithNemotron(context, config) {
  const task = await loadPdfDocument(context.body);
  const pages = [];
  try {
    const pdf = await task.promise;
    if (pdf.numPages > maxPages) throw new Error(`Pilot zpracovává celé dokumenty do ${maxPages} stran.`);
    const headers = { "Content-Type": "image/png", Accept: "application/json" };
    if (config.token) headers.Authorization = `Bearer ${config.token}`;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(150 / 72, 2000 / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
      page.cleanup();
      const response = await fetch(config.url, {
        method: "POST", headers, body: canvas.toBuffer("image/png"),
        redirect: "error", signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`Nemotron vrátil HTTP ${response.status} na straně ${pageNumber}.`);
      const result = await response.json();
      if (result.status !== "ok" || result.document?.complete === false || typeof result.document?.markdown !== "string") {
        throw new Error(`Nemotron nedokončil čtení strany ${pageNumber}.`);
      }
      pages.push({ pageNumber, text: markdownLines(result.document.markdown) });
    }
  } finally { await task.destroy(); }
  return parsePdfPages(context, pages, { usedOcr: true });
}
