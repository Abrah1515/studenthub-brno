import "server-only";
import type { ContentSource } from "@/lib/sources/types";
import type { DiscoveredDocument } from "@/lib/sources/discovery";
import { academicYearFromText, classifyAcademicDocumentCandidate, discoverAcademicDocuments, discoverPaginationUrls } from "@/lib/sources/discovery";
import { fetchRegisteredSource } from "@/lib/sources/fetch-source";
import { currentAcademicStartYear, fitCalendarSourceForYear, fsiCalendarSourceForYear, inspectSourcePayload, SourceBlockedError } from "@/lib/sources/validation";

type Conditional = { etag?: string | null; lastModified?: string | null };
type DiscoveryOptions = { knownDocumentUrl?: string | null; deepDiscovery?: boolean };
type FetchedSource = Awaited<ReturnType<typeof fetchRegisteredSource>>;
const linkedParsers = new Set(["linked-document-review", "linked-document-auto", "not-found-monitor"]);

async function retry<T>(task: () => Promise<T>, attempts = 3) {
  let error: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try { return await task(); }
    catch (caught) {
      error = caught;
      if (caught instanceof SourceBlockedError) throw caught;
      if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
  }
  throw error;
}

function assertPayload(source: ContentSource, fetched: FetchedSource) {
  if (fetched.status === 304) return;
  const issue = inspectSourcePayload(source, fetched);
  if (issue) throw new SourceBlockedError(issue, { finalUrl: fetched.finalUrl, contentType: fetched.contentType });
}

function normalizedMime(fetched: FetchedSource) {
  return fetched.contentType.toLowerCase().split(";", 1)[0].trim();
}

function isPdfPayload(fetched: FetchedSource) {
  if (["application/pdf", "application/octet-stream"].includes(normalizedMime(fetched))) return true;
  if (/filename\s*=.*\.pdf(?:["';]|$)/i.test(fetched.contentDisposition || "")) return true;
  return new TextDecoder().decode(fetched.body.slice(0, 5)) === "%PDF-";
}

function isHtmlPayload(fetched: FetchedSource) {
  return ["text/html", "application/xhtml+xml"].includes(normalizedMime(fetched));
}

function sourceAt(source: ContentSource, sourceUrl: string, values: Partial<ContentSource> = {}): ContentSource {
  return { ...source, ...values, sourceUrl };
}

function documentSource(source: ContentSource, fetched: FetchedSource, discovered: DiscoveredDocument): ContentSource {
  const pdf = fetched.status === 304 ? discovered.isPdfHint : isPdfPayload(fetched);
  return sourceAt(source, fetched.finalUrl || discovered.url, {
    academicYear: discovered.academicYear || source.academicYear,
    sourceDocumentTitle: discovered.title,
    format: pdf ? "pdf" : "html",
    parserKey: pdf ? (source.monitoringMode === "automatic_publish" ? "pdf-auto" : "pdf-review") : "generic-academic-html",
    requiresReview: source.monitoringMode !== "automatic_publish",
  });
}

function decodedHtml(fetched: FetchedSource) {
  return isHtmlPayload(fetched) ? new TextDecoder().decode(fetched.body) : "";
}

function rankedUnique(candidates: DiscoveredDocument[]) {
  const unique = new Map<string, DiscoveredDocument>();
  for (const candidate of candidates) {
    const previous = unique.get(candidate.url);
    if (!previous || candidate.score > previous.score) unique.set(candidate.url, candidate);
  }
  return [...unique.values()].sort((a, b) => b.score - a.score || (b.academicYear || "").localeCompare(a.academicYear || ""));
}

async function fetchKnownDocument(source: ContentSource, url: string, conditional: Conditional) {
  const candidate: DiscoveredDocument = {
    url,
    title: source.sourceDocumentTitle || "Známý oficiální akademický dokument",
    academicYear: academicYearFromText(url) || source.academicYear,
    score: 100,
    isPdfHint: /\.pdf(?:$|[?#])/i.test(url),
    kind: classifyAcademicDocumentCandidate(url),
  };
  const candidateSource = sourceAt(source, url, { academicYear: candidate.academicYear || source.academicYear });
  const fetched = await retry(() => fetchRegisteredSource(candidateSource, conditional), 2);
  const effectiveSource = documentSource(source, fetched, candidate);
  assertPayload(effectiveSource, fetched);
  return { fetched, effectiveSource, discovered: { ...candidate, url: fetched.finalUrl || url }, discoveryPerformed: false };
}

function landingPayload(source: ContentSource, landing: FetchedSource) {
  if (isPdfPayload(landing)) {
    const discovered: DiscoveredDocument = {
      url: landing.finalUrl,
      title: source.sourceDocumentTitle || "Oficiální PDF harmonogram",
      academicYear: source.academicYear,
      score: 100,
      isPdfHint: true,
    };
    const effectiveSource = documentSource(source, landing, discovered);
    assertPayload(effectiveSource, landing);
    return { fetched: landing, effectiveSource, discovered, discoveryPerformed: true };
  }
  return { fetched: landing, effectiveSource: sourceAt(source, landing.finalUrl), discovered: null, discoveryPerformed: true };
}

async function discoverLinkedCandidates(source: ContentSource, landing: FetchedSource, now: Date) {
  assertPayload(sourceAt(source, landing.finalUrl, { format: "html" }), landing);
  const landingHtml = decodedHtml(landing);
  const pages: FetchedSource[] = [landing];
  const pageUrls = discoverPaginationUrls(landingHtml, landing.finalUrl, source, source.discoveryPageLimit || 1);
  for (const pageUrl of pageUrls) {
    const pageSource = sourceAt(source, pageUrl, { format: "html" });
    const page = await retry(() => fetchRegisteredSource(pageSource), 2);
    assertPayload(pageSource, page);
    pages.push(page);
  }

  return rankedUnique(pages.flatMap((page) => discoverAcademicDocuments(decodedHtml(page), page.finalUrl, source, now)));
}

async function resolveLinkedCandidate(
  source: ContentSource, first: DiscoveredDocument, conditional: Conditional, now: Date,
  onAlternatives?: (candidates: DiscoveredDocument[]) => void,
) {
  let candidate = first;
  const visited = new Set<string>();
  const maxDepth = Math.max(1, Math.min(source.discoveryDepth || 2, 3));
  for (let depth = 0; depth < maxDepth; depth += 1) {
    if (visited.has(candidate.url)) break;
    visited.add(candidate.url);
    const candidateSource = sourceAt(source, candidate.url, { academicYear: candidate.academicYear || source.academicYear });
    const fetched = await retry(() => fetchRegisteredSource(candidateSource, candidate.isPdfHint ? conditional : {}));
    const effectiveSource = documentSource(source, fetched, candidate);

    if (fetched.status === 304 || effectiveSource.format === "pdf") {
      assertPayload(effectiveSource, fetched);
      return { fetched, effectiveSource, discovered: { ...candidate, url: fetched.finalUrl || candidate.url }, discoveryPerformed: true };
    }

    assertPayload(effectiveSource, fetched);
    const html = decodedHtml(fetched);
    const nested = rankedUnique(discoverAcademicDocuments(html, fetched.finalUrl, effectiveSource, now))
      .filter((item) => !visited.has(item.url));
    if (!nested.length || depth + 1 >= maxDepth) {
      return { fetched, effectiveSource, discovered: { ...candidate, url: fetched.finalUrl || candidate.url }, discoveryPerformed: true };
    }
    const [next, ...alternatives] = nested;
    onAlternatives?.(alternatives.map(item => ({ ...item, academicYear: item.academicYear || candidate.academicYear })));
    candidate = { ...next, academicYear: next.academicYear || candidate.academicYear };
  }

  throw new SourceBlockedError({ code: "invalid_document", status: "needs_review", message: "Oficiální dokument vytvořil cyklus odkazů a nebylo možné bezpečně vybrat konečný harmonogram." });
}

async function fetchLinkedDocument(source: ContentSource, conditional: Conditional, now: Date, options: DiscoveryOptions) {
  if (options.knownDocumentUrl && !options.deepDiscovery) {
    try { return await fetchKnownDocument(source, options.knownDocumentUrl, conditional); }
    catch (error) {
      if (error instanceof SourceBlockedError && ["robots_disallowed", "challenge", "login_page"].includes(error.issue.code)) throw error;
      // Známý dokument mohl být nahrazen nebo přesunut. Bez publikace starých dat
      // přejdeme zpět na omezené hledání z registrovaného oficiálního rozcestníku.
    }
  }
  const landing = await retry(() => fetchRegisteredSource(source));
  if (isPdfPayload(landing)) return landingPayload(source, landing);
  const [candidate] = await discoverLinkedCandidates(source, landing, now);
  return candidate ? resolveLinkedCandidate(source, candidate, conditional, now) : landingPayload(source, landing);
}

export async function fetchSourcePayload(source: ContentSource, conditional: Conditional = {}, now = new Date(), discovery: DiscoveryOptions = {}) {
  if (["vut-fit-html", "vut-fsi-html"].includes(source.parserKey)) {
    const effectiveSource = source.parserKey === "vut-fit-html" ? fitCalendarSourceForYear(source, now) : fsiCalendarSourceForYear(source, now);
    try {
      const fetched = await retry(() => fetchRegisteredSource(effectiveSource, conditional));
      assertPayload(effectiveSource, fetched);
      return { fetched, effectiveSource: { ...effectiveSource, sourceUrl: fetched.finalUrl }, discovered: null, discoveryPerformed: false };
    } catch (error) {
      if (error instanceof SourceBlockedError) throw error;
      const faculty = source.parserKey === "vut-fit-html" ? "FIT" : "FSI";
      throw new SourceBlockedError({ code: "stale_academic_year", status: "needs_review", message: `Aktuální stránku ${faculty} ${effectiveSource.academicYear} se nepodařilo bezpečně načíst; starší výchozí rok nebude použit.` }, { finalUrl: effectiveSource.sourceUrl });
    }
  }

  if (linkedParsers.has(source.parserKey)) {
    return fetchLinkedDocument(source, conditional, now, discovery);
  }

  const fetched = await retry(() => fetchRegisteredSource(source, conditional));
  assertPayload(source, fetched);
  return { fetched, effectiveSource: { ...source, sourceUrl: fetched.finalUrl }, discovered: null, discoveryPerformed: false };
}

type DocumentSample =
  | { rank: number; payload: Awaited<ReturnType<typeof fetchSourcePayload>> }
  | { rank: number; url: string; error: string };

// Try the original candidate first, then up to two other current attachments.
export async function* sampleAcademicDocuments(source: ContentSource, now = new Date()): AsyncGenerator<DocumentSample> {
  if (!source.enabled || source.sourceType !== "academic_calendar") throw new Error("Pilot vyžaduje aktivní akademický zdroj.");
  if (!linkedParsers.has(source.parserKey)) {
    yield { rank: 1, payload: await fetchSourcePayload(source, {}, now) };
    return;
  }
  const landing = await retry(() => fetchRegisteredSource(source));
  const candidates = isPdfPayload(landing) ? [] : await discoverLinkedCandidates(source, landing, now);
  if (!candidates.length) {
    yield { rank: 1, payload: landingPayload(source, landing) };
    return;
  }

  const year = currentAcademicStartYear(now);
  const recent = new Set([`${year}/${year + 1}`, `${year + 1}/${year + 2}`]);
  const eligible = (doc: DiscoveredDocument) => !doc.academicYear || recent.has(doc.academicYear);
  const pending = [candidates[0], ...candidates.slice(1).filter(eligible).slice(0, 2)];
  const visited = new Set<string>();
  const resolvedUrls = new Set<string>();
  let rank = 0;
  while (pending.length && rank < 3) {
    const candidate = pending.shift()!;
    if (visited.has(candidate.url) || resolvedUrls.has(candidate.url)) continue;
    visited.add(candidate.url);
    rank += 1;
    try {
      const payload = await resolveLinkedCandidate(source, candidate, {}, now, alternatives => {
        pending.unshift(...alternatives.filter(eligible).slice(0, 2));
      });
      if (resolvedUrls.has(payload.fetched.finalUrl)) continue;
      resolvedUrls.add(payload.fetched.finalUrl);
      yield { rank, payload };
    } catch (error) {
      yield { rank, url: candidate.url, error: error instanceof Error ? error.message : String(error) };
    }
  }
}
