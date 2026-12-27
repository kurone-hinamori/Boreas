import { fetch } from "@tauri-apps/plugin-http";
import type { Settings } from "../types";
import { TimeoutError, withTimeout } from "./timeout";

// ComfyUI で清書する(MOSS-Image)。待ち方は Euros の src/lib/comfy と同じ。

type Url = Pick<Settings, "comfyUrl">;

/** ComfyUI の API 形式のワークフロー */
export type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
type Link = [string, number];

const base = (s: Url) => s.comfyUrl.trim().replace(/\/+$/, "");

/** API の URL。/api を付けない呼び方は ComfyUI 0.50 から非推奨 */
const api = (s: Url) => `${base(s)}/api`;

/** ComfyUI がこの PC で動いているか。別の PC(ほかの人やアプリと共有するサーバー)なら、Ollama と GPU を取り合わず、載っているモデルも外さない */
export function comfyIsLocal(url: string): boolean {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url.trim()).hostname);
  } catch {
    return true;
  }
}

/** 503 は、サーバーの定期メンテナンス(更新中) */
export class MaintenanceError extends Error {
  constructor() {
    super("ComfyUI はメンテナンス中(更新中)です。しばらくしてからやり直してください");
  }
}

/** ComfyUI から応答はあったが、失敗だった(応答がないときは fetch 自体が失敗する) */
class StatusError extends Error {}

function check(res: Response): Response {
  if (res.status === 503) throw new MaintenanceError();
  return res;
}

/** ComfyUI は Origin ヘッダーを検査するので、ComfyUI 自身のオリジンを名乗る */
function headers(s: Url): Record<string, string> {
  try {
    return { "Content-Type": "application/json", Origin: new URL(base(s)).origin };
  } catch {
    return { "Content-Type": "application/json" };
  }
}

/** 応答を待つ時間の上限。モデルの読み込み中は、ComfyUI の応答が遅くなることがある */
const REPLY_MS = 60_000;
/** 復旧や中断の確認で、応答を待つ時間の上限 */
const SHORT_REPLY_MS = 10_000;
/** 画像を受け取り終えるまでの時間の上限 */
const DOWNLOAD_MS = 120_000;

function getJson<T>(s: Url, path: string, signal?: AbortSignal, ms = REPLY_MS): Promise<T> {
  return withTimeout(
    ms,
    async (stop) => {
      const res = check(await fetch(`${api(s)}${path}`, { headers: headers(s), signal: stop }));
      if (!res.ok) throw new StatusError(`ComfyUI エラー ${res.status}`);
      return (await res.json()) as T;
    },
    signal,
  );
}

/** 送って、応答の JSON を受け取る(JSON でなければ {}) */
const post = (s: Url, path: string, body: unknown, ms = REPLY_MS) =>
  withTimeout(ms, async (stop) => {
    const res = check(await fetch(`${api(s)}${path}`, { method: "POST", headers: headers(s), body: JSON.stringify(body), signal: stop }));
    return { ok: res.ok, status: res.status, json: (await res.json().catch(() => ({}))) as unknown };
  });

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

const stopIfAborted = (signal: AbortSignal) => {
  if (signal.aborted) throw new DOMException("中断しました", "AbortError");
};

// ---------------------------------------------------------------- メンテナンス

/** メンテナンスの間、復旧したかを確かめる間隔 */
const REOPEN_CHECK_MS = 15_000;
/** これより長く復旧しなければ、待つのをやめる */
const REOPEN_LIMIT_MS = 60 * 60_000;
/** 別の PC の ComfyUI と通信できなくなったとき、メンテナンスの表示に変わるか、つながり直すのを待つ長さ */
const RECONNECT_MS = 60_000;
/** つながるのに応答がないとき、待つ長さ。ComfyUI が忙しいだけのことがあるので、長めに待つ */
const UNRESPONSIVE_MS = 10 * 60_000;

/** メンテナンスが終わるまで待つ。起動の途中でつながらない間も待つ */
async function waitForReopen(s: Url, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<void> {
  const started = Date.now();
  let checked = started;
  for (;;) {
    stopIfAborted(signal);
    if (Date.now() - checked >= REOPEN_CHECK_MS) {
      const open = await getJson(s, "/queue", signal, SHORT_REPLY_MS).then(
        () => true,
        () => false,
      );
      if (open) return;
      if (Date.now() - started > REOPEN_LIMIT_MS) throw new MaintenanceError();
      checked = Date.now();
    }
    onProgress({ phase: "maintenance", seconds: Math.round((Date.now() - started) / 1000) });
    await sleep(1000, signal);
  }
}

/** メンテナンス中なら、終わるのを待ってからやり直す */
async function throughMaintenance<T>(s: Url, signal: AbortSignal, onProgress: (p: Progress) => void, work: () => Promise<T>): Promise<T> {
  for (;;) {
    stopIfAborted(signal);
    try {
      return await work();
    } catch (e) {
      if (!(e instanceof MaintenanceError)) throw e;
      await waitForReopen(s, signal, onProgress);
    }
  }
}

// ---------------------------------------------------------------- モデル

/** MOSS-Image のファイル(名前の先頭で、前の物から探す)。ターボ版は、ステップ数などの設定が違うので使わない */
const FILES = {
  unet: { node: "UNETLoader", input: "unet_name", prefixes: ["moss_image_sft", "moss_image_base"], need: "moss_image_sft_int8_convrot.safetensors(models/diffusion_models)" },
  clip: { node: "CLIPLoader", input: "clip_name", prefixes: ["qwen3.5_9b"], need: "qwen3.5_9b_w4a8_gptq.safetensors(models/text_encoders)" },
  vae: { node: "VAELoader", input: "vae_name", prefixes: ["flux2-vae"], need: "flux2-vae_small.safetensors(models/vae)" },
} as const;

export type ComfyModels = Record<keyof typeof FILES, string>;

async function modelsOf(s: Url, node: string, input: string, signal: AbortSignal): Promise<string[]> {
  const info = await getJson<Record<string, { input: { required: Record<string, unknown[]> } }>>(s, `/object_info/${node}`, signal);
  const spec = info[node]?.input.required[input] ?? [];
  if (Array.isArray(spec[0])) return spec[0] as string[];
  return ((spec[1] as { options?: string[] } | undefined)?.options ?? []) as string[];
}

/** ComfyUI にある MOSS-Image のファイルを探す。足りなければ、足りないファイルを示すエラーにする。メンテナンス中なら、終わるのを待つ */
export function detectModels(s: Url, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<ComfyModels> {
  return throughMaintenance(s, signal, onProgress, () => findModels(s, signal));
}

async function findModels(s: Url, signal: AbortSignal): Promise<ComfyModels> {
  const keys = Object.keys(FILES) as (keyof typeof FILES)[];
  const found = await Promise.all(
    keys.map(async (k) => {
      const list = (await modelsOf(s, FILES[k].node, FILES[k].input, signal)).filter((m) => !/turbo/i.test(m));
      return FILES[k].prefixes.map((p) => list.find((m) => m.startsWith(p))).find(Boolean);
    }),
  );
  const missing = keys.filter((_, i) => !found[i]).map((k) => FILES[k].need);
  if (missing.length) throw new Error(`MOSS-Image のモデルが見つかりません:${missing.join("、")}`);
  return Object.fromEntries(keys.map((k, i) => [k, found[i]!])) as ComfyModels;
}

// ---------------------------------------------------------------- ワークフロー

export interface RefineRequest {
  /** 文章か、MOSS-Image の JSON レイアウト(src/lib/prompt.ts) */
  prompt: string;
  negative: string;
  /** 仕上がりの大きさ */
  width: number;
  height: number;
  seed: number;
}

const round = (v: number, step: number) => Math.round(v / step) * step;

/** 仕上がりの縦横比のまま、約1.8MPで描く(検証した大きさ。これより大きいと崩れやすい)。小さい絵はそのままの大きさ */
export function drawSize(w: number, h: number): [number, number] {
  const k = Math.min(1, Math.sqrt(1_800_000 / (w * h)));
  return [round(w * k, 16), round(h * k, 16)];
}

const SAVE_NODE = "save";

/** MOSS-Image のワークフロー。参照画像も LoRA も使わない(設計書 3章・5.7) */
export function refineWorkflow(m: ComfyModels, r: RefineRequest): Graph {
  const [w, h] = drawSize(r.width, r.height);
  const g: Graph = {
    unet: { class_type: "UNETLoader", inputs: { unet_name: m.unet, weight_dtype: "default" } },
    clip: { class_type: "CLIPLoader", inputs: { clip_name: m.clip, type: "moss_image", device: "default" } },
    vae: { class_type: "VAELoader", inputs: { vae_name: m.vae } },
    slg: { class_type: "SkipLayerGuidanceDiTSimple", inputs: { model: ["unet", 0], double_layers: "", single_layers: "22", start_percent: 0, end_percent: 1 } },
    positive: { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: r.prompt } },
    negative: { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: r.negative } },
    latent: { class_type: "EmptyFlux2LatentImage", inputs: { width: w, height: h, batch_size: 1 } },
    sampler: {
      class_type: "KSampler",
      inputs: { model: ["slg", 0], seed: r.seed, steps: 25, cfg: 4, sampler_name: "euler", scheduler: "simple", positive: ["positive", 0], negative: ["negative", 0], latent_image: ["latent", 0], denoise: 1 },
    },
  };
  g.decode = { class_type: "VAEDecode", inputs: { samples: ["sampler", 0], vae: ["vae", 0] } };
  let image: Link = ["decode", 0];
  if (w !== r.width || h !== r.height) {
    // 大きな画像を lanczos で縮めると GPU のメモリを多く使った。縮めるときは area にする
    const up = w < r.width || h < r.height;
    g.scale = { class_type: "ImageScale", inputs: { image, upscale_method: up ? "lanczos" : "area", width: r.width, height: r.height, crop: "center" } };
    image = ["scale", 0];
  }
  // ComfyUI の output フォルダーを増やさないよう、一時ファイルとして受け取る
  g[SAVE_NODE] = { class_type: "PreviewImage", inputs: { images: image } };
  return g;
}

// ---------------------------------------------------------------- 生成

/** 1枚の処理がこれより長ければ、止まったとみなす */
const STALL_MS = 25 * 60_000;
/** ComfyUI に送られてからこれより長く処理中なら、止まったとみなす */
const STALL_QUEUED_MS = 60 * 60_000;

export type Progress =
  | { phase: "free" }
  | { phase: "maintenance"; seconds: number }
  | { phase: "reconnect" }
  | { phase: "queued"; ahead: number; seconds: number }
  | { phase: "running"; seconds: number }
  | { phase: "download" };

export function progressText(p: Progress): string {
  switch (p.phase) {
    case "free":
      return "前のモデルを ComfyUI から外しています";
    case "maintenance":
      return `ComfyUI はメンテナンス中です。終わったら自動で続けます(${p.seconds < 60 ? "" : `${Math.floor(p.seconds / 60)}分`}${p.seconds % 60}秒)`;
    case "reconnect":
      return "ComfyUI と通信できません。つながり直すのを待っています";
    case "queued":
      return `順番を待っています(前に ${p.ahead} 件 · ${p.seconds}秒)`;
    case "running":
      return `清書しています(${p.seconds}秒)`;
    case "download":
      return "画像を受け取っています";
  }
}

interface HistoryEntry {
  status?: { status_str?: string; messages?: [string, { exception_message?: string }][] };
  outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }>;
}

type Queue = { queue_running: unknown[][]; queue_pending: unknown[][] };

/**
 * ComfyUI に別のモデルが載っていれば外す。
 * 大きいモデルを2つ載せると、GPU のメモリを使い切って PC ごと固まったことがあった(Euros)。
 */
async function freeOtherModels(s: Url, m: ComfyModels, onProgress: (p: Progress) => void): Promise<void> {
  const history = await getJson<Record<string, { prompt?: unknown[] }>>(s, "/history?max_items=1").catch(() => ({}) as Record<string, { prompt?: unknown[] }>);
  const last = Object.values(history)[0]?.prompt?.[2] as Graph | undefined;
  if (!last) return;
  const used = (type: string, key: string) => Object.values(last).find((n) => n.class_type === type)?.inputs[key];
  const unet = used("UNETLoader", "unet_name");
  const clip = used("CLIPLoader", "clip_name");
  if ((unet === undefined || unet === m.unet) && (clip === undefined || clip === m.clip)) return;
  onProgress({ phase: "free" });
  const res = await post(s, "/free", { unload_models: true, free_memory: true });
  if (res.ok) await sleep(3000);
}

export interface RefineResult {
  png: Uint8Array;
  /** ComfyUI に送ったワークフロー(同じ絵を作り直せるよう、場面に残す) */
  workflow: Graph;
}

/** 仕事は終わったが、画像がない */
class ResultError extends Error {}

/** 終わった仕事の画像を受け取る */
async function download(s: Url, h: HistoryEntry, signal: AbortSignal): Promise<Uint8Array> {
  if (h.status?.status_str !== "success") {
    const e = h.status?.messages?.find(([k]) => k === "execution_error")?.[1];
    throw new ResultError(`清書できませんでした:${e?.exception_message?.trim() ?? "ComfyUI のログを確認してください"}`);
  }
  const im = h.outputs?.[SAVE_NODE]?.images?.[0];
  if (!im) throw new ResultError("ComfyUI から画像を受け取れませんでした");
  const q = new URLSearchParams({ filename: im.filename, subfolder: im.subfolder, type: im.type });
  return withTimeout(
    DOWNLOAD_MS,
    async (stop) => {
      const file = check(await fetch(`${api(s)}/view?${q}`, { headers: headers(s), signal: stop }));
      if (!file.ok) throw new ResultError(`画像を受け取れませんでした(${file.status})`);
      return new Uint8Array(await file.arrayBuffer());
    },
    signal,
  );
}

/** 1枚清書して PNG で受け取る。中断すると ComfyUI 側の処理も止める。メンテナンスで止まったら、終わるのを待って、同じ内容を送り直す */
export async function refine(s: Url, models: ComfyModels, req: RefineRequest, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<RefineResult> {
  const workflow = refineWorkflow(models, req);
  for (;;) {
    const id = await throughMaintenance(s, signal, onProgress, () => submit(s, models, workflow, onProgress));
    const png = await receive(s, id, signal, onProgress);
    if (png) return { png, workflow };
  }
}

/** ワークフローを ComfyUI に送り、受付番号を返す */
async function submit(s: Url, models: ComfyModels, workflow: Graph, onProgress: (p: Progress) => void): Promise<string> {
  // 共有のサーバーでは、ほかの人が使っているモデルを外さない(ComfyUI が自分で入れ替える)
  if (comfyIsLocal(s.comfyUrl)) await freeOtherModels(s, models, onProgress);
  const res = await post(s, "/prompt", { prompt: workflow, client_id: "boreas" });
  const sent = res.json as { prompt_id?: string; error?: { message?: string } };
  if (!res.ok || !sent.prompt_id) throw new Error(`ComfyUI が受け付けませんでした:${sent.error?.message ?? `ComfyUI エラー ${res.status}`}`);
  return sent.prompt_id;
}

/** 受付番号の仕事が、ComfyUI の履歴にも待ちの列にもない(ComfyUI が起動し直して、仕事が消えた) */
async function isLost(s: Url, id: string, signal: AbortSignal): Promise<boolean> {
  // 列を先に見る。逆だと、2つを見る間に終わった仕事を、消えたと間違える
  const q = await getJson<Queue>(s, "/queue", signal);
  if ([...q.queue_running, ...q.queue_pending].some((x) => x[1] === id)) return false;
  return !(await getJson<Record<string, HistoryEntry>>(s, `/history/${id}`, signal))[id];
}

/** 仕事を取り消す。処理中なら止める */
async function cancel(s: Url, id: string): Promise<void> {
  await post(s, "/queue", { delete: [id] }, SHORT_REPLY_MS).catch(() => undefined);
  const q = await getJson<Queue>(s, "/queue", undefined, SHORT_REPLY_MS).catch(() => null);
  if (q?.queue_running.some((x) => x[1] === id)) await post(s, "/interrupt", { prompt_id: id }, SHORT_REPLY_MS).catch(() => undefined);
}

/** 仕事が終わるのを待って、画像を受け取る。ComfyUI が起動し直して仕事が消えていたら null */
async function receive(s: Url, id: string, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<Uint8Array | null> {
  const started = Date.now();
  // ComfyUI で処理中の作業と、それを最初に見た時刻(止まった作業の後ろに並ぶと、自分の番が来ないため)
  let runningId = "";
  let deadline = 0;
  let checked = 0;
  let ahead = -1;
  /** 通信できなくなった時刻。通信できていれば 0 */
  let offline = 0;

  for (;;) {
    if (signal.aborted) {
      // 応答がなくてもすぐ中断できるよう、取り消しは待たない
      void cancel(s, id);
      stopIfAborted(signal);
    }
    try {
      if (offline && (await isLost(s, id, signal))) return null;
      const h = (await getJson<Record<string, HistoryEntry>>(s, `/history/${id}`, signal))[id];
      offline = 0;
      if (h) {
        onProgress({ phase: "download" });
        return await download(s, h, signal);
      }
    } catch (e) {
      if (signal.aborted) continue;
      if (e instanceof MaintenanceError) {
        await waitForReopen(s, signal, onProgress).catch((x: unknown) => {
          if (!signal.aborted) throw x;
        });
        offline = Date.now();
        // 止まっていた間を、進んでいない時間に数えない
        runningId = "";
        deadline = 0;
        continue;
      }
      if (e instanceof StatusError || e instanceof ResultError) throw e;
      offline ||= Date.now();
      // この PC の ComfyUI なら、終了したとみなしてすぐ知らせる
      const limit = e instanceof TimeoutError ? UNRESPONSIVE_MS : comfyIsLocal(s.comfyUrl) ? 0 : RECONNECT_MS;
      if (!limit || Date.now() - offline > limit)
        throw new Error(`清書の途中で ComfyUI との接続が切れました。ComfyUI が終了していないか確認してください(${e instanceof Error ? e.message : String(e)})`);
      onProgress({ phase: "reconnect" });
      await sleep(2000, signal);
      continue;
    }
    if (Date.now() - checked > 3_000) {
      checked = Date.now();
      const q = await getJson<Queue>(s, "/queue", signal).catch(() => null);
      if (q) {
        const mine = q.queue_running.some((x) => x[1] === id);
        // 待ちの列は番号(先頭の値)の小さい順に処理される
        const myNumber = q.queue_pending.find((x) => x[1] === id)?.[0] as number | undefined;
        ahead = mine ? 0 : myNumber === undefined ? 0 : q.queue_running.length + q.queue_pending.filter((x) => (x[0] as number) < myNumber).length;
        // GPU のエラーで ComfyUI の処理が止まると、処理中のまま終わらない。長すぎたら知らせる
        const running = q.queue_running[0];
        const rid = typeof running?.[1] === "string" ? running[1] : "";
        if (rid !== runningId) {
          runningId = rid;
          const created = (running?.[3] as { create_time?: number } | undefined)?.create_time;
          deadline = rid ? Math.min(Date.now() + STALL_MS, typeof created === "number" ? created + STALL_QUEUED_MS : Infinity) : 0;
        }
      }
    }
    if (deadline && Date.now() > deadline) {
      await post(s, "/queue", { delete: [id] }).catch(() => undefined);
      throw new Error("ComfyUI の処理が長い時間進んでいません。ComfyUI のコンソールにエラーが出ていれば、ComfyUI を起動し直してから作り直してください。");
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    onProgress(ahead > 0 ? { phase: "queued", ahead, seconds } : { phase: "running", seconds });
    await sleep(1000, signal);
  }
}
