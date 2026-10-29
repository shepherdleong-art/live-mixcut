import type Database from 'better-sqlite3';
import { defaultScriptProviderConfigs } from './script-providers/config.ts';

/** Presets contain adapter identities only. No credentials or historical business data. */
export function seedAuxiliaryProviders(db: Database.Database): void {
 const insert = db.prepare(`INSERT OR IGNORE INTO script_providers
 (id,name,type,apiStyle,keyEnv,baseUrlEnv,modelEnv,defaultBaseUrl,defaultModel,maxTokens,supportsVision,baseUrl,model,executionScope)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
 for (const c of defaultScriptProviderConfigs) insert.run(c.id,c.name,
  c.id === 'gemini' ? 'gemini' : 'openai-compatible',c.apiStyle,c.keyEnv,c.baseUrlEnv,c.modelEnv,
  c.defaultBaseUrl,c.defaultModel,c.maxTokens,c.id === 'gpt' || c.id === 'gemini' ? 1 : 0,
  c.id === 'gpt' ? `http://127.0.0.1:${process.env.CREATIVE_STUDIO_LITELLM_PORT || '4000'}` : '',
  c.id === 'gpt' ? 'GPT-5-6-Luna-Standard' : '',c.id === 'gpt' ? 'company' : 'external');
 const now = new Date().toISOString();
 const tts = db.prepare(`INSERT OR IGNORE INTO final_edit_tts_providers
 (id,name,type,baseUrl,keyEnv,model,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?)`);
 tts.run('vapi-qwen3-tts','V-API Qwen3 TTS Flash','vapi-qwen-json-url','https://api.v3.cm','VAPI_TTS_API_KEY','qwen3-tts-flash',now,now);
 tts.run('doubao-seed-tts-2','豆包语音合成 2.0','doubao-http-chunked','https://openspeech.bytedance.com','DOUBAO_TTS_API_KEY','seed-tts-2.0',now,now);
}
export function seedScriptProviders(): void { /* Presets are initialized by getDb. */ }
