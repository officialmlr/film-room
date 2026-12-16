// Turns a Film Room podcast script into an MP3 with ElevenLabs.
// Usage: ELEVENLABS_API_KEY=... node scripts/podcast.mjs podcasts/<league>/<episode>.json
// Writes site/audio/<league>/<episode>.mp3. The key comes only from the environment (a GitHub secret).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const KEY = process.env.ELEVENLABS_API_KEY;
const file = process.argv[2];
if (!KEY) { console.error("ELEVENLABS_API_KEY is not set."); process.exit(1); }
if (!file) { console.error("Pass the episode file, e.g. podcasts/cfb27-5533901/ep00.json"); process.exit(1); }

const ep = JSON.parse(await readFile(file, "utf8"));
const league = basename(dirname(file)), id = basename(file, ".json");
const API = "https://api.elevenlabs.io/v1";
const H = { "xi-api-key": KEY };

// Voices: each cast member lists preferred voice names; the first one this account has wins.
const vres = await fetch(`${API}/voices`, { headers: H });
if (!vres.ok) { console.error("Could not list voices:", vres.status, await vres.text()); process.exit(1); }
const voices = (await vres.json()).voices || [];
console.log("Voices on this account:", voices.map((v) => v.name).join(", "));
const pick = (prefs) => {
  for (const want of prefs) {
    const v = voices.find((x) => x.name.toLowerCase() === want.toLowerCase()) || voices.find((x) => x.name.toLowerCase().split(/[\s-]/)[0] === want.toLowerCase());
    if (v) return v;
  }
  return null;
};
const cast = {}, used = new Set();
for (const [who, c] of Object.entries(ep.cast)) {
  let v = pick(c.voices);
  if (!v || used.has(v.voice_id)) v = voices.find((x) => !used.has(x.voice_id) && x.category === "premade") || v;
  if (!v) { console.error(`No voice for ${who}.`); process.exit(1); }
  used.add(v.voice_id); cast[who] = v.voice_id;
  console.log(`${who}: ${v.name}`);
}

const credits = async (label) => { const r = await fetch(`${API}/user/subscription`, { headers: H }); if (r.ok) { const s = await r.json(); console.log(`Credits ${label}: ${s.character_count} used of ${s.character_limit}.`); } };
await credits("before");

// Split into requests of whole turns, kept well under the per-request limit.
const LIMIT = 2400, chunks = [[]];
let size = 0;
for (const t of ep.turns) {
  if (!cast[t.speaker]) { console.error(`Unknown speaker ${t.speaker}`); process.exit(1); }
  if (size + t.text.length > LIMIT && chunks.at(-1).length) { chunks.push([]); size = 0; }
  chunks.at(-1).push(t); size += t.text.length;
}
const chars = ep.turns.reduce((n, t) => n + t.text.length, 0);
console.log(`${ep.turns.length} turns, ${chars} characters, ${chunks.length} request(s).`);

const parts = [];
let mode = ep.engine === "tts" ? "tts" : "dialogue";
for (const [i, chunk] of chunks.entries()) {
  if (mode === "dialogue") {
    const r = await fetch(`${API}/text-to-dialogue?output_format=mp3_44100_128`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ model_id: "eleven_v3", inputs: chunk.map((t) => ({ text: t.text, voice_id: cast[t.speaker] })), ...(ep.settings ? { settings: ep.settings } : {}) })
    });
    if (r.ok) { parts.push(Buffer.from(await r.arrayBuffer())); console.log(`Chunk ${i + 1}: dialogue ok`); continue; }
    const body = await r.text();
    console.log(`Dialogue request failed (${r.status}): ${body.slice(0, 300)}`);
    if (r.status === 401 || /quota|credits/i.test(body)) process.exit(1);
    if (i > 0) process.exit(1); // don't mix two kinds of audio in one episode
    console.log("Falling back to one voice clip per turn.");
    mode = "tts";
  }
  for (const t of chunk) {
    const r = await fetch(`${API}/text-to-speech/${cast[t.speaker]}?output_format=mp3_44100_128`, {
      method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify(ep.model === "eleven_v3"
        ? { model_id: "eleven_v3", text: t.text, ...(ep.settings ? { voice_settings: ep.settings } : {}) }
        : { model_id: ep.model || "eleven_multilingual_v2", text: t.text.replace(/\[[^\]]*\]\s*/g, "") })
    });
    if (!r.ok) { console.error(`Turn failed (${r.status}): ${(await r.text()).slice(0, 300)}`); process.exit(1); }
    const buf = Buffer.from(await r.arrayBuffer());
    parts.push(buf);
    if (ep.split) { const o = join("site", "audio", league, `${id}-${t.speaker}.mp3`); await mkdir(dirname(o), { recursive: true }); await writeFile(o, buf); console.log(`Wrote ${o}`); }
  }
  console.log(`Chunk ${i + 1}: per-turn ok`);
}

const out = join("site", "audio", league, `${id}.mp3`);
await mkdir(dirname(out), { recursive: true });
await writeFile(out, Buffer.concat(parts));
await credits("after");
console.log(`Wrote ${out} (${Math.round(Buffer.concat(parts).length / 1024)} KB, mode: ${mode}).`);
