// LegalesView: vista del módulo «Documentos legales» — antes era JSX en
// línea en App.tsx (rama effTab==="legales"). Paso 2 de los dos seguros
// (2026-12-08): cada módulo en su propio pedazo (React.lazy). El cambio
// es solo cómo se carga el código: el JSX, los textos y el diseño son
// los mismos que tenía en línea. Todo lo que la vista usaba del ámbito
// de App llega en `ctx` (un solo objeto, construido en App.tsx); lo
// demás se importa aquí como antes.
import { AboutSection } from "../AboutSection";
import { LegalDocumentsView } from "../LegalDocs";
export default function LegalesView({ ctx }: { ctx: any }) {
  const {
  legalQuery,
  openLegalDoc,
  scrollToLegalDoc,
  setOpenLegalDoc,
  } = ctx;
  return (
          <section className="max-w-2xl space-y-6">
            <div>
              <h2 className="font-display font-bold text-[21px]">Documentos legales</h2>
              <p className="text-[13px] text-[var(--dim)]">Aviso de privacidad, términos y condiciones, política de reembolsos y versión de prueba. Son borradores pendientes de revisión de un abogado.</p>
            </div>
            <LegalDocumentsView acceptedAt={legalQuery.data?.acceptedAt ?? null} versions={legalQuery.data?.versions ?? null} openId={openLegalDoc} onOpenChange={setOpenLegalDoc} />
            <AboutSection onReadDoc={scrollToLegalDoc} />
          </section>
        );
}
