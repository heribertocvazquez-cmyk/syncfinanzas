// AportacionesView: vista del módulo «Aportaciones» — antes era JSX en
// línea en App.tsx (rama effTab==="aportaciones"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import { CollapsibleCard } from "../CollapsibleCard";
import { sumContributions } from "../../lib/cardSummaries";
import { money, money2 } from "../../lib/format";
import { Empty } from "../../lib/uiShared";
export default function AportacionesView({ ctx }: { ctx: any }) {
  const {
  Help,
  hh,
  s,
  } = ctx;
  return (
          <section className="max-w-2xl space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Aportaciones</h2>
              <p className="text-[13px] text-[var(--dim)]">Reparto del gasto compartido.</p>
            </div>
            {s.contributions.length===0 ? (
            <div>
              <h2 className="font-display font-bold text-lg">Reparto del gasto — {s.currentMonth}</h2>
              <p className="text-sm text-[var(--dim)] mt-1">Base del reparto: <b className="whitespace-nowrap text-[var(--text)]">{money2(s.sharedExpenseMonth)}</b> · Regla: {hh.contributionRule==="equal"?"Partes iguales":"Proporcional al ingreso"}</p>
              <p className="text-sm text-[var(--dim)] mt-3">{s.contributionsNote}</p>
              <Empty title="Sin adultos para repartir" body="Agregue adultos en Perfiles." />
              <Help><b>Capacidad</b> = ingreso − compromisos.</Help>
            </div>
            ) : (
            <CollapsibleCard
              flat
              title={<h2 className="font-display font-bold text-lg">Reparto del gasto — {s.currentMonth}</h2>}
              above={<>
              <p className="text-sm text-[var(--dim)] mt-1">Base del reparto: <b className="whitespace-nowrap text-[var(--text)]">{money2(s.sharedExpenseMonth)}</b> · Regla: {hh.contributionRule==="equal"?"Partes iguales":"Proporcional al ingreso"}</p>
              <p className="text-sm text-[var(--dim)] mt-3">{s.contributionsNote}</p>
              <p className="text-sm mt-1">Total a repartir: <b className="whitespace-nowrap">{money2(sumContributions(s.contributions).total)}</b> · {s.contributions.length} {s.contributions.length===1?"persona":"personas"}</p>
              </>}
              below={<Help><b>Capacidad</b> = ingreso − compromisos.</Help>}
            >
              <div className="divide-y divide-[var(--border)] mt-3">
                {s.contributions.map((c: any)=><div key={c.profileId} className="py-2 flex justify-between gap-2"><div><p className="font-semibold">{c.name}</p><p className="text-xs text-[var(--dim)]">Ingreso {money(c.income)} · Capacidad {money(c.capacity)}{hh.contributionRule==="proportional"?` · ${c.pctShare}% del ingreso conjunto`:""}</p>{c.shouldPay>c.capacity && c.capacity>=0 && <p className="text-xs text-[var(--red)]">Supera su capacidad de pago.</p>}</div><p className="font-display font-extrabold text-base whitespace-nowrap shrink-0">{money2(c.shouldPay)}</p></div>)}
              </div>
            </CollapsibleCard>
            )}
          </section>
        );
}
