// DIOT: archivo nuevo diot-YYYY-MM.txt (pista #8 del paquete contable).
// Un renglón por proveedor y tipo de operación, 54 campos separados por
// |, sin encabezados, sin pipe al final, saltos CRLF, UTF-8 sin BOM.
// Layout del Instructivo para el armado del archivo de carga masiva
// DIOT del SAT (enero 2025, periodos 2025 en adelante). Base: lo pagado,
// no lo facturado (PUE entra; PPD queda fuera y se lista). Solo se
// descarga lo resuelto: un renglón que no pasa la validación no entra.
// La app no envía nada al SAT: el archivo es para subirlo en el portal.
import { downloadTextFile } from "./csv";

// Un renglón listo para el archivo: los importes van al centavo (el
// redondeo a pesos enteros se hace aquí, una sola vez por proveedor y
// por campo). value* es base (subtotal − descuento); vat* es trasladado
// − retenido del bloque.
export type DiotFileRow = {
  issuerRfc: string;
  operationType: string;
  thirdPartyType: string;
  value16: number; vat16: number;
  valueBorderN: number; vatBorderN: number;
  valueBorderS: number; vatBorderS: number;
  value0: number; valueExempt: number;
  withheld: number;
  manifest: "01" | "02";
};

// Redondeo a pesos enteros (CFF art. 20, por confirmar con el
// contador): de .01 a .50 baja a la unidad inmediata anterior; de .51
// a .99 sube a la inmediata superior. Nunca se redondea factura por
// factura. Los importes de la DIOT nunca son negativos.
export function roundDiotPesos(n: number): number {
  const cents = Math.round(n * 100);
  const pesos = Math.floor(cents / 100);
  return cents % 100 > 50 ? pesos + 1 : pesos;
}

export function diotFilename(month: string): string {
  return `diot-${month}.txt`;
}

const RFC_RE = /^[A-Z0-9]{12,13}$/;
const OPERATIONS_04 = ["02", "03", "06", "08", "85"];
const OPERATIONS_15 = ["87"];

// Un renglón del archivo, o null si no pasa la validación del SAT
// (§4.1 de la especificación): 54 campos exactos; RFC de 12 o 13
// posiciones en mayúsculas; combinación tercero/operación válida; el
// IVA acreditable de un bloque solo se escribe cuando el valor de los
// actos es mayor que cero y no puede exceder el 16% del valor del
// acto (redondeado); el manifiesto es obligatorio (01 o 02).
export function buildDiotLine(row: DiotFileRow): string | null {
  const rfc = row.issuerRfc.toUpperCase();
  if (!RFC_RE.test(rfc)) return null;
  const validOps = row.thirdPartyType === "15" ? OPERATIONS_15 : OPERATIONS_04;
  if (!validOps.includes(row.operationType)) return null;
  if (row.thirdPartyType !== "04" && row.thirdPartyType !== "15") return null;
  if (row.manifest !== "01" && row.manifest !== "02") return null;
  const v16 = roundDiotPesos(row.value16);
  const vat16 = roundDiotPesos(row.vat16);
  const vBN = roundDiotPesos(row.valueBorderN);
  const vatBN = roundDiotPesos(row.vatBorderN);
  const vBS = roundDiotPesos(row.valueBorderS);
  const vatBS = roundDiotPesos(row.vatBorderS);
  const v0 = roundDiotPesos(row.value0);
  const vEx = roundDiotPesos(row.valueExempt);
  const wth = roundDiotPesos(row.withheld);
  if ((vat16 > 0 && v16 <= 0) || vat16 > roundDiotPesos(v16 * 0.16)) return null;
  if ((vatBN > 0 && vBN <= 0) || vatBN > roundDiotPesos(vBN * 0.16)) return null;
  if ((vatBS > 0 && vBS <= 0) || vatBS > roundDiotPesos(vBS * 0.16)) return null;
  const fields: (string | number)[] = [
    row.thirdPartyType, row.operationType, rfc, "", "", "", "",
    vBN, 0, vBS, 0, v16, 0, 0, 0, 0, 0,
    vatBN, 0, vatBS, 0, vat16, 0, 0, 0, 0, 0,
    // Campos 28–47: IVA no acreditable, en 0 en v1 (§4.6).
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    wth, 0, vEx, v0, 0, 0, row.manifest,
  ];
  if (fields.length !== 54) return null;
  return fields.join("|");
}

// El archivo completo (solo renglones listos), o null si algún renglón
// no pasa la validación: el archivo nunca miente con un valor supuesto.
export function buildDiotFile(rows: DiotFileRow[]): string | null {
  const lines: string[] = [];
  for (const row of rows) {
    const line = buildDiotLine(row);
    if (line == null) return null;
    lines.push(line);
  }
  return lines.join("\r\n");
}

// Descarga el archivo en el teléfono (mismo patrón que el CSV). false
// si algún renglón no pasa la validación y no se descargó nada.
export function downloadDiotFile(month: string, rows: DiotFileRow[]): boolean {
  const text = buildDiotFile(rows);
  if (text == null) return false;
  downloadTextFile(diotFilename(month), text, "text/plain;charset=utf-8");
  return true;
}
