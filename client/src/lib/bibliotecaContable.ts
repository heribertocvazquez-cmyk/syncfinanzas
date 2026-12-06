// Biblioteca contable de la app (pista #7): entradas de referencia
// (cálculos y bases legales), contenido fijo sin servidor. Cada pista
// solo añade entradas a este archivo, sin tocar la vista. Estado
// inicial de todas: pendiente de revisión con el contador (formato del
// contrato compartido §3). Integración del paquete contable: las
// entradas de las demás pistas llegan de sus archivos de datos
// (bibliotecaSat, bibliotecaDiot, bibliotecaIsr, bibliotecaRetenido);
// la entrada `iva-a-pagar` es única y fusionada (consolidado, R2).
import { SAT_BIBLIOTECA_ENTRIES } from "./bibliotecaSat";
import { DIOT_BIBLIOTECA_ENTRIES } from "./bibliotecaDiot";
import { ISR_LIBRARY_ENTRIES } from "./bibliotecaIsr";
import { RETENIDO_BIBLIOTECA_ENTRIES } from "./bibliotecaRetenido";
export type BibliotecaEntrada = {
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

export const BIBLIOTECA_ENTRADAS: BibliotecaEntrada[] = [
  ...SAT_BIBLIOTECA_ENTRIES,
  ...DIOT_BIBLIOTECA_ENTRIES,
  ...ISR_LIBRARY_ENTRIES,
  ...RETENIDO_BIBLIOTECA_ENTRIES,
  {
    id: "iva-fecha-limite",
    tema: "Fecha límite de la declaración mensual de IVA",
    queCalcula: "el día límite para presentar la declaración del mes declarado",
    formula: "límite = día 17 del mes siguiente al mes declarado; si el 17 es día inhábil o las oficinas ante las que se presenta permanecen cerradas, el plazo se prorroga al siguiente día hábil (CFF art. 12, quinto párrafo)",
    ejemplo: "noviembre de 2026 → jueves 17 de diciembre de 2026 (hábil, sin prórroga); diciembre de 2026 → domingo 17 de enero de 2027 → lunes 18 de enero de 2027",
    baseLegal: "LIVA art. 5-D; CFF art. 12, quinto párrafo; Decreto del 26 de diciembre de 2013, art. 5.1 (facilidad por sexto dígito del RFC)",
    fuenteOficial: "https://wwwmat.sat.gob.mx/articulo/73134/articulo-5-d — consultada el 2026-12-06",
    versionNorma: "LIVA vigente 2026; CFF vigente 2026",
    revisadoPorContador: "pendiente",
  },
  {
    id: "iva-a-pagar",
    tema: "IVA a pagar del mes",
    queCalcula: "el impuesto a pagar (o el saldo a favor) del mes declarado",
    formula: "IVA a pagar = IVA cobrado − IVA acreditable vigente; IVA acreditable = IVA trasladado − IVA retenido de las facturas recibidas del mes; si el resultado es negativo, es saldo a favor por su valor absoluto",
    ejemplo: "mes de ejemplo compartido: cobrado $2,800.00 − acreditable $1,453.38 = IVA a pagar $1,346.62",
    baseLegal: "LIVA art. 5-D (pago mensual: diferencia entre el impuesto del mes y las cantidades acreditables); LIVA art. 5 (requisitos del acreditamiento)",
    fuenteOficial: "https://wwwmat.sat.gob.mx/articulo/73134/articulo-5-d — consultada el 2026-12-06",
    versionNorma: "LIVA vigente 2026",
    revisadoPorContador: "pendiente",
  },
];

/** Entradas en orden alfabético por tema (español, sin distinguir
 *  acentos), como las lista la vista. */
export const BIBLIOTECA_ENTRADAS_ORDENADAS: BibliotecaEntrada[] = [...BIBLIOTECA_ENTRADAS].sort((a, b) =>
  a.tema.localeCompare(b.tema, "es", { sensitivity: "base" }),
);
