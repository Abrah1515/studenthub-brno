import { NextResponse } from "next/server";
import { z } from "zod";
import { setCommunityEventInterest } from "@/lib/data-store";
import { ensureInstallation, installationCookie } from "@/lib/installation";
import { allowRequest, requestFingerprint } from "@/lib/rate-limit";

type Context = { params: Promise<{ id: string }> };
const interestSchema = z.object({ interested: z.boolean() });
const unavailable = () => NextResponse.json({ message: "Akce nebyla nalezena." }, { status: 404 });

export async function POST(request: Request, context: Context) {
  if (!allowRequest(`event-interest:${requestFingerprint(request)}`, 20, 60 * 60 * 1000)) {
    return NextResponse.json({ message: "Příliš mnoho změn zájmu." }, { status: 429 });
  }
  const parsed = interestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Neplatná změna zájmu." }, { status: 422 });
  const { id } = await context.params;
  if (!z.guid().safeParse(id).success) return unavailable();

  const { identity, row: installation } = await ensureInstallation(request);
  const result = await setCommunityEventInterest(id, String(installation.id), parsed.data.interested);
  if (!result) return unavailable();
  const response = NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  installationCookie(response, identity);
  return response;
}
