'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export interface AiModelOption { id: string; name: string; model: string }
interface AiModelView { models: AiModelOption[]; selected: AiModelOption | null }

export interface AiModelChoice {
  /** null 表示还在读取。 */
  models: AiModelOption[] | null;
  /** 选中的模型 id；没选时为空字符串。 */
  modelId: string;
  saving: boolean;
  error: string;
  choose: (id: string) => Promise<void>;
}

const API = '/api/live-mixcut/ai-model';

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作失败，请重试');
  return body;
}

/** 名字里已经带了型号就不再重复（公司模型原来显示成「公司 LiteLLM · X · X」）。 */
export function aiModelLabel(model: AiModelOption): string {
  return model.name.includes(model.model) ? model.name : `${model.name} · ${model.model}`;
}

/**
 * 实拍混剪共用的一个「AI 模型」（工单 13）：从数据目录读选择，换了马上存回去。
 * 选择不存浏览器：桌面应用每次启动换端口，浏览器存储重启就忘了。
 */
export function useAiModelChoice(): AiModelChoice {
  const [models, setModels] = useState<AiModelOption[] | null>(null);
  const [modelId, setModelId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void fetch(API, { cache: 'no-store', signal: controller.signal }).then(read<AiModelView>).then(view => {
      if (controller.signal.aborted) return;
      setModels(view.models);
      setModelId(view.selected?.id ?? '');
    }).catch(err => {
      if (controller.signal.aborted) return;
      setModels([]);
      setError(err instanceof Error ? err.message : '读取 AI 模型失败');
    });
    return () => controller.abort();
  }, []);

  // 保存失败时退回原来的选择；用 ref 拿「点之前」的值，不依赖 setState 的执行时机。
  const modelIdRef = useRef('');
  useEffect(() => { modelIdRef.current = modelId; }, [modelId]);

  const choose = useCallback(async (id: string) => {
    if (!id) return;
    const previous = modelIdRef.current;
    setModelId(id);
    setSaving(true); setError('');
    try {
      const view = await read<AiModelView>(await fetch(API, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: id }) }));
      setModels(view.models);
      setModelId(view.selected?.id ?? '');
    } catch (err) {
      setModelId(previous);
      setError(err instanceof Error ? err.message : '没能保存 AI 模型，请重试');
    } finally { setSaving(false); }
  }, []);

  const valid = models?.some(model => model.id === modelId) ? modelId : '';
  return { models, modelId: valid, saving, error, choose };
}

/** 「准备素材」和「脚本与口播」两步最上面的一栏：选一次，所有要调 AI 的步骤都用它。 */
export default function AiModelBar({ choice, locked, compact }: { choice: AiModelChoice; locked: boolean; compact?: boolean }) {
  const { models, modelId, saving, error } = choice;
  const selected = models?.find(model => model.id === modelId) ?? null;
  return <div className="card flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3" aria-label="AI 模型设置">
    <label className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">AI 模型
      <select aria-label="AI 模型" value={modelId} disabled={locked || saving || !models?.length}
        className="rounded-lg border border-hairline bg-surface px-3 py-2 text-sm font-normal text-ink"
        onChange={event => void choice.choose(event.target.value)}>
        {!selected && <option value="">{models === null ? '正在读取…' : models.length ? '请选择模型' : '没有能用的模型'}</option>}
        {models?.map(model => <option key={model.id} value={model.id}>{aiModelLabel(model)}</option>)}
      </select>
    </label>
    {!compact && <span className="text-xs text-ink-secondary">分析素材、识别表头、提卖点、对照、写文案、配镜、改文案都用这一个。只列支持看图的模型。</span>}
    {locked && <span className="text-xs text-warn">正在运行，停了才能换模型。</span>}
    {models && models.length === 0 && !error && <span className="text-xs text-warn">没有能用的模型：先到「辅助 AI 设置」里启用一个支持视觉理解的模型。</span>}
    {models && models.length > 0 && !selected && <span className="text-xs text-warn">还没选模型，要调用 AI 的按钮先不能点。</span>}
    {error && <span role="alert" className="text-xs text-fail">{error}</span>}
  </div>;
}
