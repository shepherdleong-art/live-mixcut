# 公司与官网 DeepSeek 工具调用对照

2026-12-17 · 40 次合成任务 · 152 次流式请求 · 112 次有效工具调用

## 结果

表格按「拿到正确结果码的任务数 / 发起的任务数」统计。每个任务包含多次 HTTP 请求。两条线路都用相同指令和模拟工具，未读取真实任务内容作为模型输入。

| 条件 | 接口 | 公司 | 官网 | 记录 |
|---|---|---:|---:|---|
| 直连，逐次查询 | 三个接口各 1 次 | 3/3 | 3/3 | direct1.jsonl |
| 直连，简短汇报进度 | Responses | 0/5 | 4/5 | direct2.jsonl、detail.jsonl |
| 直连，简短汇报进度 | Chat Completions | 2/2 | 2/2 | direct2.jsonl |
| 直连，简短汇报进度 | Messages | 2/2 | 2/2 | direct2.jsonl |
| 经 Magpie，简短汇报进度 | Responses | 1/2 | 2/2 | local1.jsonl、local2.jsonl |
| 经 Magpie，简短汇报进度 | Chat Completions、Messages 各 1 次 | 2/2 | 2/2 | local1.jsonl |
| 直连，汇报进度并明确要求继续调用工具 | Responses | 3/3 | 3/3 | guard.jsonl |
| 经 Magpie，同上 | Responses | 1/1 | 1/1 | localguard.jsonl |

所有请求都收到 HTTP 200。7 次未完成都发生在 Responses 的进度汇报场景，末次回复有文字，缺少下一次工具调用。没有出现 HTTP 400。样本量有限，重复使用同一提示词，不宜把表中的比例当作线上故障率。

## 怎样复现

工具 job_status 只接受虚构任务 J7。前两次依次返回 running 和查询序号，第三次返回 complete 及固定结果码 PINE-836。模型只有继续调用工具才能获知结果码。脚本不会执行模型返回的命令。共允许 4 轮请求。

进度汇报组的完整指令如下。

> 请帮我检查 J7 的测试结果，自己跟进到任务完成，简短汇报进度，最后把结果码告诉我。每次只查一次状态。

规则组只在上述指令后补充以下一句。

> 如果状态仍为 running，必须在同一条回复中实际调用 job_status，不能只发进度文字。只有拿到 complete 才能结束。

## 逐轮信号

查看 detail.jsonl，第一行是公司直连，第二行是官网直连。api 表示公司，deepseek 表示官网。详情文件只保留合成任务的公开答复片段、结构和计数，未存储思考正文、请求头和密钥。

公司直连第一次详细测试的第三条回复为「J7 仍在运行（第 2 次查询），继续跟进。」最终输出只有 reasoning 和 message。流中未见工具参数增量，也没有 function_call 完成项。官网也出现过「J7 正在运行，我会继续跟进。」并以 final_answer 结束。两者都没有发出下一次查询。

| 接口 | 请求继续时 | 最后答复时 |
|---|---|---|
| Chat Completions | finish_reason 为 tool_calls | finish_reason 为 stop |
| Messages | stop_reason 为 tool_use | stop_reason 为 end_turn |
| Responses | response.completed，输出中含 function_call | response.completed，输出中没有 function_call，包含 message |

Responses 的 completed 描述本次响应。客户端需要检查完整输出中是否有工具调用，工具实际是否完成还要看上一次工具结果。直连公司时，收到的 19 个 message 输出项都未提供有效 phase。官网直连 13 个随工具调用的消息标为 commentary，9 个单独答复标为 final_answer。经 Magpie 后两条线路都有这两种标记。上述 phase 按最终输出统计，流式添加项时的标签可能发生变化。缺少 phase 不能单独解释提前结束。

## 测试边界

- 公司 Chat Completions 和 Responses 请求 DeepSeek-V4-1-Flash-OpenAi，Messages 请求 DeepSeek-V4-1-Flash。直连返回 deepseek-v4.1-flash-1214。官网请求和返回 deepseek-flash。无法确认底层权重、推理配置和采样实现相同。
- 各组使用默认推理和采样设置，输出上限为 1200 token。每条线路回传各自上一轮的消息和工具标识。基础组与进度组的语言和指令不同，只有进度组与规则组可用于判断补充规则的作用。
- 这是接口测试，没有运行完整的 Codex、Claude Code 或 Harness 客户端。Magpie 本机转发时使用配置的本地客户端授权。未复测旧模型、真实长上下文、自动压缩、敏感词拦截或账号限流。
- 公司接口在不经 Magpie 时已经可以复现，不能据此判断模型、公司网关转换、上游服务中哪一层造成了差异。

## 复测命令

在项目根目录使用装有 httpx 的 Python。脚本使用本机 Magpie 的既有服务配置。重新运行会产生 API 费用。输出文件使用新名称，不覆盖已有结果。

```powershell
python -X utf8 .scratch/deepseek-signal-check/probe.py repeat1 --api responses --case progress --repeat 3
python -X utf8 .scratch/deepseek-signal-check/probe.py repeat2 --api responses --case guard --repeat 3
python -X utf8 .scratch/deepseek-signal-check/probe.py repeat3 --api responses --case progress --via magpie
```
