// out.json(dev/refine.html か dev/places.html?out=1 を capture.mjs で開いたもの)から、場面を清書する(アプリと同じワークフロー)
// usage: node dev/verify/refine.mjs <outdir> [seedsPerScene] [designs]
// designs を付けると、部屋・家具のデザインも作る。ComfyUI の場所は環境変数 COMFY_URL(なければ http://127.0.0.1:8188)。
// できあがった画像があれば飛ばすので、途中で止まっても同じコマンドで続きから作る
import fs from "node:fs";
import path from "node:path";

const [dir, seedsArg, designs] = process.argv.slice(2);
const seeds = Number(seedsArg ?? 2);
const out = JSON.parse(fs.readFileSync(path.join(dir, "out.json"), "utf8"));
const BASE = (process.env.COMFY_URL ?? "http://127.0.0.1:8188").replace(/\/+$/, "");
const H = { "Content-Type": "application/json", Origin: new URL(BASE).origin };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pick(node, input, prefix) {
  const info = await (await fetch(`${BASE}/object_info/${node}`, { headers: H })).json();
  const spec = info[node].input.required[input];
  const found = (Array.isArray(spec[0]) ? spec[0] : spec[1].options).find((m) => m.startsWith(prefix) && !/turbo/i.test(m));
  if (!found) throw new Error(`${prefix} がありません`);
  return found;
}
const unet = await pick("UNETLoader", "unet_name", "moss_image_");
const clip = await pick("CLIPLoader", "clip_name", "qwen3.5_9b");
const vae = await pick("VAELoader", "vae_name", "flux2-vae");

async function run(workflow, seed, file) {
  if (fs.existsSync(file)) return console.log(`skip ${file}`);
  const g = structuredClone(workflow);
  g.unet.inputs.unet_name = unet;
  g.clip.inputs.clip_name = clip;
  g.vae.inputs.vae_name = vae;
  g.sampler.inputs.seed = seed;
  const sent = await (await fetch(`${BASE}/prompt`, { method: "POST", headers: H, body: JSON.stringify({ prompt: g, client_id: "boreas-verify" }) })).json();
  if (!sent.prompt_id) throw new Error(JSON.stringify(sent).slice(0, 1000));
  const t0 = Date.now();
  for (;;) {
    await sleep(1000);
    if (Date.now() - t0 > 25 * 60_000) throw new Error("ComfyUI が25分たっても終わりません");
    const h = (await (await fetch(`${BASE}/history/${sent.prompt_id}`, { headers: H })).json())[sent.prompt_id];
    if (!h) continue;
    if (h.status?.status_str !== "success") throw new Error(JSON.stringify(h.status).slice(0, 1000));
    const im = h.outputs.save.images[0];
    const q = new URLSearchParams({ filename: im.filename, subfolder: im.subfolder, type: im.type });
    fs.writeFileSync(file, Buffer.from(await (await fetch(`${BASE}/view?${q}`, { headers: H })).arrayBuffer()));
    return console.log(`done ${file} (${Math.round((Date.now() - t0) / 1000)}s)`);
  }
}

if (designs) {
  fs.mkdirSync(path.join(dir, "designs"), { recursive: true });
  for (const [i, d] of out.designs.entries()) await run(d.workflow, 1000 + i, path.join(dir, d.file));
}
for (const [key, s] of Object.entries(out.scenes)) {
  fs.writeFileSync(path.join(dir, `${key}_sketch.png`), Buffer.from(s.sketch, "base64"));
  fs.writeFileSync(path.join(dir, `${key}_prompt.json`), s.prompt);
  for (let k = 0; k < seeds; k++) await run(s.workflow, 20261227 + k, path.join(dir, `${key}_result_${k + 1}.png`));
}
