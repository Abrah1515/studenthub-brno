import type { Metadata } from "next";
import { PageHeading } from "@/components/page-heading";
import { UserLoginForm } from "@/components/user-login-form";

export const metadata: Metadata = { title: "Přihlášení studenta", robots: { index: false, follow: false } };

export default async function UserLoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return <div className="page-stack auth-page">
    <PageHeading title="Přihlášení a registrace" description="Termíny, místa a nabídky můžete procházet i bez účtu." />
    <UserLoginForm next={next} description="" />
  </div>;
}
