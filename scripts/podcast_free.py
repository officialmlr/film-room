# Free, open-source podcast audio with Chatterbox (MIT), run on GitHub's CPU runners.
# Usage: python scripts/podcast_free.py podcasts/<league>/<episode>.json
# Each cast member may list "ref": a short WAV of the voice to clone (podcasts/voices/...).
import json, os, re, sys, time, subprocess
import torch, torchaudio as ta
from chatterbox.tts import ChatterboxTTS

path = sys.argv[1]
ep = json.load(open(path))
league = os.path.basename(os.path.dirname(path)); eid = os.path.splitext(os.path.basename(path))[0]
torch.set_num_threads(os.cpu_count() or 2)
t0 = time.time()
model = ChatterboxTTS.from_pretrained(device="cpu")
print(f"Model loaded in {time.time()-t0:.0f}s on {os.cpu_count()} CPUs", flush=True)

pause = torch.zeros(1, int(model.sr * 0.25))
pieces, audio_secs = [], 0.0
for i, t in enumerate(ep["turns"]):
    c = ep["cast"][t["speaker"]]
    text = re.sub(r"\[[^\]]*\]\s*", "", t["text"]).strip()
    s = time.time()
    wav = model.generate(text, audio_prompt_path=c.get("ref"),
                         exaggeration=t.get("exaggeration", c.get("exaggeration", 0.6)),
                         cfg_weight=t.get("cfg", c.get("cfg", 0.4)))
    if c.get("phone"):  # callers sound like they're on a phone line
        wav = ta.functional.lowpass_biquad(ta.functional.highpass_biquad(wav, model.sr, 300.0), model.sr, 3400.0) * 1.4
    secs = wav.shape[-1] / model.sr; audio_secs += secs
    print(f"Turn {i+1}/{len(ep['turns'])} {t['speaker']}: {secs:.1f}s of audio in {time.time()-s:.0f}s", flush=True)
    pieces += [wav.cpu(), pause]

os.makedirs(f"site/audio/{league}", exist_ok=True)
tmp = f"/tmp/{eid}.wav"; ta.save(tmp, torch.cat(pieces, dim=-1), model.sr)
out = f"site/audio/{league}/{eid}.mp3"
subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", tmp, "-b:a", "128k", out], check=True)
total = time.time() - t0
print(f"Wrote {out}: {audio_secs:.0f}s of audio in {total:.0f}s total ({total/max(audio_secs,1):.1f}x real time). Cost: $0.")
