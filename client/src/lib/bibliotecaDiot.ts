// Entradas de biblioteca de la pista #8 (DIOT) — formato del contrato
// compartido §3. Archivo de datos separado: la pantalla «Biblioteca» la
// construye la pista #7 (client/src/lib/bibliotecaContable.ts); la
// integración añade estas entradas a ese archivo, sin tocar la vista.
// Estado inicial de todas: «pendiente de revisión con el contador».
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

export const DIOT_BIBLIOTECA_ENTRIES: BibliotecaEntry[] = [
  {
    id: "diot-proveedores",
    tema: "DIOT por proveedor",
    queCalcula: "El archivo de la DIOT del mes, agrupado por proveedor y tipo de operación, en el layout de 54 campos del SAT.",
    formula: "Por proveedor y tipo de operación: valor de los actos = Σ (subtotal − descuento) por tasa; IVA acreditable del bloque = Σ (trasladado − retenido); IVA retenido (campo 48) = Σ retenido; importes redondeados a pesos enteros una sola vez por proveedor y por campo.",
    ejemplo: "Mes de ejemplo §7 (diciembre 2026): 6 renglones, trasladado $1,573.38, retenido $80.00, acreditable $1,493.38 (con el delta §7.2); sin el delta, $1,453.38 y $1,346.62 de IVA a pagar.",
    baseLegal: "LIVA art. 32, fracción VIII",
    fuenteOficial: "https://wwwmat.sat.gob.mx/declaracion/74295/presenta-tu-declaracion-informativa-de-operaciones-con-terceros-(diot)- — consultada el 2026-12-06",
    versionNorma: "LIVA vigente 2026; RMF 2026 regla 4.5.1",
    revisadoPorContador: "pendiente",
  },
  {
    id: "diot-iva-retenido",
    tema: "IVA retenido en la DIOT (campo 48)",
    queCalcula: "El IVA retenido por proveedor y su efecto en el acreditable.",
    formula: "IVA acreditable = IVA trasladado − IVA retenido (por proveedor y en total). Retención por servicios profesionales: retenido = trasladado × 2/3.",
    ejemplo: "Mes de ejemplo §7.2: Asesoría Contable del Centro, base $750.00, trasladado $120.00, retenido $80.00 (120.00 × 2/3), acreditable $40.00.",
    baseLegal: "LIVA art. 1-A, fracción II, inciso a); Reglamento de la LIVA art. 3, fracción I (quantum de dos terceras partes, por confirmar con el contador)",
    fuenteOficial: "https://portalhcd.diputados.gob.mx/LeyesBiblio/PortalWeb/Leyes/Vigentes/MOV/Ley_del_Impuesto_al_Valor_Agregado.pdf — consultada el 2026-12-06",
    versionNorma: "LIVA vigente 2026",
    revisadoPorContador: "pendiente",
  },
  {
    id: "diot-redondeo-pesos",
    tema: "Redondeo a pesos enteros en la DIOT",
    queCalcula: "El importe entero que va en cada campo del archivo.",
    formula: "Por proveedor y por campo, sobre el total del mes: de .01 a .50 baja a la unidad inmediata anterior; de .51 a .99 sube a la inmediata superior. Nunca se redondea factura por factura.",
    ejemplo: "Mes de ejemplo §7.3: base $620.69 → 621; IVA $99.31 → 99; base $925.93 → 926; IVA $74.07 → 74.",
    baseLegal: "CFF art. 20 (criterio aplicado por la app; texto no leído en fuente oficial — por confirmar con el contador)",
    fuenteOficial: "SAT, Instructivo para el armado del archivo de carga masiva DIOT (enero 2025): los importes «no permiten decimales» — https://www.sat.gob.mx/cs/Satellite?blobcol=urldata&blobkey=id&blobtable=MungoBlobs&blobwhere=1461176417476&ssbinary=true — consultada el 2026-12-06",
    versionNorma: "CFF vigente 2026",
    revisadoPorContador: "pendiente",
  },
];
