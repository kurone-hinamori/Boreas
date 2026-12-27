import { type BBox, placeOf, TEXT_ROLES } from "./cover";
import { CREATURE_FORMS, CREATURE_PARTS, exaggeratedSize, isExaggerated, NO_EXAGGERATION, SIZE_LABELS, STANCES } from "./creatures";
import { BODY_PARTS } from "./figures";
import { FURNITURE_KINDS, type Place, seatAt, type Visible } from "./place";
import { POSES } from "./poses";
import { type EurosEquipment, PROP_KINDS } from "./props";
import { type EurosCharacter, isNotHuman, type Scene, type SceneCreature, type ScenePerson } from "./scene";
import { isCreatureTarget, type PersonLayout, type ScreenBox, type StageCamera, type StageLayout } from "./stage";

// 清書のプロンプト(設計書 5.7)。3D の下絵から計算した位置(BBOX)と、Euros の外見の英語を、MOSS-Image の JSON レイアウトにする。
// 下絵の画像そのものは渡さない(素体の輪郭を渡すと、服が描かれないことがあった)

/** 場面の場所と、いまのカメラから見える家具 */
export interface Room {
  place: Place;
  visible: Visible[];
}

interface Item {
  label: "character" | "object" | "text";
  caption: string;
  text?: string;
  /** 画像の中心を原点にした画素の [上, 左, 下, 右] */
  bbox: number[];
}

export interface RefinePrompt {
  prompt: string;
  negative: string;
  /** 画像に写らないので、描かない登場人物の名前 */
  outside: string[];
  /** 登場人物の頭と重なる、表紙の文字(頭の後ろに隠れて描かれる) */
  covered: string[];
}

/** 文の終わりの句点を取る(つなげたときに ".;" や ".." にならないように) */
const clean = (s: string | undefined) => (s ?? "").trim().replace(/[\s.。]+$/, "");
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const sideEn = (side: "l" | "r") => (side === "l" ? "left" : "right");
const cm = (m: number) => `${Math.round(m * 100)} cm`;

// ---------------------------------------------------------------- 位置

/** 0〜1 の範囲を、画像の中心を原点にした画素に直す(ComfyUI の MOSS-Image Layout Prompt と同じ) */
export function pixelBox([y0, x0, y1, x1]: ScreenBox, width: number, height: number): number[] {
  const at = (v: number, size: number, round: (n: number) => number) => round(Math.round(v * size * 1e6) / 1e6) - Math.floor(size / 2);
  return [at(y0, height, Math.floor), at(x0, width, Math.floor), at(y1, height, Math.ceil), at(x1, width, Math.ceil)];
}

/** 範囲を、縦横それぞれの割合(高さに対する割合)だけ広げる。画像の外には出さない */
function pad([y0, x0, y1, x1]: ScreenBox, top: number, side: number, bottom: number, aspect: number): ScreenBox {
  const h = y1 - y0;
  return [Math.max(0, y0 - h * top), Math.max(0, x0 - (h * side) / aspect), Math.min(1, y1 + h * bottom), Math.min(1, x1 + (h * side) / aspect)];
}

const FULL: ScreenBox = [0, 0, 1, 1];
/** おおよその位置の言葉(「at the top left of the image」) */
const placeWords = (b: ScreenBox) => placeOf(b.map((v) => Math.round(v * 1000)) as BBox).replace(/ \(from.*$/, "");

// ---------------------------------------------------------------- 外見

const LOOK_KEYS = ["hair", "eyes", "face", "skin", "body", "outfit", "accessories"];

/** 体の線の説明。絵が服のない体に寄るので、清書には渡さない */
const BODY_WORDS = /breast|bust|chest size|cleavage|buttock|\bbutt\b|\bhips?\b|navel|nipple|thigh|crotch|curv|nude|naked|seductive|bedroom eyes|sexy|erotic/i;
const dropBody = (text: string) =>
  text
    .split(/(?<=\.)\s+/)
    .map((s) =>
      s
        .split(/,\s*/)
        .filter((x) => !BODY_WORDS.test(x))
        .join(", "),
    )
    .map(clean)
    .filter(Boolean)
    .join(". ");

/** 全身の絵で、顔まわりの説明に使う語数の目安。細かく書くと頭だけが大きく描かれることがあった(Euros と同じ) */
const HEAD_WORDS: Record<string, number> = { hair: 28, eyes: 8, face: 10 };

/** 文の途中で切らずに、語数の目安まで前から使う(最初の文は必ず残す) */
function leadSentences(text: string, max: number): string {
  let words = 0;
  const out: string[] = [];
  for (const s of text.trim().split(/(?<=\.)\s+/)) {
    words += s.split(/\s+/).length;
    if (out.length && words > max) break;
    out.push(s);
  }
  return out.join(" ");
}

/** 外見の英語をつなげる。人ではない登場人物は、項目を決めずにすべて。skip の言葉がある持ち物は除く(手に持つ小物と二重に描かれるため) */
export function lookOf(c: EurosCharacter, skip: string[] = []): string {
  if (isNotHuman(c))
    return Object.keys(c.appearance ?? {})
      .filter((k) => k !== "height")
      .map((k) => clean(c.appearance?.[k]?.en))
      .filter(Boolean)
      .join("; ");
  const parts = LOOK_KEYS.map((k) => {
    let text = c.appearance?.[k]?.en ?? "";
    if (k === "accessories") text = text.split(/(?<=\.)\s+|;\s*/).filter((x) => !skip.some((w) => new RegExp(`\\b${w}s?\\b`, "i").test(x))).join(" ");
    if (HEAD_WORDS[k]) text = leadSentences(text, HEAD_WORDS[k]);
    return clean(dropBody(text));
  });
  return parts.filter(Boolean).join("; ");
}

const hasOutfit = (c: EurosCharacter | undefined) => !!clean(c?.appearance?.outfit?.en);

/** 清書に足りない、Euros の説明(外見の英語・服装)。画面で知らせる */
export function missingLook(c: EurosCharacter | undefined): "look" | "outfit" | null {
  if (!c || !lookOf(c)) return "look";
  return isNotHuman(c) || hasOutfit(c) ? null : "outfit";
}

/** 人物の呼び方(年齢と性別から。Euros の personWord と同じ考え) */
function personWord(c: EurosCharacter | undefined, p: ScenePerson): string {
  const g = c?.profile?.gender ?? "";
  const female = /女|female|woman|girl/i.test(g) || (!/男|male|man|boy/i.test(g) && p.figure.startsWith("female"));
  const age = Number((c?.profile?.age ?? "").normalize("NFKC").match(/\d+/)?.[0] ?? 0);
  const young = age > 0 && age < 18;
  return `${age > 0 ? `${age}-year-old ` : ""}${female ? (young ? "girl" : "woman") : young ? "boy" : "man"}`;
}

// ---------------------------------------------------------------- 写り方

/** カメラから見た体の向き */
export function facingEn(deg: number): string {
  const a = Math.abs(deg);
  const side = deg > 0 ? "right" : "left";
  if (a < 20) return "facing the viewer";
  if (a < 65) return `body turned three-quarters toward the ${side} side of the picture`;
  if (a < 115) return `in side profile facing the ${side} side of the picture`;
  if (a < 160) return `seen from behind at an angle, turned toward the ${side} side of the picture`;
  return "seen from behind, back to the viewer";
}

/** 画像に入っている体の範囲 */
function framingEn({ seen }: PersonLayout): string {
  if (!seen.head) return "Only part of the body is in the picture, the head is outside the frame.";
  if (seen.feet) return "Full body, head to shoes.";
  if (seen.knees) return "Shown from the knees up.";
  if (seen.waist) return "Shown from the waist up.";
  return "Close-up of the head and shoulders.";
}

function cameraEn(c: StageCamera): string {
  if (c.pitch >= 45) return "seen from high above";
  if (c.pitch >= 15) return "seen from slightly above";
  if (c.pitch <= -12) return "seen from a low angle, looking up";
  return "seen at eye level";
}

const HAND_EN: Record<string, string> = { fist: "clenched in a fist", point: "pointing with the index finger", peace: "making a peace sign", open: "open" };
const SEAT_EN: Record<string, string> = { chair: "sitting on the chair", sofa: "sitting on the sofa", bed: "sitting on the edge of the bed" };

/** 人ではない登場人物の形と大きさの英語(誇張したら、そう伝える) */
function creatureShapeEn(c: SceneCreature): string {
  const size = exaggeratedSize(c.body, c.scale);
  const dims = Object.keys(CREATURE_FORMS[c.body.form].size).map(
    (k) => `${cm(size[k] ?? 0)} ${c.body.form === "quadruped" && k === "height" ? "tall at the shoulder" : (SIZE_LABELS[k]?.en ?? k)}`,
  );
  const extra: string[] = [];
  if (c.body.form === "sphere" && c.lift >= 0.05) extra.push(`floating about ${cm(c.lift)} above the ground`);
  if (c.body.form === "blob" && c.squash >= 0.15) extra.push("squashed flat");
  if (c.body.form === "blob" && c.squash <= -0.15) extra.push("stretched tall");
  if (c.body.form === "blob" && c.dent && c.dent.depth > 0) extra.push(`dented in at its ${CREATURE_PARTS[c.dent.part].en}`);
  if (c.body.form === "quadruped" || c.body.form === "biped") {
    const stance = STANCES.find((x) => x.id === c.joints.stance);
    if (stance && stance.id !== "stand") extra.push(stance.en);
    if (c.joints.mouth >= 0.3) extra.push("mouth open");
  }
  return `Its body is ${CREATURE_FORMS[c.body.form].en}, about ${dims.join(", ")}${extra.length ? `, ${extra.join(", ")}` : ""}.${isExaggerated(c.scale) ? " Deliberately drawn larger than its real size for emphasis." : ""}`;
}

// ---------------------------------------------------------------- プロンプト

const NEGATIVE = "nsfw, nude, explicit, underwear, bare torso, worst quality, low quality, bad anatomy, extra fingers, extra limbs, watermark, signature, jpeg artifact, logo, mannequin, 3d render, character sheet, multiple views, split screen, panels";

/** 見えている家具を、見えている割合の大きい順に */
const visibleOrder = (room: Room) =>
  [...room.visible]
    .sort((a, b) => b.ratio - a.ratio)
    .map((v) => ({ f: room.place.furniture.find((f) => f.id === v.id), ratio: v.ratio }))
    .flatMap((x) => (x.f ? [{ f: x.f, ratio: x.ratio }] : []));

/** layout は下絵と同じカメラ・縦横比で計算したもの、size は実際に描く大きさ */
export function buildPrompt(
  scene: Scene,
  characters: Record<string, EurosCharacter>,
  equipment: Record<string, EurosEquipment>,
  room: Room | null,
  layout: StageLayout,
  [width, height]: [number, number],
): RefinePrompt {
  const { people, props, contacts } = scene;
  const creatures = scene.creatures ?? [];
  const aspect = width / height;
  const px = (b: ScreenBox) => pixelBox(b, width, height);
  const items: Item[] = [];
  const outside: string[] = [];

  // 画像の中の左右で呼び分ける(名前や色は、描くモデルに伝わらない)
  const word = people.map((p) => personWord(characters[p.characterId], p));
  const spot = (b: ScreenBox | null | undefined) => {
    const c = b ? (b[1] + b[3]) / 2 : 0.5;
    return c < 0.4 ? " on the left" : c > 0.6 ? " on the right" : " in the center";
  };
  const seenPeople = people.map((_, i) => layout.people[i]).map((l) => (l?.box ? l : null));
  const seenCreatures = creatures.map((_, i) => layout.creatures[i] ?? null);
  const total = [...seenPeople, ...seenCreatures].filter(Boolean).length;
  const who = (i: number) => (people[i] ? `the ${word[i]}${total > 1 ? spot(layout.people[i]?.box) : ""}` : "someone");
  const whoCreature = (i: number) => (creatures[i] ? `the creature${total > 1 ? spot(seenCreatures[i]) : ""}` : "the creature");
  const propName = (k: number) => {
    const pr = props[k];
    return clean(pr?.name.en) || clean(pr?.equipment && equipment[pr.equipment.id]?.description?.en) || `a ${PROP_KINDS[pr?.kind ?? "stick"].en}`;
  };

  // 部屋。背景も画面全体の枠にする(枠を付けないと、白い背景になることがあった)
  const extra = clean(scene.background.en);
  const roomDesc = clean(room?.place.description.en);
  const setting = [roomDesc, extra].filter(Boolean).join(", ");
  if (setting || room)
    items.push({ label: "object", caption: `The background filling the whole picture: ${setting || "the inside of a room"}.`, bbox: px(FULL) });
  if (room) {
    for (const o of layout.openings) items.push({ label: "object", caption: `A ${o.kind} in the wall of the room.`, bbox: px(o.box) });
    for (const { f, ratio } of visibleOrder(room)) {
      const box = layout.furniture[f.id];
      if (!box) continue;
      const kind = FURNITURE_KINDS[f.kind].en;
      const name = clean(f.name.en);
      items.push({ label: "object", caption: `${upper(name || `a ${kind}`)}${name ? ` (${kind})` : ""}.${ratio < 0.5 ? " Partly hidden or cut off by the edge of the picture." : ""}`, bbox: px(box) });
    }
  }

  people.forEach((p, i) => {
    const l = seenPeople[i];
    const c = characters[p.characterId];
    if (!l?.box) {
      outside.push(p.name);
      return;
    }
    const pose = POSES.find((d) => d.id === p.pose);
    const seat = pose?.seat ? seatAt(room?.place, p.x, p.z) : null;
    const held = props.map((pr, k) => ({ pr, k })).filter(({ pr }) => pr.holder?.person === i);
    // 持つ小物の名前の最後の言葉(「silver metal bat」の bat)と型
    const skip = held.flatMap(({ pr, k }) => [propName(k).split(/[,;(]/)[0].trim().split(/\s+/).pop() ?? "", PROP_KINDS[pr.kind].en.split(" ").pop()!]).filter((w) => /^[a-z]{3,}$/i.test(w));
    const look = c ? lookOf(c, skip) : "";
    const parts = [`A ${word[i]}, fully clothed${look ? `: ${look}` : ""}.`];
    if (!hasOutfit(c)) parts.push("Wearing plain everyday clothes that cover the body.");
    parts.push(`${upper(facingEn(l.facing))}, ${seat ? (SEAT_EN[seat.kind] ?? "sitting") : (pose?.id === "stand" && l.stretched.length ? "standing" : (pose?.en ?? "standing"))}${clean(p.action.en) ? `, ${clean(p.action.en)}` : ""}.`);
    for (const r of l.stretched) parts.push(`The ${sideEn(r.side)} arm is stretched out straight and level${r.toward ? ` toward the ${r.toward} side of the picture` : ""}.`);
    for (const r of l.raised) parts.push(`The raised ${sideEn(r.side)} hand is on the ${r.at} side of the head in the picture.`);
    for (const { pr, k } of held) parts.push(`Holding ${propName(k)} in the ${sideEn(pr.holder!.side)} hand.`);
    const hands = (["l", "r"] as const).filter((side) => HAND_EN[p.hands?.[side] ?? ""]).map((side) => `${sideEn(side)} hand ${HAND_EN[p.hands![side]]}`);
    if (hands.length) parts.push(`${upper(hands.join(", "))}.`);
    const gaze = p.gaze;
    if (gaze?.kind === "camera") parts.push("Looking at the viewer.");
    if (gaze?.kind === "person" && gaze.index !== i && people[gaze.index]) parts.push(`Looking at ${who(gaze.index)}.`);
    if (gaze?.kind === "creature" && creatures[gaze.index]) parts.push(`Looking at ${whoCreature(gaze.index)}.`);
    if (clean(p.expression.en)) parts.push(`Expression: ${clean(p.expression.en)}.`);
    parts.push(framingEn(l));
    if (total > 1) parts.push(`${upper(placeWords(l.box))}.`);
    // 素体には髪・服・靴の分がないので、少し広げる
    items.push({ label: "character", caption: parts.join(" "), bbox: px(pad(l.box, l.seen.head ? 0.03 : 0, 0.015, 0.008, aspect)) });
  });

  creatures.forEach((cr, i) => {
    const box = seenCreatures[i];
    if (!box) {
      outside.push(cr.name);
      return;
    }
    const c = characters[cr.characterId];
    const look = c ? lookOf(c) : "";
    const parts = [`A non-human creature${look ? `: ${look}` : ""}.`, creatureShapeEn(cr)];
    if (clean(cr.action.en)) parts.push(`${upper(clean(cr.action.en))}.`);
    if (total > 1) parts.push(`${upper(placeWords(box))}.`);
    items.push({ label: "character", caption: parts.join(" "), bbox: px(box) });
  });

  const contactLine = (c: (typeof contacts)[number]): string => {
    const target = isCreatureTarget(c.to) ? `${whoCreature(c.to.creature)}'s ${CREATURE_PARTS[c.to.part].en}` : `${who(c.to.person)}'s ${BODY_PARTS[c.to.part].en}`;
    const shown = isCreatureTarget(c.to) ? seenCreatures[c.to.creature] : seenPeople[c.to.person];
    if (!shown) return "";
    const from = c.from.kind === "hand" ? `${who(c.from.person)}'s ${sideEn(c.from.side)} hand` : `the tip of ${propName(c.from.prop).replace(/^an? /i, "the ").replace(/^(?!the )/i, "the ")}`;
    return `${upper(from)} touches ${target}.`;
  };

  props.forEach((pr, k) => {
    const box = layout.props[k];
    if (!box) return;
    const s = pr.scale ?? NO_EXAGGERATION;
    const size = PROP_KINDS[pr.kind].long ? `about ${Math.round(pr.lengthCm * s.all * s.length)} cm long` : `about ${Math.round(pr.lengthCm * s.all)} cm`;
    const where = pr.holder && people[pr.holder.person] ? `held in the ${sideEn(pr.holder.side)} hand of ${who(pr.holder.person)}` : "on the ground";
    const tip = contacts.filter((c) => c.from.kind === "prop" && c.from.prop === k).map((c) => ` ${contactLine(c)}`).join("");
    items.push({ label: "object", caption: `${upper(propName(k))}, ${size}, ${where}.${isExaggerated(pr.scale) ? " Deliberately drawn larger than its real size for emphasis." : ""}${tip}`.trim(), bbox: px(box) });
  });

  // 表紙の文字の枠
  const texts = scene.frame === "cover" ? (scene.cover?.boxes ?? []).filter((b) => b.text.trim()) : [];
  for (const b of texts)
    items.push({ label: "text", caption: `${clean(b.caption) || TEXT_ROLES[b.role].en}, ${placeOf(b.bbox)}.`, text: b.text.trim(), bbox: px(b.bbox.map((v) => v / 1000) as ScreenBox) });

  const humans = seenPeople.filter(Boolean).length;
  const beasts = seenCreatures.filter(Boolean).length;
  const counts = [humans ? (humans === 1 ? "one person" : `exactly ${humans} people`) : "", beasts ? (beasts === 1 ? "one non-human creature" : `${beasts} non-human creatures`) : ""].filter(Boolean).join(" and ");
  const ids = [...people.filter((_, i) => seenPeople[i]), ...creatures.filter((_, i) => seenCreatures[i])].map((p) => p.characterId);
  const styles = [...new Set(ids.map((id) => clean(characters[id]?.style)).filter(Boolean))];
  const actions = people.flatMap((p, i) => (seenPeople[i] && clean(p.action.en) ? [`${upper(who(i))}: ${clean(p.action.en)}.`] : []));
  // 人物が小さい構図では、枠より大きく描かれることがあったので、余白の量を言葉でも伝える
  const cast = [...seenPeople.map((l) => l?.box), ...seenCreatures].filter((b) => !!b);
  const top = Math.min(1, ...cast.map((b) => b[0]));
  const bottom = Math.max(0, ...cast.map((b) => b[2]));
  const pct = (v: number) => `${Math.round(v * 20) * 5}%`;
  const space =
    cast.length && bottom - top < 0.75
      ? `Wide shot: the characters take up only about ${pct(bottom - top)} of the picture height, with ${pct(top)} of empty space above their heads and ${pct(1 - bottom)} of ground below their feet.`
      : "";
  // 文字は人物の後ろに描かれるので、頭(範囲の上の2割)と重なる文字を知らせる
  const covered = texts
    .filter((t) => cast.some((b) => t.bbox[0] / 1000 < b[0] + (b[2] - b[0]) * 0.2 && t.bbox[2] / 1000 > b[0] && t.bbox[1] / 1000 < b[3] && t.bbox[3] / 1000 > b[1]))
    .map((t) => t.text.trim().split(/\r?\n/)[0]);
  const summary = [
    styles.length ? `${styles.join("; ")}.` : "",
    `A single finished, high-quality anime light novel ${scene.frame === "cover" ? "cover illustration" : "illustration"} with ${counts || "no people"}, ${cameraEn(scene.camera)}.`,
    space,
    ...actions,
    ...contacts.map(contactLine),
    setting ? `Background: ${setting}.` : "",
    total > 1 ? "Each character looks different, exactly as described; no other people." : "No other people.",
    texts.length ? `Only this text in the picture: ${texts.map((t) => `"${t.text.trim().replace(/\s*\r?\n\s*/g, " ")}"`).join(", ")}.` : "No text, no letters.",
    "The same lighting on the characters and the background.",
  ]
    .filter(Boolean)
    .join("\n");


  return {
    prompt: JSON.stringify({ summary: { caption: summary }, items, bbox_coord_space: "abs_centralized", bbox_format: "yxyx" }),
    negative: [NEGATIVE, "extra people", people.some((p) => !hasOutfit(characters[p.characterId])) ? "swimsuit, leotard" : "", humans ? "" : "person, human, girl, boy", texts.length ? "" : "text, letters"].filter(Boolean).join(", "),
    outside,
    covered,
  };
}

/** 画面で読めるように、JSON を字下げして並べる */
export function promptText(p: RefinePrompt): string {
  return `${JSON.stringify(JSON.parse(p.prompt), null, 2).replace(/\[\s+(-?\d+),\s+(-?\d+),\s+(-?\d+),\s+(-?\d+)\s+\]/g, "[$1, $2, $3, $4]")}\n\n否定のプロンプト:${p.negative}`;
}
