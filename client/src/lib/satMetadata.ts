// Parseo de la metadata del SAT en el teléfono (pista #5 del paquete
// contable, 2026-12-06, validación SAT por metadata).
//
// La metadata es el archivo de texto que usted baja del portal del SAT
// («Consulta, cancela y recupera tus facturas»): los datos representativos
// de cada factura — folio fiscal, RFC y nombre de emisor y receptor, fechas
// de emisión y certificación, PAC, total, efecto, estado del comprobante
// y, en su caso, fecha de cancelación. El archivo se lee en el dispositivo
// y solo viajan al servidor los campos extraídos: el archivo crudo nunca
// sale del teléfono, como el XML crudo nunca sale (lib/cfdi.ts).
//
// El formato exacto (orden de columnas y separador) no se verificó en una
// fuente oficial directa (pregunta §10.5 de la especificación): el parseo
// detecta el separador entre `~`, `|`, tabulación y coma, y acepta
// encabezado o no. Columnas por posición según el orden del SAT o por
// nombre de encabezado cuando lo trae. La metadata NO trae IVA: el cruce
// compara UUID + total y el efecto en el acreditable se calcula con el IVA
// que la app ya guarda de esa factura.
export type SatMetadataRow = {
  uuid: string;
  issuerRfc: string;
  issuerName: string | null;
  total: number;
  issuedDate: string;
  status: "Vigente" | "Cancelado";
  cancelledAt: string | null;
  efecto: string | null;
};

export type SatMetadataRejected = { line: number; reason: string };

export type SatMetadataParseResult =
  | {
      ok: true;
      rows: SatMetadataRow[];
      rejected: SatMetadataRejected[];
      duplicates: number;
      receiverRfcs: string[];
      separator: string;
      hasHeader: boolean;
      periodStart: string | null;
      periodEnd: string | null;
    }
  | { ok: false; reason: string };

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_DMY_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;

// Columnas de la metadata según el orden del SAT (folio fiscal, RFC
// emisor, nombre emisor, RFC receptor, nombre receptor, fecha de emisión,
// fecha de certificación, PAC, total, efecto, estado, fecha de
// cancelación). El orden exacto se confirma con un archivo real del SAT
// (§10.5): si el archivo trae encabezado, manda el nombre de la columna.
const POSITIONAL_COLUMNS = [
  "uuid", "issuerRfc", "issuerName", "receiverRfc", "receiverName",
  "issuedDate", "certifiedDate", "pac", "total", "efecto", "status", "cancelledAt",
] as const;

function normHeader(h: string): string {
  return h
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

const HEADER_ALIASES: Record<string, string> = {
  foliofiscal: "uuid",
  uuid: "uuid",
  folio: "uuid",
  folofiscal: "uuid",
  rfcemisor: "issuerRfc",
  rfcdelemisor: "issuerRfc",
  nombreemisor: "issuerName",
  nombredelemisor: "issuerName",
  emisor: "issuerName",
  rfcreceptor: "receiverRfc",
  rfcdelreceptor: "receiverRfc",
  nombrereceptor: "receiverName",
  nombredelreceptor: "receiverName",
  receptor: "receiverName",
  fechadeemision: "issuedDate",
  fechaemision: "issuedDate",
  fecha: "issuedDate",
  fechadecertificacion: "certifiedDate",
  fechacertificacion: "certifiedDate",
  pac: "pac",
  total: "total",
  importetotal: "total",
  efecto: "efecto",
  efectodelcomprobante: "efecto",
  estado: "status",
  estadodelcomprobante: "status",
  estatus: "status",
  fechadecancelacion: "cancelledAt",
  fechacancelacion: "cancelledAt",
};

const REQUIRED_COLUMNS = ["uuid", "issuerRfc", "total", "issuedDate", "status"] as const;

function splitLine(line: string, sep: string): string[] {
  return line.split(sep).map((c) => c.trim());
}

function parseTotal(raw: string): number | null {
  let s = raw.trim().replace(/^\$/, "").replace(/\s/g, "");
  if (s === "") return null;
  // Miles con coma y decimales con punto ("1,000.00"): la coma es de miles.
  if (s.includes(",") && s.includes(".")) s = s.replace(/,/g, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseDate(raw: string): string | null {
  const s = raw.trim();
  if (DATE_RE.test(s)) return s;
  const dmy = DATE_DMY_RE.exec(s);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return null;
}

/** Lee un archivo de metadata del SAT y extrae solo los campos que guarda
 *  la app. Fila inválida: se lista con su motivo y no se envía; el resto
 *  sí. UUID duplicado dentro del archivo: se toma la primera aparición y
 *  se cuenta como duplicado. */
export function parseSatMetadata(text: string): SatMetadataParseResult {
  const rawLines = (text ?? "").split(/\r\n|\n|\r/);
  const lines = rawLines.map((l, i) => ({ line: l, no: i + 1 })).filter(({ line }) => line.trim() !== "");
  if (lines.length === 0) return { ok: false, reason: "El archivo no trae filas de metadata." };
  const first = lines[0]!.line;
  // Separador: el que produce las 12 columnas esperadas en la primera
  // línea con contenido; si varios lo hacen, manda `~`, luego `|`,
  // tabulación y coma, en ese orden.
  const separators = ["~", "|", "\t", ","];
  let separator: string | null = null;
  for (const sep of separators) {
    if (splitLine(first, sep).length === POSITIONAL_COLUMNS.length) { separator = sep; break; }
  }
  if (separator == null) return { ok: false, reason: "No se reconoce el formato del archivo de metadata." };
  const firstCells = splitLine(first, separator);
  // Encabezado: la primera línea no trae un UUID válido en la columna del
  // folio (posición 0 por orden del SAT, o la columna «folio fiscal» por
  // nombre si el encabezado la trae).
  let hasHeader = false;
  let colIndex = new Map<string, number>();
  POSITIONAL_COLUMNS.forEach((c, i) => colIndex.set(c, i));
  if (!UUID_RE.test(firstCells[0] ?? "")) {
    hasHeader = true;
    const byName = new Map<string, number>();
    firstCells.forEach((cell, i) => {
      const key = HEADER_ALIASES[normHeader(cell)];
      if (key && !byName.has(key)) byName.set(key, i);
    });
    const missing = REQUIRED_COLUMNS.filter((c) => !byName.has(c));
    if (missing.length > 0) {
      return { ok: false, reason: `El encabezado no trae la columna ${missing[0] === "uuid" ? "del folio fiscal" : missing[0] === "issuerRfc" ? "del RFC emisor" : missing[0] === "total" ? "del total" : missing[0] === "issuedDate" ? "de la fecha de emisión" : "del estado"}.` };
    }
    colIndex = byName as Map<string, number>;
  }
  const rows: SatMetadataRow[] = [];
  const rejected: SatMetadataRejected[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  const receiverRfcs = new Set<string>();
  let periodStart: string | null = null;
  let periodEnd: string | null = null;
  const dataLines = hasHeader ? lines.slice(1) : lines;
  for (const { line, no } of dataLines) {
    const cells = splitLine(line, separator);
    const at = (col: string): string => cells[colIndex.get(col) ?? -1] ?? "";
    const uuid = at("uuid");
    if (!UUID_RE.test(uuid)) { rejected.push({ line: no, reason: "sin folio fiscal válido" }); continue; }
    const key = uuid.toLowerCase();
    if (seen.has(key)) { duplicates++; rejected.push({ line: no, reason: "UUID duplicado en el archivo" }); continue; }
    seen.add(key);
    const total = parseTotal(at("total"));
    if (total == null || total <= 0) { rejected.push({ line: no, reason: "sin total válido" }); continue; }
    const issuedDate = parseDate(at("issuedDate"));
    if (issuedDate == null) { rejected.push({ line: no, reason: "sin fecha de emisión válida" }); continue; }
    const statusRaw = at("status").trim().toLowerCase();
    if (statusRaw !== "vigente" && statusRaw !== "cancelado") { rejected.push({ line: no, reason: "sin estado válido (debe ser Vigente o Cancelado)" }); continue; }
    const status = statusRaw === "vigente" ? "Vigente" : "Cancelado";
    const cancelledRaw = at("cancelledAt");
    // La fecha de cancelación es informativa: si viene mal formada se
    // deja en nulo, sin rechazar la fila (la cancelación es lo que manda).
    const cancelledAt = cancelledRaw === "" ? null : parseDate(cancelledRaw);
    const issuerRfc = at("issuerRfc");
    if (issuerRfc.length < 12 || issuerRfc.length > 13) { rejected.push({ line: no, reason: "sin RFC emisor válido" }); continue; }
    const receiverRfc = at("receiverRfc");
    if (receiverRfc !== "") receiverRfcs.add(receiverRfc);
    const efectoRaw = at("efecto").trim().toUpperCase();
    rows.push({
      uuid,
      issuerRfc,
      issuerName: at("issuerName") || null,
      total: Math.round(total * 100) / 100,
      issuedDate,
      status,
      cancelledAt,
      efecto: efectoRaw === "" ? null : efectoRaw,
    });
    if (periodStart == null || issuedDate < periodStart) periodStart = issuedDate;
    if (periodEnd == null || issuedDate > periodEnd) periodEnd = issuedDate;
  }
  if (rows.length === 0) {
    const firstRejection = rejected[0];
    return { ok: false, reason: firstRejection ? `Ninguna fila es válida (${firstRejection.reason}).` : "El archivo no trae filas de metadata." };
  }
  return {
    ok: true,
    rows,
    rejected,
    duplicates,
    receiverRfcs: [...receiverRfcs],
    separator,
    hasHeader,
    periodStart,
    periodEnd,
  };
}

// Insignia de estado SAT de una factura (§6.5 de la especificación).
export type SatStatusLabel = "Vigente" | "Cancelada — excluida del acreditable" | "Cancelada — pendiente de confirmar" | "Sin verificar" | "No coincide" | "Sin validar";
export function satStatusLabel(status: string | null | undefined): SatStatusLabel {
  switch (status) {
    case "vigente": return "Vigente";
    case "cancelada_confirmada": return "Cancelada — excluida del acreditable";
    case "cancelada": return "Cancelada — pendiente de confirmar";
    case "sin_metadata": return "Sin verificar";
    case "no_coincide": return "No coincide";
    default: return "Sin validar";
  }
}
