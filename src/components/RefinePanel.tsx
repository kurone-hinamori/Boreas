import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import type { Settings } from "../types";
import { comfyIsLocal, detectModels, drawSize, progressText, refine } from "../lib/comfy";
import { unloadModel, translateFields } from "../lib/ollama";
import { useLeaveGuard } from "../lib/leaveGuard";
import { type EurosCharacter, FRAMES, newId, type Scene, sketchSize, type Take, type Text } from "../lib/scene";
import { buildPrompt, missingLook, promptText, type Room } from "../lib/prompt";
import type { EurosEquipment } from "../lib/props";
import { deleteSceneFile, exportSceneFile, saveSceneFile, sceneFileBytes, sceneFileUrl } from "../lib/storage";
import type { ViewportHandle } from "./Viewport";
import { coverJpeg, overlaysCoverText, staleBox } from "../lib/cover";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Props {
  scene: Scene;
  characters: Record<string, EurosCharacter>;
  equipment: Record<string, EurosEquipment>;
  /** 場面の場所と、いまのカメラから見える家具(場所がなければ null) */
  room: Room | null;
  settings: Settings;
  viewport: RefObject<ViewportHandle | null>;
  change: (fn: (s: Scene) => Scene, immediate?: boolean) => void;
  flush: () => Promise<void>;
}

/** 場面の画像を表示する */
function SceneImage({ sceneId, file, onClick, compose }: { sceneId: string; file: string; onClick?: () => void; compose?: (png: Uint8Array) => Promise<Uint8Array> }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let made: string | undefined;
    let alive = true;
    const load = compose
      ? sceneFileBytes(sceneId, file)
          .then(compose)
          .then((jpg) => URL.createObjectURL(new Blob([jpg as BlobPart], { type: "image/jpeg" })))
      : sceneFileUrl(sceneId, file);
    load
      .then((u) => {
        made = u;
        if (alive) setUrl(u);
        else URL.revokeObjectURL(u);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [sceneId, file, compose]);
  return url ? <img src={url} alt="" onClick={onClick} /> : <div className="noimage">読み込み中…</div>;
}

/** 清書:3D の下絵から人物や物の位置(BBOX)を計算し、外見の説明と一緒に ComfyUI(MOSS-Image)に渡して候補を作る */
export function RefinePanel({ scene, characters, equipment, room, settings, viewport, change, flush }: Props) {
  const [count, setCount] = useState(2);
  const [status, setStatus] = useState<{ running: boolean; text: string; error?: string }>({ running: false, text: "" });
  const [translating, setTranslating] = useState(false);
  const [viewing, setViewing] = useState<{ take: Take; file: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  useLeaveGuard(status.running ? "清書の途中です。画面を離れると中断します。" : null);
  useEffect(() => () => abort.current?.abort(), []);

  const cast = [...scene.people, ...scene.creatures];
  const lacking = (what: "look" | "outfit") => [...new Set(cast.filter((p) => missingLook(characters[p.characterId]) === what).map((p) => p.name))];
  const noLook = lacking("look");
  const noOutfit = lacking("outfit");

  /** 下絵と同じカメラ・縦横比で、清書のプロンプトを作る */
  const makePrompt = () => {
    const v = viewport.current;
    if (!v) return null;
    const { width, height } = FRAMES[scene.frame];
    const aspect = width / height;
    // 見える家具は、撮る枠の縦横比で数え直す
    return buildPrompt(scene, characters, equipment, room && { place: room.place, visible: v.visibleFurniture(aspect) }, v.layout(aspect), drawSize(width, height));
  };
  // プロンプトの見本は、開いている間だけ作る(位置の計算に 3D を描くため)
  const [showPrompt, setShowPrompt] = useState(false);
  const [preview, setPreview] = useState("");
  const latestPrompt = useRef(makePrompt);
  latestPrompt.current = makePrompt;
  useEffect(() => {
    if (!showPrompt) return;
    const t = setTimeout(() => {
      try {
        const p = latestPrompt.current();
        setPreview(p ? promptText(p) : "");
      } catch (e) {
        setPreview(message(e));
      }
    }, 300);
    return () => clearTimeout(t);
  }, [showPrompt, scene, characters, equipment, room]);
  // 場所の説明が英語になっていなければ、場所の画面で英語にしてもらう
  const placeNoEn = !!room && [room.place.description, ...room.place.furniture.map((f) => f.name)].some((t) => t.ja.trim() && !t.en.trim());
  // 日本語だけで、英語になっていない項目
  const texts: [string, Text][] = [
    ...scene.people.flatMap((p, i): [string, Text][] => [
      [`p${i}_action`, p.action],
      [`p${i}_expression`, p.expression],
    ]),
    ...scene.creatures.map((c, i): [string, Text] => [`c${i}_action`, c.action]),
    ...scene.props.map((pr, k): [string, Text] => [`prop${k}`, pr.name]),
    ["background", scene.background],
  ];
  // 表紙の文字の枠の見た目の説明(日本語を直したら、訳し直す)
  const coverBoxes = scene.frame === "cover" ? (scene.cover?.boxes ?? []) : [];
  const missingEn = texts.some(([, t]) => t.ja.trim() && !t.en.trim()) || coverBoxes.some(staleBox);

  const translate = async () => {
    setTranslating(true);
    setStatus({ running: false, text: "" });
    try {
      const boxKey = (id: string) => `cover_${id}`;
      const en = await translateFields(settings, {
        ...Object.fromEntries(texts.map(([k, t]) => [k, t.ja])),
        ...Object.fromEntries(coverBoxes.filter(staleBox).map((b) => [boxKey(b.id), b.captionJa])),
      } as Record<string, string>);
      const pick = (k: string, t: Text): Text => ({ ...t, en: t.ja.trim() ? (en[k] ?? t.en) : "" });
      change((s) => ({
        ...s,
        background: pick("background", s.background),
        people: s.people.map((p, i) => ({ ...p, action: pick(`p${i}_action`, p.action), expression: pick(`p${i}_expression`, p.expression) })),
        creatures: s.creatures.map((c, i) => ({ ...c, action: pick(`c${i}_action`, c.action) })),
        props: s.props.map((pr, k) => ({ ...pr, name: pick(`prop${k}`, pr.name) })),
        cover: s.cover && {
          ...s.cover,
          boxes: s.cover.boxes.map((b) => (en[boxKey(b.id)] && b.captionFrom !== b.captionJa ? { ...b, caption: en[boxKey(b.id)], captionFrom: b.captionJa } : b)),
        },
      }));
    } catch (e) {
      setStatus({ running: false, text: "", error: `英語にできませんでした:${message(e)}` });
    } finally {
      setTranslating(false);
    }
  };

  const run = async () => {
    if (!cast.length || noLook.length || !viewport.current) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    const say = (text: string) => !ctrl.signal.aborted && setStatus({ running: true, text });
    try {
      await flush();
      // 下絵を撮る(同じ清書の候補は、すべて同じ下絵から作る)
      say("下絵を撮っています");
      const [sw, sh] = sketchSize(scene.frame);
      const sketchPng = await viewport.current.capture(sw, sh);
      const sketchId = newId();
      const sketch = `sketches/${sketchId}.png`;
      // 下絵は、候補を残すときに保存する(ComfyUI につながらない・中断したときに、使わない下絵を残さない)
      let sketchSaved = false;
      const saveSketch = async () => {
        if (!sketchSaved) await saveSceneFile(scene.id, sketch, sketchPng);
        sketchSaved = true;
      };

      const shot = makePrompt();
      if (!shot) throw new Error("3D の表示がまだ準備できていません");
      if (shot.outside.length === cast.length) throw new Error("カメラに登場人物が写っていません。カメラを動かしてから清書してください。");

      say("ComfyUI のモデルを確かめています");
      const models = await detectModels(settings, ctrl.signal, (p) => say(progressText(p)));
      if (comfyIsLocal(settings.comfyUrl)) {
        say("Ollama のモデルを GPU から外しています");
        await unloadModel(settings);
      }
      const { width, height } = FRAMES[scene.frame];
      for (let i = 0; i < count; i++) {
        const takeId = newId();
        const seed = Math.floor(Math.random() * 2 ** 32);
        const base: Take = {
          id: takeId,
          createdAt: new Date().toISOString(),
          frame: scene.frame,
          sketch,
          result: null,
          seed,
          prompt: shot.prompt,
          sheets: [],
        };
        const label = count > 1 ? `${i + 1}/${count}枚目:` : "";
        try {
          const r = await refine(settings, models, { prompt: shot.prompt, negative: shot.negative, width, height, seed }, ctrl.signal, (p) => say(label + progressText(p)));
          const result = `results/${takeId}.png`;
          await saveSketch();
          await saveSceneFile(scene.id, result, r.png);
          change((s) => ({ ...s, takes: [...s.takes, { ...base, result, workflow: r.workflow }], adopted: s.adopted ?? takeId }), true);
        } catch (e) {
          if (ctrl.signal.aborted) throw e;
          await saveSketch();
          change((s) => ({ ...s, takes: [...s.takes, { ...base, error: message(e) }] }), true);
          throw e;
        }
      }
      setStatus({ running: false, text: ["清書が終わりました。", shot.outside.length ? `${shot.outside.join("・")}はカメラに写っていないので、描いていません。` : "", shot.covered.length ? `「${shot.covered.join("」「")}」の枠は登場人物の頭と重なっています。文字が頭に隠れていたら、枠かカメラを動かしてください。` : ""].join("") });
    } catch (e) {
      setStatus(ctrl.signal.aborted ? { running: false, text: "中断しました" } : { running: false, text: "", error: message(e) });
    } finally {
      if (abort.current === ctrl) abort.current = null;
    }
  };

  // 表紙は JPEG で書き出す(題名と著者名を重ねるときは、ここで焼き込む。Notos と同じ)
  const overlay = overlaysCoverText(scene.cover);
  const compose = useCallback((png: Uint8Array) => coverJpeg(png, scene.cover, overlay), [scene.cover, overlay]);

  const exportTake = async (t: Take) => {
    if (!t.result) return;
    const result = t.result;
    const cover = t.frame === "cover";
    const name = scene.cover?.title || scene.title || "boreas";
    const path = await save({
      title: "清書を書き出す",
      defaultPath: `${name}.${cover ? "jpg" : "png"}`,
      filters: cover
        ? [
            { name: overlay ? "JPEG(題名と著者名を重ねる)" : "JPEG", extensions: ["jpg", "jpeg"] },
            { name: "PNG(清書のまま)", extensions: ["png"] },
          ]
        : [{ name: "PNG", extensions: ["png"] }],
    });
    if (!path) return;
    try {
      if (cover && !/\.png$/i.test(path)) {
        // 一度場面のフォルダーに書いてから、選んだ場所に写す(書いてよい場所を Rust 側で決めているため)
        const file = `exports/${t.id}.jpg`;
        await saveSceneFile(scene.id, file, await coverJpeg(await sceneFileBytes(scene.id, result), scene.cover, overlay));
        await exportSceneFile(scene.id, file, path);
      } else await exportSceneFile(scene.id, result, path);
      setStatus({ running: false, text: `書き出しました:${path}` });
    } catch (e) {
      setStatus({ running: false, text: "", error: message(e) });
    }
  };

  const removeTake = async (t: Take) => {
    change((s) => ({ ...s, takes: s.takes.filter((x) => x.id !== t.id), adopted: s.adopted === t.id ? null : s.adopted }), true);
    if (t.result) await deleteSceneFile(scene.id, t.result).catch(() => undefined);
    await deleteSceneFile(scene.id, `exports/${t.id}.jpg`).catch(() => undefined);
    // 下絵は、ほかの候補が使っていなければ消す
    if (!scene.takes.some((x) => x.id !== t.id && x.sketch === t.sketch)) await deleteSceneFile(scene.id, t.sketch).catch(() => undefined);
  };

  const takes = [...scene.takes].reverse();

  return (
    <section className="card refine">
      <h3>清書</h3>
      <div className="refine-grid">
        <div>
          <label className="field">
            <span>{room ? "背景に足すこと(日本語。時間帯・窓の外など。部屋は場所の説明を使います)" : "背景(日本語)"}</span>
            <textarea rows={2} value={scene.background.ja} placeholder={room ? "例:夜。窓の外は雨" : "例:夕暮れの学校の屋上。金網のフェンス"} onChange={(e) => change((s) => ({ ...s, background: { ...s.background, ja: e.target.value } }))} />
          </label>
          <div className="en-fields">
            <div className="row" style={{ marginBottom: 6 }}>
              <button className="small" disabled={translating || status.running} onClick={() => void translate()}>
                {translating ? "英語にしています…" : "英語にする(Ollama)"}
              </button>
              {missingEn && <small className="error">英語になっていない項目があります</small>}
              {placeNoEn && <small className="error">場所の説明が英語になっていません(場所の画面で英語にしてください)</small>}
            </div>
            {scene.people.map((p, i) => (
              <div key={i} className="two">
                <label className="field">
                  <span>{p.name}の動作(英語)</span>
                  <input className="en" value={p.action.en} onChange={(e) => change((s) => ({ ...s, people: s.people.map((x, k) => (k === i ? { ...x, action: { ...x.action, en: e.target.value } } : x)) }))} />
                </label>
                <label className="field">
                  <span>{p.name}の表情(英語)</span>
                  <input className="en" value={p.expression.en} onChange={(e) => change((s) => ({ ...s, people: s.people.map((x, k) => (k === i ? { ...x, expression: { ...x.expression, en: e.target.value } } : x)) }))} />
                </label>
              </div>
            ))}
            {scene.creatures.map((c, i) => (
              <label key={`c${i}`} className="field">
                <span>{c.name}の動作(英語)</span>
                <input className="en" value={c.action.en} onChange={(e) => change((s) => ({ ...s, creatures: s.creatures.map((x, k) => (k === i ? { ...x, action: { ...x.action, en: e.target.value } } : x)) }))} />
              </label>
            ))}
            {scene.props.map((pr, k) => (
              <label key={pr.id} className="field">
                <span>{pr.name.ja || "小物"}(英語)</span>
                <input className="en" value={pr.name.en} onChange={(e) => change((s) => ({ ...s, props: s.props.map((x, i) => (i === k ? { ...x, name: { ...x.name, en: e.target.value } } : x)) }))} />
              </label>
            ))}
            <label className="field">
              <span>背景(英語)</span>
              <input className="en" value={scene.background.en} onChange={(e) => change((s) => ({ ...s, background: { ...s.background, en: e.target.value } }))} />
            </label>
          </div>
          <details className="prompt" onToggle={(e) => setShowPrompt(e.currentTarget.open)}>
            <summary>清書に使うプロンプト</summary>
            <pre>{preview}</pre>
          </details>
        </div>
        <div>
          <div className="row">
            <label className="check">
              候補
              <select value={count} style={{ width: "auto" }} onChange={(e) => setCount(Number(e.target.value))}>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}枚
                  </option>
                ))}
              </select>
            </label>
            {status.running ? (
              <button onClick={() => abort.current?.abort()}>中断</button>
            ) : (
              <button className="primary" disabled={!cast.length || noLook.length > 0} onClick={() => void run()}>
                清書する
              </button>
            )}
          </div>
          {!cast.length && <p className="muted small-text">人物を置くと清書できます。</p>}
          {noLook.length > 0 && <p className="error small-text">{noLook.join("・")}には、Euros の外見の説明(英語)がありません。清書は説明の文章で見た目を決めるので、Euros で外見を書いてください。</p>}
          {noOutfit.length > 0 && <p className="error small-text">{noOutfit.join("・")}には、Euros に服装の説明(英語)がありません。このまま清書すると、無地の普段着で描きます。</p>}
          <p className="muted small-text">ComfyUI に MOSS-Image のモデルが必要です。位置と大きさは 3D の下絵から、見た目は Euros の外見の説明(英語)から決まります。シートの画像は使いません。</p>
          {status.running && <p className="status">{status.text}</p>}
          {!status.running && status.text && <p className="muted">{status.text}</p>}
          {status.error && <p className="error">{status.error}</p>}
        </div>
      </div>

      {takes.length > 0 && (
        <div className="takes">
          {takes.map((t) => (
            <figure key={t.id} className={`take${scene.adopted === t.id ? " adopted" : ""}`}>
              <div className="take-image">
                <SceneImage sceneId={scene.id} file={t.result ?? t.sketch} onClick={() => setViewing({ take: t, file: t.result ?? t.sketch })} />
              </div>
              <figcaption>
                <div className="small-text muted">
                  {new Date(t.createdAt).toLocaleString()} · seed {t.seed}
                  {scene.adopted === t.id && <span className="tag">採用</span>}
                </div>
                {t.error && <div className="error small-text">{t.error}</div>}
                <div className="row" style={{ marginBottom: 0 }}>
                  {t.result && scene.adopted !== t.id && (
                    <button className="small" onClick={() => change((s) => ({ ...s, adopted: t.id }), true)}>
                      採用
                    </button>
                  )}
                  <button className="small" onClick={() => setViewing({ take: t, file: t.sketch })}>
                    下絵
                  </button>
                  {t.result && (
                    <button className="small" onClick={() => void exportTake(t)}>
                      書き出す
                    </button>
                  )}
                  <button className="small" disabled={status.running} onClick={() => void removeTake(t)}>
                    削除
                  </button>
                </div>
              </figcaption>
            </figure>
          ))}
        </div>
      )}

      {viewing && (
        <div className="lightbox" onClick={() => setViewing(null)}>
          <SceneImage sceneId={scene.id} file={viewing.file} compose={viewing.file !== viewing.take.sketch && viewing.take.frame === "cover" && overlay ? compose : undefined} />
          <div className="lightbox-bar">
            {viewing.file === viewing.take.sketch ? "下絵" : overlay && viewing.take.frame === "cover" ? "清書(題名と著者名を重ねた書き出しの見本)" : "清書"} · クリックで閉じる
          </div>
        </div>
      )}
    </section>
  );
}
