import { useEffect, useState } from 'react';
import { Activity, ArrowDownToLine, Check, ChevronRight, CircleAlert, FileUp, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { FAILURES, MODE_HELP, MODES, PROVIDER_NAMES, PROVIDERS, TONES, makeParticipant } from './domain.ts';
import type { Limits, Model, Participant, Preferences, ProviderId, ProviderInfo, ProviderSettings, Room, Usage } from './domain.ts';
import { api, IconButton, Modal, ParticipantAvatar } from './ui.tsx';

type Report = (error: unknown) => void;
const numberValue = (value: string, fallback: number) => value === '' ? fallback : Number(value);
function ErrorLine({ error }: { error: string }) {
  return error ? <p className="inline-error" role="alert"><CircleAlert size={16}/> {error}</p> : null;
}
const toError = (error: unknown) => error instanceof Error ? error.message : String(error);

export function EditParticipant({ person, providers, presets, rooms, room, onSave, onPreset, onRemovePreset, onClose, report, onRemove }: {
  person?: Participant; providers: ProviderInfo[]; presets: Participant[]; rooms: Room[]; room: Room;
  onSave: (person: Participant) => Promise<void>; onPreset: (person: Participant) => Promise<void>;
  onRemovePreset: (id: string) => Promise<void>; onClose: () => void; report: Report; onRemove?: () => Promise<void>;
}) {
  const [value, setValue] = useState(() => person ?? { ...makeParticipant(crypto.randomUUID(), '', TONES[room.participants.length % TONES.length]) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const provider = providers.find(item => item.id === value.provider);
  const model = provider?.models.find(item => item.id === value.model);
  const set = <K extends keyof Participant>(key: K, next: Participant[K]) => setValue(item => ({ ...item, [key]: next }));
  const options = ['low', 'medium', 'high'].filter(level => model?.reasoning.includes(level));
  for (const level of model?.reasoning ?? []) if (!options.includes(level)) options.push(level);
  return <Modal title={person ? 'Edit participant' : 'Add participant'} subtitle={room.name} onClose={onClose} wide>
    <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try { await onSave(value); onClose(); } catch (issue) { setError(toError(issue)); } finally { setBusy(false); }
    }}>
      <div className="modal-body fields participant-fields">
        {!person && (presets.length > 0 || rooms.some(item => item.id !== room.id && item.participants.length > 0)) &&
          <label>Reuse a participant<select defaultValue="" onChange={event => {
            const item = [...presets, ...rooms.filter(item => item.id !== room.id).flatMap(item => item.participants)].find(person => person.id === event.target.value);
            if (item) setValue({ ...item, id: value.id });
          }}><option value="">Start with new settings</option>
            {presets.length > 0 && <optgroup label="Presets">{presets.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</optgroup>}
            {rooms.filter(item => item.id !== room.id && item.participants.length > 0).map(item => <optgroup key={item.id} label={item.name}>
              {item.participants.map(person => <option value={person.id} key={person.id}>{person.name}</option>)}
            </optgroup>)}
          </select></label>}
        <div className="profile-edit">
          <ParticipantAvatar person={value}/>
          <div className="tones" aria-label="Avatar color">{TONES.map(tone => <button aria-label={tone} aria-pressed={value.tone === tone} key={tone} type="button" className={'tone-' + tone}
            onClick={() => set('tone', tone)}>{value.tone === tone && <Check size={13}/>}</button>)}</div>
          <label className="upload-link">Upload avatar<input type="file" accept="image/png,image/jpeg,image/webp" onChange={event => {
            const file = event.target.files?.[0];
            if (!file) return;
            if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 130000) { setError('Choose a PNG, JPEG or WebP under 130 KB.'); return; }
            const reader = new FileReader(); reader.onload = () => set('avatar', String(reader.result));
            reader.onerror = () => setError('Could not read this avatar.'); reader.readAsDataURL(file);
          }}/></label>
          {value.avatar && <IconButton label="Remove avatar" onClick={() => set('avatar', '')}><Trash2 size={16}/></IconButton>}
        </div>
        <div className="field-grid">
          <label>Display name<input required maxLength={80} placeholder="e.g. Atlas" value={value.name} onChange={e => set('name', e.target.value)}/></label>
          <label>Role<input maxLength={100} value={value.role} onChange={e => set('role', e.target.value)}/></label>
          <label>Provider<select value={value.provider} onChange={e => {
            const id = e.target.value as ProviderId;
            const model = providers.find(item => item.id === id)?.models[0];
            setValue({ ...value, provider: id, model: model?.id ?? '', reasoning: model?.reasoning[0] ?? '' });
          }}>{PROVIDERS.map(id => <option value={id} key={id}>{PROVIDER_NAMES[id]}</option>)}</select></label>
          <label>Model<select value={value.model} onChange={e => setValue({ ...value, model: e.target.value, reasoning: '' })}>
            <option value="">Provider catalog default</option>
            {value.model && !model && <option value={value.model}>{value.model} (unavailable)</option>}
            {provider?.models.map(item => <option value={item.id} key={item.id}>{item.id}</option>)}
          </select></label>
          <label>Reasoning<select value={value.reasoning} onChange={e => set('reasoning', e.target.value)}>
            <option value="">Provider default</option>
            {value.reasoning && !options.includes(value.reasoning) && <option value={value.reasoning}>{value.reasoning} (unavailable)</option>}
            {options.map(item => <option key={item}>{item}</option>)}
          </select></label>
          <label>Response language<input maxLength={60} placeholder="Match the user" value={value.language} onChange={e => set('language', e.target.value)}/></label>
          <label>Priority<input type="number" min={-20} max={20} required value={value.priority} onChange={e => set('priority', numberValue(e.target.value, 0))}/></label>
          <label>Calls per turn<input type="number" min={0} max={8} required value={value.limit} onChange={e => set('limit', numberValue(e.target.value, 0))}/></label>
          <label>Answer length (characters)<input type="number" min={100} max={8000} required value={value.length} onChange={e => set('length', numberValue(e.target.value, 100))}/></label>
        </div>
        {provider && !provider.ready && <p className="form-note">{provider.message}</p>}
        <div className="check-grid">
          <label><input type="checkbox" checked={value.autoSpeak} onChange={e => set('autoSpeak', e.target.checked)}/> Speak automatically</label>
          <label><input type="checkbox" checked={value.autoRoute} onChange={e => set('autoRoute', e.target.checked)}/> Use AutoRouter</label>
          <label><input type="checkbox" checked={value.pinModel} onChange={e => set('pinModel', e.target.checked)}/> Pin model</label>
          <label><input type="checkbox" checked={value.pinReasoning} onChange={e => set('pinReasoning', e.target.checked)}/> Pin reasoning</label>
        </div>
        <details className="advanced-fields"><summary>Personality & instructions</summary><div className="fields">
          <label>Personality and response style<textarea rows={2} maxLength={600} value={value.personality} onChange={e => set('personality', e.target.value)}/></label>
          <label>Participant instructions<textarea rows={3} maxLength={4000} value={value.prompt} onChange={e => set('prompt', e.target.value)}/></label>
        </div></details>
        {presets.length > 0 && <details><summary>Manage presets</summary><div className="preset-list">{presets.map(item => <div key={item.id}>
          <ParticipantAvatar person={item} small/> {item.name}
          <IconButton label={'Delete preset ' + item.name} onClick={() => void onRemovePreset(item.id).catch(report)}><Trash2 size={15}/></IconButton>
        </div>)}</div></details>}
        <ErrorLine error={error}/>
      </div>
      <div className="modal-footer">
        <>{onRemove && <button type="button" className="button danger-text" onClick={() => { if (window.confirm('Remove ' + value.name + ' from this room?')) void onRemove().catch(report); }}>Remove</button>}</>
        <button type="button" className="button" disabled={!value.name.trim()} onClick={() => void onPreset(value).catch(report)}>Save as preset</button>
        <button className="button primary" disabled={busy}>{person ? 'Save changes' : 'Add participant'}</button>
      </div>
    </form>
  </Modal>;
}

export function RoomEditor({ room, onClose, onSave }: { room?: Room; onClose: () => void; onSave: (value: { name: string; purpose: string }) => Promise<void> }) {
  const [name, setName] = useState(room?.name ?? '');
  const [purpose, setPurpose] = useState(room?.purpose ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Modal title={room ? 'Edit room' : 'New room'} onClose={onClose}><form onSubmit={async event => {
    event.preventDefault(); setBusy(true);
    try { await onSave({ name, purpose }); onClose(); } catch (issue) { setError(toError(issue)); } finally { setBusy(false); }
  }}>
    <div className="modal-body fields">
      <label>Room name<input autoFocus placeholder="e.g. Research notes" value={name} maxLength={80} required onChange={e => setName(e.target.value)}/></label>
      <label>Room purpose<textarea rows={3} maxLength={3000} value={purpose} onChange={e => setPurpose(e.target.value)} placeholder="What should participants work on together?"/></label>
      <ErrorLine error={error}/>
    </div>
    <div className="modal-footer"><button type="button" className="button" onClick={onClose}>Cancel</button><button className="button primary" disabled={busy}>{room ? 'Save changes' : 'Create room'}</button></div>
  </form></Modal>;
}

export function LimitsEditor({ room, onClose, onSave }: { room: Room; onClose: () => void; onSave: (room: Room) => Promise<void> }) {
  const [value, setValue] = useState(room);
  const [error, setError] = useState('');
  const fields: [keyof Omit<Limits, 'continuous'>, string, number, number, number?][] = [
    ['calls', 'Calls per message', 1, 16], ['rounds', 'Discussion rounds', 1, 6], ['parallel', 'Parallel calls', 1, 4],
    ['timeout', 'Timeout (seconds)', 2, 180], ['retries', 'Automatic retries', 0, 1], ['context', 'Context (characters)', 2000, 64000],
  ];
  return <Modal title="Conversation controls" subtitle="Set the speaking order and call limits for this room." onClose={onClose}>
    <form onSubmit={async event => { event.preventDefault(); try { await onSave(value); onClose(); } catch (issue) { setError(toError(issue)); } }}>
      <div className="modal-body fields">
        <label>Conversation mode<select value={value.mode} onChange={e => setValue({ ...value, mode: e.target.value as Room['mode'] })}>
          {MODES.map(mode => <option key={mode}>{mode}</option>)}
        </select></label><p className="form-note">{MODE_HELP[value.mode]}</p>
        <div className="field-grid">{fields.map(([key, label, min, max]) => <label key={key}>{label}<input type="number" min={min} max={max} required
          value={value.limits[key]} onChange={e => setValue({ ...value, limits: { ...value.limits, [key]: numberValue(e.target.value, min) } })}/></label>)}</div>
        <div className="check-grid">
          <label><input type="checkbox" checked={value.parallel} onChange={e => setValue({ ...value, parallel: e.target.checked })}/> Parallel Group Chat / Manual turns</label>
          <label><input type="checkbox" checked={value.limits.continuous} onChange={e => setValue({ ...value, limits: { ...value.limits, continuous: e.target.checked } })}/> Automatic Discussion / Debate follow-ups</label>
        </div>
        <p className="form-note">Each model call, including routing and retries, uses the room budget. Per-participant limits also include retries.</p>
        <ErrorLine error={error}/>
      </div>
      <div className="modal-footer"><button className="button primary">Save controls</button></div>
    </form>
  </Modal>;
}

function ProviderEditor({ provider, update, onCheck }: { provider: ProviderInfo; update: (settings: ProviderSettings) => Promise<void>; onCheck: () => Promise<void> }) {
  const [values, setValues] = useState(provider.settings);
  const [models, setModels] = useState(provider.settings.models.map(item => item.id + ' ' + item.tier + (item.contextTokens ? ' ' + item.contextTokens : '')).join('\n'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(task: () => Promise<void>) {
    setBusy(true); setError('');
    try { await task(); } catch (issue) { setError(toError(issue)); } finally { setBusy(false); }
  }
  return <form className="provider-editor fields" onSubmit={e => {
    e.preventDefault();
    void run(async () => {
      const catalog: Model[] = models.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
        const [id, tier = 'standard', tokens, extra] = line.split(/\s+/);
        const contextTokens = tokens ? Number(tokens) : undefined;
        if (!['light', 'standard', 'advanced'].includes(tier) || extra || contextTokens !== undefined &&
            (!Number.isSafeInteger(contextTokens) || contextTokens < 512 || contextTokens > 10_000_000)) {
          throw new Error('Enter a model ID, optional tier, and optional context size in tokens on each line.');
        }
        return { id, tier: tier as Model['tier'], reasoning: [], contextTokens };
      });
      await update({ ...values, models: provider.id === 'mock' ? provider.settings.models : catalog });
    });
  }}>
    <div className="provider-heading"><div><h3>{provider.name}</h3><p>{provider.method}</p></div>
      <span className={'status-text ' + (provider.ready ? 'good' : '')}><i/>{provider.ready ? (provider.id === 'mock' ? 'Demo ready' : 'Ready') : 'Unavailable'}</span></div>
    <p className="form-note">{provider.message}</p>
    <dl className="spec-list">
      <div><dt>Authentication</dt><dd>{provider.auth === 'none' ? 'Not required' : provider.auth}</dd></div>
      {provider.id === 'codex' && <div><dt>Executable</dt><dd>{provider.executable === undefined ? 'Not checked' : provider.executable ? 'Available' : 'Unavailable'}</dd></div>}
      <div><dt>Streaming</dt><dd>{provider.streaming ? 'Supported' : 'Unavailable'}</dd></div>
      <div><dt>Attachments</dt><dd>{provider.files}{provider.images ? ' and compatible image models' : ' only'}</dd></div>
      <div><dt>Usage</dt><dd>{provider.remaining?.primaryUsedPercent !== undefined ? provider.remaining.primaryUsedPercent + '% used in primary window' : provider.limits}</dd></div>
    </dl>
    {provider.id === 'mock' ? <label>Simulate a provider response<select value={values.scenario} onChange={e => setValues({ ...values, scenario: e.target.value as ProviderSettings['scenario'] })}>
      {FAILURES.map(item => <option key={item} value={item}>{item === 'none' ? 'Normal streaming' : item}</option>)}
    </select></label> : <>
      <div className="check-grid">
        <label><input type="checkbox" checked={values.enabled} onChange={e => setValues({ ...values, enabled: e.target.checked })}/> Enable provider</label>
        <label><input type="checkbox" checked={values.consent} onChange={e => setValues({ ...values, consent: e.target.checked })}/> I meet the provider’s eligibility rules and authorize its usage{!['codex', 'ollama'].includes(provider.id) ? ' and applicable charges' : ''}.</label>
      </div>
      {provider.id !== 'codex' && <label>Base URL<input value={values.endpoint} maxLength={300} placeholder="Use the provider default" onChange={e => setValues({ ...values, endpoint: e.target.value })}/></label>}
      {provider.id === 'codex' && <p className="form-note">Sign in with the official CLI. To change the executable path, set <code>AGORA_CODEX_BIN</code> on your server.</p>}
      <label>Model tiers<textarea rows={2} value={models} onChange={e => setModels(e.target.value)} placeholder="One model ID, tier and context size per line"/></label>
      <p className="form-note">Use a catalog model ID followed by light, standard or advanced. Add its context size in tokens if known. Set secrets in the server environment.</p>
    </>}
    <details><summary>Model catalog ({provider.models.length})</summary>
      <ul className="model-list">{provider.models.map(model => <li key={model.id}><code>{model.id}</code> · {model.tier}{model.reasoning.length ? ' · ' + model.reasoning.join(', ') : ''}{model.contextTokens ? ' · ' + model.contextTokens.toLocaleString() + ' context tokens' : ''}</li>)}</ul>
      {!provider.models.length && <p className="form-note">No models discovered.</p>}
    </details>
    <ErrorLine error={error}/>
    <div className="provider-actions"><button className="button" type="button" disabled={busy} onClick={() => void run(onCheck)}><RefreshCw size={15}/> Test connection</button>
      <button className="button primary" disabled={busy}>Save provider</button></div>
  </form>;
}

export function ProviderPanel({ providers, onClose, update, check }: {
  providers: ProviderInfo[]; onClose: () => void; update: (id: ProviderId, settings: ProviderSettings) => Promise<void>; check: (id: ProviderId) => Promise<void>;
}) {
  const [id, setId] = useState<ProviderId>('mock');
  const provider = providers.find(item => item.id === id);
  return <Modal title="Providers" subtitle="Manage local, subscription, and API connections." onClose={onClose} wide>
    <div className="provider-panel">
      <div className="provider-nav" aria-label="Provider list">{PROVIDERS.map(item => <button type="button" key={item} aria-pressed={item === id} onClick={() => setId(item)}>
        <span>{PROVIDER_NAMES[item]}</span><ChevronRight size={14}/></button>)}</div>
      {provider ? <ProviderEditor key={id} provider={provider} update={settings => update(id, settings)} onCheck={() => check(id)}/>
        : <p className="provider-editor form-note">Loading provider settings…</p>}
    </div>
  </Modal>;
}

export function UsagePanel({ room, onClose, report }: { room?: Room; onClose: () => void; report: Report }) {
  const [entries, setEntries] = useState<Usage[]>([]);
  const [filter, setFilter] = useState<ProviderId | ''>('');
  const [all, setAll] = useState(!room);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => void api<Usage[]>('/usage' + (!all && room ? '?room=' + room.id : '')).then(data => {
      if (live) { setEntries(data); setLoaded(true); }
    }, error => { if (live) { setLoaded(true); report(error); } });
    load();
    const timer = setInterval(load, 1800);
    return () => { live = false; clearInterval(timer); };
  }, [room?.id, all]);
  const visible = entries.filter(item => !filter || item.provider === filter);
  const totals = visible.reduce((acc, item) => ({
    input: acc.input + (item.inputTokens ?? 0), output: acc.output + (item.outputTokens ?? 0),
    known: acc.known + (item.inputTokens !== undefined && item.outputTokens !== undefined ? 1 : 0),
  }), { input: 0, output: 0, known: 0 });
  return <Modal title="Usage & routing" subtitle="Model calls, routing decisions and reported tokens." onClose={onClose} wide>
    <div className="modal-body">
      <div className="usage-filters"><label>Provider<select value={filter} onChange={e => setFilter(e.target.value as ProviderId | '')}>
        <option value="">All providers</option>{PROVIDERS.map(item => <option value={item} key={item}>{PROVIDER_NAMES[item]}</option>)}</select></label>
        {room && <label className="check-label"><input type="checkbox" checked={all} onChange={e => { setAll(e.target.checked); setLoaded(false); }}/> All rooms</label>}</div>
      <div className="usage-summary"><div><strong>{visible.length}</strong><span>Recorded calls</span></div>
        <div><strong>{totals.known ? (totals.input + totals.output).toLocaleString() : '—'}</strong><span>Reported tokens · {totals.known} calls</span></div></div>
      {visible.length ? <ul className="usage-list">{visible.map(item => <li key={item.id}>
        <Activity size={17}/><div><strong>{item.participant} · {item.model || item.provider}</strong>
          <small>{item.kind === 'router' ? 'Router · ' : ''}{item.reasoning ? item.reasoning + ' · ' : ''}{item.reason}</small>
          {item.error && <small className="danger-text">{item.error}</small>}</div>
        <span>{item.outcome}</span></li>)}</ul> : <p className="form-note">{loaded ? 'No calls recorded for this selection.' : 'Loading calls…'}</p>}
    </div>
  </Modal>;
}

export function SettingsPanel({ prefs, providers, onClose, onSave, onImport, stopAll }: {
  prefs: Preferences; providers: ProviderInfo[]; onClose: () => void; onSave: (prefs: Preferences) => Promise<void>;
  onImport: (file: File, replace: boolean) => Promise<void>; stopAll: () => void;
}) {
  const [value, setValue] = useState(prefs);
  const [replace, setReplace] = useState(false);
  const [file, setFile] = useState<File>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const models = providers.find(item => item.id === value.routerProvider)?.models.filter(model => model.tier === 'light') ?? [];
  return <Modal title="Workspace settings" onClose={onClose}>
    <div className="modal-body fields">
      <label>Appearance<select value={value.theme} onChange={e => setValue({ ...value, theme: e.target.value as Preferences['theme'] })}>
        <option value="light">Light</option><option value="dark">Dark</option><option value="system">System</option>
      </select></label>
      <label>AutoRouter assessment<select value={value.router} onChange={e => setValue({ ...value, router: e.target.value as Preferences['router'] })}>
        <option value="rules">Rules only</option><option value="model">Optional lightweight model</option>
      </select></label>
      {value.router === 'model' && <div className="field-grid">
        <label>Classifier provider<select value={value.routerProvider} onChange={e => setValue({ ...value, routerProvider: e.target.value as ProviderId, routerModel: '' })}>
          {PROVIDERS.map(id => <option key={id} value={id}>{PROVIDER_NAMES[id]}</option>)}</select></label>
        <label>Lightweight model<select value={value.routerModel} onChange={e => setValue({ ...value, routerModel: e.target.value })}>
          <option value="">First light model</option>{models.map(model => <option key={model.id}>{model.id}</option>)}</select></label>
        <p className="form-note">Uses at most one additional call inside the room budget. Paid providers use their saved authorization.</p>
      </div>}
      <label className="check-label"><input type="checkbox" checked={value.promote} onChange={e => setValue({ ...value, promote: e.target.checked })}/> Allow AutoRouter to use higher model tiers</label>
      <hr/>
      <h3>Data & activity</h3>
      <a className="button attachment-download" href="/api/backup?format=tar" download="agora-backup.tar">
        <ArrowDownToLine size={16} aria-hidden="true"/> Download full backup</a>
      <label className="file-input-label"><FileUp size={16} aria-hidden="true"/> Import Agora backup<input type="file" accept=".json,.tar,application/json,application/x-tar" onChange={e => setFile(e.target.files?.[0])}/></label>
      {file && <>
        <label className="check-label"><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)}/> Replace all workspace data</label>
        <button className="button" disabled={busy} onClick={async () => {
          if (replace && !window.confirm('Replace all workspace rooms and settings with this backup?')) return;
          setBusy(true); setError('');
          try { await onImport(file, replace); onClose(); } catch (issue) { setError(toError(issue)); } finally { setBusy(false); }
        }}><Plus size={16}/> {replace ? 'Restore backup' : 'Import room copies'}</button>
      </>}
      <button className="button" onClick={stopAll}>Stop all generation</button>
      <ErrorLine error={error}/>
    </div>
    <div className="modal-footer"><button className="button primary" onClick={() => void onSave(value).then(onClose, issue => setError(toError(issue)))}>Save settings</button></div>
  </Modal>;
}
