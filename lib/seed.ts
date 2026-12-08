import type Database from 'better-sqlite3';
import { companyGatewayBaseUrl, companyProviderModelPresets, defaultScriptProviderConfigs } from './script-providers/config.ts';

/** Presets contain adapter identities only. No credentials or historical business data. */
export function seedAuxiliaryProviders(db: Database.Database): void {
 const insert = db.prepare(`INSERT OR IGNORE INTO script_providers
 (id,name,type,apiStyle,keyEnv,baseUrlEnv,modelEnv,defaultBaseUrl,defaultModel,maxTokens,supportsVision,baseUrl,model,executionScope)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
 // 公司网关内置条目按 id 查表：模型名、本机网关地址、公司运行方式与视觉能力都不再写死 gpt。
 for (const c of defaultScriptProviderConfigs) {
  const companyModel = companyProviderModelPresets[c.id];
  const supportsVision = companyModel !== undefined || c.id === 'gemini' ? 1 : 0;
  insert.run(c.id,c.name,
   c.id === 'gemini' ? 'gemini' : 'openai-compatible',c.apiStyle,c.keyEnv,c.baseUrlEnv,c.modelEnv,
   c.defaultBaseUrl,c.defaultModel,c.maxTokens,supportsVision,
   companyModel ? companyGatewayBaseUrl() : '',
   companyModel ?? '',companyModel ? 'company' : 'external');
 }
 const now = new Date().toISOString();
 const tts = db.prepare(`INSERT OR IGNORE INTO final_edit_tts_providers
 (id,name,type,baseUrl,keyEnv,model,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?)`);
 tts.run('vapi-qwen3-tts','V-API Qwen3 TTS Flash','vapi-qwen-json-url','https://api.v3.cm','VAPI_TTS_API_KEY','qwen3-tts-flash',now,now);
 tts.run('doubao-seed-tts-2','豆包语音合成 2.0','doubao-http-chunked','https://openspeech.bytedance.com','DOUBAO_TTS_API_KEY','seed-tts-2.0',now,now);
}
export function seedScriptProviders(): void { /* Presets are initialized by getDb. */ }
