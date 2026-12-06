// Lectura de comprobantes en el dispositivo con Tesseract.js (gratuito).
// El motor se carga solo cuando se usa (import dinámico): no engorda el
// paquete inicial. El núcleo, el worker y los datos del idioma español se
// sirven DESDE LA MISMA APP (public/tesseract/, copiados en cada build por
// scripts/fetch-tesseract-assets.mjs): antes se descargaban de la CDN de
// jsdelivr la primera vez y en un teléfono con 4G esa descarga
// fallaba y la lectura no arranca. Con el modelo rápido, la primera
// lectura descarga ~2,7 MB en vez de ~9,9 MB. La foto no sale de
// ningún servidor de SyncFinanzas ni de OpenAI. Tras la primera lectura,
// el núcleo y el idioma quedan guardados en la caché del dispositivo
// (caché del navegador + IndexedDB), así que las siguientes lecturas no
// descargan nada.
//
// POR QUÉ FALLABA EN IPHONE (2026-11-17): la versión f44d730 ya servía
// los archivos desde la app, pero Tesseract.js 6 crea el worker desde
// una URL blob por defecto (workerBlobURL: true). La CSP de la app
// permite worker-src 'self', pero en WebKit/Safari las URLs blob NO
// coinciden con 'self' (bug de WebKit 153158) y Safari ni siquiera
// soporta worker-src (recae en script-src); además, en WebKit un worker
// blob se rechaza bajo CSP incluso con worker-src blob: explícito. Por
// eso new Worker(blobURL) falla SIEMPRE en iPhone con SecurityError,
// mientras en Chrome/Android funciona. La corrección es crear el worker
// directo desde el mismo origen (workerBlobURL: false), que solo necesita
// worker-src 'self' y funciona en los tres motores. Como el fallo era
// constante y no una descarga lenta, la carga prueba varias formas en
// escalera (directo, directo sin SIMD, blob, blob sin SIMD) y guarda el
// motivo real de cada intento en OcrError.detail, para que el siguiente
// fallo diga exactamente qué se rompió.
//
// POR QUÉ SEGUÍA FALLANDO (2026-11-17, tercera ronda): con el worker
// directo los archivos daban HTTP 200 y el worker arrancaba, pero se
// quedaba colgado en "initializing tesseract" hasta el tiempo límite
// (45 s) en los dos intentos directos, y los intentos blob daban
// "undefined". La causa era la CSP: script-src 'self' NO permite
// compilar WebAssembly — hace falta 'wasm-unsafe-eval' (CSP nivel 3;
// Safari 16+, Chrome 97+, Firefox 102+). El núcleo del lector se
// compila con WebAssembly.instantiateStreaming (o instantiate desde un
// búfer) justo en "initializing tesseract": el navegador rechaza la
// compilación dentro del worker, el worker nunca resuelve y la promesa
// del hilo principal nunca se cumple, así que solo queda el tiempo
// límite. Los datos del idioma vienen DESPUÉS ("initializing api" y
// luego "loading language traineddata"), así que no eran el bloqueo.
// El "undefined" de los intentos blob es otro síntoma de lo mismo:
// tesseract.js rechaza la promesa del worker con el mensaje del evento
// de error (worker.onerror = t => reject(t.message)), y cuando la carga
// del script del worker se bloquea por CSP ese mensaje viene vacío.
// La corrección es 'wasm-unsafe-eval' en script-src (solo permite
// compilar WebAssembly; eval() de JavaScript sigue bloqueado), más una
// comprobación rápida de WebAssembly antes de la escalera para que un
// bloqueo así falle de inmediato con su motivo, en vez de colgarse.

// El analizador corre sobre cada texto leído para elegir por utilidad
// (total > fecha > artículos), no por puntaje OCR: un texto puede
// puntuar «usable» y no traer nada útil (BON PANE: 391 caracteres,
// puntaje 138, sin total, sin fecha, sin artículos), y el texto que sí
// trae el total puede ser solo «$108.5» (6 caracteres, puntaje 4).
// smart.ts no importa de ocr.ts, así que no hay importación circular.
import { parseReceiptText } from "./smart";
import type { ReceiptRead } from "./smart";

export type OcrProgress = { status: string; progress: number; downloadedMB?: number; totalMB?: number };

// Causa del fallo, para que la app diga el motivo real en vez del texto
// genérico de conexión: "load" = no se pudo cargar el lector (primera
// descarga o archivos ausentes); "read" = el lector cargó pero no pudo
// leer el texto de la imagen. `detail` lleva el motivo técnico (intentos,
// estados HTTP, error del navegador) y se muestra en letra pequeña bajo
// el mensaje, para diagnosticar el siguiente fallo.
export class OcrError extends Error {
  code: "load" | "read";
  detail: string;
  constructor(code: "load" | "read", message: string, detail = "") {
    super(message);
    this.name = "OcrError";
    this.code = code;
    this.detail = detail;
  }
}

// Tamaños de los archivos del lector (MB): el núcleo lleva el wasm
// incrustado en el .js, así que el .wasm aparte nunca se descarga.
// LANG_MB es solo el valor de respaldo para el progreso: el tamaño real
// del idioma se mide en cada lectura con HEAD (así vale tanto para el
// modelo rápido, ~1,1 MB, como para el estándar, 8,36 MB, si el build
// tuvo que usarlo de respaldo).
const CORE_MB = 3.95;
const LANG_MB = 1.1;

// Convierte cualquier valor rechazado en texto diagnóstico. Tesseract.js
// rechaza a veces SIN valor (undefined): cuando la carga del script del
// worker se bloquea, su onerror rechaza la promesa con el mensaje del
// evento de error, y en Safari ese mensaje viene vacío, así que
// `String(undefined)` era todo el diagnóstico ("blob: undefined").
export function serializeErr(err: unknown): string {
  if (err === undefined) return "rechazado sin valor (undefined)";
  if (err === null) return "rechazado sin valor (null)";
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

// Comprobación rápida de WebAssembly antes de cargar el lector: compila
// un módulo mínimo válido (solo la cabecera). Si la CSP del sitio no
// incluye 'wasm-unsafe-eval' en script-src, el navegador rechaza la
// compilación y el worker se queda colgado en "initializing tesseract"
// hasta el tiempo límite de cada intento, sin decir nada. Esta prueba
// falla de inmediato con su motivo, en el hilo principal, antes de
// gastar 4 intentos de 45 s.
const WASM_MAGIC = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

export async function checkWasmAllowed(): Promise<void> {
  if (typeof WebAssembly === "undefined" || typeof WebAssembly.compile !== "function") {
    throw new OcrError(
      "load",
      "No se pudo cargar el lector de comprobantes.",
      "Este navegador no permite compilar WebAssembly, que es lo que usa el lector.",
    );
  }
  try {
    await WebAssembly.compile(WASM_MAGIC);
  } catch (err) {
    throw new OcrError(
      "load",
      "No se pudo cargar el lector de comprobantes.",
      `El navegador bloquea la compilación de WebAssembly (la política de seguridad del sitio no lo permite; hace falta 'wasm-unsafe-eval' en script-src). ${serializeErr(err)}`,
    );
  }
}

function fmtMB(mb: number): string {
  return `${mb.toFixed(1).replace(".", ",")} MB`;
}

// Texto de progreso en lenguaje claro: en la primera lectura se descarga
// el lector, y la persona debe saber que eso es normal y solo pasa una vez.
export function ocrStatusText(status: string, progress: number, downloadedMB?: number, totalMB?: number): string {
  const mb = downloadedMB != null && totalMB != null ? ` ${fmtMB(downloadedMB)} de ${fmtMB(totalMB)}` : "";
  if (status === "loading tesseract core") return `Descargando el lector (solo la primera vez)…${mb}`;
  if (status === "loading language traineddata") return `Descargando el idioma español (solo la primera vez)…${mb}`;
  if (status === "initializing tesseract" || status === "initializing api") return "Preparando el lector…";
  if (status === "retrying") return "Probando otra forma de cargar el lector…";
  if (status === "retry-read") return "Probando otra forma de leer el comprobante…";
  if (status === "recognizing text") return `Leyendo el comprobante… ${Math.round((progress || 0) * 100)}%`;
  return "Leyendo el comprobante…";
}

// ---- Preparación de la foto antes de leerla (texto chico y denso) ----

// Pasa los píxeles de un canvas a grises y estira el contraste entre los
// percentiles 1 y 99: el texto gris de un comprobante en papel sale negro
// sobre blanco, que es lo que Tesseract lee mejor. Función pura sobre los
// datos del canvas, para poder probarla sin navegador.
export function enhanceReceiptPixels(data: Uint8ClampedArray): void {
  const n = data.length / 4;
  if (n === 0) return;
  const gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    gray[i] = Math.round(0.299 * data[o]! + 0.587 * data[o + 1]! + 0.114 * data[o + 2]!);
  }
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[gray[i]!]!++;
  const edge = Math.max(1, Math.floor(n * 0.01));
  let lo = 0;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v]!;
    if (acc >= edge) { lo = v; break; }
  }
  let hi = 255;
  acc = 0;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v]!;
    if (acc >= edge) { hi = v; break; }
  }
  if (hi - lo < 16) return; // casi plano o ya blanco y negro: no tocar
  const span = hi - lo;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    let v = Math.round(((gray[i]! - lo) * 255) / span);
    if (v < 0) v = 0;
    else if (v > 255) v = 255;
    data[o] = v;
    data[o + 1] = v;
    data[o + 2] = v;
  }
}

// Amplía la foto cuando es chica (hasta 2x, con el lado mayor en 3200 px
// como tope), la pasa a grises y le estira el contraste. La foto de un
// comprobante en papel suele traer el texto de pocos píxeles: sin esto,
// Tesseract no devuelve nada útil. Todo en el dispositivo, con el canvas
// del navegador, sin dependencias nuevas.
export async function preprocessReceiptImage(imageSrc: string): Promise<string> {
  const img = new Image();
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error("No se pudo cargar la imagen para prepararla."));
    img.src = imageSrc;
  });
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error("No se pudo medir la imagen para prepararla.");
  const scale = Math.min(2, 3200 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const cx = canvas.getContext("2d");
  if (!cx) throw new Error("No fue posible procesar la imagen en este dispositivo.");
  cx.imageSmoothingEnabled = true;
  cx.imageSmoothingQuality = "high";
  cx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const imageData = cx.getImageData(0, 0, canvas.width, canvas.height);
  enhanceReceiptPixels(imageData.data);
  cx.putImageData(imageData, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.92);
}

// ---- Girar la foto 90° (texto vertical, como un total al margen) ----

// Gira los píxeles de un canvas 90° en sentido horario o antihorario.
// Función pura sobre los datos RGBA, para probarla sin navegador: un
// ticket fotografiado de lado trae el texto vertical y girarlo lo deja
// horizontal. Ancho y alto se intercambian. Horario: nuevo(x',y') =
// viejo(y', alto-1-x'); antihorario: nuevo(x',y') = viejo(ancho-1-y', x').
export function rotatePixels90(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  direction: "cw" | "ccw",
): { data: Uint8ClampedArray; width: number; height: number } {
  const out = new Uint8ClampedArray(data.length);
  const newWidth = height;
  const newHeight = width;
  for (let y = 0; y < newHeight; y++) {
    for (let x = 0; x < newWidth; x++) {
      const sx = direction === "cw" ? y : width - 1 - y;
      const sy = direction === "cw" ? height - 1 - x : x;
      const si = (sy * width + sx) * 4;
      const di = (y * newWidth + x) * 4;
      out[di] = data[si]!;
      out[di + 1] = data[si + 1]!;
      out[di + 2] = data[si + 2]!;
      out[di + 3] = data[si + 3]!;
    }
  }
  return { data: out, width: newWidth, height: newHeight };
}

// Gira la foto 90° en sentido horario o antihorario y devuelve una data
// URL JPEG, con la misma técnica de canvas que preprocessReceiptImage.
// En canvas, rotate() con ángulo positivo gira en sentido horario (el
// eje Y apunta hacia abajo).
export async function rotateReceiptImage(imageSrc: string, direction: "cw" | "ccw"): Promise<string> {
  const img = new Image();
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error("No se pudo cargar la imagen para girarla."));
    img.src = imageSrc;
  });
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error("No se pudo medir la imagen para girarla.");
  const canvas = document.createElement("canvas");
  canvas.width = h;
  canvas.height = w;
  const cx = canvas.getContext("2d");
  if (!cx) throw new Error("No fue posible girar la imagen en este dispositivo.");
  cx.translate(h / 2, w / 2);
  cx.rotate(direction === "cw" ? Math.PI / 2 : -Math.PI / 2);
  cx.drawImage(img, -w / 2, -h / 2, w, h);
  return canvas.toDataURL("image/jpeg", 0.92);
}

// ---- Recortes: el total puede ir vertical al margen y la página
// completa no lo segmenta ----

// Rectángulo de recorte en fracciones (0..1) de la foto, para que no
// dependa de la resolución.
export type CropRect = { x: number; y: number; w: number; h: number };

// Bandas centrales de los lados: ahí cae el sello vertical de un
// ticket (BON PANE: el sello «$108.5 PAGADO» va al margen izquierdo,
// tercio central). La banda es estrecha a propósito: si el recorte
// incluye la palabra «PAGADO», la «P» se fusiona con el 5 y el OCR lee
// «108.55»; solo los dígitos dan «$108.5» exacto.
export const CROP_LEFT_MIDDLE: CropRect = { x: 0, y: 0.33, w: 0.45, h: 0.34 };
export const CROP_RIGHT_MIDDLE: CropRect = { x: 0.55, y: 0.33, w: 0.45, h: 0.34 };

// Recorta los píxeles de un canvas a un rectángulo en fracciones.
// Función pura sobre los datos RGBA, para probarla sin navegador.
export function cropPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  rect: CropRect,
): { data: Uint8ClampedArray; width: number; height: number } {
  const sx = Math.max(0, Math.floor(rect.x * width));
  const sy = Math.max(0, Math.floor(rect.y * height));
  const sw = Math.max(1, Math.min(width - sx, Math.floor(rect.w * width)));
  const sh = Math.max(1, Math.min(height - sy, Math.floor(rect.h * height)));
  const out = new Uint8ClampedArray(sw * sh * 4);
  for (let y = 0; y < sh; y++) {
    const si = ((sy + y) * width + sx) * 4;
    const di = y * sw * 4;
    out.set(data.subarray(si, si + sw * 4), di);
  }
  return { data: out, width: sw, height: sh };
}

// Recorta la foto a un rectángulo en fracciones y devuelve una data URL
// JPEG, con la misma técnica de canvas que preprocessReceiptImage.
export async function cropReceiptImage(imageSrc: string, rect: CropRect): Promise<string> {
  const img = new Image();
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error("No se pudo cargar la imagen para recortarla."));
    img.src = imageSrc;
  });
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) throw new Error("No se pudo medir la imagen para recortarla.");
  const sx = Math.max(0, Math.floor(rect.x * w));
  const sy = Math.max(0, Math.floor(rect.y * h));
  const sw = Math.max(1, Math.min(w - sx, Math.floor(rect.w * w)));
  const sh = Math.max(1, Math.min(h - sy, Math.floor(rect.h * h)));
  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const cx = canvas.getContext("2d");
  if (!cx) throw new Error("No fue posible recortar la imagen en este dispositivo.");
  cx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvas.toDataURL("image/jpeg", 0.92);
}

// Calidad de un texto leído: palabras reales + dígitos + señales de
// importe y fecha. Sirve para quedarse con el mejor intento de lectura.
export function scoreOcrText(text: string): number {
  const words = text.match(/[A-Za-zÁÉÍÓÚÑáéíóúñ]{2,}/g) || [];
  const digits = text.match(/\d/g) || [];
  let score = words.length * 2 + digits.length;
  if (/\$?\s*\d[\d,]*\.\d{2}/.test(text)) score += 20;
  if (/\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}/.test(text)) score += 20;
  return score;
}

// Utilidad del ANÁLISIS de un texto leído: lo que la persona necesita
// para registrar el gasto. El total manda (sin total no hay importe que
// prellenar); luego la fecha; luego los artículos (que además pueden
// derivar el total cuando hay al menos 2). Un texto con total vale más
// que cualquier texto sin total, por muchos dígitos que traiga: el sello
// «$108.5» son solo 6 caracteres, puntaje OCR 4, y es el texto que
// importa. Pero un total DERIVADO de la suma de artículos vale menos
// que un total LEÍDO (línea de total, último tercio o importe suelto):
// en texto girado basura, dos líneas espurias pueden sumar un total
// falso (BON PANE, intento 5 girado: 2 artículos inventados suman
// 10.30) y ese total falso no debe parar el ciclo ni ganarle al total
// real que trae un recorte. Función pura sobre el análisis, para
// probarla sin navegador.
export function scoreReceiptAnalysis(parsed: ReceiptRead): number {
  let score = 0;
  if (parsed.total != null) score += parsed.totalFromItems ? 60 : 100;
  if (parsed.date != null) score += 40;
  score += Math.min(parsed.items.length, 10) * 5;
  return score;
}

// Un texto sirve para analizarlo: trae varias palabras o un importe.
export function isUsableOcrText(text: string): boolean {
  return scoreOcrText(text) >= 20;
}

type PsmMode = NonNullable<Parameters<TesseractWorker["setParameters"]>[0]["tessedit_pageseg_mode"]>;

// Lee la foto con reintentos y se queda con el texto cuyo ANÁLISIS es
// mejor, no con el de mayor puntaje OCR: un texto puede puntuar
// «usable» (391 caracteres, puntaje 138 en BON PANE) y no traer total,
// fecha ni artículos, y el texto que sí trae el total puede ser solo
// «$108.5» (6 caracteres, puntaje 4). Tras cada intento se corre el
// analizador sobre el texto; el ciclo se detiene ANTES solo cuando el
// mejor análisis trae un total LEÍDO *y* al menos un artículo (un total
// derivado no para el ciclo, porque en texto girado dos líneas espurias
// pueden sumar un total falso; y un total leído sin artículos tampoco,
// porque PSM 3 puede segmentar el ticket en columnas y PSM 6 trae los
// artículos) — si el intento 1 ya da total leído con artículos, se
// detiene ahí como hoy (la mayoría de los tickets se lee en el intento
// 1) y la vía rápida no cambia. Si no hay total
// original PSM 3, preparada PSM 6 y PSM 11, preparada girada 90° en
// ambos sentidos en PSM 6 y, al final, recortes de las bandas centrales
// de los lados girados 90° en PSM 11 (el sello vertical de un ticket no
// se segmenta en la página completa: solo aislado se lee «$108.5»).
// Al final, si el texto ganador trae total pero no fecha y otro intento
// sí trae fecha, se juntan ambos textos para que el formulario prellene
// importe y fecha. Si un intento falla, se sigue con el siguiente; solo
// si ningún intento devuelve texto se lanza el error de lectura.
// Los modos PSM vienen del módulo cargado en forma dinámica (mod.PSM)
// para no meter tesseract.js en el paquete inicial.
export async function recognizeWithRetries(
  worker: TesseractWorker,
  imageSrc: string,
  emit: (p: OcrProgress) => void,
  attemptLog: string[],
  psmEnum: TesseractModule["PSM"],
): Promise<string> {
  type Candidate = { text: string; ocrScore: number; analysis: number; parsed: ReceiptRead; index: number };
  const candidates: Candidate[] = [];
  let best: Candidate | null = null;
  const consider = (text: string, index: number): Candidate => {
    const parsed = parseReceiptText(text);
    return { text, ocrScore: scoreOcrText(text), analysis: scoreReceiptAnalysis(parsed), parsed, index };
  };
  let preparedSrc: string | null = null;
  const prepare = async (): Promise<string> => {
    if (preparedSrc == null) preparedSrc = await preprocessReceiptImage(imageSrc);
    return preparedSrc;
  };
  const rotatePrepared = async (direction: "cw" | "ccw"): Promise<string> => {
    const prepared = await prepare();
    return rotateReceiptImage(prepared, direction);
  };
  const cropRotated = async (rect: CropRect, direction: "cw" | "ccw"): Promise<string> => {
    const cropped = await cropReceiptImage(imageSrc, rect);
    return rotateReceiptImage(cropped, direction);
  };
  const attempts: { label: string; psm: PsmMode; src: () => Promise<string> }[] = [
    { label: "original PSM 3", psm: psmEnum.AUTO, src: async () => imageSrc },
    { label: "preparada PSM 6", psm: psmEnum.SINGLE_BLOCK, src: prepare },
    { label: "preparada PSM 11", psm: psmEnum.SPARSE_TEXT, src: prepare },
    { label: "preparada girada 90° horario PSM 6", psm: psmEnum.SINGLE_BLOCK, src: () => rotatePrepared("cw") },
    { label: "preparada girada 90° antihorario PSM 6", psm: psmEnum.SINGLE_BLOCK, src: () => rotatePrepared("ccw") },
    { label: "banda izquierda-central girada 90° antihorario PSM 11", psm: psmEnum.SPARSE_TEXT, src: () => cropRotated(CROP_LEFT_MIDDLE, "ccw") },
    { label: "banda derecha-central girada 90° antihorario PSM 11", psm: psmEnum.SPARSE_TEXT, src: () => cropRotated(CROP_RIGHT_MIDDLE, "ccw") },
    { label: "banda izquierda-central girada 90° horario PSM 11", psm: psmEnum.SPARSE_TEXT, src: () => cropRotated(CROP_LEFT_MIDDLE, "cw") },
    { label: "banda derecha-central girada 90° horario PSM 11", psm: psmEnum.SPARSE_TEXT, src: () => cropRotated(CROP_RIGHT_MIDDLE, "cw") },
  ];
  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i]!;
    if (i > 0) {
      // Para el ciclo hacen falta total LEÍDO *y* artículos: un total
      // derivado de la suma de artículos no basta (dos líneas espurias
      // en texto girado pueden sumar un total falso y tapar el total
      // real del recorte), y un total leído sin artículos tampoco
      // (PSM 3 puede segmentar el ticket en dos columnas — nombres en
      // un bloque, importes en otro — y el analizador devuelve 0
      // artículos aunque el total se lea por respaldo; PSM 6 lee las
      // líneas juntas y trae los artículos).
      if (best != null && best.parsed.total != null && !best.parsed.totalFromItems && best.parsed.items.length > 0) break;
      emit({ status: "retry-read", progress: 0 });
    }
    let src: string;
    try {
      src = await attempt.src();
    } catch (err) {
      attemptLog.push(`${attempt.label}: no se pudo preparar la imagen (${serializeErr(err)})`);
      continue;
    }
    try {
      await worker.setParameters({ tessedit_pageseg_mode: attempt.psm });
      const { data } = await worker.recognize(src);
      const text = data.text || "";
      const c = consider(text, i);
      candidates.push(c);
      if (!best || c.analysis > best.analysis || (c.analysis === best.analysis && c.ocrScore > best.ocrScore)) best = c;
      attemptLog.push(
        `${attempt.label}: ${text.trim().length} caracteres, puntaje ${c.ocrScore}, análisis ${c.analysis} (total ${c.parsed.total ?? "null"}, fecha ${c.parsed.date ?? "null"}, artículos ${c.parsed.items.length})`,
      );
    } catch (err) {
      attemptLog.push(`${attempt.label}: falló (${serializeErr(err)})`);
    }
  }
  if (best == null || !best.text.trim()) {
    throw new OcrError("read", "No se pudo leer el texto del comprobante.", attemptLog.join(" | "));
  }
  // El ganador trae el total; si le falta la fecha y otro intento sí la
  // trae, se juntan ambos textos para que el formulario prellene importe
  // y fecha. El total manda: el texto con total siempre gana al de solo
  // fecha, así que el ganador es el del total.
  if (best.parsed.total != null && best.parsed.date == null) {
    let dateCand: Candidate | null = null;
    for (const c of candidates) {
      if (c.index === best.index || c.parsed.date == null) continue;
      if (!dateCand || c.analysis > dateCand.analysis || (c.analysis === dateCand.analysis && c.ocrScore > dateCand.ocrScore)) dateCand = c;
    }
    if (dateCand != null) {
      attemptLog.push(`se juntó el texto con fecha del intento ${dateCand.index + 1} para completar el total`);
      return `${best.text}\n${dateCand.text}`;
    }
  }
  return best.text;
}

export const OCR_WORKER_PATH = "/tesseract/worker.min.js";
export const OCR_CORE_DIR = "/tesseract/core";
export const OCR_CORE_SIMD = "/tesseract/core/tesseract-core-simd-lstm.wasm.js";
export const OCR_CORE_LSTM = "/tesseract/core/tesseract-core-lstm.wasm.js";
export const OCR_LANG_PATH = "/tesseract/lang";
export const OCR_LANG_FILE = "/tesseract/lang/spa.traineddata.gz";

// Versión de la caché del idioma en IndexedDB: tesseract.js guarda el
// idioma bajo `${cachePath}/spa.traineddata` y NUNCA lo revalida. El
// modelo estándar quedó guardado bajo la clave vieja (`./spa.traineddata`)
// en los teléfonos que ya leyeron; sin cambiar la clave, el teléfono
// seguiría leyendo el modelo estándar de la caché y el rápido nunca se
// descargaría. Al cambiar el modelo, se sube esta versión.
export const OCR_CACHE_PATH = "spa-fast-v1";
// Clave vieja del modelo estándar en la misma caché, para borrarla cuando
// el rápido ya está guardado (libera ~18 MB en el teléfono).
const OLD_LANG_CACHE_KEY = "./spa.traineddata";

// Escalera de carga: el primer intento es el worker directo desde el mismo
// origen (el que funciona en Safari bajo CSP); los demás son respaldos por
// si el directo falla en otro navegador o el núcleo SIMD no arranca en el
// dispositivo (el núcleo sin SIMD es el mismo motor sin esa optimización).
export type OcrStrategy = { name: string; workerBlobURL: boolean; corePath: string };
export const OCR_STRATEGIES: OcrStrategy[] = [
  { name: "directo", workerBlobURL: false, corePath: OCR_CORE_DIR },
  { name: "directo-sin-simd", workerBlobURL: false, corePath: OCR_CORE_LSTM },
  { name: "blob", workerBlobURL: true, corePath: OCR_CORE_DIR },
  { name: "blob-sin-simd", workerBlobURL: true, corePath: OCR_CORE_LSTM },
];

const OCR_ATTEMPT_TIMEOUT_MS = 45_000;

// Revisión previa: el archivo debe existir en la app antes de intentar
// cargar el lector. HEAD no pasa por el service worker (solo atiende GET),
// así que comprueba el archivo real en el servidor.
async function headStatus(url: string): Promise<string> {
  try {
    const res = await fetch(url, { method: "HEAD", cache: "no-store" });
    return `HTTP ${res.status}`;
  } catch (err) {
    return `sin respuesta (${err instanceof Error ? err.name : "error"})`;
  }
}

// Tamaño real del idioma instalado (para el progreso «X de N MB»): se
// pregunta con HEAD al archivo .gz. Si no se puede saber, se usa el
// valor de respaldo LANG_MB.
async function headLangSizeMB(): Promise<number> {
  try {
    const res = await fetch(OCR_LANG_FILE, { method: "HEAD", cache: "no-store" });
    const len = res.headers?.get?.("content-length");
    const bytes = len ? Number(len) : NaN;
    if (Number.isFinite(bytes) && bytes > 0) return bytes / 1_000_000;
  } catch { /* respaldo */ }
  return LANG_MB;
}

// ---- Precarga del lector ----

// Descarga en segundo plano los 3 archivos de la primera lectura
// (worker, núcleo SIMD e idioma) mientras la persona toma o elige la
// foto: cuando el lector arranca, ya están en la caché HTTP y la espera
// desaparece del camino. Solo se precarga al abrir el formulario del
// comprobante (gasto o tanda), nunca al abrir la app: no gasta datos de
// quien nunca usa el lector. El núcleo sin SIMD no se precarga: solo lo
// necesitan los teléfonos viejos y lo bajarían igual en la primera
// lectura. Un fallo no hace nada: la carga normal sigue su curso.
// Se ejecuta una sola vez por carga de la página.
const OCR_WARMUP_URLS = [OCR_WORKER_PATH, OCR_CORE_SIMD, OCR_LANG_FILE];
let ocrWarmUpPromise: Promise<void> | null = null;

export function warmUpOcr(): Promise<void> {
  if (!ocrWarmUpPromise) {
    ocrWarmUpPromise = (async () => {
      try {
        await Promise.all(
          OCR_WARMUP_URLS.map(async (url) => {
            const res = await fetch(url, { cache: "default" });
            // Leer el cuerpo es lo que lo deja en la caché HTTP.
            await res.arrayBuffer().catch(() => {});
          }),
        );
      } catch {
        // Silencio: la lectura normal reintenta la descarga.
      }
    })();
  }
  return ocrWarmUpPromise;
}

// Borra de IndexedDB el modelo estándar viejo (`./spa.traineddata`,
// ~18 MB descomprimido) una vez que el modelo rápido ya está guardado
// bajo la clave nueva. Es la misma base que usa tesseract.js
// (idb-keyval: base `keyval-store`, almacén `keyval`). Solo borra esa
// clave exacta; si la base no existe o algo falla, no pasa nada y la
// lectura sigue igual. Se ejecuta una sola vez por carga de la página.
let staleLangCacheDeleted = false;
export function deleteStaleOcrLangCache(): void {
  if (staleLangCacheDeleted) return;
  staleLangCacheDeleted = true;
  try {
    if (typeof indexedDB === "undefined") return;
    const req = indexedDB.open("keyval-store", 1);
    req.onerror = () => {};
    req.onsuccess = () => {
      try {
        const db = req.result;
        if (!db.objectStoreNames.contains("keyval")) { db.close(); return; }
        const tx = db.transaction("keyval", "readwrite");
        tx.objectStore("keyval").delete(OLD_LANG_CACHE_KEY);
        tx.oncomplete = () => { try { db.close(); } catch { /* silencio */ } };
        tx.onerror = () => { try { db.close(); } catch { /* silencio */ } };
      } catch { /* silencio */ }
    };
  } catch { /* silencio */ }
}

type TesseractModule = typeof import("tesseract.js");
type TesseractWorker = Awaited<ReturnType<TesseractModule["createWorker"]>>;

async function tryLoadStrategy(
  mod: TesseractModule,
  strategy: OcrStrategy,
  onProgress: (p: OcrProgress) => void,
  attemptLog: string[],
  langMB: number,
): Promise<TesseractWorker> {
  let lastStatus = "";
  const workerPromise = mod.createWorker("spa", 1, {
    workerPath: OCR_WORKER_PATH,
    workerBlobURL: strategy.workerBlobURL,
    corePath: strategy.corePath,
    langPath: OCR_LANG_PATH,
    cachePath: OCR_CACHE_PATH,
    cacheMethod: "write",
    logger: (m: { status: string; progress?: number }) => {
      lastStatus = m.status;
      const progress = m.progress ?? 0;
      let downloadedMB: number | undefined;
      let totalMB: number | undefined;
      if (m.status === "loading tesseract core") {
        downloadedMB = progress * CORE_MB;
        totalMB = CORE_MB;
      } else if (m.status === "loading language traineddata") {
        downloadedMB = progress * langMB;
        totalMB = langMB;
      }
      onProgress({ status: m.status, progress, downloadedMB, totalMB });
    },
  });
  try {
    return await Promise.race([
      workerPromise,
      new Promise<never>((_res, rej) => setTimeout(() => rej(new Error("tiempo agotado")), OCR_ATTEMPT_TIMEOUT_MS)),
    ]);
  } catch (err) {
    // Si el worker termina de cargar después del tiempo límite, se apaga
    // para no dejarlo corriendo en segundo plano.
    void workerPromise.then((w) => w.terminate()).catch(() => {});
    const msg = serializeErr(err);
    attemptLog.push(`${strategy.name}: ${msg}${lastStatus ? ` (último estado: ${lastStatus})` : ""}`);
    throw err;
  }
}

export async function readReceiptText(imageSrc: string, onProgress?: (p: OcrProgress) => void): Promise<string> {
  const attemptLog: string[] = [];
  const emit = (p: OcrProgress) => onProgress?.(p);
  // Revisión previa de los archivos del lector.
  const workerStatus = await headStatus(OCR_WORKER_PATH);
  const simdStatus = await headStatus(OCR_CORE_SIMD);
  const lstmStatus = await headStatus(OCR_CORE_LSTM);
  const langMB = await headLangSizeMB();
  attemptLog.push(`archivos: worker.min.js ${workerStatus}; núcleo SIMD ${simdStatus}; núcleo sin-SIMD ${lstmStatus}`);
  if (!workerStatus.startsWith("HTTP 2")) {
    throw new OcrError(
      "load",
      "No se pudo cargar el lector de comprobantes.",
      `No se encontró el archivo del lector (${OCR_WORKER_PATH}: ${workerStatus}). ${attemptLog.join(" | ")}`,
    );
  }
  // Solo se intentan las formas cuyos archivos existen.
  const strategies = OCR_STRATEGIES.filter((s) => {
    const coreStatus = s.corePath === OCR_CORE_LSTM ? lstmStatus : simdStatus;
    return coreStatus.startsWith("HTTP 2");
  });
  if (strategies.length === 0) {
    throw new OcrError(
      "load",
      "No se pudo cargar el lector de comprobantes.",
      `No se encontró el núcleo del lector (SIMD ${simdStatus}; sin-SIMD ${lstmStatus}).`,
    );
  }
  const mod = await import("tesseract.js");
  // Comprobación rápida: si el navegador no permite compilar WebAssembly,
  // cada intento se quedaría colgado hasta el tiempo límite sin decir nada.
  // Mejor fallar de inmediato con el motivo real.
  await checkWasmAllowed();
  let worker: TesseractWorker | null = null;
  for (let i = 0; i < strategies.length; i++) {
    const strategy = strategies[i];
    if (!strategy) continue;
    if (i > 0) emit({ status: "retrying", progress: 0 });
    try {
      worker = await tryLoadStrategy(mod, strategy, emit, attemptLog, langMB);
      break;
    } catch {
      worker = null;
    }
  }
  if (!worker) {
    throw new OcrError("load", "No se pudo cargar el lector de comprobantes.", attemptLog.join(" | "));
  }
  try {
    const text = await recognizeWithRetries(worker, imageSrc, emit, attemptLog, mod.PSM);
    // El modelo rápido ya quedó guardado: se puede borrar el estándar
    // viejo de la caché del teléfono.
    deleteStaleOcrLangCache();
    return text;
  } catch (err) {
    if (err instanceof OcrError) throw err;
    const msg = serializeErr(err);
    throw new OcrError("read", "No se pudo leer el texto del comprobante.", `${msg}${attemptLog.length > 0 ? ` | ${attemptLog.join(" | ")}` : ""}`);
  } finally {
    await worker.terminate();
  }
}
