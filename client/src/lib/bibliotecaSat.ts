// Entradas de biblioteca de la pista #5 (Validación SAT por metadata)
// — formato del contrato compartido §3. Archivo de datos separado: la
// pantalla «Biblioteca» la construye la pista #7
// (client/src/lib/bibliotecaContable.ts); la integración añade estas
// entradas a ese archivo, sin tocar la vista. La entrada `iva-a-pagar`
// NO se duplica aquí: lleva la fórmula fusionada con la pista #7
// (consolidado, R2) y ya vive en bibliotecaContable.ts. Estado inicial
// de todas: «pendiente de revisión con el contador».
export type BibliotecaEntry = {
  id: string;
  tema: string;
  queCalcula: string;
  formula: string;
  ejemplo: string;
  baseLegal: string;
  fuenteOficial: string;
  versionNorma: string;
  revisadoPorContador: string;
};

export const SAT_BIBLIOTECA_ENTRIES: BibliotecaEntry[] = [
  {
    id: "iva-acreditable-vigente",
    tema: "IVA acreditable solo con facturas vigentes",
    queCalcula: "el IVA acreditable del mes con facturas vigentes",
    formula: "acreditable = Σ (trasladado − retenido) de las facturas recibidas vigentes del mes",
    ejemplo: "mes de ejemplo, §9.1 — antes $1,453.38; después de excluir la cancelada, $1,315.45",
    baseLegal: "LIVA, art. 4 (el acreditamiento es restar el impuesto acreditable) y art. 5, fracc. I y II (erogación estrictamente indispensable y deducible para ISR; IVA trasladado expresamente y por separado en el comprobante fiscal)",
    fuenteOficial: "https://www.diputados.gob.mx/LeyesBiblio/pdf/LIVA.pdf — consultada el 2026-12-06",
    versionNorma: "LIVA vigente 2026, última reforma DOF 12-11-2021",
    revisadoPorContador: "pendiente",
  },
  {
    id: "validacion-sat-metadata",
    tema: "Validación de facturas por metadata del SAT",
    queCalcula: "el estado vigente o cancelado de cada factura del mes, por cruce de UUID con la metadata del SAT",
    formula: "estado = metadata[UUID].estado; coincide si metadata[UUID].total = total de la app (±$0.01)",
    ejemplo: "mes de ejemplo, §9.1 — 6 facturas: 3 coinciden, 1 cancelada, 1 sin metadata, 1 no coincide; 1 fila solo en el SAT",
    baseLegal: "CFF, art. 29 (expedición de CFDI) y art. 29-A (requisitos del CFDI y cancelación: plazo hasta el mes de la declaración anual del ISR y aceptación del receptor)",
    fuenteOficial: "https://wwwmat.sat.gob.mx/consultas/42968/consulta-y-recuperacion-de-comprobantes-(nuevo) — consultada el 2026-12-06",
    versionNorma: "CFF vigente 2026, reforma DOF 07-11-2025",
    revisadoPorContador: "pendiente",
  },
];
