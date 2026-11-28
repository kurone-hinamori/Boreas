// 表紙の文字の枠(設計書 5.9)の確認:Boreas のライブラリの表紙の場面の清書を、文字の枠を足したプロンプトで描き直す(アプリと同じワークフロー)
// usage: node dev/verify/cover.mjs <sceneId> <outdir>
// 枠の配置を2通り(既定の位置/題名を下・著者名を上に動かした位置)で1枚ずつ作り、<case>_result.png・<case>_prompt.txt・boxes.json を書く。
// できあがった画像があれば飛ばす。ComfyUI が止まったら、再起動せずにそこで終わる
import fs from "node:fs";
import path from "node:path";
import { coverTextBoxes, coverTextLines } from "../../src/lib/cover.ts";

const [sceneId, dir] = process.argv.slice(2);
fs.mkdirSync(dir, { recursive: true });
const BASE = "http://127.0.0.1:8188";
const H = { "Content-Type": "application/json", Origin: BASE };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const appdata = process.env.APPDATA ?? "";
const sceneDir = path.join(appdata, "Boreas", "library", "scenes", sceneId);
const euros = path.join(appdata, "Euros", "library");
const scene = JSON.parse(fs.readFileSync(path.join(sceneDir, "scene.json"), "utf8"));
const take = [...scene.takes].reverse().find((t) => t.workflow && t.frame === "cover");
if (!take) throw new Error("表紙の清書(ワークフローつき)がありません");
const log = (t) => {
  console.log(`${new Date().toISOString()} ${t}`);
  fs.appendFileSync(path.join(dir, "run.log"), `${new Date().toISOString()} ${t}\n`);
};

async function upload(name, bytes) {
  const form = new FormData();
  form.append("image", new Blob([bytes], { type: "image/png" }), name);
  form.append("subfolder", "boreas");
  form.append("overwrite", "true");
  const res = await fetch(`${BASE}/upload/image`, { method: "POST", headers: { Origin: BASE }, body: form });
  const j = await res.json();
  return j.subfolder ? `${j.subfolder}/${j.name}` : j.name;
}

// 文字の枠:既定の位置と、動かした位置
const title = "鈴の音が聞こえる、ダンジョンの底で君を待つ";
const author = "北風ハル";
const base = coverTextBoxes(title, author);
const moved = base.map((b) =>
  b.role === "title" ? { ...b, bbox: [640, 60, 760, 940] } : b.role === "subtitle" ? { ...b, bbox: [765, 120, 855, 880] } : { ...b, bbox: [40, 40, 90, 380] },
);
const cases = { default: base, moved };
fs.writeFileSync(path.join(dir, "boxes.json"), JSON.stringify(cases, null, 2));

// 清書のプロンプト:scene.ts の buildPrompt と同じく、最後の行(背景と「文字を描かない」)の前に文字の枠の文を入れる
function promptFor(boxes) {
  const lines = take.prompt.split("\n");
  const last = lines.pop().replace("Full color, no text, no logo.", "Full color, no other text, letters or logos besides the text above.");
  return [...lines, ...coverTextLines(boxes), last].join("\n");
}

const images = [await upload(`verify_cover_sketch.png`, fs.readFileSync(path.join(sceneDir, take.sketch)))];
for (const sh of take.sheets) {
  const c = JSON.parse(fs.readFileSync(path.join(euros, "characters", sh.characterId, "character.json"), "utf8"));
  const rev = c.revisions.find((r) => r.id === sh.revisionId);
  images.push(await upload(`verify_cover_${path.basename(rev.image)}`, fs.readFileSync(path.join(euros, "characters", sh.characterId, rev.image))));
}
if (images.length > 6) throw new Error("参照画像が6枚を超えます");
log(`images ${JSON.stringify(images)}`);

for (const [key, boxes] of Object.entries(cases)) {
  const file = path.join(dir, `${key}_result.png`);
  if (fs.existsSync(file)) {
    log(`skip ${file}`);
    continue;
  }
  const prompt = promptFor(boxes);
  fs.writeFileSync(path.join(dir, `${key}_prompt.txt`), prompt);
  const g = JSON.parse(JSON.stringify(take.workflow));
  g.positive.inputs.prompt = prompt;
  g.sampler.inputs.seed = 20261129;
  images.forEach((name, i) => (g[`ref${i}`].inputs.image = name));
  const sent = await (await fetch(`${BASE}/prompt`, { method: "POST", headers: H, body: JSON.stringify({ prompt: g, client_id: "boreas-verify" }) })).json();
  if (!sent.prompt_id) throw new Error(JSON.stringify(sent));
  const t0 = Date.now();
  for (;;) {
    await sleep(3000);
    if (Date.now() - t0 > 25 * 60_000) throw new Error("ComfyUI が25分たっても終わりません(再起動せずに終わります)");
    const h = (await (await fetch(`${BASE}/history/${sent.prompt_id}`, { headers: H })).json())[sent.prompt_id];
    if (!h) continue;
    if (h.status?.status_str !== "success") throw new Error(JSON.stringify(h.status).slice(0, 1000));
    const im = h.outputs.save.images[0];
    const q = new URLSearchParams({ filename: im.filename, subfolder: im.subfolder, type: im.type });
    fs.writeFileSync(file, Buffer.from(await (await fetch(`${BASE}/view?${q}`, { headers: H })).arrayBuffer()));
    log(`done ${file} (${Math.round((Date.now() - t0) / 1000)}s)`);
    break;
  }
}
log("all done");
