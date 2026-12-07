#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""离线中文语音识别统一 CLI（工单 01 实测用）。

## 单条契约（上层实验台按此调用）

    <venv-python> experiments/offline-benchmark/offline/run_asr.py \
        --engine <qwen3-asr|fireredasr2> --wav <16k 单声道 wav> --out <json>

## 批量模式（本实验实测 24 条用：模型只加载一次，冷启动只量一次）

    <venv-python> .../run_asr.py --engine qwen3-asr \
        --wav-list list.json --out-dir <结果目录>

    list.json: [{"id": "G01", "wav": "C:/tmp/G01.wav"}, ...]
    成功样本写 <out-dir>/<id>.json，失败写 <out-dir>/<id>.error.json，
    进程末尾在 stdout 打一行 __BATCH_JSON__{...} 供 run_batch.py 汇总。

输出 JSON 字段名固定：
    engine, engineVersion, wav, text, words[{word,startMs,endMs}],
    wordTimestampsAvailable, coldStartMs, wallMs, audioSeconds,
    peakVramMb, modelDiskMb, notes

计量口径（两个引擎一致）：
- coldStartMs：进程内从进入引擎加载函数（含 torch / 依赖 import）到模型权重
  加载完成、并完成一次 0.5s 静音预热（触发 CUDA kernel / 对齐模型惰性加载）
  为止。**只在本进程首次加载时量一次**，批量里所有样本复用该值；
  单条契约调用时每次进程都重新量。含首次从磁盘读取权重。
- wallMs：仅本次目标 wav 的转写调用（含特征提取 + 前向/解码），不含模型加载。
- peakVramMb：预热后 torch.cuda.reset_peak_memory_stats()，转写结束同步后读
  torch.cuda.max_memory_allocated()。含模型常驻显存 + 本次推理激活峰值。
- modelDiskMb：引擎实际需要的权重目录（qwen = ASR + 对齐模型；firered = AED 权重）。
- 没有字级时间的引擎/版本：wordTimestampsAvailable=false，words=[]，notes 写明原因，
  绝不编造逐字时间。

模型路径一律在仓库外（默认 I:\\asr-bench-models），可用环境变量覆盖，见 README。
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
import traceback
import wave
from pathlib import Path

# ---------------------------------------------------------------------------
# 路径配置（全部可用环境变量覆盖；默认值指向本机已下载到仓库外的模型）
# ---------------------------------------------------------------------------
MODELS_ROOT = Path(os.environ.get("ASR_BENCH_MODELS_DIR", r"I:\asr-bench-models"))

QWEN_MODEL_DIR = Path(
    os.environ.get("QWEN3_ASR_MODEL_DIR", str(MODELS_ROOT / "qwen3-asr-0.6B"))
)
QWEN_ALIGNER_DIR = Path(
    os.environ.get("QWEN3_ALIGNER_DIR", str(MODELS_ROOT / "qwen3-forcedaligner-0.6B"))
)
FIRERED_REPO = Path(
    os.environ.get("FIREREDASR2_REPO", str(MODELS_ROOT / "FireRedASR2S"))
)
FIRERED_MODEL_DIR = Path(
    os.environ.get("FIREREDASR2_MODEL_DIR", str(MODELS_ROOT / "FireRedASR2-AED"))
)

QWEN_CANONICAL = "qwen3-asr"
FIRERED_CANONICAL = "fireredasr2"

# 引擎名别名。上层实验台用 ticket 里的名字调用，这里全部接受。
QWEN_ALIASES = {
    "qwen3-asr",
    "qwen3_asr",
    "qwen3asr",
    "qwen3-asr-0.6b",
    "qwen3-asr-1.7b",
    "qwen3_asr_0.6b",
    "qwen3_asr_1.7b",
    "qwen3asr-0.6b",
    "qwen3asr-1.7b",
    "Qwen3-ASR",
}
FIRERED_ALIASES = {"fireredasr2", "fireredasr-2", "fireredasr2-aed", "firered-asr2"}

SILENCE_SECONDS = 0.5


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------
def log(msg: str) -> None:
    """进度统一走 stderr，stdout 留给最终结果行，避免污染调用方解析。"""
    print(f"[run_asr] {msg}", file=sys.stderr, flush=True)


def normalize_engine(name: str):
    key = name.strip().lower()
    if key in QWEN_ALIASES:
        return QWEN_CANONICAL
    if key in FIRERED_ALIASES:
        return FIRERED_CANONICAL
    raise ValueError(f"未知引擎 {name!r}，支持: qwen3-asr / fireredasr2")


def wav_duration_seconds(path: Path) -> float:
    with wave.open(str(path), "rb") as w:
        frames = w.getnframes()
        rate = w.getframerate()
    return frames / float(rate) if rate else 0.0


def wav_format_info(path: Path):
    with wave.open(str(path), "rb") as w:
        return {
            "channels": w.getnchannels(),
            "sampleRate": w.getframerate(),
            "sampleWidth": w.getsampwidth(),
        }


def dir_size_mb(paths) -> int:
    total = 0
    for p in paths:
        p = Path(p)
        if not p.exists():
            continue
        if p.is_file():
            total += p.stat().st_size
            continue
        for f in p.rglob("*"):
            if f.is_file():
                total += f.stat().st_size
    return int(round(total / (1024 * 1024)))


def git_sha_of(repo: Path) -> str:
    try:
        out = subprocess.run(
            ["git", "-C", str(repo), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            timeout=20,
        )
        return out.stdout.strip() if out.returncode == 0 else "unknown"
    except Exception:
        return "unknown"


def make_silence_wav(seconds: float = SILENCE_SECONDS) -> Path:
    """生成预热用静音 wav（16k/mono/s16le），放系统临时目录。"""
    path = Path(tempfile.gettempdir()) / "asr_bench_silence.wav"
    if not path.exists():
        with wave.open(str(path), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(b"\x00\x00" * int(16000 * seconds))
    return path


def to_ms(value, default=0) -> int:
    """把秒（float）统一成毫秒整数。"""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return default
    return int(round(v * 1000.0))


def _pkg_version(name: str) -> str:
    try:
        from importlib.metadata import version

        return version(name)
    except Exception:
        return "unknown"


def _model_label(path: Path) -> str:
    return path.name


# ---------------------------------------------------------------------------
# 引擎 1：Qwen3-ASR（forced aligner 出字级时间）
# ---------------------------------------------------------------------------
def load_qwen():
    t0 = time.perf_counter()
    import torch

    import qwen_asr
    from qwen_asr import Qwen3ASRModel

    if not QWEN_MODEL_DIR.exists():
        raise FileNotFoundError(f"Qwen3-ASR 权重目录不存在: {QWEN_MODEL_DIR}")
    if not QWEN_ALIGNER_DIR.exists():
        raise FileNotFoundError(f"ForcedAligner 权重目录不存在: {QWEN_ALIGNER_DIR}")

    log(f"加载 Qwen3-ASR: {QWEN_MODEL_DIR}")
    log(f"加载 Qwen3-ForcedAligner: {QWEN_ALIGNER_DIR}")
    model = Qwen3ASRModel.from_pretrained(
        str(QWEN_MODEL_DIR),
        dtype=torch.bfloat16,
        device_map="cuda:0",
        max_inference_batch_size=1,
        max_new_tokens=512,
        forced_aligner=str(QWEN_ALIGNER_DIR),
        forced_aligner_kwargs=dict(dtype=torch.bfloat16, device_map="cuda:0"),
    )

    warmup_note = "0.5s 静音预热成功（含对齐模型惰性加载）"
    try:
        model.transcribe(
            audio=str(make_silence_wav()),
            language="Chinese",
            return_time_stamps=True,
        )
    except Exception as exc:
        warmup_note = f"静音预热失败（coldStartMs 不含对齐模型首次加载）: {type(exc).__name__}: {exc}"
        log(warmup_note)
    cold_ms = (time.perf_counter() - t0) * 1000.0

    variant = _model_label(QWEN_MODEL_DIR)
    meta = {
        "engineVersion": "qwen-asr %s / %s + %s (transformers %s, bf16)"
        % (
            _pkg_version("qwen-asr"),
            variant,
            _model_label(QWEN_ALIGNER_DIR),
            _pkg_version("transformers"),
        ),
        "modelLabel": variant,
        "alignerLabel": _model_label(QWEN_ALIGNER_DIR),
        "modelDiskMb": dir_size_mb([QWEN_MODEL_DIR, QWEN_ALIGNER_DIR]),
        "coldStartMs": cold_ms,
        "warmupNote": warmup_note,
    }
    return model, meta, torch


def infer_qwen(model, torch, wav: Path, audio_s: float):
    torch.cuda.synchronize()
    torch.cuda.reset_peak_memory_stats()

    t0 = time.perf_counter()
    results = model.transcribe(
        audio=str(wav),
        language="Chinese",
        return_time_stamps=True,
    )
    torch.cuda.synchronize()
    wall_ms = (time.perf_counter() - t0) * 1000.0
    peak_mb = torch.cuda.max_memory_allocated() / (1024 * 1024)

    r = results[0]
    text = (getattr(r, "text", "") or "").strip()
    raw_ts = getattr(r, "time_stamps", None)
    words = []
    for item in (raw_ts or []):
        if item is None:
            continue
        if isinstance(item, dict):
            word = item.get("text") or item.get("word") or ""
            start, end = item.get("start_time"), item.get("end_time")
        elif isinstance(item, (list, tuple)):
            word, start, end = item[0], item[1], item[2]
        else:
            word = getattr(item, "text", None) or getattr(item, "word", "") or ""
            start = getattr(item, "start_time", None)
            end = getattr(item, "end_time", None)
        word = (word or "").strip()
        if not word or start is None or end is None:
            continue
        s_ms = max(0, min(to_ms(start), int(audio_s * 1000)))
        e_ms = max(s_ms + 1, min(to_ms(end), int(audio_s * 1000)))
        words.append({"word": word, "startMs": s_ms, "endMs": e_ms})

    notes = "语言强制 Chinese；字级时间由 %s 强制对齐给出" % _model_label(QWEN_ALIGNER_DIR)
    if not words:
        notes += "；对齐模型未返回任何时间戳（可能全静音/无语音），字级时间缺测"
    return text, words, wall_ms, peak_mb, notes


# ---------------------------------------------------------------------------
# 引擎 2：FireRedASR2-AED（CTC 强制对齐出字级时间）
# ---------------------------------------------------------------------------
def load_firered():
    t0 = time.perf_counter()
    import torch

    if not FIRERED_REPO.exists():
        raise FileNotFoundError(f"FireRedASR2S 源码目录不存在: {FIRERED_REPO}")
    if not FIRERED_MODEL_DIR.exists():
        raise FileNotFoundError(f"FireRedASR2-AED 权重目录不存在: {FIRERED_MODEL_DIR}")

    if str(FIRERED_REPO) not in sys.path:
        sys.path.insert(0, str(FIRERED_REPO))

    from fireredasr2s.fireredasr2 import FireRedAsr2, FireRedAsr2Config

    # 官方实现在 CTC 对齐失败时会静默回退成“按字数均匀切分”的假时间戳。
    # 这里打补丁记录该回退，输出时把假时间戳整体丢弃并置 wordTimestampsAvailable=false。
    orig_fix = FireRedAsr2._get_and_fix_timestamp

    def patched_fix(self, hyp, hyp_ids, dur):
        if not hyp.get("timestamp"):
            self._fabricated_timestamps = True
        return orig_fix(self, hyp, hyp_ids, dur)

    FireRedAsr2._get_and_fix_timestamp = patched_fix

    config = FireRedAsr2Config(
        use_gpu=True,
        use_half=False,          # 官方示例默认 fp32，这里保持一致
        beam_size=3,
        nbest=1,
        decode_max_len=0,
        softmax_smoothing=1.25,
        aed_length_penalty=0.6,
        eos_penalty=1.0,
        return_timestamp=True,
    )
    log(f"加载 FireRedASR2-AED: {FIRERED_MODEL_DIR}")
    model = FireRedAsr2.from_pretrained("aed", str(FIRERED_MODEL_DIR), config)
    model._fabricated_timestamps = False

    warmup_note = "0.5s 静音预热成功"
    try:
        model.transcribe(["warmup"], [str(make_silence_wav())])
    except Exception as exc:
        warmup_note = f"静音预热失败（不影响模型加载计时）: {type(exc).__name__}: {exc}"
        log(warmup_note)
    cold_ms = (time.perf_counter() - t0) * 1000.0

    sha = git_sha_of(FIRERED_REPO)
    meta = {
        "engineVersion": "FireRedASR2-AED (FireRedTeam/FireRedASR2S @ %s, fp32)"
        % (sha[:8] if sha != "unknown" else "unknown"),
        "modelLabel": "FireRedASR2-AED",
        "alignerLabel": "CTC forced_align (torchaudio)",
        "modelDiskMb": dir_size_mb([FIRERED_MODEL_DIR]),
        "coldStartMs": cold_ms,
        "warmupNote": warmup_note,
        "repoSha": sha,
    }
    return model, meta, torch


def infer_firered(model, torch, wav: Path, audio_s: float):
    torch.cuda.synchronize()
    torch.cuda.reset_peak_memory_stats()

    model._fabricated_timestamps = False
    t0 = time.perf_counter()
    results = model.transcribe(["sample"], [str(wav)])
    torch.cuda.synchronize()
    wall_ms = (time.perf_counter() - t0) * 1000.0
    peak_mb = torch.cuda.max_memory_allocated() / (1024 * 1024)

    r = results[0] if results else {}
    text = (r.get("text") or "").strip()
    words = []
    notes = "FireRedASR2-AED，beam=3，fp32；字级时间来自 CTC torchaudio.functional.forced_align"
    if not text:
        notes += "；模型未识别出任何文本（无语音/纯环境音/音乐），因此无字级时间可给"
    elif model._fabricated_timestamps:
        notes += (
            "；CTC 强制对齐返回空，官方实现会回退到按字数均匀切分的假时间戳，"
            "已整体丢弃并把 wordTimestampsAvailable 置 false（字级时间缺测）"
        )
    elif r.get("timestamp"):
        for tok, start, end in r["timestamp"]:
            tok = (tok or "").strip()
            if not tok or tok in ("<blank>", "<sil>"):
                continue
            s_ms = max(0, min(to_ms(start), int(audio_s * 1000)))
            e_ms = max(s_ms + 1, min(to_ms(end), int(audio_s * 1000)))
            words.append({"word": tok, "startMs": s_ms, "endMs": e_ms})
        if not words:
            notes += "；时间戳列表为空，字级时间缺测"
    else:
        notes += "；未返回 timestamp 字段"
    return text, words, wall_ms, peak_mb, notes


# ---------------------------------------------------------------------------
# 统一调度
# ---------------------------------------------------------------------------
def load_engine(canonical: str):
    if canonical == QWEN_CANONICAL:
        return load_qwen()
    return load_firered()


def transcribe_once(canonical: str, handle, torch, wav: Path, audio_s: float):
    if canonical == QWEN_CANONICAL:
        return infer_qwen(handle, torch, wav, audio_s)
    return infer_firered(handle, torch, wav, audio_s)


def build_payload(engine_arg, meta, wav: Path, audio_s, text, words, wall_ms, peak_mb, notes):
    return {
        "engine": engine_arg,
        "engineVersion": meta.get("engineVersion", ""),
        "wav": str(wav),
        "text": text,
        "words": words,
        "wordTimestampsAvailable": bool(words),
        "coldStartMs": int(round(meta.get("coldStartMs", 0))),
        "wallMs": int(round(wall_ms)),
        "audioSeconds": round(audio_s, 3),
        "peakVramMb": int(round(peak_mb)),
        "modelDiskMb": int(meta.get("modelDiskMb", 0)),
        "notes": notes,
    }


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------
def run_single(args) -> int:
    engine_arg = args.engine
    canonical = normalize_engine(engine_arg)
    wav = Path(args.wav)
    out = Path(args.out)

    result = {
        "engine": engine_arg,
        "engineVersion": "",
        "wav": str(wav),
        "text": "",
        "words": [],
        "wordTimestampsAvailable": False,
        "coldStartMs": 0,
        "wallMs": 0,
        "audioSeconds": 0.0,
        "peakVramMb": 0,
        "modelDiskMb": 0,
        "notes": "",
    }

    if not wav.exists():
        result["notes"] = f"ERROR: wav 不存在: {wav}"
        _write_json(out, result)
        log(result["notes"])
        return 2

    audio_s = wav_duration_seconds(wav)
    fmt = wav_format_info(wav)
    fmt_note = ""
    if fmt["sampleRate"] != 16000 or fmt["channels"] != 1:
        fmt_note = f"；注意：wav 规格为 {fmt['sampleRate']}Hz/{fmt['channels']}ch，非 16k 单声道"

    try:
        handle, meta, torch = load_engine(canonical)
        text, words, wall_ms, peak_mb, notes = transcribe_once(canonical, handle, torch, wav, audio_s)
        result = build_payload(
            engine_arg, meta, wav, audio_s, text, words, wall_ms, peak_mb,
            notes + fmt_note,
        )
        _write_json(out, result)
        log(
            f"OK engine={engine_arg} text={len(text)}字 words={len(words)} "
            f"wall={result['wallMs']}ms cold={result['coldStartMs']}ms peak={result['peakVramMb']}MB"
        )
        return 0
    except Exception as exc:
        tb = traceback.format_exc()
        result["notes"] = f"ERROR: {type(exc).__name__}: {exc}{fmt_note}"
        _write_json(out, result)
        log(result["notes"])
        log(tb)
        return 1


def run_batch(args) -> int:
    engine_arg = args.engine
    canonical = normalize_engine(engine_arg)
    out_dir = Path(args.out_dir)
    items = json.loads(Path(args.wav_list).read_text(encoding="utf-8"))
    out_dir.mkdir(parents=True, exist_ok=True)

    rows, failures = [], []
    try:
        handle, meta, torch = load_engine(canonical)
    except Exception as exc:
        msg = f"引擎加载失败: {type(exc).__name__}: {exc}"
        log(msg)
        log(traceback.format_exc())
        print("__BATCH_JSON__" + json.dumps(
            {"engine": canonical, "loadError": msg, "rows": [], "failures": [
                {"id": it.get("id"), "error": msg} for it in items]}, ensure_ascii=False))
        return 1

    log(
        f"模型已加载，coldStartMs={meta['coldStartMs']:.0f}，开始 {len(items)} 条转写"
    )
    for it in items:
        sid = it.get("id", "unknown")
        wav = Path(it["wav"])
        out_json = out_dir / f"{sid}.json"
        err_json = out_dir / f"{sid}.error.json"
        for p in (out_json, err_json):
            if p.exists():
                p.unlink()
        try:
            if not wav.exists():
                raise FileNotFoundError(f"wav 不存在: {wav}")
            audio_s = wav_duration_seconds(wav)
            fmt = wav_format_info(wav)
            fmt_note = ""
            if fmt["sampleRate"] != 16000 or fmt["channels"] != 1:
                fmt_note = f"；注意：wav 规格为 {fmt['sampleRate']}Hz/{fmt['channels']}ch"
            text, words, wall_ms, peak_mb, notes = transcribe_once(
                canonical, handle, torch, wav, audio_s
            )
            payload = build_payload(
                engine_arg, meta, wav, audio_s, text, words, wall_ms, peak_mb,
                notes + fmt_note,
            )
            _write_json(out_json, payload)
            rows.append(
                {
                    "id": sid,
                    "ok": True,
                    "audioSeconds": payload["audioSeconds"],
                    "wallMs": payload["wallMs"],
                    "coldStartMs": payload["coldStartMs"],
                    "peakVramMb": payload["peakVramMb"],
                    "modelDiskMb": payload["modelDiskMb"],
                    "wordTimestampsAvailable": payload["wordTimestampsAvailable"],
                    "wordCount": len(words),
                    "textChars": len(text),
                    "textPreview": text[:60],
                }
            )
            log(f"{sid} OK wall={payload['wallMs']}ms words={len(words)} text={text[:40]}")
        except Exception as exc:
            msg = f"{type(exc).__name__}: {exc}"
            _write_json(err_json, {"id": sid, "stage": "run_asr", "error": msg})
            failures.append({"id": sid, "error": msg})
            rows.append({"id": sid, "ok": False, "audioSeconds": 0.0, "wallMs": 0,
                         "coldStartMs": 0, "peakVramMb": 0, "modelDiskMb": 0,
                         "wordTimestampsAvailable": False})
            log(f"{sid} 失败: {msg}")
            log(traceback.format_exc())

    summary = {
        "engine": canonical,
        "engineArg": engine_arg,
        "engineVersion": meta.get("engineVersion", ""),
        "modelLabel": meta.get("modelLabel", ""),
        "alignerLabel": meta.get("alignerLabel", ""),
        "modelDiskMb": meta.get("modelDiskMb", 0),
        "coldStartMs": int(round(meta.get("coldStartMs", 0))),
        "warmupNote": meta.get("warmupNote", ""),
        "coldStartDefinition": (
            "进程内首次加载（含 torch/依赖 import、权重首次从磁盘读取、0.5s 静音预热）只量一次，"
            "本批全部样本复用该值"
        ),
        "rows": rows,
        "failures": failures,
    }
    print("__BATCH_JSON__" + json.dumps(summary, ensure_ascii=False))
    return 0 if rows else 1


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="离线中文 ASR 统一 CLI（工单 01）")
    parser.add_argument("--engine", required=True, help="qwen3-asr | fireredasr2")
    parser.add_argument("--wav", help="单条模式：16kHz 单声道 wav 路径")
    parser.add_argument("--out", help="单条模式：输出 JSON 路径")
    parser.add_argument("--wav-list", help="批量模式：list.json（[{id,wav}]）")
    parser.add_argument("--out-dir", help="批量模式：结果目录")
    args = parser.parse_args(argv)

    if args.wav and args.out:
        return run_single(args)
    if args.wav_list and args.out_dir:
        return run_batch(args)
    parser.error("要么给 --wav + --out（单条），要么给 --wav-list + --out-dir（批量）")
    return 2


if __name__ == "__main__":
    sys.exit(main())
