import { redirect } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import ProviderSwitcher from "@/components/ProviderSwitcher";
import { StudioProviderProvider } from "@/components/provider-context";
import { currentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function StudioLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  if (!user) redirect("/login");

  return (
    <StudioProviderProvider>
      <div className="shell">
        <Sidebar user={user} />
        <main className="main">
          <div style={{ maxWidth: 1180, margin: "0 auto 6px", display: "flex", justifyContent: "flex-end" }}>
            <ProviderSwitcher />
          </div>
          {children}
        </main>
      </div>
    </StudioProviderProvider>
  );
}
