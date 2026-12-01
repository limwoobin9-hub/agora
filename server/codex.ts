import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Model } from '../src/domain.ts';
import type { Adapter, Generation, Tokens } from './provider-types.ts';
import { ProviderError, token } from './provider-types.ts';

// JSON-RPC messages are checked at the boundary before using their fields.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RpcValue = any;
const CODEX_ARGS = ['app-server', '--stdio', '-c', 'web_search="disabled"', '-c', 'model_provider="openai"',
  '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'plugins', '--disable', 'hooks',
  '--disable', 'multi_agent', '--disable', 'multi_agent_v2', '--disable', 'apps', '--disable', 'computer_use',
  '--disable', 'in_app_browser', '--disable', 'skill_search', '--enable', 'skip_host_skill_discovery'];
function rpcError(payload: RpcValue) {
  const message = String(payload?.message ?? '');
  if (/quota|rate limit|usage limit|credits/i.test(message)) return new ProviderError('quota', 'Codex usage limit reached.');
  if (/auth|login|sign in/i.test(message)) return new ProviderError('auth', 'Codex authentication failed. Check official CLI login.');
  return new ProviderError('response', 'Codex App Server rejected the operation.');
}
class AppServer {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly cwd = mkdtempSync(join(tmpdir(), 'agora-codex-'));
  private next = 0;
  private ended = false;
  private waiters = new Map<number, { resolve: (value: RpcValue) => void; reject: (reason: Error) => void }>();
  notify: (message: RpcValue) => void = () => {};
  failed: (error: Error) => void = () => {};
  executable = false;
  constructor(binary: string) {
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['PATH', 'HOME', 'CODEX_HOME', 'USER', 'LANG', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
      'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    env.CODEX_HOME = resolve(process.env.AGORA_CODEX_HOME || '.agora/codex');
    this.child = spawn(binary, CODEX_ARGS, { env, cwd: this.cwd, shell: false, detached: true, stdio: 'pipe' });
    this.child.once('spawn', () => { this.executable = true; });
    this.child.stderr.resume();
    this.child.stdin.on('error', () => this.fail(new ProviderError('configuration', 'Codex App Server input closed.')));
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      try {
        const event = JSON.parse(line);
        if (typeof event.method === 'string' && event.id != null) {
          // Never grant tool approvals or supply credentials requested from the client.
          this.write({ id: event.id, error: { code: -32601, message: 'Agora does not grant tool access.' } });
        } else if (event.id != null) {
          const waiter = this.waiters.get(event.id);
          this.waiters.delete(event.id);
          if (event.error) waiter?.reject(rpcError(event.error));
          else waiter?.resolve(event.result);
        } else if (typeof event.method === 'string') {
          this.notify(event);
        }
      } catch {
        this.fail(new ProviderError('response', 'Codex returned an invalid App Server event.'));
      }
    });
    this.child.once('error', () => this.fail(new ProviderError('configuration', 'Codex CLI could not be launched.')));
    this.child.once('close', () => {
      lines.close();
      rmSync(this.cwd, { recursive: true, force: true });
      this.fail(new ProviderError('response', 'Codex App Server closed before completing the request.'));
    });
  }
  private fail(error: Error) {
    if (this.ended) return;
    this.ended = true;
    for (const waiter of this.waiters.values()) waiter.reject(error);
    this.waiters.clear();
    this.failed(error);
  }
  private write(message: object) { this.child.stdin.write(JSON.stringify(message) + '\n'); }
  request(method: string, params?: object) {
    if (this.ended) return Promise.reject(new ProviderError('response', 'Codex App Server is closed.'));
    const id = ++this.next;
    return new Promise<RpcValue>((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }
  async initialize() {
    await this.request('initialize', { clientInfo: { name: 'agora', title: 'Agora', version: '1.0.0' } });
    this.write({ method: 'initialized' });
  }
  async account() {
    const result = await this.request('account/read', { refreshToken: false });
    if (result?.account?.type !== 'chatgpt') {
      throw new ProviderError('auth', 'A ChatGPT subscription session is required. Sign in through the official Codex CLI.');
    }
  }
  async start(model: string) {
    const configuration = await this.request('config/read', { includeLayers: false, cwd: this.cwd });
    if (!configuration?.config || Object.keys(configuration.config.mcp_servers ?? {}).length) {
      throw new ProviderError('configuration', 'Use an Agora Codex session without configured MCP servers.');
    }
    return this.request('thread/start', { model, cwd: this.cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true,
      config: { mcp_servers: {}, 'web_search': 'disabled', 'features.shell_tool': false, 'features.unified_exec': false,
        'features.plugins': false, 'features.hooks': false, 'features.multi_agent': false },
      baseInstructions: 'You are a text-only participant in an Agora group chat. Answer in plain text or Markdown. Do not use tools or access the environment.' });
  }
  close() {
    this.fail(new ProviderError('response', 'Codex App Server was closed.'));
    this.child.stdin.end();
    const pid = this.child.pid;
    if (!pid || this.child.exitCode !== null || this.child.signalCode !== null) return;
    try { process.kill(-pid, 'SIGTERM'); } catch { return; }
    const kill = setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* process already exited */ } }, 800);
    kill.unref();
    this.child.once('exit', () => clearTimeout(kill));
  }
}
function stream(client: AppServer, threadId: string, req: Generation): Promise<Tokens> {
  return new Promise<Tokens>((resolve, reject) => {
    let usage: Tokens = {};
    let turnId = '';
    let hadDelta = false;
    const finish = (error?: Error) => {
      req.signal.removeEventListener('abort', abort);
      client.notify = () => {};
      if (error) reject(error);
      else resolve(usage);
    };
    const abort = () => {
      if (turnId) void client.request('turn/interrupt', { threadId, turnId }).catch(() => {});
      finish(req.signal.reason);
    };
    req.signal.addEventListener('abort', abort, { once: true });
    client.failed = finish;
    client.notify = ({ method, params }) => {
      if (params?.threadId !== threadId) return;
      if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
        hadDelta = true;
        req.onText(params.delta);
      }
      if (method === 'item/completed' && params.item?.type === 'agentMessage' && !hadDelta && typeof params.item.text === 'string') req.onText(params.item.text);
      if (method === 'thread/tokenUsage/updated') {
        const last = params.tokenUsage?.last;
        usage = { inputTokens: token(last?.inputTokens), outputTokens: token(last?.outputTokens) };
      }
      if (method === 'turn/completed') {
        if (params.turn?.status === 'completed') finish();
        else finish(rpcError(params.turn?.error));
      }
    };
    if (req.signal.aborted) { abort(); return; }
    void client.request('turn/start', { threadId, effort: req.reasoning || undefined, serviceTier: 'default', input: [
      { type: 'text', text: req.instructions + '\n\n' + req.transcript, text_elements: [] },
    ] }).then(result => { turnId = result?.turn?.id ?? ''; }).catch(finish);
  });
}
export function codexAdapter(binary = process.env.AGORA_CODEX_BIN || 'codex'): Adapter {
  return {
    async status(settings) {
      const client = new AppServer(binary);
      const timer = setTimeout(() => client.close(), 6000);
      let auth: 'required' | 'unknown' | 'verified' = 'unknown';
      try {
        await client.initialize();
        await client.account();
        auth = 'verified';
        const catalog: Model[] = [];
        let cursor: string | undefined;
        for (let i = 0; i < 5; i++) {
          const response = await client.request('model/list', { includeHidden: false, limit: 50, cursor });
          for (const model of response?.data ?? []) {
            if (typeof model.model !== 'string' || !/^[\w./:+@-]{1,140}$/.test(model.model) || model.hidden) continue;
            const configured = settings.models.find(item => item.id === model.model);
            const reasoning = (model.supportedReasoningEfforts ?? [])
              .map((entry: RpcValue) => entry.reasoningEffort).filter((value: unknown) => typeof value === 'string');
            catalog.push({ id: model.model, tier: configured?.tier ?? 'standard', ...(configured?.contextTokens ? { contextTokens: configured.contextTokens } : {}), reasoning });
          }
          if (!response?.nextCursor) break;
          cursor = response.nextCursor;
        }
        let remaining;
        let quota = false;
        try {
          const result = await client.request('account/rateLimits/read');
          const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
          quota = result?.ordinaryUsageAllowed === false ||
            [limits?.primary?.usedPercent, limits?.secondary?.usedPercent].some(value => typeof value === 'number' && value >= 100);
          if (limits) remaining = { primaryUsedPercent: limits.primary?.usedPercent, secondaryUsedPercent: limits.secondary?.usedPercent };
        } catch { /* Rate limits are optional if the account or CLI does not expose them. */ }
        return {
          models: catalog, auth, installed: true, executable: true, remaining, ready: catalog.length > 0 && !quota,
          message: quota ? 'The Codex account is at its usage limit.' : catalog.length ? 'Subscription session verified by Codex.' : 'Codex returned no selectable models.',
        };
      } catch (error) {
        if (error instanceof ProviderError && error.code === 'auth') auth = 'required';
        return {
          models: [], auth, installed: client.executable, executable: client.executable, ready: false,
          message: error instanceof ProviderError ? error.message : 'Could not verify Codex.',
        };
      } finally { clearTimeout(timer); client.close(); }
    },
    async generate(_settings, req) {
      const client = new AppServer(binary);
      const abort = () => client.close();
      req.signal.addEventListener('abort', abort, { once: true });
      try {
        req.signal.throwIfAborted();
        await client.initialize();
        await client.account();
        const quota = await client.request('account/rateLimits/read').catch(() => undefined);
        const limits = quota?.rateLimitsByLimitId?.codex ?? quota?.rateLimits;
        if (quota?.ordinaryUsageAllowed === false ||
          [limits?.primary?.usedPercent, limits?.secondary?.usedPercent].some(value => typeof value === 'number' && value >= 100)) {
          throw new ProviderError('quota', 'Codex usage limit reached.');
        }
        const result = await client.start(req.model);
        if (typeof result?.thread?.id !== 'string') throw new ProviderError('response', 'Codex did not start a chat session.');
        req.signal.removeEventListener('abort', abort);
        return await stream(client, result.thread.id, req);
      } finally {
        req.signal.removeEventListener('abort', abort);
        client.close();
      }
    },
  };
}
