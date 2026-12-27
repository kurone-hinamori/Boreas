import { fetch } from "@tauri-apps/plugin-http";
import { withTimeout } from "./timeout";

/** 相手から応答はあったが、失敗だった */
export class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

const trim = (url: string) => url.trim().replace(/\/+$/, "");

/** ComfyUI と Ollama は Origin ヘッダーを検査するので、相手自身のオリジンを名乗る */
function getJson<T>(url: string): Promise<T> {
  return withTimeout(15_000, async (signal) => {
    const r = await fetch(url, { method: "GET", headers: { Origin: new URL(url).origin }, connectTimeout: 5000, signal });
    if (!r.ok) throw new HttpError(r.status);
    return (await r.json()) as T;
  });
}

/** ComfyUI の版と GPU */
export async function comfyStats(comfyUrl: string): Promise<{ version: string; gpu: string }> {
  const s = await getJson<{ system?: { comfyui_version?: string }; devices?: { name: string }[] }>(`${trim(comfyUrl)}/api/system_stats`);
  return { version: s.system?.comfyui_version ?? "?", gpu: s.devices?.[0]?.name.replace(/^cuda:\d+\s*/, "") ?? "" };
}

/** Ollama のモデルの一覧 */
export async function ollamaModels(ollamaUrl: string): Promise<string[]> {
  const t = await getJson<{ models?: { name: string }[] }>(`${trim(ollamaUrl)}/api/tags`);
  return (t.models ?? []).map((m) => m.name).sort();
}
