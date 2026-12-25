// A deterministic local model for subagent integration tests. pi-subagents 0.87 runs children in-process through the
// Pi SDK (no spawned `pi` binary), so the fake sits behind an OpenAI-compatible endpoint in the test agent dir's
// models.json. The task text decides the child: `fake-task:<name>` names it and `sleep:<ms>` is how long it "works";
// every start and finish is logged, and the answer is `done <name>`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

export async function startFakeModel(agentDir) {
  const events = [];
  const open = new Set();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const text = body.replace(/\\n/g, ' ');
      const name = text.match(/fake-task:(\w+)/)?.[1] ?? 'unknown';
      const ms = Number(text.match(/sleep:(\d+)/)?.[1] ?? 50);
      events.push({ event: 'start', name });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      open.add(res);
      let closed = false;
      res.on('close', () => { closed = true; open.delete(res); });
      const chunk = (delta, extra = {}) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'fake', choices: [{ index: 0, delta, finish_reason: extra.finish ?? null }], ...(extra.usage ? { usage: extra.usage } : {}) })}\n\n`);
      chunk({ role: 'assistant', content: '' });
      setTimeout(() => {
        if (closed) return;
        events.push({ event: 'finish', name });
        chunk({ content: `done ${name}` });
        chunk({}, { finish: 'stop', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
        res.end('data: [DONE]\n\n');
      }, ms);
    });
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { fake: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'fake', models: [{ id: 'fake-model', contextWindow: 100000, maxTokens: 1000 }] } } }));
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'fake', defaultModel: 'fake-model' }));
  return {
    events,
    logged: (event, name) => events.filter(e => e.event === event && e.name === name),
    close: () => { for (const res of open) res.destroy(); server.close(); },
  };
}
