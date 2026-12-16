import { NextResponse } from "next/server";
import { authRouteClient, safeNextPath } from "@/lib/auth-route-client";
import { authCookieOptions } from "@/lib/auth-cookies";
import { createPasswordRecoveryIntent, passwordRecoveryIntentCookie } from "@/lib/password-recovery-intent";

const callbackHeaders = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

export async function GET(request: Request) {
  const source = new URL(request.url);
  const code = source.searchParams.get("code");
  const next = safeNextPath(source.searchParams.get("next"));
  const recovering = next === "/ucet/obnova";
  const login = new URL("/ucet/prihlaseni", source.origin);
  login.searchParams.set("error", recovering ? "recovery" : "callback");
  if (!recovering) login.searchParams.set("next", next);
  const retry = NextResponse.redirect(login, { headers: callbackHeaders });

  if (!code) return retry;
  const response = NextResponse.redirect(new URL(next, source.origin), { headers: callbackHeaders });
  const client = await authRouteClient(response);
  if (!client) return retry;

  const { data, error } = await client.auth.exchangeCodeForSession(code);
  if (error || !data.user?.email_confirmed_at) return retry;

  const refreshed = await client.auth.refreshSession();
  if (refreshed.error || !refreshed.data.session) return retry;

  if (recovering) {
    const intent = createPasswordRecoveryIntent(data.user.id);
    if (!intent) return retry;
    response.cookies.set(passwordRecoveryIntentCookie, intent, authCookieOptions({ maxAge: 15 * 60 }));
  }
  return response;
}
