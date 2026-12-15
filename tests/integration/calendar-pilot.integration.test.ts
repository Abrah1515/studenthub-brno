import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { currentAcademicStartYear } from "@/lib/sources/validation";

const run = promisify(execFile);

it("pilot odešle obraz stránky a přečte řádek tabulky jako návrh s číslem strany", { timeout: 20_000 }, async () => {
  const year = currentAcademicStartYear();
  const requests: { url?: string; type?: string; png: string }[] = [];
  let status = "ok";
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({
      url: request.url, type: request.headers["content-type"],
      png: Buffer.concat(chunks).subarray(0, 8).toString("hex"),
    });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({
      status,
      document: { markdown: `# Harmonogram ${year}/${year + 1}
<table><tr><th>Aktivita</th><th>Datum</th></tr>
<tr><td>Státní závěrečná zkouška</td><td>16. 11. ${year}</td></tr></table>` },
    }));
  });
  const ready = once(server.listen(0, "127.0.0.1"), "listening");
  await ready;
  const { port } = server.address() as AddressInfo;
  const command = ["scripts/pilot-calendar-documents.mjs", "--nemotron", "--pdf=tests/fixtures/calendar-scanned.pdf", "src-vetuni-fvl"];
  const env = { ...process.env, NEMOTRON_PARSE_URL: `http://127.0.0.1:${port}/v1/parse` };
  try {
    const { stdout } = await run(process.execPath, command, { env });
    const report = JSON.parse(stdout);
    expect(report.sources[0].documents[0].native.events).toEqual([]);
    expect(report.sources[0].additionalNemotronCandidates).toEqual([
      expect.objectContaining({ title: "Státní závěrečná zkouška", page: 1, document: "tests/fixtures/calendar-scanned.pdf" }),
    ]);
    expect(requests).toEqual([{ url: "/v1/parse?mode=single&temperature=0&repetition_penalty=1", type: "image/png", png: "89504e470d0a1a0a" }]);
    status = "partial";
    await expect(run(process.execPath, command, { env })).rejects.toMatchObject({
      code: 1, stdout: expect.stringContaining("Nemotron nedokončil čtení strany 1."),
    });
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
