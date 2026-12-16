'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import CompanyProviderRuntimeStatus from '@/components/company-provider/CompanyProviderRuntimeStatus';
import { scriptProviderApiStyleOptions, scriptProviderProtocolFields, usesGatewayOutputLimit } from '@/lib/script-providers/config';
import type { ApiStyle, ProviderExecutionScope, ProviderMeta } from '@/lib/script-providers/types';

type Form = {
  name: string; type: string; apiStyle: ApiStyle; baseUrl: string; model: string; apiKey: string;
  enabled: boolean; supportsVision: boolean; maxTokens: number; visionCostPerRequest: number;
  executionScope: ProviderExecutionScope;
};
const emptyForm: Form = { name: '', type: 'openai-compatible', apiStyle: 'openai-compatible', baseUrl: '', model: '',
  apiKey: '', enabled: true, supportsVision: false, maxTokens: 8192, visionCostPerRequest: 0, executionScope: 'external' };
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block"><span className="label">{label}</span>{children}</label>;
}

export default function ScriptProviderSettings() {
  const [providers, setProviders] = useState<ProviderMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Form>(emptyForm);
  const gatewayOutput = usesGatewayOutputLimit(form);
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/providers/script');
      const rows = await response.json();
      if (!response.ok || !Array.isArray(rows)) throw new Error(rows.error || '读取理解模型设置失败');
      setProviders(rows); setError('');
    } catch (error) { setError(error instanceof Error ? error.message : '读取理解模型设置失败'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load]);
  const edit = (provider: ProviderMeta) => {
    setCreating(false); setEditing(provider.id);
    setForm({ ...emptyForm, name: provider.name, type: provider.type || provider.apiStyle, apiStyle: provider.apiStyle,
      baseUrl: provider.baseUrl || '', model: provider.model, enabled: Boolean(provider.enabled),
      supportsVision: provider.supportsVision, maxTokens: provider.maxTokens || 8192,
      visionCostPerRequest: provider.visionCostPerRequest || 0, executionScope: provider.executionScope });
  };
  const save = async (clear = false) => {
    setSaving(true); setError('');
    try {
      const { apiKey, maxTokens, ...fields } = form;
      const response = await fetch(`/api/providers/script${editing ? `/${editing}` : ''}`, {
        method: editing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, ...(gatewayOutput ? {} : { maxTokens }),
          ...(clear || apiKey.trim() ? { apiKey: clear ? '' : apiKey.trim() } : {}) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || data.error || '保存失败');
      setEditing(null); setCreating(false); setForm(emptyForm); await load();
    } catch (error) { setError(error instanceof Error ? error.message : '保存失败'); }
    finally { setSaving(false); }
  };
  const toggle = async (provider: ProviderMeta) => {
    try {
      const response = await fetch(`/api/providers/script/${provider.id}`, { method: 'PUT',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !provider.enabled }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '修改启用状态失败');
      await load();
    } catch (error) { setError(error instanceof Error ? error.message : '修改启用状态失败'); }
  };
  return <section aria-label="文本与视觉理解服务" className="space-y-4">
    <CompanyProviderRuntimeStatus />
    <div className="flex items-center justify-between gap-4"><h2 className="text-xl font-semibold">理解模型</h2>
      <button type="button" className="btn-primary" onClick={() => { setEditing(null); setCreating(true); setForm(emptyForm); }}>添加理解模型</button></div>
    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    {(creating || editing) && <form aria-label="理解模型配置" className="card p-5" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h3 className="mb-4 font-semibold">{editing ? '编辑理解模型' : '添加理解模型'}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="名称"><input className="input-field" required value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></Field>
        <Field label="接口协议"><select className="input-field" value={form.apiStyle} onChange={event => setForm({ ...form, ...scriptProviderProtocolFields(event.target.value as ApiStyle) })}>
          {scriptProviderApiStyleOptions.map(option => <option value={option.value} key={option.value}>{option.label}</option>)}
        </select></Field>
        <Field label="Base URL"><input className="input-field font-mono text-xs" required value={form.baseUrl} onChange={event => setForm({ ...form, baseUrl: event.target.value })} /></Field>
        <Field label="模型"><input className="input-field" required value={form.model} onChange={event => setForm({ ...form, model: event.target.value })} /></Field>
        <Field label="API Key"><input className="input-field font-mono" type="password" autoComplete="off" placeholder={editing ? '留空保留已保存的密钥' : '填写服务密钥'} value={form.apiKey} onChange={event => setForm({ ...form, apiKey: event.target.value })} /></Field>
        <Field label="连接方式"><select className="input-field" value={form.executionScope} onChange={event => setForm({ ...form, executionScope: event.target.value as ProviderExecutionScope })}>
          <option value="external">外部直连</option><option value="company">公司 LiteLLM（本机回环）</option>
        </select></Field>
        {gatewayOutput
          ? <div><span className="label">最大输出 Token</span><p className="text-sm text-ink-secondary">由公司网关决定，工作台不设上限</p></div>
          : <Field label="最大输出 Token"><input className="input-field" type="number" min="1" value={form.maxTokens} onChange={event => setForm({ ...form, maxTokens: Math.max(1, Number(event.target.value) || 8192) })} /></Field>}
        <Field label="视觉分析成本（元 / 次）"><input className="input-field" type="number" min="0" step="0.0001" value={form.visionCostPerRequest} onChange={event => setForm({ ...form, visionCostPerRequest: Math.max(0, Number(event.target.value) || 0) })} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.supportsVision} onChange={event => setForm({ ...form, supportsVision: event.target.checked })} />支持视觉理解</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.enabled} onChange={event => setForm({ ...form, enabled: event.target.checked })} />启用理解模型</label>
      </div>
      {form.executionScope === 'company' && <p className="mt-3 text-sm text-ink-secondary">公司连接使用本机 LiteLLM 地址。视觉理解还需要配置 COS 中转；请按启动说明准备本应用的运行环境。</p>}
      <div className="mt-4 flex justify-end gap-2">{editing && <button type="button" className="btn-secondary text-fail" disabled={saving} onClick={() => void save(true)}>清除密钥</button>}
        <button type="button" className="btn-secondary" onClick={() => { setCreating(false); setEditing(null); }}>取消</button>
        <button className="btn-primary" disabled={saving}>{saving ? '保存中…' : '保存理解模型'}</button></div>
    </form>}
    {loading ? <p className="py-8 text-center text-ink-tertiary">正在加载理解模型…</p> : providers.map(provider => <article className="card p-5" aria-label={provider.name} key={provider.id}>
      <div className="flex flex-wrap items-start justify-between gap-4"><div>
        <h3 className="font-semibold">{provider.name}</h3>
        <p className={`mt-2 text-sm ${provider.configured ? 'text-ok' : 'text-ink-secondary'}`}>{!provider.enabled ? '已停用' : provider.configured ? '已配置' : `缺少配置：${provider.missing?.join('、') || 'API Key'}`}</p>
        <p className="mt-1 break-all text-xs text-ink-tertiary">{provider.model} · {provider.supportsVision ? '文本与视觉' : '文本'} · {provider.executionScope === 'company' ? '公司 LiteLLM' : '外部直连'}</p>
      </div><div className="flex gap-2"><button className="btn-secondary btn-sm" onClick={() => void toggle(provider)}>{provider.enabled ? '停用' : '启用'}</button><button className="btn-secondary btn-sm" onClick={() => edit(provider)}>编辑</button></div></div>
    </article>)}
  </section>;
}
