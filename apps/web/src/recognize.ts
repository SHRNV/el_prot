// «Распознать план»: три агента параллельно (движок, import/pipeline.ts) — площади и мебель читает локальная
// модель зрения в LM Studio (Qwen3-VL), стены и помещения — своё CV в браузере. Без модели — только геометрия.

import { recognizePlan, type AskVlm, type RecognizedPlan, type WallFurniture } from '@el-prot/engine';
import type { Underlay } from './underlay';

const URL_KEY = 'el-prot:vlm-url';
/** Онлайн-демо (GitHub Pages): только статические файлы, модели зрения рядом нет. */
export const ONLINE_DEMO = import.meta.env.VITE_ONLINE_DEMO === '1';
const DEFAULT_URL = ONLINE_DEMO ? '' : '/lmstudio';
/** Адрес OpenAI-совместимого сервера. По умолчанию — прокси dev-сервера на LM Studio; в онлайн-демо пусто. */
export function vlmUrl(): string {
  try { return localStorage.getItem(URL_KEY) || DEFAULT_URL; } catch { return DEFAULT_URL; }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Не удалось открыть картинку подложки'));
    img.src = src;
  });
}

function draw(img: HTMLImageElement, maxSide: number): HTMLCanvasElement {
  const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/** Модель зрения, загруженная в LM Studio (по имени: vl / vision / llava). */
export async function findVisionModel(signal?: AbortSignal): Promise<string | null> {
  const res = await fetch(`${vlmUrl()}/v1/models`, { signal });
  if (!res.ok) throw new Error(`сервер модели ответил ${res.status}`);
  const j = (await res.json()) as { data?: { id: string }[] };
  return j.data?.map((m) => m.id).find((id) => /vl|vision|llava|gemma-3|pixtral/i.test(id)) ?? null;
}

async function ask(model: string, dataUrl: string, prompt: string, signal?: AbortSignal, attempt = 0): Promise<string> {
  const res = await fetch(`${vlmUrl()}/v1/chat/completions`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 4000,
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: dataUrl } }, { type: 'text', text: prompt }] }],
    }),
  });
  // Сервер модели под нагрузкой (параллельные запросы, загрузка модели) иногда отвечает 5xx — повторяем.
  if (res.status >= 500 && attempt < 2) {
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    return ask(model, dataUrl, prompt, signal, attempt + 1);
  }
  if (!res.ok) throw new Error(`модель ответила ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return j.choices?.[0]?.message?.content ?? '';
}

export interface RecognizeOutcome {
  result: RecognizedPlan;
  /** Подложка, совмещённая с распознанным планом. */
  underlay: Underlay;
  /** Модель не участвовала (нет сервера или модели зрения) — почему. */
  vlmSkipped?: string;
  seconds: number;
  /** Перекос скана, градусы (0 — ровный). */
  skewDeg: number;
  /** Мебель, нарисованная на плане (как нашла модель; до проверки типов помещений). */
  furniture: WallFurniture[];
  /** Время каждого агента, с. */
  agentSeconds: { areas: number; furniture: number; openings: number; geometry: number; total: number };
}

export async function recognizeUnderlay(u: Underlay & { kind: 'image' }, onProgress: (s: string) => void, signal?: AbortSignal): Promise<RecognizeOutcome> {
  const img = await loadImage(u.src);
  const geo = draw(img, 1800);

  // Модель зрения: есть — агенты «Площади» и «Мебель» работают параллельно с «Геометрией».
  let vlmSkipped: string | undefined;
  let model: string | null = null;
  try {
    if (vlmUrl()) model = await findVisionModel(signal);
    if (!vlmUrl()) vlmSkipped = 'в онлайн-демо нет модели зрения';
    else if (!model) vlmSkipped = 'в LM Studio не загружена модель зрения (например, qwen/qwen3-vl-8b)';
  } catch (e) {
    if (signal?.aborted) throw e;
    vlmSkipped = `модель недоступна: ${e instanceof Error ? e.message : e}`;
  }
  const dataUrl = model ? draw(img, 1280).toDataURL('image/jpeg', 0.92) : '';
  const askVlm: AskVlm | null = model ? (prompt) => ask(model!, dataUrl, prompt, signal) : null;

  const state = { areas: '', furniture: '', openings: '', geometry: '' };
  const NAMES = { areas: 'площади', furniture: 'мебель', openings: 'вход', geometry: 'стены и помещения' } as const;
  const show = () => onProgress(`Агенты: ${(Object.keys(state) as (keyof typeof state)[]).filter((k) => state[k]).map((k) => `${NAMES[k]} ${state[k]}`).join(' · ')}`);
  // Масштаб, заданный калибровкой, важнее оценок.
  const manual = u.calibrated ? u.widthMm / geo.width : undefined;
  const data = geo.getContext('2d')!.getImageData(0, 0, geo.width, geo.height);
  const out = await recognizePlan({ width: data.width, height: data.height, data: data.data }, askVlm, {
    ...(manual ? { mmPerPx: manual } : {}),
    onProgress: (agent, st) => {
      if (agent === 'assembly') { onProgress('Собираю план…'); return; }
      state[agent] = st === 'start' ? '…' : '✓';
      show();
    },
  });
  if (signal?.aborted) throw new Error('Остановлено');
  if (out.raster.rooms.length === 0) throw new Error('Помещения не найдены. Нужен план с залитыми или контурными стенами; обрежьте лишнее вокруг плана.');
  vlmSkipped ??= out.vlmSkipped && `модель недоступна: ${out.vlmSkipped}`;
  const result = out.plan;
  if (manual) {
    // План в координатах подложки; мебель привязана к стенам и едет вместе с ними.
    const shift = (p: { x: number; y: number }) => ({ x: Math.round(p.x + u.x), y: Math.round(p.y + u.y) });
    for (const r of result.rooms) r.polygon = r.polygon.map(shift);
    for (const r of result.fragments ?? []) r.polygon = r.polygon.map(shift);
    for (const d of result.doors) d.at = shift(d.at);
    for (const w of result.windows) w.at = shift(w.at);
  }
  const s = result.mmPerPx;
  // План — в координатах выровненного скана: подложку поворачиваем на тот же угол вокруг центра.
  const rotationDeg = out.raster.skewDeg || undefined;
  const underlay: Underlay = manual ? { ...u, rotationDeg } : { ...u, x: 0, y: 0, widthMm: geo.width * s, heightMm: geo.height * s, rotationDeg };
  return { result, underlay, vlmSkipped, seconds: out.seconds.total, skewDeg: out.raster.skewDeg, furniture: out.furniture, agentSeconds: out.seconds };
}
