/** 相手が接続を受け付けたまま、応答を返さない */
export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`接続先から${Math.round(ms / 1000)}秒待っても応答がありません`);
  }
}

/** 通信を、時間の上限か中断で打ち切る。応答の本文を読み終えるまでを work に入れる(通信のプラグインには、応答を待つ時間の上限がない) */
export function withTimeout<T>(ms: number, work: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const ctrl = new AbortController();
    const stop = (e: Error) => {
      reject(e);
      ctrl.abort();
    };
    const onAbort = () => stop(new DOMException("中断しました", "AbortError"));
    if (signal?.aborted) return onAbort();
    const timer = setTimeout(() => stop(new TimeoutError(ms)), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    void work(ctrl.signal)
      .then(resolve, reject)
      .finally(() => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      });
  });
}
