'use client';
import { useEffect, useState, type ReactNode } from 'react';
const KEY_PLACEHOLDER = '••••••••';
function isFixedDoubaoTts(id: string, type: string, model: string) { return id === 'doubao-seed-tts-2' && type === 'doubao-http-chunked' && model === 'seed-tts-2.0'; }
function Field({label,children}: {label:string;children:ReactNode}) { return <label className="block"><span className="label">{label}</span>{children}</label>; }
interface TtsProviderSettings {
  id: string;
  name: string;
  type: string;
  baseUrl: string;
  model: string;
  enabled: number;
  hasApiKey: boolean;
  configured: boolean;
  keySource: 'database' | 'env' | null;
  costPerThousandCharacters: number;
  voices: Array<{ id: string; label: string }>;
  description: string;
}

export default function TtsSettingsCard() {
  const [providers, setProviders] = useState<TtsProviderSettings[]>([]);
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const response = await fetch('/api/providers/tts');
      const rows = await response.json();
      if (!response.ok || !Array.isArray(rows)) throw new Error('读取口播配音设置失败');
      setProviders(rows as TtsProviderSettings[]); setError('');
    } catch (error) { setError(error instanceof Error ? error.message : '读取口播配音设置失败'); }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  if (error) return <p className="card p-5 text-fail" role="alert">{error}</p>;
  if (providers.length === 0) return <div className="card p-8 text-center text-sm text-ink-tertiary">正在加载口播配音设置…</div>;
  return <div className="space-y-4">
    {providers.map((provider) => <TtsProviderSettingsCard key={provider.id} provider={provider} onSaved={load} />)}
  </div>;
}

function TtsProviderSettingsCard({ provider, onSaved }: { provider: TtsProviderSettings; onSaved: () => Promise<void> }) {
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl);
  const [apiKey, setApiKey] = useState(provider.hasApiKey ? KEY_PLACEHOLDER : '');
  const [enabled, setEnabled] = useState(Boolean(provider.enabled));
  const [costPerThousandCharacters, setCostPerThousandCharacters] = useState(provider.costPerThousandCharacters || 0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const fixedPrice = isFixedDoubaoTts(provider.id, provider.type, provider.model);

  const save = async (clear = false) => {
    setSaving(true); setMessage('');
    try {
      const response = await fetch(`/api/providers/tts/${provider.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          baseUrl,
          ...(clear || apiKey.trim() ? { apiKey: clear ? '' : apiKey } : {}),
          ...(fixedPrice ? {} : { costPerThousandCharacters }),
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || body.error || '保存失败');
      setApiKey(body.hasApiKey ? KEY_PLACEHOLDER : '');
      setMessage('已保存');
      await onSaved();
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setSaving(false); }
  };

  const voiceExamples = provider.voices.slice(0, 3).map((voice) => voice.label).join('、');

  return <section className="card p-5" aria-label={provider.name}>
    <div className="flex items-start justify-between gap-4">
      <div><div className="flex items-center gap-2"><h3 className="font-semibold">{provider.name}</h3><span className={`status-badge ${provider.configured ? 'status-succeeded' : 'status-failed'}`}>{!provider.enabled ? '已停用' : provider.configured ? '已配置' : '未配置 API Key'}</span></div><p className="mt-1 text-xs text-ink-tertiary">{provider.description}</p></div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} className="accent-accent" />启用</label>
    </div>
    <div className="mt-5 grid gap-4 sm:grid-cols-2">
      <Field label="Base URL"><input className="input-field font-mono text-xs" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} /></Field>
      <Field label="模型（只读）"><input className="input-field bg-surface-subtle" value={provider.model} readOnly /></Field>
      <Field label="API Key"><input type="password" className="input-field font-mono" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="留空则不修改" autoComplete="off" /></Field>
      <div><span className="label">Key 来源</span><p className="text-sm text-ink-secondary">{provider.keySource === 'database' ? '设置页填写' : provider.keySource === 'env' ? '环境变量' : '未配置'}</p></div>
      {fixedPrice ? <p className="rounded-xl bg-surface-subtle px-3 py-2.5 text-sm text-ink-secondary">固定单价由后台计算</p> : <Field label="成本（元 / 千字符）"><input type="number" min="0" step="0.0001" className="input-field" value={costPerThousandCharacters} onChange={(event) => setCostPerThousandCharacters(Math.max(0, Number(event.target.value) || 0))} /></Field>}
      <div><label className="label">固定音色</label><p className="rounded-xl bg-surface-subtle px-3 py-2.5 text-sm text-ink-secondary">{provider.voices.length} 项 · 含 {voiceExamples} 等</p></div>
    </div>
    <div className="mt-4 flex items-center justify-between"><p className={`text-sm ${message === '已保存' ? 'text-success' : 'text-fail'}`}>{message}</p><div className="flex gap-2"><button type="button" className="btn-secondary btn-sm text-fail" disabled={saving} onClick={() => void save(true)}>清除密钥</button><button type="button" className="btn-primary btn-sm" disabled={saving} onClick={() => void save(false)}>{saving ? '保存中…' : '保存'}</button></div></div>
  </section>;
}
