# 离线中文 ASR 实测 · Qwen3-ASR vs FireRedASR2（工单 01）

本目录只做一件事：在本机 Windows + RTX 3060 上把两个离线中文语音识别方案真正跑起来，
用同 24 条真实素材量出耗时 / 显存 / 磁盘 / 转写与字级时间，结果交给上层实验台评分。
不生成报告、不改生产代码、不写素材目录。

## 1. 环境事实（本机实测）

| 项 | 值 |
| --- | --- |
| GPU | NVIDIA GeForce RTX 3060 12288 MiB |
| 驱动 / CUDA UMD | 610.47 / 13.3 |
| Python | `C:\Users\12089\AppData\Local\Programs\Python\Python312\python.exe`（3.12.10，无预装 torch） |
| venv | `I:\asr-bench-venv`（仓库外） |
| 模型权重 | `I:\asr-bench-models\`（仓库外，不提交） |
| 结果目录 | `I:\offline-benchmark-results\raw\offline\<engine>\`（仓库外，共享给上层实验台；可用 `ASR_BENCH_RESULT_ROOT` 覆盖） |
| ffmpeg | `I:\实拍混剪工作台-PUIKIN\node_modules\ffmpeg-static\ffmpeg.exe` |
| 实测带宽 | 约 1.0–1.2 MB/s（多线程聚合；pypi / HF / pytorch 官方源 / 阿里云镜像都一样），`files.pythonhosted.org` 只有 ~0.7 KB/s，HF 直连不通，必须走 `hf-mirror.com` 或本地代理 |

> 带宽是本轮最主要的客观约束：CUDA torch 2.86 GB + 两个引擎权重合计约 8 GB，
> 全部下载耗时以小时计。下文「缺测清单」会逐项写清哪些是因为这个没跑。

## 2. 目录与文件

```
experiments/offline-benchmark/offline/
  run_asr.py      单条固定 CLI（上层实验台调用）+ 批量模式（本实验 24 条用）
  run_batch.py    24 条批跑：只读原片 → ffmpeg 抽 16k wav → 调 run_asr → 落结果 JSON
  samples.json    24 条固定样本清单（编号、组别、只读原片绝对路径、工单标注时长）
  README.md       本文件
```

## 3. 固定 CLI 契约

```powershell
& 'I:\asr-bench-venv\Scripts\python.exe' `
  experiments/offline-benchmark/offline/run_asr.py `
  --engine <qwen3-asr|fireredasr2> --wav <16k 单声道 wav> --out <json>
```

输出字段（名称与类型固定）：

```json
{ "engine": "qwen3-asr", "engineVersion": "...", "wav": "...", "text": "...",
  "words": [{"word": "...", "startMs": 0, "endMs": 0}],
  "wordTimestampsAvailable": true, "coldStartMs": 0, "wallMs": 0, "audioSeconds": 0,
  "peakVramMb": 0, "modelDiskMb": 0, "notes": "" }
```

批量模式（本实验实际使用，模型只加载一次）：

```powershell
& 'I:\asr-bench-venv\Scripts\python.exe' .../run_asr.py --engine qwen3-asr `
  --wav-list list.json --out-dir <结果目录>
# list.json: [{"id":"G01","wav":"I:/asr-bench-models/_wavs/G01.wav"}, ...]
```

## 4. 计量口径

- `coldStartMs`：进程内从进入引擎加载函数（含 torch/依赖 import）到权重加载完成、
  并完成一次 0.5 s 静音预热（触发 CUDA kernel 与对齐模型惰性加载）为止。
  **一个引擎进程只量一次，24 条复用该值**；含首次从磁盘读权重。单条 CLI 每次新进程都会重新量。
- `wallMs`：仅本次目标 wav 的转写调用（含特征提取 + 前向/解码），不含模型加载。
- `peakVramMb`：预热后 `torch.cuda.reset_peak_memory_stats()`，转写结束 `synchronize()`
  后读 `torch.cuda.max_memory_allocated()`；含模型常驻显存 + 本次推理激活峰值。
- `modelDiskMb`：该引擎实际需要权重目录的磁盘占用（qwen = ASR 权重 + 对齐权重；firered = AED 权重）。
- 没有字级时间就 `wordTimestampsAvailable=false`、`words=[]`，`notes` 写明原因；不编造逐字时间。

## 5. 两个引擎：来源、版本、字级时间

### 5.1 Qwen3-ASR

- 官方仓：<https://github.com/QwenLM/Qwen3-ASR>（Apache-2.0），推理包 `qwen-asr`（PyPI）。
- 权重：`Qwen/Qwen3-ASR-0.6B` 或 `Qwen/Qwen3-ASR-1.7B`，字级时间需另配
  `Qwen/Qwen3-ForcedAligner-0.6B`（官方强制对齐模型，支持 11 语言任意粒度时间戳）。
- 官方时间粒度：**字/词级**（`return_time_stamps=True` + `forced_aligner=...`）。
- 本次选用：`Qwen/Qwen3-ASR-0.6B` + `Qwen/Qwen3-ForcedAligner-0.6B`（受带宽约束，1.7B 未下载，见缺测清单）。
- 依赖：`transformers==4.57.6`、`accelerate`、`qwen-omni-utils`、`librosa`、`soundfile` 等；
  `vllm` 后端在 Windows 不可用，本实验固定 transformers 后端 + bfloat16。

### 5.2 FireRedASR2

- 官方仓：<https://github.com/FireRedTeam/FireRedASR2S>（FireRedASR2-AED / LLM + VAD/LID/Punc）。
- 权重：`FireRedTeam/FireRedASR2-AED`（HF）或 ModelScope `xukaituo/FireRedASR2-AED`。
- 官方时间粒度：**FireRedASR2-AED 支持字/词级时间戳与置信度**（CTC + `torchaudio.functional.forced_align`）。
- 本次选用：`FireRedASR2-AED`，fp32，beam=3（官方示例默认参数）；LLM 变体 7B 需要 ≥16 GB 显存，3060 跑不动。
- 注意：官方实现 CTC 对齐失败时会**静默回退成「按字数均匀切分」的假时间戳**。
  `run_asr.py` 已打补丁识别该回退：一旦回退，丢弃全部时间戳并置
  `wordTimestampsAvailable=false`，`notes` 说明，不把假数据当字级时间。

## 6. 搭建命令（可复现）

```powershell
# 1) venv（仓库外）
& 'C:\Users\12089\AppData\Local\Programs\Python\Python312\python.exe' -m venv I:\asr-bench-venv

# 2) CUDA torch（Windows 的 PyPI torch 是 CPU-only 包；CUDA 版必须从 pytorch 官方源拿）
& 'I:\asr-bench-venv\Scripts\python.exe' -m pip install `
  torch torchaudio --index-url https://download.pytorch.org/whl/cu128
# 本轮为省 2.86GB 带宽，改为复用本机已有 CUDA torch 2.10.0+cu130（见缺测清单第 7 条）

# 3) Qwen3-ASR
& 'I:\asr-bench-venv\Scripts\python.exe' -m pip install qwen-asr `
  -i https://pypi.tuna.tsinghua.edu.cn/simple

# 4) FireRedASR2 依赖（Windows 装得上，但必须用新版：requirements 里钉的旧版本没有 cp312 wheel）
& 'I:\asr-bench-venv\Scripts\python.exe' -m pip install `
  kaldi-native-fbank sentencepiece cn2an kaldiio textgrid soundfile peft

# 5) 权重（仓库外）
git clone --depth 1 https://github.com/FireRedTeam/FireRedASR2S.git I:\asr-bench-models\FireRedASR2S
$env:HF_ENDPOINT='https://hf-mirror.com'
& 'I:\asr-bench-venv\Scripts\python.exe' -c "from huggingface_hub import snapshot_download as s; s('Qwen/Qwen3-ASR-0.6B', local_dir=r'I:\asr-bench-models\qwen3-asr-0.6B'); s('Qwen/Qwen3-ForcedAligner-0.6B', local_dir=r'I:\asr-bench-models\qwen3-forcedaligner-0.6B')"
& 'I:\asr-bench-venv\Scripts\python.exe' -c "from huggingface_hub import snapshot_download as s; s('FireRedTeam/FireRedASR2-AED', local_dir=r'I:\asr-bench-models\FireRedASR2-AED')"
```

## 7. 跑法

```powershell
$py='I:\asr-bench-venv\Scripts\python.exe'
$dir='I:\实拍混剪工作台-PUIKIN\.worktrees\t01-asr-models\experiments\offline-benchmark\offline'

# 两个引擎 × 24 条；原片只读，wav 抽到临时目录，跑完自动删
& $py "$dir\run_batch.py"

# 只跑一个引擎 / 只跑几条联调
& $py "$dir\run_batch.py" --engine qwen3-asr
& $py "$dir\run_batch.py" --engine fireredasr2 --only G01,V01

# 复用已经抽好的 wav（不重复 ffmpeg）
& $py "$dir\run_batch.py" --wav-dir I:\asr-bench-models\_wavs
```

结果落地：

```
I:\offline-benchmark-results\raw\offline\qwen3-asr\<G01..V06>.json
I:\offline-benchmark-results\raw\offline\qwen3-asr\_summary.json
I:\offline-benchmark-results\raw\offline\fireredasr2\<G01..V06>.json
I:\offline-benchmark-results\raw\offline\fireredasr2\_summary.json
I:\offline-benchmark-results\raw\offline\_logs\<engine>.log     # 每个引擎一次进程的完整 stdout/stderr
```

> 结果根默认 `I:\offline-benchmark-results`，可用环境变量 `ASR_BENCH_RESULT_ROOT` 覆盖；
> 上层实验台读取共享结果用 `OFFLINE_BENCHMARK_SHARED_DIR`、找解释器用 `OFFLINE_BENCHMARK_PYTHON`。
> 三者都是「环境变量优先，默认值不变」。

单条失败不会中断整批：写 `<编号>.error.json`（含 stage 与错误原文），并在 `_summary.json.failures` 留档。

## 8. Windows 上踩到的坑

1. **PyPI 的 Windows torch 是 CPU-only（约 106 MB）**，`pip install torch` 拿不到 GPU 版；
   必须 `--index-url https://download.pytorch.org/whl/cu128`（2.86 GB）。`import torch; torch.cuda.is_available()` 验证过一次才算数。
2. **`files.pythonhosted.org` 在本机近乎不可用（实测 ~0.7 KB/s）**，裸 `pip install` 会长时间无输出；
   统一加 `-i https://pypi.tuna.tsinghua.edu.cn/simple` 才能装完。
3. **`huggingface.co` 直连不通**（curl 返回 000），必须 `HF_ENDPOINT=https://hf-mirror.com`。
   另外 `huggingface_hub.snapshot_download` 在本机对 1.8 GB 大文件会卡住不落盘（小文件正常），
   最终改用自写的多线程 Range 下载器（`I:\asr-bench-models\_downloads\dl.py`，仅本机辅助，不入库）。
4. **FireRedASR2S 的 `requirements.txt` 钉死旧版本**：`torch==2.1.0+cu118`、`transformers==4.51.3`、
   `kaldi_native_fbank==1.15`、`sentencepiece==0.1.99`、`numpy==1.26.1`。
   其中 `kaldi_native_fbank==1.15` / `sentencepiece==0.1.99` 在 Python 3.12 + Windows 上没有 wheel，
   源码编译需要 VS Build Tools。实际改用 `kaldi-native-fbank==1.23.3`、`sentencepiece==0.2.3`（都有 cp312 win_amd64 wheel），
   torch/transformers 与 Qwen3-ASR 共用同一套新版（同一 venv 的要求）。
5. **FireRedASR2S 官方说明只在 Ubuntu 22.04 测过，Windows 未测**；本实验实际在 Windows 上的结果见第 9 节。
6. **CHCP/编码**：控制台默认 GBK，Python 子进程统一 `PYTHONIOENCODING=utf-8`，JSON 一律 UTF-8 写出。
7. 素材目录严格只读：`ffmpeg -i <原片>` 只读输入，输出一律写 `I:\asr-bench-models\_wavs`（或系统临时目录）。

## 9. 实测结果

**结论：两个引擎都在 RTX 3060 上端到端跑通 24/24，且都能给出字级时间戳。**

运行时间 2026-12-07 19:5x；同一天同一批 24 条素材（A/B/C 三组，实际 16k 音频合计 204.36 s），
两个引擎各一个进程、模型各只加载一次。

### 9.1 关键指标

| 指标 | Qwen3-ASR（0.6B + ForcedAligner） | FireRedASR2-AED |
| --- | --- | --- |
| 权重版本 | `Qwen/Qwen3-ASR-0.6B` + `Qwen/Qwen3-ForcedAligner-0.6B`，qwen-asr 0.0.6，transformers 4.57.6，bf16 | `FireRedTeam/FireRedASR2-AED`，FireRedASR2S @ `4e7d9aaf`，fp32，beam=3 |
| 成功/总数 | **24 / 24** | **24 / 24** |
| 字级时间覆盖 | **24 / 24**（每字一条，来源 ForcedAligner） | **21 / 24**（3 条无文本，见缺测清单） |
| 冷启动 `coldStartMs`（含首次读盘+0.5s 静音预热） | **13 695 ms** | **19 787 ms** |
| 转写总耗时 `sum(wallMs)` / 24 条 | **15 505 ms** | **11 112 ms** |
| 单条平均耗时 | **646 ms**（中位数量级 0.2–2.6 s） | **463 ms** |
| 实时率 RTF（总耗时/总音频） | **0.076** | **0.054** |
| 显存峰值 `max(peakVramMb)` | **3 439 MB** | **4 826 MB** |
| 模型磁盘 `modelDiskMb` | **3 548 MB**（ASR 1.79GB + 对齐 1.75GB） | **4 513 MB**（1.15B 参数 fp32） |
| ffmpeg 抽 16k wav（24 条合计） | 11.98 s | 9.89 s（另一轮；同一批素材 10–12 s） |
| 引擎进程整墙钟 | 30 363 ms（含加载+预热+24 条） | 32 199 ms |

说明：RTX 3060 12 GB 上两个引擎都能全量常驻显存，未发生 OOM；FireRed 的 fp32 权重更大，
显存与磁盘都约为 qwen 0.6B 方案的 1.3–1.4 倍。

### 9.2 24 条逐条耗时与字级时间条数

`wallMs` 单位 ms；`words` 为该条输出的字级时间条数（中文即字数，不含标点）。

| 编号 | 音频 s | qwen wall | qwen words | FireRed wall | FireRed words |
| --- | --- | --- | --- | --- | --- |
| G01 | 9.217 | 1002 | 34 | 983 | 0 |
| G02 | 8.636 | 554 | 14 | 359 | 0 |
| G03 | 7.661 | 740 | 17 | 226 | 5 |
| G04 | 7.104 | 459 | 12 | 384 | 12 |
| G05 | 7.173 | 360 | 7 | 205 | 3 |
| G06 | 9.751 | 359 | 4 | 359 | 6 |
| G07 | 5.989 | 212 | 2 | 150 | 3 |
| G08 | 8.311 | 512 | 14 | 433 | 14 |
| G09 | 7.081 | 309 | 9 | 266 | 8 |
| G10 | 19.201 | 2116 | 57 | 2481 | 58 |
| P01 | 6.72 | 418 | 5 | 197 | 5 |
| P02 | 6.72 | 360 | 6 | 219 | 6 |
| P03 | 9.12 | 635 | 10 | 343 | 10 |
| P04 | 6.24 | 505 | 6 | 219 | 6 |
| P05 | 6.72 | 331 | 6 | 226 | 6 |
| P06 | 7.68 | 470 | 6 | 235 | 6 |
| P07 | 7.68 | 468 | 6 | 233 | 4 |
| P08 | 22.08 | 265 | 1 | 343 | 0 |
| V01 | 6.72 | 998 | 25 | 510 | 18 |
| V02 | 6.72 | 773 | 23 | 445 | 16 |
| V03 | 6.72 | 976 | 24 | 579 | 22 |
| V04 | 8.16 | 803 | 24 | 658 | 24 |
| V05 | 6.24 | 848 | 20 | 505 | 20 |
| V06 | 6.72 | 1032 | 28 | 554 | 22 |

### 9.3 转写样例（原样摘录，未做任何清洗）

| 编号 | Qwen3-ASR-0.6B | FireRedASR2-AED |
| --- | --- | --- |
| V01 | 三，哦，一开始先别着急看款式，买新床第一件事儿，先看木材。好。 | 先别着急看款式买新床第一件事先看木材 |
| V03 | 胡桃楸和黑胡桃木到底差在哪儿？我拿两块木样给你看。看。 | 胡桃丘和黑胡桃木到底差在哪我拿两块木样给你看 |
| V04 | 买实木床最怕一句话：“这是实木”，还得追问一句：“是不是贴皮？” | 买实木床最怕一句话就是实木还得追问一句是不是铁皮 |
| V05 | 一米五还是一米八？买实木床，千万不要无脑贪大。 | 一米五还是一米八买实木床千万不要无脑贪大 |
| P01 | 三、二、一，走！咔。 | 三二一走咔 |
| G01（无口播） | 这个没有，就是的呀。你说，你准备的这个任务每个月都干吗？你只一个月干二十一天。 | *（空）* |
| P08（22 s 无人特写） | 嗯。 | *（空）* |

可观察到的差异（供上层评分参考，不代替人工对嘴型核对）：

- qwen 带标点、会把「三、二、一，走！」口播口令按口语写法输出，但**在无口播/纯环境音素材上会产生幻觉文本**（G01/G02/G05 等）。
- FireRed 不带标点（未接 FireRedPunc），**对无人声/纯环境音素材倾向输出空文本**（G01/G02/P08），口令「三二一走」命中稳定。
- V03「胡桃楸」两家都没写对（qwen 楸、FireRed 丘）；V04 的「贴皮/铁皮」两家不一致，需人工听写判定。
- 传统字/简体字混用：qwen 在个别无口播样本输出繁体（G04「相憂的人有多愛他」），后续做 CER 归一化时必须先统一简繁。

### 9.4 结果落地

```
I:\offline-benchmark-results\raw\offline\qwen3-asr\{G01..V06}.json   24 个 + _summary.json
I:\offline-benchmark-results\raw\offline\fireredasr2\{G01..V06}.json 24 个 + _summary.json
I:\offline-benchmark-results\raw\offline\_logs\{engine}.log          每个引擎一次进程的完整 stdout/stderr
```

`_summary.json` 里 `coldStartMs` 是进程内一次性测量（含首次读盘 + 0.5 s 静音预热），
24 条复用同一值；`totalColdStartMs` 不再乘以 24。逐条 JSON 的 `coldStartMs` 也是这个复用值。
`endms`/`startMs` 为该字在 16k wav 上的起止毫秒，已按音频时长夹取。

## 10. 缺测清单（没跑通 / 没跑的部分与原因）

1. **Qwen3-ASR-1.7B 变体未测。** 本次只下载并实测 0.6B（1.79 GB）+ ForcedAligner（1.75 GB）。
   原因：本机实测总带宽约 1.0–1.2 MB/s，1.7B 权重还要约 3.4 GB（≈50 分钟），按约定优先级让给
   FireRedASR2（工单验收点名要求同场参与）。`engineVersion` / `modelLabel` 已明确写 0.6B，不冒充 1.7B。
2. **FireRedASR2 有 3 条没有字级时间（G01 / G02 / P08）。** 不是时间戳模块失败，而是模型对这 3 条
   **没有识别出任何文本**（无口播 / 纯环境音），`text=""`、`words=[]`、`wordTimestampsAvailable=false`，
   `notes` 已写明。qwen 在同一批素材上给出了幻觉文本（G01/G02）或单字「嗯」（P08），不可当作真实口播。
3. **FireRedASR2 只用了 AED 单模块，没有接 FireRedVAD / FireRedLID / FireRedPunc。**
   工单点名的是 FireRedASR2，本实验按“ASR 模块 + 官方 AED 示例参数”跑；因此：
   - 输出**无标点**（未接 Punc），与 qwen 的带标点输出不是同一种文本形态，算 CER 前必须统一归一化；
   - **没有走 VAD 切段**，长静音/纯音乐素材由 AED 自行决定输出空文本（G01/G02/P08）；
   - 全系统（含 VAD/LID/Punc）的耗时/显存会高于本表。
4. **在线语音识别同场对照不在本子代理范围**（由上层实验台负责），本目录只交付两个离线引擎。
5. **字级时间的“准度”未做人工对嘴型评分。** 本实验只交付字级起止毫秒与覆盖统计；工单要求的
   口播头尾偏差、口令命中率、字错率需要用剪辑师冻结的人工听写答案另行计算，本目录不伪造这些分数。
6. **Windows 依赖不是官方 pin 的版本。** `kaldi_native_fbank==1.15`、`sentencepiece==0.1.99`
   在 Python 3.12 + Windows 无 wheel（需 VS Build Tools 源码编译），实际用
   `kaldi-native-fbank==1.23.3`、`sentencepiece==0.2.3`（均有 cp312 win_amd64 wheel），
   torch/transformers 与 qwen 共用新版；官方声明只在 Ubuntu 22.04 测过，本实验在本机 Windows
   实测可跑通（见上表）。
7. **CUDA torch 未重新下载。** 为省带宽，复用本机 `I:\Comfyui-setup\.venv` 里已验证的
   `torch 2.10.0+cu130` / `torchaudio 2.10.0+cu130`（同为 Python 3.12 ABI，`torch.cuda.is_available()=True`，
   bf16 matmul 实测通过），只把包目录连同 dist-info 拷进 `I:\asr-bench-venv`；
   PyPI 的 Windows torch 是 CPU-only（106 MB），若从零搭环境仍需 `--index-url .../cu128` 的 2.86 GB wheel。
8. **`config.yaml`（FireRedASR2S 全系统用）下载到 0 字节**，但 AED 单模块加载不需要它
   （只用 `cmvn.ark`、`model.pth.tar`、`dict.txt`、`train_bpe1000.model`，四者均已校验存在且可用）。
