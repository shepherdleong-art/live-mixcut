Status: ready-for-agent
Execution: resolved
Blocked by: 01

# 03 实现整批追加、重试与旧稿状态保留

依据 [功能规格](../spec.md)。

两个入口共用一次提交。检查 `lib/live-mixcut/formula/` 下的 `collection-store.ts`、`import-store.ts`、`settings-store.ts`、`selection-rules.ts`、`script-review.ts`。当前确认会切换 scriptsSessionId，审稿选择会过期并回到全选各一份。用隔离 SQLite 库对照追加前后的有效状态，按项目修订机制保留关联。

校验任务、批次、编辑权限、输入版本、字段及提交大小。每次确认有稳定请求标识，区分网络重试与用户主动再次添加。事务内完成追加。旧预览待处理或其他页面修改时，给出可恢复的冲突提示，保留本次输入。

## 验收条件

- [x] 空批次能添加，已有三条时先只勾选第 1、3 条，份数 2、1。追加后旧标识、文案修订、勾选、份数、设置、逐句映射与手工指定不丢失。
- [x] 同一请求双击或重试只生效一次，复用标识却改变内容须拒绝。相同标题的两次独立录入都保留。
- [x] 中途异常整批回滚，过期版本或冻结批次不能写。重开可读，旧历史和成片未改动。

## Comments

### 2026-12-15 工单 03 实现与验证

- 共用追加入口：新增 `lib/live-mixcut/formula/script-append.ts` 的 `appendFormulaScripts(db, projectId, batchId, { requestId, expectedRevision, scripts })`，供两列 Excel 导入与手动批量共用；只接收完整标题+正文，仅统一 CRLF/CR 为 LF，保留首尾空白、空行和段落。新稿逐条写入 `origin='manuscript'`、`requiresLineMatching=true`，首次分配 `manuscript:<uuid>` 稳定 `scriptId` 与批次内不冲突序号，不依赖整批文件名决定来源或配镜策略。
- 事务与旧状态：同一 immediate 事务内直接生成新的 `state='confirmed'` scripts session，将其 `revisionOf` 指向旧会话并追加在旧行之后；旧行 key/scriptId/序号/文案修订/公式与手写稿编辑记录原样保留。有效设置、人工选片规则（含主片与逐手指定）、逐句映射和外部配音复制到新会话并推进各自版本；集合版本推进一次。无效/过期设置不复制，保持默认回退逻辑。
- 幂等与并发：以请求标识的域分离指纹存储追加会话，重试同标识同规范化内容返回完全相同的回执且不新增会话/行；同标识不同内容返回 `conflict` 不写库；同标题不同请求分别保留。重复请求在批次冻结后仍返回原回执，新请求在冻结批次被拒绝。
- 校验与恢复：校验任务存在且未删除、批次归属和公式类型、编辑权限、`expectedRevision`、请求标识、完整稿字段、最多 10,000 条、单字段 65,536 字与累计 10 MiB 上限；当前版本有脚本草稿时返回可恢复冲突。中间 SQLite 写入异常整批回滚，移除故障后同请求可重试一次成功。
- API：新增 `POST app/api/live-mixcut/batches/[id]/formula/script-append/route.ts`，流式读取并限制 10 MiB，沿用统一 `BatchDomainError` 映射（400/404/409）和 `no-store` 响应头。
- 修订链：`import-store.ts` 的 `formulaScriptSessionDescendsFrom` 改为带环路保护的完整追溯，避免连续追加超过 20 层后旧确认链失效；并导出既有规范化函数供追加合并复用。

测试命令与结果：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-append.test.ts scripts/live-mixcut-script-append-api.test.ts scripts/live-mixcut-script-contract.test.ts scripts/live-mixcut-script-review.test.ts scripts/live-mixcut-script-rewrite.test.ts scripts/live-mixcut-script-editing.test.ts scripts/live-mixcut-import-session.test.ts scripts/live-mixcut-settings.test.ts scripts/live-mixcut-script-readiness.test.ts scripts/live-mixcut-manual-replacement.test.ts scripts/live-mixcut-input-revision.test.ts`
  结果：`11/11 通过`。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/viral-review-confirm.test.ts scripts/viral-review-edit.test.ts scripts/live-mixcut-generation.test.ts scripts/live-mixcut-script-line-shots.test.ts scripts/live-mixcut-script-line-align.test.ts scripts/live-mixcut-external-narration.test.ts`
  结果：`6/6 通过`。
- `npm run typecheck`
  结果：退出码 0，`tsc --noEmit` 无错误。

关键证据（均使用临时隔离真实 SQLite，不触碰生产库）：

- 空批次与旧三条：空批次追加两条同名稿得到独立 `manuscript:<uuid>`、序号 `1`/`2`，CRLF/CR 仅转为 LF，段落和首尾空白原样；已有三条旧公式稿时先全文修订第 1 条，只勾选第 1、3 条（份数 2、1），保存自定义声音包装/时长设置、逐句映射及主片+手工指定镜头后追加第 4 条。追加后旧 key/scriptId/序号/修订正文/公式不变，第 4 条未勾选，审稿与生成设置均读到旧两条与 2、1 份数且 `stale=false`，设置、人工规则、逐句映射均已迁移到新会话且旧会话/旧设置/旧规则/旧映射行逐字段未变；手写成稿的独立标题、正文修订记录与 3 份选择也保留。无已保存选择时追加后默认全选各 1 份。
- 幂等与独立录入：相同请求标识与内容连续调用返回同一回执，会话数与行数不增加；同标识改正文触发 `conflict` 且原记录不变；同标题两次独立请求分别得到不同标识并都保留；连续追加 21 次后仍能追溯首会话。
- 冲突与回滚：过期 `expectedRevision`、冻结批次、待确认脚本草稿、非公式批次、已删除任务/批次、跨项目/不存在批次、缺标题/缺正文/空白/控制字符/超长/超 10,000 条/累计超 10 MiB 均被拒绝且不写库；用 SQLite 触发器在设置写入时注入异常后，会话、集合版本、设置和逐句映射计数全部回到追加前，移除触发器后同一请求重试只新增一次。
- 历史与重开：先建立真实生成请求（冻结批次版本、输出计划、脚本快照），再打开输入修订并追加；追加后旧生成请求、冻结版本、输出计划、脚本快照、旧设置行与旧已确认会话完全一致；关闭后用新 SQLite 连接重开，当前追加稿、审稿选择与设置均可读且不 stale。API 路由真实 `NextRequest` 验证 200 幂等回执、400 格式/10 MiB 上限、409 冲突、404 项目归属及 `Cache-Control: no-store`。

范围说明与遗留风险：

- 本工单只实现持久层与 API，不包含 XLSX 两列解析（02/04）和 UI；旧成片保留通过真实冻结的生成请求、批次版本、输出计划与脚本快照对照验证，未在本单重跑完整成片渲染。
- 既有 AI 确认批次的整批单份限制、按确认会话精确读取包装标题/自动补景恢复的查询未在本单改写；如后续把 AI 稿与手写成稿混合追加后需要按稿放宽份数或恢复旧 AI 包装信息，应在生成/审稿工单中按修订链处理。
