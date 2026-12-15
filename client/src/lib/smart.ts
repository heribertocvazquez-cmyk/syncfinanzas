// Ayudas para las mejoras ligeras: sugerencia de categoría, lectura de
// comprobantes, dictado por voz y reglas de auto-categorización. Todo corre
// en el dispositivo, sin servicios de pago.

export type SimpleCategory = { id: number; name: string; kind: string; subcategories: string[]; isActive?: number };
export type SimpleRule = { id: number; keyword: string; categoryId: number };

export function normText(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Palabras de comercios y servicios comunes en México → nombre de categoría.
// Se usa solo como sugerencia; la persona siempre puede corregirla.
const STORE_KEYWORDS: [string, string][] = [
  ["walmart", "Alimentación"], ["soriana", "Alimentación"], ["chedraui", "Alimentación"], ["heb", "Alimentación"], ["aurrera", "Alimentación"], ["super", "Alimentación"], ["supermercado", "Alimentación"], ["mercado", "Alimentación"], ["oxxo", "Alimentación"], ["seven", "Alimentación"], ["abarrotes", "Alimentación"], ["carniceria", "Alimentación"], ["panaderia", "Alimentación"], ["tortilleria", "Alimentación"], ["restaurante", "Alimentación"], ["comida", "Alimentación"], ["cafe", "Alimentación"], ["starbucks", "Alimentación"], ["taqueria", "Alimentación"], ["tienda", "Alimentación"],
  ["gasolin", "Transporte"], ["pemex", "Transporte"], ["shell", "Transporte"], ["g500", "Transporte"], ["uber", "Transporte"], ["didi", "Transporte"], ["taxi", "Transporte"], ["metro", "Transporte"], ["autobus", "Transporte"], ["estacionamiento", "Transporte"], ["peaje", "Transporte"], ["caseta", "Transporte"],
  ["farmacia", "Salud"], ["similares", "Salud"], ["benavides", "Salud"], ["san pablo", "Salud"], ["doctor", "Salud"], ["dentista", "Salud"], ["hospital", "Salud"], ["laboratorio", "Salud"], ["clinica", "Salud"],
  ["netflix", "Entretenimiento"], ["spotify", "Entretenimiento"], ["cine", "Entretenimiento"], ["cinemex", "Entretenimiento"], ["cinepolis", "Entretenimiento"], ["disney", "Entretenimiento"], ["prime video", "Entretenimiento"], ["teatro", "Entretenimiento"], ["concierto", "Entretenimiento"],
  ["cfe", "Servicios"], ["telmex", "Servicios"], ["izzi", "Servicios"], ["totalplay", "Servicios"], ["internet", "Servicios"], ["telefono", "Servicios"], ["celular", "Servicios"], ["telcel", "Servicios"], ["movistar", "Servicios"], ["att", "Servicios"], ["agua", "Servicios"],
  ["ropa", "Vestido"], ["zapatos", "Vestido"], ["liverpool", "Vestido"], ["palacio", "Vestido"], ["sears", "Vestido"], ["zara", "Vestido"], ["calzado", "Vestido"],
  ["colegiatura", "Educación"], ["escuela", "Educación"], ["universidad", "Educación"], ["curso", "Educación"], ["libro", "Educación"], ["colegio", "Educación"],
  ["renta", "Vivienda"], ["hipoteca", "Vivienda"], ["predial", "Vivienda"], ["mantenimiento", "Vivienda"],
  ["salon", "Cuidado personal"], ["barberia", "Cuidado personal"], ["estetica", "Cuidado personal"], ["peluqueria", "Cuidado personal"], ["cosmetico", "Cuidado personal"],
  ["mueble", "Hogar"], ["ferreteria", "Hogar"], ["home depot", "Hogar"], ["decoracion", "Hogar"],
];

// Devuelve la categoría sugerida para un texto (concepto, tienda o línea del
// comprobante). Primero las reglas del hogar, luego subcategorías y nombres
// de categoría, y por último las palabras de comercios comunes.
export function suggestCategoryId(categories: SimpleCategory[], text: string, rules?: SimpleRule[]): number | null {
  const t = normText(text);
  if (!t) return null;
  if (rules) {
    for (const r of rules) {
      const kw = normText(r.keyword);
      if (kw && t.includes(kw)) {
        const cat = categories.find((c) => c.id === r.categoryId);
        if (cat) return cat.id;
      }
    }
  }
  for (const c of categories) {
    for (const sb of c.subcategories) {
      const s = normText(sb);
      if (s.length >= 3 && t.includes(s)) return c.id;
    }
    const name = normText(c.name);
    if (name.length >= 3 && t.includes(name)) return c.id;
  }
  for (const [kw, name] of STORE_KEYWORDS) {
    if (t.includes(kw)) {
      const cat = categories.find((c) => normText(c.name) === normText(name));
      if (cat) return cat.id;
    }
  }
  return null;
}

// Primera regla cuya palabra aparezca dentro del concepto, o null.
export function matchRule(rules: SimpleRule[], concept: string): SimpleRule | null {
  const t = normText(concept);
  if (!t) return null;
  for (const r of rules) {
    const kw = normText(r.keyword);
    if (kw && t.includes(kw)) return r;
  }
  return null;
}

// ---- Lectura de comprobantes (texto de OCR) ----

export type ReceiptItem = { name: string; amount: number };
// Lectura completa de un comprobante: lo que llena el formulario (comercio,
// fecha, total) más el detalle que solo se muestra para revisar (subtotal,
// RFC, forma de pago, artículos y si la suma de artículos cuadra con el
// total). Nada de este detalle se guarda con el movimiento.
export type ReceiptRead = {
  store: string | null; date: string | null; total: number | null;
  subtotal: number | null; rfc: string | null; payment: string | null;
  items: ReceiptItem[]; itemsSum: number | null; sumsMatch: boolean | null;
  // Total derivado de la suma de los artículos (2026-12-05): cuando el
  // ticket no trae línea de total ni los respaldos encuentran importe,
  // pero se leyeron al menos 2 artículos. La interfaz ya pide confirmar
  // el importe antes de guardar, esa es la salvaguarda.
  totalFromItems: boolean;
  suggestedCategoryLabel: string | null;
  // IVA leído del ticket (2026-12-05): importe sumado de las líneas de
  // IVA y tasa cuando la línea la dice (16, 8, 0 o nulo). «IVA $0.00»
  // significa sin IVA (ivaAmount nulo). IEPS nunca se lee como IVA.
  ivaAmount: number | null; ivaRate: number | null;
};

const MONTHS_ES: Record<string, string> = { ene: "01", feb: "02", mar: "03", abr: "04", may: "05", jun: "06", jul: "07", ago: "08", sep: "09", oct: "10", nov: "11", dic: "12" };

// Importes dentro de una línea: "1,234.56", "$450.00" o "450".
// Con moneyOnly, la línea debe traer un importe con decimales: un
// importe con 1–2 decimales solo vale cuando lleva signo $ («$108.5»,
// el total vertical de un ticket), porque un número suelto con un
// decimal («VERSION 2.5», «1.5 KG») no es un importe; un entero con $
// solo vale con separador de miles («$ 1,000»), así un fragmento
// suelto («$ 4») no se toma por total. Sin signo $, solo valen dos
// decimales, como antes.
function amountsIn(line: string, moneyOnly = false): number[] {
  if (moneyOnly && !/\$\s*(?:\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+\.\d{1,2})|\d+\.\d{2}/.test(line)) return [];
  const out: number[] = [];
  const re = /\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const v = Number(m[1]!.replace(/,/g, ""));
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

// Importes con decimales dentro de una línea ("46.50", "1,234.56", "201,50").
// Los enteros sin decimales no cuentan: una cantidad, un año o un folio no
// es un importe. Igual que todosLosMontos del previo, pero con el manejo
// de miles del lector actual ("1,234.56" son 1234.56, no 1.23).
function decimalAmounts(line: string): number[] {
  const out: number[] = [];
  const re = /\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+,\d{2}|\d+(?:\.\d{1,2})?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const raw = m[1]!;
    if (!/\.\d{1,2}$/.test(raw) && !/,\d{2}$/.test(raw)) continue;
    const v = raw.includes(".") ? Number(raw.replace(/,/g, "")) : Number(raw.replace(",", "."));
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

// Importe DESPUÉS de la etiqueta en la misma línea («Monto $100.00»,
// «Importe: $500.00», «Cantidad: $100.00», «Transferiste $100.00»):
// se toma el PRIMER importe después de la etiqueta. En un comprobante
// de dos columnas las columnas se pegan al leer («Monto $100.00 IVA
// $0.00»): el último importe de la línea sería el IVA, no el monto.
function amountAfterLabel(line: string, bank = false): number | null {
  const m = /\b(monto|importe|cantidad|transfer\w*|enviaste|recibiste|pagaste)/i.exec(line);
  if (!m) return null;
  const rest = line.slice(m.index + m[0].length);
  // En documento bancario, el primer importe tras el rótulo puede traer
  // el signo mal leído («Monto transferido 51,000.00», «Enviaste
  // 51,000.00 a…»): se corrige antes de tomar el importe tal cual.
  if (bank) {
    // El importe puede venir tras una palabra del rótulo («Monto
    // transferido 51,000.00»): se busca la huella en el resto, siempre
    // que no haya un $ intacto antes que ella.
    const t = /(?:^|[\s:])((?:[5S>]\s?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\.?|[5S]\d{3}\.\d{2}))(?![\d,])/.exec(rest);
    if (t && !rest.slice(0, t.index).includes("$")) {
      const v = misreadSignAmount(t[1]!);
      if (v != null) return v;
    }
  }
  const dec = decimalAmounts(rest);
  if (dec.length > 0) return dec[0]!;
  const amts = amountsIn(rest);
  return amts.length > 0 ? amts[0]! : null;
}

// Línea que es solo un importe («$100.00», «100.00 MXN»): en un SPEI de
// dos columnas el valor queda solo en su línea. Sin decimales no cuenta
// (un folio, una fecha o una cuenta no es un importe) y cero no cuenta.
// Excepción: un entero SIN decimales sí cuenta cuando la línea trae
// signo $ o código de moneda («$ 1 MXN», «$ 1,000»): en un comprobante
// de transferencia el importe va así, sin decimales y sin etiqueta, y
// un folio o una CLABE no llevan $ ni moneda. La coma es de miles
// cuando la siguen exactamente 3 dígitos («1,000» → 1000) y decimal
// europeo cuando la siguen 1-2 («201,50» → 201.5); antes «1,000» se
// leía como 1 porque la coma se trataba siempre como decimal.
function bareAmount(line: string): number | null {
  // Moneda completa: sufijo «MXN»/«MN» (Banorte)/«pesos» y prefijo
  // «MXN»/«MN» antes del importe.
  const m = /^(mxn|mn)?\s*(\$)?\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+,\d{1,2}|\d+\.\d{1,2}|\d+)\s*(mxn|mn|pesos)?\.?$/i.exec(line.trim());
  if (!m) return null;
  const raw = m[3]!;
  const isInteger = !/\.\d{1,2}$/.test(raw) && !/,\d{1,2}$/.test(raw);
  if (isInteger && !m[2] && !m[1] && !m[4]) return null;
  const v = raw.includes(".") ? Number(raw.replace(/,/g, ""))
    : /,\d{3}$/.test(raw) ? Number(raw.replace(/,/g, ""))
    : Number(raw.replace(",", "."));
  return Number.isFinite(v) && v > 0 && v < 1000000 ? v : null;
}

// Línea que es solo un importe CON el signo $ («$ 238», «$ 848.23 MXN»),
// con o sin decimales. Sin el signo no vale: un folio, una cuenta o una
// fecha no es un importe. Solo se usa en comprobantes de pago, donde el
// importe va solo en su línea sin decimales.
function dollarOnlyAmount(line: string): number | null {
  const m = /^\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(mxn|mn|pesos)?\.?$/i.exec(line.trim());
  if (!m) return null;
  const v = Number(m[1]!.replace(/,/g, ""));
  return Number.isFinite(v) && v > 0 && v < 1000000 ? v : null;
}

// Importe bancario con el signo mal leído: el OCR lee el $ como «5»,
// «S» o «>» pegado al importe. Banco Azteca pone los centavos en
// superíndice («$2,000.⁰⁰» → «52,000.», centavos perdidos o como «%»
// en la variante preparada, «>2,000.%»); en los demás bancos los
// decimales quedan intactos y el importe se infla sin avisar
// («51,000.00» por $1,000.00, «5500.00» por $500.00, estudio de
// formatos 2026-12-15: 12 de 58 casos). Solo se aplica en documento
// bancario (huellas: clave de rastreo, SPEI, Banxico/CEP, cuenta
// origen/destino, enviaste/recibiste, transferencia) y en posición de
// importe (línea sola, tras rótulo o encabezado de envío), nunca con
// el $ intacto ni en tickets de comercio: un $52,000 real se lee
// «552,000.» o «$52,000.00» y sigue siendo 52000. Huella estricta:
// miles agrupados (o 3 dígitos tras el signo, importe chico) con
// punto/decimales o sufijo de moneda.
function misreadSignAmount(line: string): number | null {
  const m = /^[5S>]\s*(\d{1,3}(?:,\d{3})+|\d{3})(?:\.(\d{1,2})?)?\s*[%°º]?\s*(mxn|mn|pesos)?$/i.exec(line.trim());
  if (!m) return null;
  const v = Number(m[1]!.replace(/,/g, "") + (m[2] ? `.${m[2]}` : ""));
  return Number.isFinite(v) && v > 0 && v < 1000000 ? v : null;
}

// Línea que es solo un importe en documento bancario: además de
// bareAmount, el signo mal leído (arriba), el signo separado con
// moneda («5 1,000 MXN», Mercado Pago) y los miles agrupados sin $ ni
// decimales («1,000»: un folio o una CLABE no van agrupados).
function bankBareAmount(line: string): number | null {
  const mis = misreadSignAmount(line);
  if (mis != null) return mis;
  const sep = /^5\s+(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(mxn|mn|pesos)$/i.exec(line.trim());
  if (sep) {
    const v = Number(sep[1]!.replace(/,/g, ""));
    return Number.isFinite(v) && v > 0 && v < 1000000 ? v : null;
  }
  const bare = bareAmount(line);
  if (bare != null) return bare;
  const grouped = /^(\d{1,3}(?:,\d{3})+)$/.exec(line.trim());
  if (grouped) {
    const v = Number(grouped[1]!.replace(/,/g, ""));
    return v > 0 && v < 1000000 ? v : null;
  }
  return null;
}
// de comercios y giros comunes en México → etiqueta sugerida. La etiqueta
// es solo una sugerencia: la app siempre usa las categorías reales del
// hogar y, si la etiqueta no está, ofrece crearla.
const TICKET_CATEGORY_LABELS: { keys: string[]; label: string }[] = [
  { keys: ["oxxo", "7-eleven", "7 eleven", "circulo k", "tienda de conveniencia"], label: "Tienda de conveniencia" },
  { keys: ["gasolina", "pemex", "combustible", "bp ", "shell", "g500", "oxxo gas"], label: "Transporte y gasolina" },
  { keys: ["farmacia", "guadalajara", "del ahorro", "benavides", "similares"], label: "Salud y farmacia" },
  { keys: ["walmart", "soriana", "chedraui", "bodega aurrera", "aurrera", "la comer", "heb", "h-e-b", "super", "mercado", "abarrotes"], label: "Súper y despensa" },
  { keys: ["restaurante", "restaurant", "tacos", "cocina", "cafe", "café", "pizza", "hamburguesa", "sushi", "comida"], label: "Comida fuera de casa" },
  { keys: ["cfe", "telmex", "izzi", "totalplay", "agua", "predial", "luz"], label: "Hogar y servicios" },
  { keys: ["cinepolis", "cinemex", "cine", "teatro", "concierto"], label: "Entretenimiento" },
];

export function suggestTicketCategoryLabel(text: string): string | null {
  // «mercado pago» es la billetera, no un mercado: sin quitar la frase,
  // la palabra «mercado» dispararía «Súper y despensa» antes de llegar
  // a CFE/Telmex.
  const bag = text.toLowerCase().replace(/mercado\s*pago/g, " ");
  for (const c of TICKET_CATEGORY_LABELS) {
    for (const k of c.keys) if (bag.includes(k)) return c.label;
  }
  return null;
}

export type OcrCategoryResult = { id: number } | { label: string } | null;

// Resuelve la categoría de un comprobante leído contra las categorías
// reales del hogar: primero el nombre exacto de la etiqueta sugerida,
// luego las reglas y palabras del comercio y los artículos; si nada
// coincide, devuelve la etiqueta para ofrecer crearla.
export function resolveReceiptCategory(categories: SimpleCategory[], parsed: ReceiptRead, kind: "income" | "expense", rules?: SimpleRule[]): OcrCategoryResult {
  const cats = categories.filter((c) => c.kind === kind && c.isActive === 1);
  if (parsed.suggestedCategoryLabel) {
    const label = parsed.suggestedCategoryLabel;
    const byName = cats.find((c) => normText(c.name) === normText(label));
    if (byName) return { id: byName.id };
  }
  const haystack = [parsed.store, ...parsed.items.map((i) => i.name)].filter(Boolean).join(" ");
  if (haystack.trim()) {
    const id = suggestCategoryId(categories, haystack, rules);
    if (id != null) {
      const cat = cats.find((c) => c.id === id);
      if (cat) return { id: cat.id };
    }
  }
  if (parsed.suggestedCategoryLabel) return { label: parsed.suggestedCategoryLabel };
  return null;
}

// El nombre del comercio solo se usa si se lee limpio. El OCR a veces
// devuelve las primeras líneas hechas fragmentos sueltos ("Edi Br a. A EX
// pe C TE ae.") que no son un nombre usable: antes pasaban el filtro y
// quedaban como concepto del gasto. Se acepta solo si hay palabras
// reales: al menos una palabra de 3+ letras, la mayoría de las letras en
// palabras de 3+ letras y como mucho una letra suelta. Si ninguna línea
// pasa, el comercio queda vacío y la persona escribe el concepto.
export function isCleanStoreName(line: string): boolean {
  const tokens = line
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}]/gu, ""))
    .filter(Boolean);
  if (tokens.length === 0) return false;
  const letters = tokens.reduce((a, t) => a + t.length, 0);
  const longTokens = tokens.filter((t) => t.length >= 3);
  const longLetters = longTokens.reduce((a, t) => a + t.length, 0);
  const singleLetters = tokens.filter((t) => t.length === 1).length;
  return letters >= 3 && longTokens.length >= 1 && longLetters / letters >= 0.5 && singleLetters <= 1;
}

// Año de dos dígitos: el año más cercano a hoy (ventana de ±50 años).
// Un ticket de hoy que dice "26" es 2026, no 1926; uno que dice "99" es
// 1999. Antes se sumaba 2000 fijo, así que "99" salía 2099.
export function resolveTwoDigitYear(yy: number, refYear: number): number {
  const base = refYear - (refYear % 100);
  let y = base + yy;
  if (y >= refYear + 50) y -= 100;
  if (y < refYear - 50) y += 100;
  return y;
}

// Fecha de calendario real (el 31 de febrero no existe, ni el 29 de
// febrero en un año no bisiesto). El lector antes aceptaba cualquier día
// de 1 a 31.
export function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Estado de una fecha leída de un comprobante frente a hoy. Una fecha de
// otro año, o en el futuro, casi siempre es una lectura mal hecha del año
// (en un ticket térmico el 6 se lee 7 y el 2 se lee 1: "2026" sale
// "2017"), así que no se guarda en silencio: la app pide confirmar la
// fecha de origen del gasto antes de guardar.
export type ReceiptDateStatus = "ok" | "none" | "future" | "other-year" | "invalid";
export function checkReceiptDate(dateIso: string | null, todayIso?: string): { status: ReceiptDateStatus; year: number | null } {
  if (!dateIso) return { status: "none", year: null };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!m) return { status: "invalid", year: null };
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (!isValidCalendarDate(y, mo, d)) return { status: "invalid", year: y };
  const today = todayIso ?? new Date().toISOString().slice(0, 10);
  if (dateIso > today) return { status: "future", year: y };
  if (y !== Number(today.slice(0, 4))) return { status: "other-year", year: y };
  return { status: "ok", year: y };
}

// La fecha leída que está pendiente de confirmación: la fecha que leyó
// el comprobante y el motivo por el que no se aplicó en silencio.
export type ReceiptDateCheck = { readDate: string; reason: "future" | "other-year" };

export function parseReceiptText(text: string, todayIso?: string): ReceiptRead {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // Comprobante de transferencia (SPEI): no trae línea de "total"; el
  // importe va en la línea "Monto", "Importe" o "Cantidad", en la línea
  // de la transferencia misma («Transferiste $100.00») o solo en su
  // línea («$100.00» grande arriba, como en la pantalla de la app del
  // banco). Se detecta por las palabras de transferencia, pero la línea
  // de total de un ticket siempre gana. Banco Azteca no dice
  // «transferencia» ni «SPEI»: dice «Enviaste a una cuenta», «Cuenta
  // origen/destino», «Clave de rastreo» y enlaza a banxico.org.mx/cep
  // (comprobante de Rebeca, 2026-12-15); BanCoppel en validación dice
  // «Envío de dinero» con «Folio de operación», Scotiabank/Spin
  // «Enviaste», el CEP «Comprobante electrónico de pago» (estudio de
  // formatos bancarios, 2026-12-15).
  const isTransferDoc = /transfer|traspaso|spei|clave de rastreo|cuenta origen|cuenta destino|enviaste|recibiste|banxico|comprobante electronico de pago|folio de operacion|numero de autorizacion|envio de dinero/.test(normText(text));
  // Documento bancario (huellas fuertes): habilita la corrección del
  // signo mal leído y la ruta «Monto» aunque no haya palabra de
  // transferencia (homologación Banxico desde el 14 dic 2026: campo
  // «Monto» predominante obligatorio). Un ticket de comercio con folio
  // o referencia a secas NO es documento bancario.
  const isBankDoc = /clave de rastreo|cuenta origen|cuenta destino|spei|banxico|comprobante electronico de pago|enviaste|recibiste|transferencia|traspaso|envio de dinero|numero de autorizacion|folio de operacion/.test(normText(text));
  // Comprobante de pago (Mercado Pago Wallet): el importe va solo en su
  // línea arriba («$ 238») sin decimales y sin línea de «total», y el
  // servicio pagado (CFE, Telmex) es la línea que sigue al importe.
  const isPaymentReceipt = /comprobante de pago/.test(normText(text));
  // Artículos: líneas con importe al final, que no sean totales, impuestos
  // ni pago. Igual que en el previo. Se leen ANTES que el total porque
  // el total puede derivarse de su suma cuando no hay línea de total.
  const itemSkip = /total|iva|impuesto|cambio|efectivo|tarjeta|recib|saldo|puntos|redondeo|descuento|monto|importe|folio|clave|rastreo|cuenta|beneficiario|ordenante|concepto|banco|fecha|hora|operacion|spei/i;
  const items: ReceiptItem[] = [];
  for (const l of lines) {
    if (itemSkip.test(l)) continue;
    const amts = decimalAmounts(l);
    if (amts.length === 0) continue;
    const name = l
      .replace(/[\s$]*\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?\s*$/, "")
      .replace(/[\s$]*\d+,\d{2}\s*$/, "")
      .trim();
    if (name.length < 3 || !/[A-Za-zÁÉÍÓÚÑ]/i.test(name)) continue;
    if (/^\d+$/.test(name)) continue;
    items.push({ name: name.replace(/\s{2,}/g, " "), amount: amts[amts.length - 1]! });
    if (items.length >= 40) break;
  }
  const itemsSum = items.length > 0 ? items.reduce((a, i) => a + i.amount, 0) : null;
  let total: number | null = null;
  let totalFromItems = false;
  // La línea de total es la que dice "total" sin ser "subtotal".
  const totalLines = lines.filter((l) => {
    const n = normText(l);
    return n.includes("total") && !n.includes("subtotal") && !n.includes("sub total");
  });
  for (const l of totalLines) {
    // En documento bancario la línea «Total» puede traer el signo mal
    // leído («Total 51,000.00» en Spin/Hey): se corrige solo con la
    // huella estricta y sin $ intacto delante.
    if (isBankDoc) {
      const t = /(?:^|[\s:])((?:[5S>]\s?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\.?|[5S]\d{3}\.\d{2}))(?![\d,])/.exec(l);
      const v = t ? misreadSignAmount(t[1]!) : null;
      if (v != null) { total = v; continue; }
    }
    const amts = amountsIn(l);
    if (amts.length > 0) total = amts[amts.length - 1]!;
  }
  // Comprobante de pago sin palabra «total» (UVM, 2026-12-14): el total
  // viene rotulado «Monto pagado» (o «Importe pagado», «Cantidad
  // pagada», «Monto de la operación», «Importe a pagar») con el importe
  // en la misma línea o solo en la siguiente. Sin este rótulo el total
  // solo salía por el respaldo del importe suelto, que exige que el
  // importe quede solo en su línea: si el OCR pega rótulo e importe
  // («Monto pagado $3,365.00») o lee mal el signo («S3,365.00»), el
  // respaldo del último tercio tomaba el concepto mayor ($1,295) como
  // total. El rótulo exige calificador (pagado/a pagar/de la
  // operación): un encabezado de columna «IMPORTE» a secas no cuenta.
  // La línea de «total» sigue mandando: esto solo corre sin ella.
  if (total == null) {
    const payLabel = /\b(monto|importe|cantidad)\s+(pagado|pagada|de pago|del pago|de la operacion|a pagar)\b/;
    for (let i = 0; i < lines.length && total == null; i++) {
      const l = lines[i]!;
      if (!payLabel.test(normText(l))) continue;
      const sameLine = amountAfterLabel(l);
      if (sameLine != null && sameLine > 0 && sameLine < 1000000) { total = sameLine; break; }
      // Rótulo solo en su línea: el importe va en la siguiente, solo
      // («$3,365.00») o con el signo mal leído («S3,365.00», sin signo).
      // Se exige importe con decimales: un folio o una fecha de la
      // línea siguiente no cuentan.
      if (i + 1 < lines.length) {
        const next = lines[i + 1]!;
        const bare = bareAmount(next);
        if (bare != null) { total = bare; break; }
        const dec = decimalAmounts(next);
        if (dec.length > 0 && dec[0]! > 0 && dec[0]! < 1000000) { total = dec[0]!; break; }
      }
    }
  }
  // Ruta bancaria: transferencia o documento con huellas bancarias
  // (la ruta «Monto» no depende de la palabra «transferencia»).
  if (total == null && (isTransferDoc || isBankDoc)) {
    // Banco Azteca: el importe va bajo el encabezado «Enviaste a una
    // cuenta» / «Recibiste…», en la línea siguiente o pegado al
    // encabezado, con el signo mal leído y los centavos en superíndice
    // perdidos («52,000.»).
    for (let i = 0; i < lines.length && total == null; i++) {
      const l = lines[i]!;
      if (!/\b(enviaste|recibiste|transferiste)\b/.test(normText(l))) continue;
      // Importe pegado al encabezado: va al final de la línea.
      const tail = /([5S>]\s*\d{1,3}(?:,\d{3})+\.\d{0,2}|\$\s*\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?)\s*$/.exec(l);
      const sameLine = tail ? (misreadSignAmount(tail[1]!) ?? bareAmount(tail[1]!)) : null;
      if (sameLine != null) { total = sameLine; break; }
      if (i + 1 < lines.length) {
        const next = lines[i + 1]!;
        const v = misreadSignAmount(next) ?? bareAmount(next);
        if (v != null) { total = v; break; }
      }
    }
    // CEP de Banxico en dos columnas: el encabezado («Concepto del
    // pago Monto IVA Referencia numérica Clave de rastreo») y la fila
    // de valores van separados; el monto es el primer importe con $
    // de la fila siguiente (el segundo es el IVA).
    for (let i = 0; i + 1 < lines.length && total == null; i++) {
      const n = normText(lines[i]!);
      if (!/\bmonto\b/.test(n) || !/\biva\b/.test(n) || !/(referencia|clave de rastreo)/.test(n)) continue;
      const row = lines[i + 1]!;
      const t = /(?:^|[\s:])((?:[5S>]\s?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\.?|[5S]\d{3}\.\d{2}))(?![\d,])/.exec(row);
      const mis = t ? misreadSignAmount(t[1]!) : null;
      if (mis != null) { total = mis; break; }
      const m = /\$\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/.exec(row);
      if (m) {
        const v = Number(m[1]!.replace(/,/g, ""));
        if (v > 0 && v < 1000000) total = v;
      }
    }
    // Transferencia sin línea de total. El folio, la clave de rastreo y
    // las cuentas son números largos sin decimales y no cuentan como
    // importe. En un comprobante de dos columnas la etiqueta puede
    // quedar sola en su línea y el valor en la siguiente; y en una
    // captura de la app el importe va solo en su línea.
    for (let i = 0; i < lines.length && total == null; i++) {
      const l = lines[i]!;
      const a = amountAfterLabel(l, isBankDoc);
      if (a != null) { total = a; break; }
      // Etiqueta sola en su línea («Monto») con el valor en la
      // siguiente («$100.00»): solo vale si la siguiente es solo un
      // importe; si fuera «IVA $0.00» no es el monto.
      if (/\b(monto|importe|cantidad)\b/.test(normText(l)) && i + 1 < lines.length) {
        const b = bankBareAmount(lines[i + 1]!);
        if (b != null) { total = b; break; }
      }
    }
    if (total == null) {
      // Importe solo en su línea: se excluye el que sigue a «Saldo» o
      // «Comisión» (el saldo disponible puede ser mayor que el
      // importe) y, si hay encabezado de éxito, se prefiere el primero
      // tras él (el importe grande de arriba) antes que el mayor.
      const candidates: { i: number; v: number }[] = [];
      for (let i = 0; i < lines.length; i++) {
        if (i > 0 && /\b(saldo|comision)\b/.test(normText(lines[i - 1]!))) continue;
        const b = bankBareAmount(lines[i]!);
        if (b != null) candidates.push({ i, v: b });
      }
      const headerIdx = lines.findIndex((l) => /exitos|enviaste|recibiste|comprobante|traspaso|envio/.test(normText(l)));
      const after = headerIdx >= 0 ? candidates.find((c) => c.i > headerIdx) : undefined;
      if (after) total = after.v;
      else if (candidates.length > 0) total = Math.max(...candidates.map((c) => c.v));
    }
  }
  if (total == null) {
    // Sin línea de total: el importe mayor del último tercio, en líneas con
    // signo de pesos o decimales (una fecha no debe tomarse por importe).
    // Se conserva el respaldo del lector actual, no el del previo (el
    // importe mayor de todo el texto es más débil).
    const tail = lines.slice(Math.floor((lines.length * 2) / 3));
    let best = 0;
    for (const l of tail) {
      if (/\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}/.test(l)) continue;
      // Cadena original / sello del CEP: líneas con «|» o corridas de
      // 20+ dígitos no traen importes (un fragmento de la hora pegada
      // se leía como 102,230).
      if (l.includes("|") || /\d{20,}/.test(l)) continue;
      for (const a of amountsIn(l, true)) if (a > best && a < 1000000) best = a;
    }
    if (best === 0) {
      // Último recurso: el importe suelto mayor de TODO el comprobante
      // (la misma búsqueda que la ruta de transferencias). Cubre los
      // comprobantes de billetera como Mercado Pago, donde el importe va
      // solo en su línea arriba («$ 848.23 MXN») y no hay línea de
      // total. Solo valen líneas que son solo un importe con decimales:
      // un folio, una cuenta o una fecha no cuentan.
      for (let i = 0; i < lines.length; i++) {
        if (i > 0 && /\b(saldo|comision)\b/.test(normText(lines[i - 1]!))) continue;
        const b = isBankDoc ? bankBareAmount(lines[i]!) : bareAmount(lines[i]!);
        if (b != null && b > best) best = b;
      }
      if (best === 0 && isPaymentReceipt) {
        // Comprobante de pago: el importe va solo en su línea arriba
        // («$ 238») sin decimales. El signo $ es lo que lo distingue
        // de los folios (números largos sin $ ni decimales, que siguen
        // sin contar). Se toma la PRIMERA línea así, no la mayor: es
        // el importe grande de arriba.
        for (const l of lines) {
          const v = dollarOnlyAmount(l);
          if (v != null) { best = v; break; }
        }
      }
    }
    // Sin línea de total ni respaldo: la suma de los artículos, solo
    // cuando se leyeron al menos 2 (con uno podría haber más sin leer).
    if (best === 0 && items.length >= 2 && itemsSum != null && itemsSum > 0) {
      best = itemsSum;
      totalFromItems = true;
    }
    // Último recurso: el mayor importe con $ de todo el texto, con
    // 1–2 decimales (el total vertical «$108.5» de un ticket sin línea
    // de total, leído en una línea suelta). Solo valen líneas con el
    // signo $: un importe de artículo («CONCHA 20.50») no es el total.
    // Una fecha no es un importe.
    if (best === 0) {
      for (const l of lines) {
        if (/\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}/.test(l)) continue;
        if (!/\$\s*(?:\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+\.\d{1,2})/.test(l)) continue;
        for (const a of amountsIn(l)) if (a > best && a < 1000000) best = a;
      }
    }
    total = best > 0 ? best : null;
  }
  // Fecha del comprobante: se juntan TODAS las fechas candidatas del
  // texto, en orden. La fecha del ticket suele ser la primera, pero una
  // fecha vieja (vigencia de una promoción, caducidad) puede ir antes, y
  // el año puede venir mal leído ("2026" sale "2017" en un ticket
  // térmico). Se prefiere la primera fecha verosímil (de este año y no
  // futura); si ninguna lo es, queda la más cercana a hoy para que la
  // app pida confirmar la fecha de origen en vez de guardarla en silencio.
  const today = todayIso ?? new Date().toISOString().slice(0, 10);
  const todayYear = Number(today.slice(0, 4));
  const candidates: string[] = [];
  const pushCandidate = (d: number, mo: number, y: number) => {
    if (!isValidCalendarDate(y, mo, d)) return;
    candidates.push(`${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  };
  const dateRe = /(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4}|\d{2})\b/;
  const dateReEs = /(\d{1,2})[\s/]*(?:de[\s/]*)?(ene|feb|mar|abr|may|jun|jul|ago|sept?|oct|nov|dic)[a-z]*\.?[\s/]*(?:de[\s/]*)?(\d{4}|\d{2})/i;
  for (const l of lines) {
    const m = dateRe.exec(l);
    if (m) {
      let d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
      if (y < 100) y = resolveTwoDigitYear(y, todayYear);
      if (mo > 12 && d <= 12) { const t = mo; mo = d; d = t; }
      pushCandidate(d, mo, y);
    }
    const m2 = dateReEs.exec(l);
    if (m2) {
      const d = Number(m2[1]), mo = MONTHS_ES[m2[2]!.toLowerCase().slice(0, 3)], y0 = Number(m2[3]);
      const y = y0 < 100 ? resolveTwoDigitYear(y0, todayYear) : y0;
      if (mo) pushCandidate(d, Number(mo), y);
    }
  }
  // Se prefiere la primera fecha verosímil (de este año y no futura); si
  // ninguna lo es, queda la más cercana a hoy (un año mal leído de 2017
  // queda a 9 años; una fecha futura por un día mal leído queda a días).
  // En cualquier caso, la app pide confirmar la fecha de origen antes de
  // guardarla, en vez de aplicarla en silencio.
  const dayDiff = (iso: string) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  const plausible = candidates.find((c) => checkReceiptDate(c, today).status === "ok");
  const closest = [...candidates].sort((a, b) => Math.abs(dayDiff(a)) - Math.abs(dayDiff(b)) || (dayDiff(a) > 0 ? 1 : 0) - (dayDiff(b) > 0 ? 1 : 0))[0];
  const date = plausible ?? closest ?? null;
  const skip = ["total", "gracias", "ticket", "folio", "fecha", "hora", "caja", "vendedor", "cajero", "cambio", "efectivo", "tarjeta", "subtotal", "iva", "descuento", "articulo", "cantidad", "precio", "importe", "cliente", "domicilio"];
  let store: string | null = null;
  if (isPaymentReceipt) {
    // Comprobante de pago: el comercio es el servicio pagado (CFE,
    // Telmex), la línea limpia que sigue al importe, no el encabezado
    // («mercado pago»). Solo se mira la línea que sigue al PRIMER
    // importe; si no es un nombre usable, se cae al criterio general.
    for (let i = 0; i + 1 < lines.length; i++) {
      if (dollarOnlyAmount(lines[i]!) == null) continue;
      const next = lines[i + 1]!;
      const n = normText(next);
      if (
        next.length >= 3 && next.length <= 50 &&
        /[A-Za-zÁÉÍÓÚÑáéíóúñ]{3}/.test(next) &&
        !skip.some((w) => n.includes(w)) &&
        !/\d{4,}/.test(next) &&
        isCleanStoreName(next)
      ) {
        store = next.replace(/[^\p{L}\p{N} &.'-]/gu, "").trim() || null;
      }
      break;
    }
  }
  if (store == null) {
    for (const l of lines.slice(0, 6)) {
      const n = normText(l);
      if (l.length < 3 || l.length > 50) continue;
      if (!/[A-Za-zÁÉÍÓÚÑáéíóúñ]{3}/.test(l)) continue;
      if (skip.some((w) => n.includes(w))) continue;
      if (/\d{4,}/.test(l)) continue;
      if (!isCleanStoreName(l)) continue;
      store = l.replace(/[^\p{L}\p{N} &.'-]/gu, "").trim() || null;
      if (store) break;
    }
  }
  // En una transferencia, el concepto no es el encabezado del papel
  // ("COMPROBANTE DE TRANSFERENCIA") sino lo que dice la línea
  // "Concepto:" y, si no hay, el beneficiario. El valor viene de una
  // línea con etiqueta, así que solo se exige que tenga letras y no sea
  // un número largo (folio, clave o cuenta).
  if (isTransferDoc) {
    const cleanConcept = (v: string): string | null => {
      const c = v.replace(/[^\p{L}\p{N} &.'-]/gu, "").trim().slice(0, 60);
      return c.length >= 3 && /[A-Za-zÁÉÍÓÚÑ]{2}/.test(c) && !/^\d[\d ]+$/.test(c) ? c : null;
    };
    let speiConcept: string | null = null;
    for (const l of lines) {
      const m = /^\s*concepto\s*:\s*(.+)$/i.exec(l);
      if (m) { speiConcept = cleanConcept(m[1]!); if (speiConcept) break; }
    }
    // Banco Azteca pone la etiqueta sola y el valor en la línea
    // siguiente («Concepto» / «Tanda»), sin dos puntos.
    if (!speiConcept) {
      for (let i = 0; i + 1 < lines.length; i++) {
        if (!/^\s*concepto\s*:?\s*$/i.test(lines[i]!)) continue;
        speiConcept = cleanConcept(lines[i + 1]!);
        if (speiConcept) break;
      }
    }
    if (!speiConcept) {
      for (const l of lines) {
        const m = /^\s*beneficiario\s*:\s*(.+)$/i.exec(l);
        if (m) {
          const name = cleanConcept(m[1]!);
          if (name) { speiConcept = `Transferencia a ${name}`; break; }
        }
      }
    }
    if (speiConcept) store = speiConcept;
  }
  // Subtotal: último importe de la línea que dice "subtotal".
  let subtotal: number | null = null;
  for (const l of lines) {
    const n = normText(l);
    if (!n.includes("subtotal") && !n.includes("sub total")) continue;
    const amts = decimalAmounts(l);
    if (amts.length > 0) subtotal = amts[amts.length - 1]!;
  }
  // --- IVA (2026-12-05): líneas de IVA con importe, sin tocar el total
  // ni los artículos. La tasa se toma del % de la línea cuando es 16, 8
  // o 0; varias líneas se suman y la tasa queda nula si no coinciden
  // (mezcla). IEPS nunca se lee como IVA ni se suma. En gasolina el IVA
  // se toma de la línea del ticket, nunca del 16% del subtotal: el litro
  // ya trae IVA e IEPS. «IVA $0.00» es sin IVA. «IVA» como palabra
  // (también I.V.A.): «Festival» no cuenta.
  let ivaAmount: number | null = null;
  let ivaRate: number | null = null;
  const ivaRates = new Set<number>();
  let ivaSum = 0;
  for (const l of lines) {
    const n = normText(l);
    if (!/(?:^|[^a-z])i\.?v\.?a\.?(?:[^a-z]|$)/i.test(l)) continue;
    if (n.includes("ieps")) continue; // IEPS no es IVA
    if (n.includes("total")) continue;
    const amts = decimalAmounts(l);
    if (amts.length === 0) continue;
    const rateMatch = l.match(/(\d{1,2}(?:\.\d{1,2})?)\s*%/);
    if (rateMatch) {
      const rate = Number(rateMatch[1]);
      if (rate === 16 || rate === 8 || rate === 0) ivaRates.add(rate);
    }
    ivaSum = Math.round((ivaSum + amts[amts.length - 1]!) * 100) / 100;
  }
  if (ivaSum > 0) ivaAmount = Math.round(ivaSum * 100) / 100;
  if (ivaRates.size === 1) ivaRate = [...ivaRates][0]!;
  // RFC del comercio.
  const rfcMatch = text.toUpperCase().match(/[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}/);
  const rfc = rfcMatch ? rfcMatch[0] : null;
  // Forma de pago.
  const nt = normText(text);
  const payment = nt.includes("efectivo") ? "Efectivo"
    : /tarjeta|credito|debito|visa|mastercard/.test(nt) ? "Tarjeta"
    : /transferencia|spei/.test(nt) ? "Transferencia" : null;
  const sumsMatch = itemsSum != null && total != null ? Math.abs(itemsSum - total) <= 0.51 : null;
  const suggestedCategoryLabel = suggestTicketCategoryLabel(text);
  return { store, date, total, subtotal, rfc, payment, items, itemsSum, sumsMatch, totalFromItems, suggestedCategoryLabel, ivaAmount, ivaRate };
}

// ---- Dictado por voz (texto del reconocimiento de voz) ----

const NUM_WORDS: Record<string, number> = {
  cero: 0, uno: 1, un: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19,
  veinte: 20, veintiuno: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
  treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
  cien: 100, ciento: 100, doscientos: 200, trescientos: 300, cuatrocientos: 400, quinientos: 500, seiscientos: 600, setecientos: 700, ochocientos: 800, novecientos: 900,
};

function parseNumberWords(tokens: string[], start: number): { value: number; consumed: number } | null {
  let i = start, total = 0, current = 0, consumed = 0, saw = false;
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (t === "y") { i++; continue; }
    if (t === "mil") {
      current = current === 0 ? 1 : current;
      total += current * 1000;
      current = 0;
      saw = true;
      consumed = i - start + 1;
      i++;
      continue;
    }
    const v = NUM_WORDS[t];
    if (v === undefined) break;
    saw = true;
    current += v;
    consumed = i - start + 1;
    i++;
  }
  if (!saw) return null;
  return { value: total + current, consumed };
}

const FILLER = new Set(["gaste", "gasto", "pague", "pago", "compre", "compra", "registra", "registre", "anota", "anote", "de", "del", "en", "el", "la", "los", "las", "un", "una", "unos", "unas", "por", "para", "con", "pesos", "peso", "mxn", "mi", "mis", "su", "al", "a", "que", "fue", "hoy", "ayer"]);

export function parseVoiceText(raw: string, categories: SimpleCategory[], rules?: SimpleRule[]): { amount: number | null; concept: string; categoryId: number | null; heard: string } {
  const heard = raw.trim();
  const tokens = normText(heard).split(" ").filter(Boolean);
  let amount: number | null = null;
  const amountIdx = new Set<number>();
  // 1) Dígitos: "320", "1,250.50".
  const dm = /(\d[\d,]*(?:\.\d{1,2})?)/.exec(heard);
  if (dm) {
    const v = Number(dm[1]!.replace(/,/g, ""));
    if (Number.isFinite(v) && v > 0 && v < 1000000) amount = v;
  }
  // 2) Cantidad en palabras: "trescientos veinte", "mil doscientos".
  if (amount == null) {
    for (let i = 0; i < tokens.length; i++) {
      const p = parseNumberWords(tokens, i);
      if (p && p.value > 0) {
        amount = p.value;
        for (let j = i; j < i + p.consumed; j++) amountIdx.add(j);
        break;
      }
    }
  }
  const concept = tokens
    .filter((t, i) => !amountIdx.has(i) && !FILLER.has(t) && !/^\d+$/.test(t))
    .map((t) => t.charAt(0).toUpperCase() + t.slice(1))
    .join(" ");
  const categoryId = concept ? suggestCategoryId(categories, concept, rules) : null;
  return { amount, concept, categoryId, heard };
}
