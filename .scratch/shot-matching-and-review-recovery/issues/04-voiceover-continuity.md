Status: ready-for-agent
Execution: resolved

# 04 口播与后文连贯

## What to build

写稿和验稿围绕演员实际说的话安排开头及正文，避免为了使用口播名额拼入无关话题。

## Acceptance criteria

- [x] 在平台、声音方式和可用口播名额内，按原声引用的实际台词与本稿主题判断是否适配；开头、结尾用途只影响适配口播的位置。
- [x] 提问后的配音能够回答它，陈述后的配音能够解释或演示它。局部修补仍无法连贯时换合适口播或改为连贯配音，不强占一个口播名额。
- [x] 在 PS838 副本中把同一 M72 分别用于脚本 4 和脚本 8：前者可承接落地矮脚，后者的新稿须解决接皮料问答时的话题断裂。以整段试听和审脚本表全文验收。
  - [x] 使用桌面批次冻结的真实稿件和 M72，生产重写脚本 8，回读审脚本表两份全文并核对连贯性。
  - [x] 生成全长人声并用本机离线识别核对六句的次序、内容和片尾。
  - [x] 剪辑师已试听两条完整人声，确认两稿衔接均通过，并明确更喜欢脚本 4 的音色。对第 5 句单词读音没有单独评价。
- [x] 新生成版本按已确认内容制作，打开旧确认稿或旧成片不会触发回写。

## Comments

- PR #15 在桌面批次的 SQLite 隔离副本复验。同一段 M72 原声用于比对脚本 4 和 8。脚本 4 的后句以落地矮脚回答为什么显大。生产写稿入口为脚本 8 生成六句皮面文案，撤下不合主题的 M72，审脚本表说明了原因。两稿连贯检查均通过，桌面历史稿正文和更新时间一致。
- 试听使用脚本 4 的历史配音及脚本 8 新稿的本机慧慧音色。剪辑师听完整段后确认两稿衔接均通过，更喜欢脚本 4 的音色。全文、分句时码和试听音频保存在本次验收工作树的 `outputs/ps838-04/`。

- 2026-12-10 适配先于强制：写稿提示词升 `viral-copy-v8` 一类新版本，`voiceOverLines` 同时带 `plannedLine` 与 `actualText`，模型先判断这段原声能不能自然承接本稿主卖点，再按 `folders` / `placement` 决定放开头、中段还是结尾；输出新增 `voiceOverDecision`（adopt / skip + 理由）。`skip` 不再判红：`copy-run` 把该条记 `voiceOver: null`（名额释放），后续追加写稿/补写可以重新分到该名额。只有决定采用时才要求计划台词逐字保留且只出现一次。
- 2026-12-10 连贯硬门禁：新增 `lib/live-mixcut/viral/copy-continuity.ts`（纯计算），逐句检查「提问＋紧接的后文」是否有人回答、陈述后是否获得解释或演示，产出带行号的原因；接入 `copywriter.ts` 的硬门禁与一次局部修补（修补提示词要求改提问句或后句使其承接）。修补后仍断裂再走同一通道一次，撤下这段口播改连贯配音并记 `vo_withdrawn` 黄标；单条调用次数仍受 `COPY_MAX_CALLS` 约束。
- 2026-12-10 提示可见：`warnings`（含 `vo_not_used`、`vo_withdrawn`、`copy_continuity_repaired`、字数与结尾号召）带行号和原因进入写稿结果、审脚本表视图（`review.ts` 的 `ViralReviewWarning`）与两处 UI（`ScriptReviewTable`、`ViralDraftReview`）。
- 2026-12-10 版本隔离：确认 A → 开新修订确认 B → 生成快照读 B；A 的确认记录与旧预览不被改写，二次开修订从 B 继续（`viral-review-confirm.test.ts` 的 R2/C 段）。
- 2026-12-10 文档：ADR-0001 / 0003 / 0011 追加 2026-12-10 修订段，`GLOSSARY.md` 的「口播台词」「审脚本表」同步写明「先判断适配、采用才逐字保留」与黄标显示。
- 证据（M72 等价夹具）：`scripts/viral-copywriter.test.ts` 用同一段原声分别构造「显大 → 落地矮脚」（直接采用）与「显大 → 这是什么皮」（判断裂并修正），并覆盖修补无效时撤口播改纯配音且释放名额；夹具复用真实字段语义（实际台词 / 计划台词 / 位置 / 主卖点），未搬 PS838 真片。
- 2026-12-10 首轮真片核对：真实 ASR 确认 `M72 = IMG_1074.MP4`，实际台词为“同样的户型，为什么我们家的更显大？”；`M90 = IMG_1092.MP4` 含“大高个老公靠到头和腰”和“重新来啊 / no no no”的 NG 重来段。该轮只核对原片；桌面历史稿与整段人声的补验范围见上。
- 证据命令：`node scripts/live-mixcut-port/run-tests.mjs scripts/viral-copywriter.test.ts scripts/viral-copy-check.test.ts scripts/viral-copy-run.test.ts scripts/viral-review-edit.test.ts scripts/viral-copy-single-pass.test.ts scripts/viral-voice-preallocation.test.ts scripts/viral-review-confirm.test.ts` 全部通过；`npx tsc --noEmit` 通过。
- 风险：连贯判断是词表启发式，真实素材仍需按整段人听复核；同批内放弃的名额不会即时回填，只在后续运行/补写时释放。
