import { type FigureId, PERSON_COLORS } from "./figures";
import { type CreatureBody, DEFAULT_JOINTS, defaultBody, guessForm, parseBody, type StageCreature } from "./creatures";
import type { CoverSettings } from "./cover";
import { DEFAULT_CAMERA, isCreatureTarget, type StageCamera, type StageContact, type StagePerson, type StageProp } from "./stage";

/** 場面に置ける登場人物(人物と、人ではない登場人物を合わせて)の数(色の数と、描き分けの安定性から) */
export const MAX_CHARACTERS = PERSON_COLORS.length;

/** scene.json の形の版。形を変えたら上げる */
export const SCENE_SCHEMA_VERSION = 1;

/** 仕上がりの枠 */
export const FRAMES = {
  cover: { label: "表紙(1600×2560)", width: 1600, height: 2560 },
  portrait: { label: "挿絵・縦(1680×2400)", width: 1680, height: 2400 },
  landscape: { label: "挿絵・横(2400×1680)", width: 2400, height: 1680 },
} as const;

export type FrameId = keyof typeof FRAMES;

/** 下絵の大きさ。清書には画像ではなく位置(BBOX)を渡すので、確かめに使える大きさで撮る */
export function sketchSize(frame: FrameId): [number, number] {
  const { width, height } = FRAMES[frame];
  const k = Math.sqrt(1_300_000 / (width * height));
  return [Math.round(width * k), Math.round(height * k)];
}

/** 日本語と、清書に使う英語 */
export interface Text {
  ja: string;
  en: string;
}

export const emptyText = (): Text => ({ ja: "", en: "" });

/** 場面に置いた人物。見た目は Euros のキャラクター、形と動きは素体 */
export interface ScenePerson extends StagePerson {
  /** Euros のキャラクターの id と、使ったシートの版の id */
  characterId: string;
  revisionId: string | null;
  name: string;
  /** 動作と表情(ポーズの一覧にない細かい動き) */
  action: Text;
  expression: Text;
}

/** 場面に置いた人ではない登場人物。見た目は Euros のシート(notHuman)、形と大きさは body */
export interface SceneCreature extends StageCreature {
  characterId: string;
  revisionId: string | null;
  name: string;
  /** body を Euros から読んだか、説明から推定したか(推定したものは画面で直してもらう) */
  bodyFrom: "euros" | "guess";
  action: Text;
}

/** 場面に置いた小物。寸法は実際の大きさ(cm) */
export interface SceneProp extends StageProp {
  id: string;
  /** 見た目の説明(清書のプロンプトに使う) */
  name: Text;
  /** Euros の装備品から置いたときの、装備品の id(装備品に版はないので revisionId は null。寸法は Euros の値のまま。大きさは誇張で変える) */
  equipment?: { id: string; revisionId: string | null };
}

/** 触れる点(「Aの右手 → Bの肩」など) */
export interface SceneContact extends StageContact {
  id: string;
}

/** 清書を1回するごとに1つ増える。同じ絵を作り直せるよう、使ったものをすべて残す */
export interface Take {
  id: string;
  createdAt: string;
  frame: FrameId;
  /** 下絵(sketches/<id>.png)と清書(results/<id>.png。失敗したときはない) */
  sketch: string;
  result: string | null;
  seed: number;
  prompt: string;
  /** 清書に渡した画像(シートやデザイン)。v0.6.0 までの MiniMax-H3-Image の清書だけ。いまは画像を渡さないので空 */
  sheets: ({ characterId: string; revisionId: string | null } | { equipmentId: string; revisionId: string | null } | { placeId: string; furnitureId?: string; design: string })[];
  /** ComfyUI に送ったワークフロー(API 形式) */
  workflow?: unknown;
  /** 失敗したときのエラー */
  error?: string;
}

export interface Scene {
  schemaVersion: number;
  app: "Boreas";
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  frame: FrameId;
  people: ScenePerson[];
  creatures: SceneCreature[];
  props: SceneProp[];
  contacts: SceneContact[];
  camera: StageCamera;
  /** 場所(Boreas のライブラリの places/<id>)。null なら場所なし(背景は文章だけ) */
  place: { id: string } | null;
  /** 背景(場所がないときは背景そのもの。場所があるときは、時間帯や窓の外など部屋の説明に足すこと) */
  background: Text;
  takes: Take[];
  /** 採用した清書(Take の id) */
  adopted: string | null;
  /** 表紙の題名・著者名と文字の枠(枠が「表紙」のときだけ使う。設計書 5.9) */
  cover?: CoverSettings;
}

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 20);
}

export function newScene(title: string): Scene {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCENE_SCHEMA_VERSION,
    app: "Boreas",
    id: newId(),
    title,
    createdAt: now,
    updatedAt: now,
    frame: "cover",
    people: [],
    creatures: [],
    props: [],
    contacts: [],
    camera: { ...DEFAULT_CAMERA },
    place: null,
    background: emptyText(),
    takes: [],
    adopted: null,
  };
}

/** 前の版(M1・M2)で作った場面に、あとから足した項目を補う */
export function normalizeScene(s: Scene): Scene {
  return {
    ...s,
    creatures: (s.creatures ?? []).map((c) => ({ ...c, joints: { ...DEFAULT_JOINTS, ...c.joints } })),
    props: s.props ?? [],
    contacts: s.contacts ?? [],
    camera: { ...DEFAULT_CAMERA, ...s.camera },
    place: s.place ?? null,
    people: s.people.map((p) => ({ hands: { l: "auto", r: "auto" }, ik: {}, gaze: { kind: "manual" }, ...p })),
  };
}

/** まだ使っていない色の番号 */
export function freeColor(used: number[], count: number): number {
  for (let i = 0; i < count; i++) if (!used.includes(i)) return i;
  return used.length % count;
}

/** 人物を消したときに、番号で指している物(小物の持ち主・触れる点・視線)を付け直す */
export function removePerson(s: Scene, index: number): Scene {
  const shift = (i: number) => (i > index ? i - 1 : i);
  return {
    ...s,
    people: s.people
      .filter((_, i) => i !== index)
      .map((p) => (p.gaze?.kind === "person" ? { ...p, gaze: p.gaze.index === index ? { kind: "manual" as const } : { kind: "person" as const, index: shift(p.gaze.index) } } : p)),
    props: s.props.map((pr) => (pr.holder ? (pr.holder.person === index ? { ...pr, holder: null } : { ...pr, holder: { ...pr.holder, person: shift(pr.holder.person) } }) : pr)),
    contacts: s.contacts
      .filter((c) => (isCreatureTarget(c.to) || c.to.person !== index) && !(c.from.kind === "hand" && c.from.person === index))
      .map((c) => ({
        ...c,
        to: isCreatureTarget(c.to) ? c.to : { ...c.to, person: shift(c.to.person) },
        from: c.from.kind === "hand" ? { ...c.from, person: shift(c.from.person) } : c.from,
      })),
  };
}

/** 人ではない登場人物を消したときに、触れる点と視線を付け直す */
export function removeCreature(s: Scene, index: number): Scene {
  const shift = (i: number) => (i > index ? i - 1 : i);
  return {
    ...s,
    creatures: s.creatures.filter((_, i) => i !== index),
    people: s.people.map((p) =>
      p.gaze?.kind === "creature" ? { ...p, gaze: p.gaze.index === index ? { kind: "manual" as const } : { kind: "creature" as const, index: shift(p.gaze.index) } } : p,
    ),
    contacts: s.contacts
      .filter((c) => !(isCreatureTarget(c.to) && c.to.creature === index))
      .map((c) => (isCreatureTarget(c.to) ? { ...c, to: { ...c.to, creature: shift(c.to.creature) } } : c)),
  };
}

/** 場面の登場人物(人物と人ではない登場人物)が使っている色 */
export const usedColors = (s: Scene) => [...s.people.map((p) => p.color), ...s.creatures.map((c) => c.color)];

/** 小物を消したときに、触れる点を付け直す */
export function removeProp(s: Scene, index: number): Scene {
  return {
    ...s,
    props: s.props.filter((_, i) => i !== index),
    contacts: s.contacts
      .filter((c) => !(c.from.kind === "prop" && c.from.prop === index))
      .map((c) => (c.from.kind === "prop" && c.from.prop > index ? { ...c, from: { kind: "prop" as const, prop: c.from.prop - 1 } } : c)),
  };
}

// ---------------------------------------------------------------- Euros のキャラクター

/** Boreas が使う分だけの Euros のキャラクター(形は Euros の docs/character-format.md) */
export interface EurosCharacter {
  id: string;
  profile?: { name?: string; gender?: string; age?: string };
  style?: string;
  appearance?: Partial<Record<string, Partial<Text>>>;
  sheet?: { notHuman?: boolean };
  /** 3D の目安。人物は身長(cm)と体型、人ではない登場人物は body(形と大きさ(m)。例:{ form: "sphere", size: { diameter: 0.4 } }) */
  figure?: { heightCm?: number; build?: string; body?: unknown };
  revisions?: { id: string; image?: string }[];
  currentRevision?: string;
}

export const isNotHuman = (c: EurosCharacter) => !!c.sheet?.notHuman;

/** 採用中の版のシート("sheets/<id>.png")と版の id */
export function currentSheet(c: EurosCharacter): { revisionId: string; image: string } | null {
  const r = c.revisions?.find((x) => x.id === c.currentRevision);
  return r?.image ? { revisionId: r.id, image: r.image } : null;
}

const ja = (c: EurosCharacter, k: string) => `${c.appearance?.[k]?.ja ?? ""} ${c.appearance?.[k]?.en ?? ""}`;

/** 身長(cm)。Euros の figure.heightCm があればそれ(素体で使える 80〜250 に収める)、なければ説明から読む。書いていなければ性別から決める */
export function guessHeight(c: EurosCharacter, male: boolean): number {
  const height = c.figure?.heightCm;
  if (typeof height === "number" && height > 0) return Math.min(250, Math.max(80, height));
  const m = ja(c, "height").match(/(1\d{2}|2[0-4]\d)(?:\.\d)?\s*(?:cm|センチ)/i);
  return m ? Number(m[1]) : male ? 170 : 155;
}

/** Euros の体型(figure.build)→ 素体の体型 */
const BUILDS: Record<string, string> = { slim: "slim", standard: "standard", sturdy: "stocky" };

/** 素体の種類を、性別と、Euros の体型(なければ体型の説明)から決める(画面で直せる) */
export function guessFigure(c: EurosCharacter): FigureId {
  const gender = c.profile?.gender ?? "";
  const male = /男|male|boy|man/i.test(gender) && !/女|female|woman|girl/i.test(gender);
  const body = ja(c, "body");
  const build = BUILDS[c.figure?.build ?? ""] ?? (/細|華奢|スレンダー|痩|slim|slender|thin|petite/i.test(body)
    ? "slim"
    : /がっしり|筋肉|大柄|太|ぽっちゃり|muscular|stocky|sturdy|chubby|heavy/i.test(body)
      ? "stocky"
      : "standard");
  return `${male ? "male" : "female"}_${build}` as FigureId;
}

export function isMale(f: FigureId) {
  return f.startsWith("male");
}

/** Euros のキャラクターから、場面に置く人物を作る。color は色の番号 */
export function personFrom(c: EurosCharacter, color: number): ScenePerson {
  const figure = guessFigure(c);
  return {
    characterId: c.id,
    revisionId: currentSheet(c)?.revisionId ?? null,
    name: c.profile?.name || "(名前なし)",
    figure,
    heightCm: guessHeight(c, isMale(figure)),
    x: 0,
    z: 0,
    rotation: 0,
    pose: "stand",
    headYaw: 0,
    headPitch: 0,
    color,
    hands: { l: "auto", r: "auto" },
    ik: {},
    gaze: { kind: "manual" },
    action: emptyText(),
    expression: emptyText(),
  };
}

/** 外見の説明(日本語と英語をすべて)。形の種類の推定に使う */
export const describe = (c: EurosCharacter) =>
  [c.profile?.name, ...Object.values(c.appearance ?? {}).flatMap((t) => [t?.ja, t?.en])].filter(Boolean).join(" ");

/** Euros の人ではない登場人物から、場面に置く登場人物を作る。body がなければ説明から形の種類を推定する */
export function creatureFrom(c: EurosCharacter, color: number): SceneCreature {
  const body = parseBody(c.figure?.body);
  return {
    characterId: c.id,
    revisionId: currentSheet(c)?.revisionId ?? null,
    name: c.profile?.name || "(名前なし)",
    body: body ?? defaultBody(guessForm(describe(c))),
    bodyFrom: body ? "euros" : "guess",
    x: 0,
    z: 0.9,
    rotation: 180,
    color,
    lift: 0,
    tilt: 0,
    roll: 0,
    squash: 0,
    dent: null,
    joints: { ...DEFAULT_JOINTS },
    action: emptyText(),
  };
}

/** 形の種類を変えたときの体。大きさの項目は、同じ名前の項目だけ引き継ぐ */
export function changeForm(body: CreatureBody, form: CreatureBody["form"]): CreatureBody {
  const d = defaultBody(form);
  return { ...body, form, size: Object.fromEntries(Object.entries(d.size).map(([k, v]) => [k, body.size[k] ?? v])) };
}

// ---------------------------------------------------------------- 一覧

/** 一覧に出す絵:採用した清書、なければ最後の清書か下絵 */
export function thumbnailOf(scene: Scene): string | null {
  const adopted = scene.takes.find((t) => t.id === scene.adopted);
  if (adopted?.result) return adopted.result;
  const last = [...scene.takes].reverse().find((t) => t.result || t.sketch);
  return last ? (last.result ?? last.sketch) : null;
}
