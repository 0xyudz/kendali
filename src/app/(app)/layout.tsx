import { redirect } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { getSession } from "@/server/auth";
import { getPublicConfig } from "@/server/config";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) {
    redirect("/");
  }
  const config = getPublicConfig();
  return (
    <AppShell
      address={session.address}
      network={config.network}
      explorerBase={config.explorerBase}
    >
      {children}
    </AppShell>
  );
}
