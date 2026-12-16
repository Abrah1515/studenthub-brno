import type { Metadata } from "next";
import { PageHeading } from "@/components/page-heading";
import { UserLoginForm } from "@/components/user-login-form";
import { safeNextPath } from "@/lib/auth-route-client";

export const metadata: Metadata = { title: "Přihlášení studenta", robots: { index: false, follow: false } };

export default async function UserLoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  const linkError = error === "recovery" || error === "callback" ? error : undefined;
  return <div className="page-stack auth-page">
    <PageHeading title="Přihlášení a registrace" description="Termíny, místa a nabídky můžete procházet i bez účtu." />
    <UserLoginForm next={safeNextPath(next)} description="" linkError={linkError} />
  </div>;
}
