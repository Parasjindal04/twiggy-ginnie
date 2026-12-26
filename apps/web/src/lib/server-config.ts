import dotenv from 'dotenv';
import { resolve } from 'node:path';

// Load repo-root .env on the Next.js server runtime without overwriting process.env.
dotenv.config({ path: resolve(process.cwd(), '../../.env') });

export function getServerConfig() {
  const apiUrl = (process.env['API_URL'] ?? 'http://localhost:4000').replace(/\/$/, '');
  const mcpUrl = process.env['MCP_URL'] ?? `${apiUrl}/mcp`;
  const llmApiKey =
    process.env['LLM_API_KEY'] ??
    process.env['GROQ_API_KEY'] ??
    process.env['GEMINI_API_KEY'] ??
    process.env['GOOGLE_GENERATIVE_AI_API_KEY'] ??
    '';

  const explicitProvider = process.env['LLM_PROVIDER'];
  const provider: 'groq' | 'gemini' =
    explicitProvider === 'groq' || explicitProvider === 'gemini'
      ? explicitProvider
      : process.env['GROQ_API_KEY'] || llmApiKey.startsWith('gsk_')
        ? 'groq'
        : 'gemini';

  const model =
    process.env['LLM_MODEL'] ??
    (provider === 'groq'
      ? (process.env['GROQ_MODEL'] ?? 'qwen/qwen3.8-27b')
      : (process.env['GEMINI_MODEL'] ?? 'gemini-2.5-flash'));

  return { apiUrl, mcpUrl, llmApiKey, provider, model };
}
