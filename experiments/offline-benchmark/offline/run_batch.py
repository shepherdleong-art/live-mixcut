#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""工单 01 · 24 条真实素材批量离线 ASR 实测。

流程：原片（严格只读）→ ffmpeg 抽 16k 单声道 wav 到系统临时目录 → 每个引擎只启动
一个 run_asr.py 进程（模型加载一次、冷启动只量一次）批量转写 24 条 → 结果落到：

    I:\\offline-benchmark-results\\raw\\offline\\<engine>\\<样本编号>.json
    I:\\offline-benchmark-results\\raw\\offline\\<engine>\\_summary.json

结果根可用环境变量 `ASR_BENCH_RESULT_ROOT` 覆盖（默认 `I:\\offline-benchmark-results`）。

单条失败不中断整批：写 <样本编号>.error.json + 失败原因，继续下一条。

用法（venv python）：
    python run_batch.py                       # 两个引擎都跑
    python run_batch.py --engine qwen3-asr    # 只跑一个
    python run_batch.py --only G01,V01        # 只跑指定样本（联调用）
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_SAMPLES = HERE / "samples.json"
DEFAULT_RESULT_ROOT = r"I:\offline-benchmark-results"
# 环境变量优先，默认值保持不变；上层实验台可用同一个变量把结果指到别的盘。
RESULT_ROOT = Path(os.environ.get("ASR_BENCH_RESULT_ROOT", DEFAULT_RESULT_ROOT))
RUN_ASR = HERE / "run_asr.py"

DEFAULT_FFMPEG = r"I:\实拍混剪工作台-PUIKIN\node_modules\ffmpeg-static\ffmpeg.exe"
FFMPEG = os.environ.get("FFMPEG_BIN", DEFAULT_FFMPEG)

ENGINE_ORDER = ["qwen3-asr", "fireredasr2"]
ENGINE_TIMEOUT_S = int(os.environ.get("ASR_BENCH_TIMEOUT_S", "7200"))


def log(msg: str) -> None:
    print(f"[run_batch] {msg}", flush=True)


def load_samples(path: Path, only=None):
    data = json.loads(path.read_text(encoding="utf-8"))
    samples = data["samples"]
    if only:
        wanted = {s.strip().upper() for s in only}
        samples = [s for s in samples if s["id"].upper() in wanted]
        missing = wanted - {s["id"].upper() for s in samples}
        if missing:
            raise SystemExit(f"未知样本编号: {sorted(missing)}")
    return samples


def extract_wav(src: Path, dst: Path) -> float:
    """ffmpeg 抽 16k 单声道 s16le wav；原片只读，输出写临时目录。"""
    cmd = [
        FFMPEG, "-hide_banner", "-loglevel", "error", "-y",
        "-i", str(src),
        "-vn", "-sn", "-dn",
        "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
        str(dst),
    ]
    t0 = time.perf_counter()
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    elapsed = time.perf_counter() - t0
    if proc.returncode != 0 or not dst.exists() or dst.stat().st_size < 1000:
        raise RuntimeError(f"ffmpeg 抽音频失败 rc={proc.returncode}: {proc.stderr.strip()[-800:]}")
    return elapsed


def run_engine_batch(engine: str, wav_items, log_path: Path):
    """一个引擎一个进程：模型加载一次，批量转写。返回 (batchSummary|None, error, elapsed_ms, stderr_tail)。"""
    list_path = log_path.parent / f"{engine}_wav_list.json"
    list_path.parent.mkdir(parents=True, exist_ok=True)
    list_path.write_text(json.dumps(wav_items, ensure_ascii=False, indent=1), encoding="utf-8")

    out_dir = RESULT_ROOT / "raw" / "offline" / engine
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [sys.executable, str(RUN_ASR), "--engine", engine,
           "--wav-list", str(list_path), "--out-dir", str(out_dir)]
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    env["HF_HUB_OFFLINE"] = "1"
    env["TOKENIZERS_PARALLELISM"] = "false"

    t0 = time.perf_counter()
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                              errors="replace", env=env, timeout=ENGINE_TIMEOUT_S)
        rc, stdout, stderr = proc.returncode, proc.stdout, proc.stderr
    except subprocess.TimeoutExpired as exc:
        rc = -9
        stdout = exc.stdout or ""
        stderr = (exc.stderr or "") + f"\nTIMEOUT after {ENGINE_TIMEOUT_S}s"
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    log_path.write_text(
        f"CMD: {' '.join(cmd)}\nRC: {rc}\nDURATION_MS: {elapsed_ms:.0f}\n"
        f"--- STDOUT ---\n{stdout}\n--- STDERR ---\n{stderr}\n", encoding="utf-8")

    summary = None
    for line in stdout.splitlines():
        if line.startswith("__BATCH_JSON__"):
            try:
                summary = json.loads(line[len("__BATCH_JSON__"):])
            except Exception as exc:
                return None, f"批量结果解析失败: {exc}", elapsed_ms, stderr[-800:]
    if summary is None:
        return None, f"rc={rc}; 未拿到批量结果; stderr={stderr.strip()[-800:]}", elapsed_ms, stderr[-800:]
    if summary.get("loadError"):
        return None, summary["loadError"], elapsed_ms, stderr[-800:]
    return summary, None, elapsed_ms, stderr[-800:]


def summarize(engine, batch, failures, extract_failures, started_at, total_extract_s, process_ms):
    ok = [r for r in batch["rows"] if r["ok"]]
    wall = [r["wallMs"] for r in ok]
    peak = [r["peakVramMb"] for r in ok]
    audio = [r["audioSeconds"] for r in ok]
    total_audio = sum(audio)
    return {
        "engine": engine,
        "generatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
        "startedAt": started_at,
        "engineVersion": batch.get("engineVersion", ""),
        "modelLabel": batch.get("modelLabel", ""),
        "alignerLabel": batch.get("alignerLabel", ""),
        "sampleCount": len(batch["rows"]),
        "successCount": len(ok),
        "failureCount": len(failures),
        "totalAudioSeconds": round(total_audio, 3),
        "totalWallMs": sum(wall),
        "meanWallMs": int(round(sum(wall) / len(wall))) if wall else 0,
        "coldStartMs": batch.get("coldStartMs", 0),
        "coldStartDefinition": batch.get("coldStartDefinition", ""),
        "warmupNote": batch.get("warmupNote", ""),
        "totalColdStartMs": batch.get("coldStartMs", 0),
        "maxPeakVramMb": max(peak) if peak else 0,
        "modelDiskMb": batch.get("modelDiskMb", 0),
        "rtf": round((sum(wall) / 1000.0) / total_audio, 3) if total_audio else 0,
        "totalFfmpegExtractSeconds": round(total_extract_s, 2),
        "engineProcessWallMs": int(round(process_ms)),
        "wordTimestampSamples": sum(1 for r in ok if r["wordTimestampsAvailable"]),
        "samples": batch["rows"],
        "failures": failures,
        "extractFailures": extract_failures,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", default="both", help="both | qwen3-asr | fireredasr2")
    parser.add_argument("--samples", default=str(DEFAULT_SAMPLES))
    parser.add_argument("--only", default="", help="逗号分隔样本编号，如 G01,V01")
    parser.add_argument("--keep-wavs", action="store_true")
    parser.add_argument("--wav-dir", default="", help="复用一个已有的 16k wav 目录")
    args = parser.parse_args(argv)

    engines = ENGINE_ORDER if args.engine == "both" else [args.engine]
    for e in engines:
        if e not in ENGINE_ORDER:
            raise SystemExit(f"未知引擎 {e}")

    samples = load_samples(Path(args.samples), args.only.split(",") if args.only else None)
    log(f"样本 {len(samples)} 条，引擎 {engines}")

    wav_dir = Path(args.wav_dir) if args.wav_dir else Path(tempfile.mkdtemp(prefix="asr_bench_wavs_"))
    wav_dir.mkdir(parents=True, exist_ok=True)
    log(f"临时 wav 目录: {wav_dir}")

    # 1) 统一抽音频（原片只读；两个引擎共用同一份 wav）
    extract_failures = {}
    extract_times = {}
    wavs = {}
    for s in samples:
        src = Path(s["file"])
        dst = wav_dir / f"{s['id']}.wav"
        if dst.exists() and dst.stat().st_size > 1000:
            wavs[s["id"]] = dst
            extract_times[s["id"]] = 0.0
            continue
        if not src.exists():
            extract_failures[s["id"]] = f"原片不存在: {src}"
            log(f"{s['id']} 跳过：{extract_failures[s['id']]}")
            continue
        try:
            sec = extract_wav(src, dst)
            wavs[s["id"]] = dst
            extract_times[s["id"]] = sec
            log(f"{s['id']} 抽音频 {sec:.2f}s -> {dst.name}")
        except Exception as exc:
            extract_failures[s["id"]] = str(exc)
            log(f"{s['id']} 抽音频失败: {exc}")

    total_extract_s = sum(extract_times.values())
    wav_items = [{"id": s["id"], "wav": str(wavs[s["id"]])} for s in samples if s["id"] in wavs]

    for engine in engines:
        out_dir = RESULT_ROOT / "raw" / "offline" / engine
        out_dir.mkdir(parents=True, exist_ok=True)
        log_dir = RESULT_ROOT / "raw" / "offline" / "_logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log(f"=== 引擎 {engine} -> {out_dir}")

        started_at = datetime.now().astimezone().isoformat(timespec="seconds")
        # 清掉上一轮遗留，避免把旧结果当成本轮
        for s in samples:
            for p in (out_dir / f"{s['id']}.json", out_dir / f"{s['id']}.error.json"):
                if p.exists():
                    p.unlink()

        batch, err, process_ms, stderr_tail = run_engine_batch(
            engine, wav_items, log_dir / f"{engine}.log"
        )
        failures = [{"id": k, "stage": "ffmpeg", "error": v} for k, v in extract_failures.items()]
        for k, v in extract_failures.items():
            (out_dir / f"{k}.error.json").write_text(
                json.dumps({"id": k, "stage": "ffmpeg", "error": v}, ensure_ascii=False, indent=2),
                encoding="utf-8")

        if batch is None:
            log(f"=== {engine} 整批失败: {err[:400]}")
            for s in samples:
                if s["id"] in extract_failures:
                    continue
                (out_dir / f"{s['id']}.error.json").write_text(
                    json.dumps({"id": s["id"], "stage": "run_asr", "error": err},
                               ensure_ascii=False, indent=2), encoding="utf-8")
                failures.append({"id": s["id"], "stage": "run_asr", "error": err})
            summary = {
                "engine": engine, "generatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
                "startedAt": started_at, "sampleCount": len(samples), "successCount": 0,
                "failureCount": len(failures), "totalAudioSeconds": 0.0, "totalWallMs": 0,
                "meanWallMs": 0, "coldStartMs": 0, "totalColdStartMs": 0, "maxPeakVramMb": 0,
                "modelDiskMb": 0, "rtf": 0, "totalFfmpegExtractSeconds": round(total_extract_s, 2),
                "engineProcessWallMs": int(round(process_ms)),
                "wordTimestampSamples": 0,
                "loadError": err, "stderrTail": stderr_tail,
                "samples": [], "failures": failures, "extractFailures": extract_failures,
            }
        else:
            failures.extend(batch.get("failures", []))
            summary = summarize(engine, batch, failures, extract_failures, started_at,
                                total_extract_s, process_ms)

        (out_dir / "_summary.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        log(f"=== {engine} 完成 {summary['successCount']}/{summary['sampleCount']}，"
            f"转写总耗时 {summary['totalWallMs']}ms，冷启动 {summary['coldStartMs']}ms，"
            f"显存峰值 {summary['maxPeakVramMb']}MB，模型 {summary['modelDiskMb']}MB")

    if not args.keep_wavs and not args.wav_dir:
        shutil.rmtree(wav_dir, ignore_errors=True)
        log(f"已清理临时 wav 目录 {wav_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
