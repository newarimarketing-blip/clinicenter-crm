import { Nav } from "@/components/Nav";
import { isDemo } from "@/lib/supabase-server";
import { pendingCount } from "@/lib/health";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const pending = await pendingCount();
  return (
    <div className="mx-auto flex min-h-screen max-w-[1440px] flex-col md:flex-row">
      <aside className="sticky top-0 z-20 shrink-0 border-b border-line bg-white/95 px-3 pb-2 pt-3 backdrop-blur md:h-screen md:w-60 md:border-b-0 md:border-r md:px-4 md:py-5">
        <div className="mb-3 flex items-center gap-3 px-2 md:mb-6 md:block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Clinicenter - Clínica Médica Multiespecialidades" className="h-7 w-auto md:h-auto md:w-full" />
          <div className="text-[11px] font-medium uppercase tracking-widest text-muted md:mt-2">CRM + atendimento IA</div>
        </div>
        <Nav pending={pending} />
        {isDemo && <p className="mt-6 hidden rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn md:block">Modo demonstração: dados fictícios. Configure o Supabase para usar dados reais.</p>}
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-8">{children}</main>
    </div>
  );
}
