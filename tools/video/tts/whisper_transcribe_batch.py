#!/usr/bin/env python3
"""Blind zh-TW batch transcriber using local faster-whisper (0 API cost).

Reads a JSON array of {"id": "...", "wav": "...", "sha256": "..."} from --input,
transcribes any entries not already present in --cache (keyed by model + sha256),
updates --cache atomically, and prints a JSON map {id: {text, duration, model}}
to stdout. Never receives the episode script so transcription is 100% blind.
"""
import argparse
import json
import os
import subprocess
import sys
import time


def load_audio_16k(wav_path: str):
    import numpy as np

    cmd = [
        "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
        "-i", wav_path, "-ar", "16000", "-ac", "1", "-f", "f32le", "-",
    ]
    raw = subprocess.check_output(cmd)
    return np.frombuffer(raw, dtype=np.float32)


def main() -> int:
    ap = argparse.ArgumentParser(description="Blind local faster-whisper batch transcriber for zh-TW audio QA.")
    ap.add_argument("--input", required=True, help="Path to JSON list of {id, wav, sha256}")
    ap.add_argument("--cache", required=True, help="Path to JSON cache file")
    ap.add_argument("--model", default=os.environ.get("WHISPER_MODEL", "small"))
    ap.add_argument("--threads", type=int, default=int(os.environ.get("WHISPER_THREADS", "2")))
    args = ap.parse_args()

    with open(args.input, "r", encoding="utf-8") as f:
        items = json.load(f)

    cache = {}
    if os.path.exists(args.cache):
        try:
            with open(args.cache, "r", encoding="utf-8") as f:
                cache = json.load(f)
        except Exception:
            cache = {}

    todo = [it for it in items if f"{args.model}:{it['sha256']}" not in cache]
    if todo:
        try:
            from faster_whisper import WhisperModel
        except ImportError:
            print(
                "[whisper] ERROR: faster-whisper is not installed. Run: pip install faster-whisper",
                file=sys.stderr,
                flush=True,
            )
            return 2

        t0 = time.time()
        print(
            f"[whisper] Loading model={args.model} (cpu/int8, threads={args.threads}) for {len(todo)}/{len(items)} clips...",
            file=sys.stderr,
            flush=True,
        )
        model = WhisperModel(args.model, device="cpu", compute_type="int8", cpu_threads=args.threads)
        print(f"[whisper] Model loaded in {time.time() - t0:.1f}s", file=sys.stderr, flush=True)

        for idx, it in enumerate(todo, 1):
            st = time.time()
            audio = load_audio_16k(it["wav"])
            dur = len(audio) / 16000.0
            segments, _info = model.transcribe(
                audio,
                language="zh",
                beam_size=3,
                vad_filter=False,
                condition_on_previous_text=False,
                initial_prompt="繁體中文語音逐字轉錄。",
            )
            text = "".join(seg.text for seg in segments).strip()
            key = f"{args.model}:{it['sha256']}"
            cache[key] = {
                "text": text,
                "duration": round(float(dur), 3),
                "model": args.model,
                "elapsed_ms": int((time.time() - st) * 1000),
            }
            if idx % 20 == 0 or idx == len(todo):
                tmp = args.cache + ".tmp"
                os.makedirs(os.path.dirname(os.path.abspath(args.cache)), exist_ok=True)
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(cache, f, ensure_ascii=False, indent=2)
                os.replace(tmp, args.cache)
                print(
                    f"[whisper] {idx}/{len(todo)} done (last={it['id']}: {text[:36]})",
                    file=sys.stderr,
                    flush=True,
                )

    out = {}
    for it in items:
        key = f"{args.model}:{it['sha256']}"
        out[it["id"]] = cache.get(key, {"text": "", "duration": 0.0, "model": args.model})
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
