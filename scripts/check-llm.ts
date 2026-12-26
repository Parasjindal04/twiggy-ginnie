// Checks that the LLM key, model and tool calling work. Never prints the key.

process.loadEnvFile('.env');

const provider = (process.env.LLM_PROVIDER ?? '').toLowerCase();
const model = process.env.LLM_MODEL ?? '';
const key = process.env.LLM_API_KEY ?? '';

if (!provider || !model || !key) {
  console.error('Missing LLM_PROVIDER, LLM_MODEL or LLM_API_KEY in .env');
  process.exit(1);
}
console.log(`provider=${provider} model=${model} key=${key ? 'set' : 'MISSING'}`);

const openaiUrls: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
};

async function post(url: string, headers: Record<string, string>, body: unknown) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text };
  } catch (err: any) {
    console.error('NETWORK ERROR:', err.message, '| cause:', err.cause?.code ?? err.cause);
    process.exit(1);
  }
}

async function run() {
  let plain: { status: number; text: string };
  let tool: { status: number; text: string };

  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const h = { 'x-goog-api-key': key };
    plain = await post(url, h, {
      contents: [{ role: 'user', parts: [{ text: 'Reply with the single word: ok' }] }],
    });
    tool = await post(url, h, {
      contents: [{ role: 'user', parts: [{ text: 'What is the weather in Delhi? Use the tool.' }] }],
      tools: [{ functionDeclarations: [{
        name: 'get_weather',
        description: 'Get weather for a city',
        parameters: { type: 'OBJECT', properties: { city: { type: 'STRING' } }, required: ['city'] },
      }] }],
    });
  } else if (openaiUrls[provider]) {
    const url = openaiUrls[provider];
    const h = { Authorization: `Bearer ${key}` };
    plain = await post(url, h, {
      model,
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
    });
    tool = await post(url, h, {
      model,
      messages: [{ role: 'user', content: 'What is the weather in Delhi? Use the tool.' }],
      tools: [{ type: 'function', function: {
        name: 'get_weather',
        description: 'Get weather for a city',
        parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
      } }],
    });
  } else {
    console.error('LLM_PROVIDER must be gemini, groq or openrouter');
    process.exit(1);
  }

  console.log('PLAIN PROMPT  status:', plain.status, plain.status === 200 ? 'OK' : plain.text.slice(0, 400));
  const toolCalled = /get_weather/.test(tool.text);
  console.log(
    'TOOL CALLING  status:', tool.status,
    tool.status === 200 ? (toolCalled ? 'OK (model called the tool)' : 'WARNING: no tool call in reply') : tool.text.slice(0, 400),
  );
}

run();