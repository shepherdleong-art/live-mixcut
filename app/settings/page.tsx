'use client';

import { useState } from 'react';
import ScriptProviderSettings from '@/components/settings/ScriptProviderSettings';
import AsrSettingsCard from '@/components/settings/AsrSettingsCard';
import TtsSettingsCard from '@/components/settings/TtsSettingsCard';
import ViralTemplateSettings from '@/components/settings/ViralTemplateSettings';
import BgmLibrarySettings from '@/components/settings/BgmLibrarySettings';
import OutputCacheSettings from '@/components/settings/OutputCacheSettings';

const sections = [
  { id: 'understanding', title: '文本与视觉理解', description: '素材理解、表格识别与选片判断' },
  { id: 'asr', title: '原声识别', description: '实拍素材的台词与逐字时间' },
  { id: 'tts', title: '口播配音', description: '配音服务、音色与连接配置' },
  { id: 'viral', title: '爆文模板库', description: '导入爆文模板、查看与停用' },
  { id: 'bgm', title: '配乐曲库', description: '导入、试听与扫描成片配乐' },
  { id: 'cache', title: '导出缓存', description: '查看占用与一键清空镜头缓存' },
] as const;

export default function SettingsPage() {
  const [active, setActive] = useState<(typeof sections)[number]['id']>('understanding');
  return <div className="mx-auto max-w-5xl">
    <h1 className="text-3xl font-semibold tracking-[-0.02em]">辅助 AI 设置</h1>
    <p className="mt-2 text-sm text-ink-secondary">配置实拍混剪所需的理解、原声识别与配音服务。保存配置不会启动分析或制作。</p>
    <nav className="my-5 grid gap-2 sm:grid-cols-2 md:grid-cols-3" aria-label="辅助 AI 服务分类">
      {sections.map(section => <button key={section.id} type="button" aria-pressed={active === section.id}
        onClick={() => setActive(section.id)}
        className={`rounded-[14px] border p-4 text-left ${active === section.id ? 'border-accent/35 bg-accent-tint/10' : 'border-hairline bg-surface'}`}>
        <span className="font-semibold">{section.title}</span><span className="mt-1 block text-xs text-ink-tertiary">{section.description}</span>
      </button>)}
    </nav>
    {active === 'understanding' && <ScriptProviderSettings />}
    {active === 'asr' && <AsrSettingsCard />}
    {active === 'tts' && <TtsSettingsCard />}
    {active === 'viral' && <ViralTemplateSettings />}
    {active === 'bgm' && <BgmLibrarySettings />}
    {active === 'cache' && <OutputCacheSettings />}
    <p className="mt-6 rounded-[18px] bg-surface-subtle p-4 text-sm text-ink-secondary">密钥只保存在本机，读取设置时不返回明文。编辑时留空表示保留，点击“清除密钥”才会删除已保存的值。</p>
  </div>;
}
