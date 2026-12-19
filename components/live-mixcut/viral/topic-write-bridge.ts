/**
 * 工单 09 → 10 的受控写稿交接桥。
 *
 * 09 只完成选题策划与保存；底部「AI 写脚本」不生成正文、不显示假进度。
 * 工单 10 接入真实写稿时，可任选其一：
 * 1) 给 `TopicPlanningPanel` 传 `onWriteScripts(request)`；或
 * 2) 调用 `registerTopicWriteHandler(projectId, batchId, handler)`；或
 * 3) 在 window 上派发 `live-mixcut:topic-write-bridge` CustomEvent：
 *    `new CustomEvent('live-mixcut:topic-write-bridge', { detail: { projectId, batchId, handler } })`。
 *
 * 未绑定时按钮明确禁用并显示原因，绝不模拟写稿或假进度。绑定后点击只交接计划 id 与修订；
 * 10 应逐条读取 `/api/live-mixcut/viral/topic-plan/write-snapshots/[planId]` 的只读冻结快照，
 * 而不是从本请求里直接拿正文（请求里没有正文，也没有预生成结果）。
 */
export type TopicWriteScope = 'ready' | 'selected';

export interface TopicWritePlanRef {
  planId: string;
  platform: string;
  primaryPointId: string;
  auxiliaryPointIds: string[];
  selectedFactIds: string[];
  audienceId: string;
  audienceName: string;
  buyerQuestion: string;
  templateEntryId: string;
  voiceMode: string;
  source: string;
  locked: boolean;
  editedByOperator: boolean;
  stale: boolean;
  evidenceStatus: string;
  readiness: string;
}

export interface TopicWriteRequest {
  kind: 'viral-topic-write-request';
  version: 'viral-topic-plan/1';
  projectId: string;
  batchId: string;
  /** 发起写稿时的选题计划修订号。 */
  revision: number;
  scope: TopicWriteScope;
  /** 要写的计划 id，按当前列表顺序；只包含已就绪（默认）或明确选中的已就绪计划。 */
  planIds: string[];
  plans: TopicWritePlanRef[];
  requestedAt: string;
}

/** 绑定处理器可返回一句给策划页的提示（如“已开始写稿/已取消”）；返回 void 用默认交接提示。 */
export type TopicWriteHandler = (request: TopicWriteRequest) => void | string | Promise<void | string>;

export const TOPIC_WRITE_BRIDGE_EVENT = 'live-mixcut:topic-write-bridge';

const handlers = new Map<string, TopicWriteHandler>();

function keyOf(projectId: string, batchId: string): string {
  return `${projectId}:${batchId}`;
}

/** 注册写稿处理器（工单 10 用）；返回注销函数。 */
export function registerTopicWriteHandler(projectId: string, batchId: string, handler: TopicWriteHandler): () => void {
  const key = keyOf(projectId, batchId);
  handlers.set(key, handler);
  return () => {
    if (handlers.get(key) === handler) handlers.delete(key);
  };
}

export function resolveTopicWriteHandler(projectId: string, batchId: string): TopicWriteHandler | null {
  return handlers.get(keyOf(projectId, batchId)) ?? null;
}

/** 把 window 桥接事件注册的处理器登记到模块表；返回注销函数。 */
export function installTopicWriteBridgeListener(projectId: string, batchId: string, onChange?: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onBridge = (event: Event) => {
    const detail = (event as CustomEvent<{ projectId?: string; batchId?: string; handler?: TopicWriteHandler }>).detail;
    if (!detail?.handler || detail.projectId !== projectId || detail.batchId !== batchId) return;
    registerTopicWriteHandler(projectId, batchId, detail.handler);
    onChange?.();
  };
  window.addEventListener(TOPIC_WRITE_BRIDGE_EVENT, onBridge);
  return () => window.removeEventListener(TOPIC_WRITE_BRIDGE_EVENT, onBridge);
}
