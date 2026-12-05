// Parseo de XML de CFDI 4.0 en el teléfono (2026-12-05, subida de
// facturas dentro del módulo de Análisis).
//
// El XML se lee en el dispositivo con DOMParser, como el lector de
// comprobantes lee la foto. Solo viajan al servidor los campos extraídos
// (exactamente los del esquema de saveInvoices): el XML crudo, los sellos
// y los certificados nunca salen del teléfono. La tasa se lee de
// TasaOCuota, nunca se calcula dividiendo IVA entre subtotal (en gasolina
// la base del IVA excluye el IEPS). El IEPS se extrae aparte y nunca se
// suma al IVA.
export type CfdiParsed = {
  uuid: string;
  issuedDate: string;
  serie: string | null;
  folio: string | null;
  issuerRfc: string;
  issuerName: string | null;
  receiverRfc: string;
  receiverName: string | null;
  cfdiType: "I";
  subtotal: number;
  discount: number;
  total: number;
  currency: "MXN";
  vatAmount: number;
  vatWithheld: number;
  iepsAmount: number;
  taxRate: 0 | 8 | 16 | null;
  cfdiUse: string | null;
  paymentForm: string | null;
  paymentMethod: string | null;
  conceptsCount: number;
  firstConcept: string | null;
};

export type CfdiParseResult =
  | { ok: true; invoice: CfdiParsed }
  | { ok: false; reason: string };

export type InvoiceCandidate = { id: number; concept: string; amount: number; date: string };

// Un archivo en la revisión de subida: su parseo (o el motivo de
// rechazo), los candidatos para ligar y el gasto elegido (nulo = sin ligar).
export type ReviewInvoice = {
  fileName: string;
  parsed: CfdiParsed | null;
  reason: string | null;
  candidates: InvoiceCandidate[];
  selectedMovementId: number | null;
  selectedLabel: string | null;
};

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function localNameOf(el: Element): string {
  return el.localName ?? (el.tagName.includes(":") ? el.tagName.split(":").pop() ?? "" : el.tagName);
}
function childrenNamed(el: Element, name: string): Element[] {
  return Array.from(el.children).filter((c) => localNameOf(c) === name);
}
function firstNamed(el: Element, name: string): Element | null {
  return childrenNamed(el, name)[0] ?? null;
}
function numAttr(el: Element | null, name: string): number {
  if (el == null) return NaN;
  const n = Number(el.getAttribute(name));
  return Number.isFinite(n) ? n : NaN;
}

/** Lee un XML de CFDI 4.0 y extrae solo los campos que guarda la app. */
export function parseCfdiXml(xmlText: string): CfdiParseResult {
  const text = (xmlText ?? "").trim();
  if (!text) return { ok: false, reason: "No es un XML de CFDI válido" };
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(text, "text/xml");
  } catch {
    return { ok: false, reason: "No es un XML de CFDI válido" };
  }
  if (doc.getElementsByTagName("parsererror").length > 0) {
    return { ok: false, reason: "No es un XML de CFDI válido" };
  }
  const root = doc.documentElement;
  if (!root || localNameOf(root) !== "Comprobante") {
    return { ok: false, reason: "No es un XML de CFDI válido" };
  }
  const version = root.getAttribute("Version");
  if (version === "3.3") return { ok: false, reason: "Este XML es CFDI 3.3; solo se acepta 4.0" };
  if (version !== "4.0") return { ok: false, reason: "Este XML no es CFDI 4.0" };
  const cfdiType = root.getAttribute("TipoDeComprobante");
  if (cfdiType !== "I") return { ok: false, reason: "Solo se aceptan facturas de tipo ingreso (I)" };
  const currency = root.getAttribute("Moneda") ?? "MXN";
  if (currency !== "MXN") return { ok: false, reason: "Solo se aceptan facturas en pesos (MXN)" };
  const fecha = root.getAttribute("Fecha") ?? "";
  const issuedDate = fecha.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issuedDate)) return { ok: false, reason: "No es un XML de CFDI válido" };
  const subtotal = numAttr(root, "SubTotal");
  const discount = numAttr(root, "Descuento");
  const total = numAttr(root, "Total");
  if (!Number.isFinite(subtotal) || subtotal < 0 || !Number.isFinite(total) || total <= 0) {
    return { ok: false, reason: "No es un XML de CFDI válido" };
  }
  const discountValue = Number.isFinite(discount) ? Math.max(0, discount) : 0;
  const emisor = firstNamed(root, "Emisor");
  const receptor = firstNamed(root, "Receptor");
  const issuerRfc = emisor?.getAttribute("Rfc") ?? "";
  const receiverRfc = receptor?.getAttribute("Rfc") ?? "";
  if (issuerRfc.length < 12 || receiverRfc.length < 12) {
    return { ok: false, reason: "No es un XML de CFDI válido" };
  }
  const complemento = firstNamed(root, "Complemento");
  const timbre = complemento ? firstNamed(complemento, "TimbreFiscalDigital") : null;
  const uuid = timbre?.getAttribute("UUID") ?? "";
  if (!UUID_RE.test(uuid)) return { ok: false, reason: "Este XML no trae folio fiscal (UUID)" };
  const impuestos = firstNamed(root, "Impuestos");
  const traslados = impuestos ? childrenNamed(firstNamed(impuestos, "Traslados") ?? impuestos, "Traslado") : [];
  const retenciones = impuestos ? childrenNamed(firstNamed(impuestos, "Retenciones") ?? impuestos, "Retencion") : [];
  const sumImpuesto = (list: Element[], impuesto: string): number =>
    list.filter((el) => el.getAttribute("Impuesto") === impuesto).reduce((s, el) => s + (numAttr(el, "Importe") || 0), 0);
  const vatAmount = Math.round(sumImpuesto(traslados, "002") * 100) / 100;
  const vatWithheld = Math.round(sumImpuesto(retenciones, "002") * 100) / 100;
  const iepsAmount = Math.round(sumImpuesto(traslados, "003") * 100) / 100;
  const allTraslados = traslados.reduce((s, el) => s + (numAttr(el, "Importe") || 0), 0);
  const allRetenciones = retenciones.reduce((s, el) => s + (numAttr(el, "Importe") || 0), 0);
  // Los importes deben cuadrar: Total = SubTotal − Descuento +
  // Trasladados − Retenidos, con tolerancia de $0.05 por redondeo.
  if (Math.abs(total - (subtotal - discountValue + allTraslados - allRetenciones)) > 0.05) {
    return { ok: false, reason: "Los importes del XML no cuadran" };
  }
  const ivaRates = traslados
    .filter((el) => el.getAttribute("Impuesto") === "002")
    .map((el) => numAttr(el, "TasaOCuota"))
    .filter((n) => Number.isFinite(n));
  let taxRate: 0 | 8 | 16 | null = null;
  if (ivaRates.length > 0 && ivaRates.every((r) => r === ivaRates[0])) {
    const pct = Math.round((ivaRates[0] as number) * 100);
    taxRate = pct === 16 || pct === 8 || pct === 0 ? pct : null;
  }
  const conceptos = firstNamed(root, "Conceptos");
  const conceptoList = conceptos ? childrenNamed(conceptos, "Concepto") : [];
  const firstConcept = conceptoList[0]?.getAttribute("Descripcion") ?? null;
  return {
    ok: true,
    invoice: {
      uuid,
      issuedDate,
      serie: root.getAttribute("Serie"),
      folio: root.getAttribute("Folio"),
      issuerRfc,
      issuerName: emisor?.getAttribute("Nombre") ?? null,
      receiverRfc,
      receiverName: receptor?.getAttribute("Nombre") ?? null,
      cfdiType: "I",
      subtotal: Math.round(subtotal * 100) / 100,
      discount: Math.round(discountValue * 100) / 100,
      total: Math.round(total * 100) / 100,
      currency: "MXN",
      vatAmount,
      vatWithheld,
      iepsAmount,
      taxRate,
      cfdiUse: receptor?.getAttribute("UsoCFDI") ?? null,
      paymentForm: root.getAttribute("FormaPago"),
      paymentMethod: root.getAttribute("MetodoPago"),
      conceptsCount: conceptoList.length,
      firstConcept,
    },
  };
}
