"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "./Icon";

type Item = { href: string; label: string; icon: IconName; badge?: "pendentes" };
const groups: { title: string; items: Item[] }[] = [
  {
    title: "Dia a dia",
    items: [
      { href: "/", label: "Painel", icon: "painel" },
      { href: "/agenda", label: "Agenda", icon: "agenda" },
      { href: "/conversas", label: "Conversas", icon: "conversas", badge: "pendentes" },
      { href: "/consultas", label: "Consultas", icon: "consultas" },
      { href: "/clientes", label: "Clientes", icon: "clientes" },
      { href: "/faltas", label: "Faltas", icon: "faltas" },
    ],
  },
  {
    title: "Gestão",
    items: [
      { href: "/funil", label: "Funil", icon: "funil" },
      { href: "/relatorios", label: "Relatórios", icon: "relatorios" },
      { href: "/configuracoes", label: "Configurações", icon: "config" },
    ],
  },
];

export function Nav({ pending = 0 }: { pending?: number }) {
  const path = usePathname();
  return (
    <nav className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 md:mx-0 md:flex-col md:gap-5 md:overflow-visible md:p-0">
      {groups.map((g) => (
        <div key={g.title} className="flex gap-1 md:flex-col md:gap-0.5">
          <div className="hidden px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted/80 md:block">{g.title}</div>
          {g.items.map((i) => {
            const active = i.href === "/" ? path === "/" : path.startsWith(i.href);
            const n = i.badge === "pendentes" ? pending : 0;
            return (
              <Link
                key={i.href}
                href={i.href}
                aria-current={active ? "page" : undefined}
                className={`group flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150 ${active ? "bg-brand text-white" : "text-muted hover:bg-brand-soft hover:text-brand"}`}
              >
                <Icon name={i.icon} className={`h-[18px] w-[18px] ${active ? "text-accent" : "text-muted group-hover:text-brand"}`} />
                <span>{i.label}</span>
                {n > 0 && (
                  <span title={`${n} paciente(s) sem resposta`} className={`ml-auto min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold leading-5 tabular-nums ${active ? "bg-white text-brand" : "bg-bad text-white"}`}>
                    {n}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
