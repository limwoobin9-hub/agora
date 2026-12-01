#!/usr/bin/env node
import { createInterface } from 'node:readline';
let timer;
const send = payload => { process.stdout.write(JSON.stringify(payload) + '\n'); };
const event = (method, params) => send({ method, params });
const response = (id, result) => send({ id, result });
const threadId = 'fake-thread';
const turnId = 'fake-turn';
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  switch (method) {
    case 'initialize': response(id, { userAgent: 'agora-fixture' }); break;
    case 'account/read': response(id, { account: { type: 'chatgpt' } }); break;
    case 'account/rateLimits/read': response(id, { ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 7 } } }); break;
    case 'model/list': response(id, { data: [{ id: 'cli-fixture', model: 'cli-fixture', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] }); break;
    case 'config/read': response(id, { config: {} }); break;
    case 'thread/start':
      if (params.ephemeral !== true || params.sandbox !== 'read-only' || params.approvalPolicy !== 'never') {
        send({ id, error: { message: 'unsafe fixture session' } }); break;
      }
      response(id, { thread: { id: threadId } }); break;
    case 'turn/start': {
      response(id, { turn: { id: turnId } });
      const text = params.input[0].text;
      if (text.includes('RATE LIMIT')) {
        event('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: { message: 'usage limit' } } }); break;
      }
      event('item/agentMessage/delta', { threadId, turnId, delta: 'CLI ' });
      timer = setTimeout(() => {
        event('item/agentMessage/delta', { threadId, turnId, delta: 'stream' });
        event('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { last: { inputTokens: 12, outputTokens: 4 } } });
        event('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } });
      }, text.includes('SLOW') ? 30_000 : 15);
      break;
    }
    case 'turn/interrupt': clearTimeout(timer); response(id, {}); break;
  }
});
