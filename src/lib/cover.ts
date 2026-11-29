// 表紙の文字(Notos の「表紙・挿絵」タブの表紙作成から移したもの。設計書 5.9)
//
// 文字の枠は、文字を画像の上に重ねる合成ではなく、清書(MiniMax-H3-Image)に「どこにどんな文字を描くか」を伝えるための指定。
// 文字も清書が絵の中に描く。文字の枠を使わないときだけ、書き出すときに題名と著者名を画像の上に重ねる(overlaysCoverText)。
// 人物・物の配置は Boreas では 3D の下絵が担うので、Notos の「人物の枠」「物の枠」は移していない。

/** 文字の枠の種類。題名・サブタイトル・著者名は各1つまで、自由な文字はいくつでも */
export type TextRole = "title" | "subtitle" | "author" | "free";

/** [上, 左, 下, 右]。画像の左上を 0、右下を 1000 とする(Notos の ArtBox と同じ) */
export type BBox = [number, number, number, number];

/** 文字の枠(Notos の ArtBox の kind="text" と同じ形) */
export interface TextBox {
  id: string;
  role: TextRole;
  /** 描く文字(改行で行を分ける) */
  text: string;
  /** 見た目の説明(日本語)と、清書に使う英語 */
  captionJa: string;
  caption: string;
  /** いまの英語の訳し元の日本語(captionJa と違えば、英語が古い) */
  captionFrom?: string;
  bbox: BBox;
}

/** 場面の表紙の設定(枠が「表紙」のときだけ使う) */
export interface CoverSettings {
  /** 題名と著者名(Notos の作品とは切り離し、Boreas で入力する) */
  title: string;
  author: string;
  boxes: TextBox[];
  /** 書き出すときに題名と著者名を画像の上に重ねる。未設定なら、文字の枠がないときだけ重ねる */
  overlay?: boolean;
}

export const TEXT_ROLES: Record<TextRole, { label: string; bbox: BBox; ja: string; en: string }> = {
  title: { label: "題名", bbox: [30, 60, 150, 940], ja: "大きく太い白の題名ロゴ。黒い縁取り", en: "Large bold white Japanese title logo with a dark outline" },
  subtitle: {
    label: "サブタイトル",
    bbox: [155, 120, 245, 880],
    ja: "題名の下の、少し小さい白い文字",
    en: "Smaller white Japanese subtitle text under the title, with a dark outline",
  },
  author: {
    label: "著者名",
    bbox: [920, 620, 970, 960],
    ja: "小さめの白い著者名",
    en: "Small white author name text with a thin dark outline, much smaller than the title",
  },
  free: { label: "自由な文字", bbox: [450, 200, 550, 800], ja: "白い文字。黒い縁取り", en: "White Japanese text with a dark outline" },
};

/** 枠の大きさの下限(0〜1000 の単位) */
export const MIN_BOX = 40;

const newBoxId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);

export function newTextBox(role: TextRole, text = ""): TextBox {
  const r = TEXT_ROLES[role];
  return { id: newBoxId(), role, text, captionJa: r.ja, caption: r.en, captionFrom: r.ja, bbox: [...r.bbox] };
}

/** 題名・サブタイトル・著者名は各1つまで */
export const canAdd = (boxes: TextBox[], role: TextRole) => role === "free" || !boxes.some((b) => b.role === role);

/** 英語が古い(日本語を直したあと、まだ訳していない) */
export const staleBox = (b: TextBox) => !!b.captionJa.trim() && (b.captionFrom !== b.captionJa || !b.caption.trim());

const PARTICLES = new Set(["の", "が", "を", "に", "は", "で", "と", "へ", "も", "や"]);

/** 長いサブタイトルを、真ん中に近い助詞の後で2行にする */
function wrapSubtitle(s: string): string {
  const chars = [...s];
  if (chars.length <= 14) return s;
  let best = -1;
  for (let i = 1; i < chars.length - 2; i++) {
    if (PARTICLES.has(chars[i]) && (best < 0 || Math.abs(i + 1 - chars.length / 2) < Math.abs(best + 1 - chars.length / 2))) best = i;
  }
  return best < 0 ? s : `${chars.slice(0, best + 1).join("")}\n${chars.slice(best + 1).join("")}`;
}

/** 題名が14文字より長く、「、」や空白で区切れるときは、題名とサブタイトルに分ける(Notos の splitTitle) */
export function splitTitle(title: string): { title: string; subtitle: string } {
  const t = title.trim();
  if ([...t].length <= 14) return { title: t, subtitle: "" };
  const m = t.match(/^(.+?)[、,，\s　]+(.+)$/u);
  if (!m) return { title: t, subtitle: "" };
  return { title: m[1].trim(), subtitle: wrapSubtitle(m[2].trim()) };
}

/** 題名・サブタイトル・著者名の文字の枠を作る(Notos の coverTextBoxes) */
export function coverTextBoxes(title: string, author: string): TextBox[] {
  const t = splitTitle(title);
  const boxes: TextBox[] = [];
  if (t.title) boxes.push(newTextBox("title", t.title));
  if (t.subtitle) boxes.push(newTextBox("subtitle", t.subtitle));
  if (author.trim()) boxes.push(newTextBox("author", author.trim()));
  return boxes;
}

/** 表紙の設定の初期状態。文字の枠は入れない(Notos と同じく、枠は使う人が任意に足す) */
export function newCover(title: string, author: string): CoverSettings {
  return { title, author, boxes: [] };
}

/** 文字の枠を使わないときは、書き出すときに題名と著者名を重ねる */
export const overlaysCoverText = (c: CoverSettings | undefined) =>
  !!c && (c.overlay ?? !c.boxes.some((b) => b.text.trim())) && !!(c.title.trim() || c.author.trim());

const clampN = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 枠を動かす(画像の外に出さない) */
export function moveBox(b: BBox, dy: number, dx: number): BBox {
  const h = b[2] - b[0];
  const w = b[3] - b[1];
  const top = Math.round(clampN(b[0] + dy, 0, 1000 - h));
  const left = Math.round(clampN(b[1] + dx, 0, 1000 - w));
  return [top, left, top + h, left + w];
}

/** 右下の角で大きさを変える(最小 MIN_BOX) */
export function resizeBox(b: BBox, dy: number, dx: number): BBox {
  return [b[0], b[1], Math.round(clampN(b[2] + dy, b[0] + MIN_BOX, 1000)), Math.round(clampN(b[3] + dx, b[1] + MIN_BOX, 1000))];
}

// ---------------------------------------------------------------- 清書のプロンプト

/** 枠のおおよその場所(小さい枠は位置が守られないことがあるので、言葉でも伝える。Notos の placeOf) */
export function placeOf(b: BBox): string {
  const cy = (b[0] + b[2]) / 2;
  const cx = (b[1] + b[3]) / 2;
  const v = cy < 333 ? "top" : cy > 667 ? "bottom" : "middle";
  const h = cx < 333 ? "left" : cx > 667 ? "right" : "center";
  const where = v === "middle" && h === "center" ? "in the center" : `at the ${v === "middle" ? "middle" : v} ${h === "center" ? "center" : h === "left" ? "left" : "right"}`;
  const pct = (n: number) => `${Math.round(n / 10)}%`;
  return `${where} of the image (from ${pct(b[1])} to ${pct(b[3])} of the width from the left, and from ${pct(b[0])} to ${pct(b[2])} of the height from the top)`;
}

const quoteLines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => `"${l.replace(/"/g, "'")}"`);

const ROLE_EN: Record<TextRole, string> = { title: "The title", subtitle: "The subtitle", author: "The author name", free: "Text" };

const trimEnd = (s: string) => s.trim().replace(/[\s.。]+$/, "");

/**
 * 文字の枠をプロンプトの文にする。MiniMax-H3-Image はレイアウトの入力を持たないので、位置は文章で伝える(Notos の MiniMax の方式)。
 * 「/」でつなぐと記号まで描かれたので、行ごとに引用して伝える
 */
export function coverTextLines(boxes: TextBox[]): string[] {
  const used = boxes.filter((b) => b.text.trim());
  if (!used.length) return [];
  const lines = used.map((b) => {
    const q = quoteLines(b.text);
    const text = q.length > 1 ? `the text in ${q.length} lines, ${q.join(" then ")}` : `the text ${q[0]}`;
    const look = trimEnd(b.caption) || TEXT_ROLES[b.role].en;
    return `- ${ROLE_EN[b.role]}: write exactly ${text}, ${placeOf(b.bbox)}. ${look}. Keep the text inside that area.`;
  });
  return [
    "This is a book cover. Write the following Japanese text as part of the illustration, exactly as written (same characters, no extra characters, no translation). The text is not in <Picture 1>; place it where it is described below:",
    ...lines,
  ];
}

// ---------------------------------------------------------------- 書き出し

const MINCHO = '"Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif';

/** 1文字ずつ折り返す(明示した改行は残す) */
function wrapChars(ctx: OffscreenCanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = "";
    for (const ch of [...para]) {
      if (line && ctx.measureText(line + ch).width > maxWidth) {
        out.push(line);
        line = ch;
      } else line += ch;
    }
    if (line) out.push(line);
  }
  return out;
}

function drawLines(ctx: OffscreenCanvasRenderingContext2D, lines: string[], size: number, x: number, y: number, fromBottom: boolean) {
  ctx.font = `bold ${size}px ${MINCHO}`;
  ctx.lineWidth = Math.max(4, size * 0.14);
  const step = size * 1.25;
  lines.forEach((l, i) => {
    const ly = fromBottom ? y - (lines.length - 1 - i) * step : y + i * step;
    ctx.strokeText(l, x, ly);
    ctx.fillText(l, x, ly);
  });
}

/** 題名と著者名を画像の上に重ねる(Notos と同じ配置・フォント・縁取り) */
export function drawCoverText(ctx: OffscreenCanvasRenderingContext2D, w: number, h: number, title: string, author: string) {
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
  if (title.trim()) {
    let size = w * 0.085;
    let lines: string[] = [];
    for (let i = 0; i < 20; i++) {
      ctx.font = `bold ${size}px ${MINCHO}`;
      lines = wrapChars(ctx, title.trim(), w * 0.86);
      if (lines.length <= 5) break;
      size *= 0.9;
    }
    ctx.textBaseline = "top";
    drawLines(ctx, lines, size, w / 2, h * 0.05, false);
  }
  if (author.trim()) {
    const size = w * 0.045;
    ctx.font = `bold ${size}px ${MINCHO}`;
    ctx.textBaseline = "bottom";
    drawLines(ctx, wrapChars(ctx, author.trim(), w * 0.86), size, w / 2, h * (1 - 0.04), true);
  }
}

/** 清書の画像を JPEG(quality 0.92)にする。overlay なら題名と著者名を重ねる */
export async function coverJpeg(png: Uint8Array, cover: CoverSettings | undefined, overlay: boolean): Promise<Uint8Array> {
  const bmp = await createImageBitmap(new Blob([png as BlobPart], { type: "image/png" }));
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  if (overlay && cover) drawCoverText(ctx, canvas.width, canvas.height, cover.title, cover.author);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
  return new Uint8Array(await blob.arrayBuffer());
}
