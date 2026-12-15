import { readFile } from "node:fs/promises";
import { register } from "node:module";
import { basename } from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { help: { type: "boolean" }, nemotron: { type: "boolean" }, pdf: { type: "string" } },
});
if (values.help) {
  console.log(`Použití
  node scripts/pilot-calendar-documents.mjs [--nemotron] [ID zdroje ...]
  node scripts/pilot-calendar-documents.mjs [--nemotron] --pdf=verejny-harmonogram.pdf ID-zdroje

Výstup je JSON se školními dokumenty a návrhy termínů k ruční kontrole.
Pro --nemotron nastavte NEMOTRON_PARSE_URL na HTTPS adresu /v1/parse nebo místní server
a případně NEMOTRON_PARSE_API_KEY. Pro test vybírejte veřejné PDF.
`);
  process.exit(0);
}
if (values.pdf && positionals.length !== 1) throw new Error("--pdf vyžaduje právě jeden registrovaný akademický zdroj.");
register("./calendar-pilot/source-loader.mjs", import.meta.url, { data: new URL("../", import.meta.url).href });

const { sourceById } = await import("../lib/sources/registry.ts");
const { sampleAcademicDocuments } = await import("../lib/sources/payload.ts");
const { runConnector } = await import("../lib/sources/connectors/index.ts");
const { parsePdf } = await import("../lib/sources/connectors/pdf.ts");
const { currentAcademicStartYear } = await import("../lib/sources/validation.ts");
const { configuredNemotron, readWithNemotron } = values.nemotron ? await import("./calendar-pilot/nemotron.mjs") : {};
const inference = configuredNemotron?.();
const sources = positionals.length ? positionals : ["src-vetuni-fvl", "src-vut-fekt", "src-mendelu-ldf"];
const now = new Date();
const year = currentAcademicStartYear(now);
const relevantYears = new Set([`${year}/${year + 1}`, `${year + 1}/${year + 2}`]);

function candidates(events, localFile) {
  return events.filter(event => relevantYears.has(event.academicYear)).map(event => ({
    title: event.title, from: event.startAt, to: event.endAt || event.startAt,
    category: event.category, academicYear: event.academicYear, faculty: event.facultyId,
    programme: event.programmeId, studyYears: event.studyYears?.toSorted(), page: event.sourcePage,
    evidence: event.originalText, document: localFile || event.sourceUrl,
  }));
}

function eventKey(event) {
  const title = event.title.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("cs-CZ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return JSON.stringify([event.faculty, event.programme, event.studyYears, event.academicYear, event.category, event.from, event.to, title]);
}

function uniqueEvents(events) {
  return [...new Map(events.map(event => [eventKey(event), event])).values()];
}

async function* localDocument(file, source) {
  const body = await readFile(file);
  if (body.length > 5 * 1024 * 1024) throw new Error("PDF překračuje limit 5 MiB.");
  const document = { body, finalUrl: source.sourceUrl, contentType: "application/pdf" };
  const effectiveSource = { ...source, format: "pdf", parserKey: "pdf-review", sourceDocumentTitle: basename(file) };
  yield { rank: 1, payload: { fetched: document, effectiveSource } };
}

async function scan(source) {
  const docs = [];
  const samples = values.pdf ? localDocument(values.pdf, source) : sampleAcademicDocuments(source, now);
  try {
    for await (const sample of samples) {
      if (!sample.payload) { docs.push(sample); continue; }
      const { fetched, effectiveSource } = sample.payload;
      const ctx = { source: effectiveSource, body: fetched.body, contentType: fetched.contentType, checkedAt: now.toISOString() };
      const entry = { rank: sample.rank, ...(values.pdf ? { file: values.pdf } : { url: fetched.finalUrl }), format: effectiveSource.format, title: effectiveSource.sourceDocumentTitle };
      docs.push(entry);
      try {
        const result = ctx.source.format === "pdf" ? await parsePdf(ctx, { configuredOcr: false }) : await runConnector(ctx);
        entry.native = { events: candidates(result.events, values.pdf), warnings: result.warnings };
      } catch (error) { entry.native = { error: error.message }; }
      if (inference && ctx.source.format === "pdf") {
        try {
          const result = await readWithNemotron(ctx, inference);
          entry.nemotron = { events: candidates(result.events, values.pdf), warnings: result.warnings };
        } catch (error) { entry.nemotron = { error: error.message }; }
      }
    }
  } catch (error) { docs.push({ rank: 1, error: error.message }); }

  const primary = docs.find(doc => doc.rank === 1)?.native?.events;
  const native = uniqueEvents(docs.flatMap(doc => doc.native?.events || []));
  const baseline = new Set(primary?.map(eventKey));
  const nativeKeys = new Set(native.map(eventKey));
  const recognized = uniqueEvents(docs.flatMap(doc => doc.nemotron?.events || []));
  return {
    source: source.id, documents: docs,
    additionalNativeCandidates: primary ? native.filter(event => !baseline.has(eventKey(event))) : null,
    additionalNemotronCandidates: docs.some(doc => doc.nemotron?.events) ? recognized.filter(event => !nativeKeys.has(eventKey(event))) : null,
  };
}

const report = [];
for (const id of new Set(sources)) {
  const source = sourceById(id);
  if (!source?.enabled || source.sourceType !== "academic_calendar") throw new Error(`Neplatný akademický zdroj ${id}.`);
  report.push(await scan(source));
}
console.log(JSON.stringify({ checkedAt: now.toISOString(), academicYears: [...relevantYears], nemotronEnabled: Boolean(inference), sources: report }, null, 2));
if (!report.some(source => source.documents.some(doc => doc.native?.events))
    || (inference && !report.some(source => source.documents.some(doc => doc.nemotron?.events)))) process.exitCode = 1;
