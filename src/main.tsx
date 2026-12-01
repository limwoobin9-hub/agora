import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, ArrowDownToLine, ArrowDown, ArrowLeft, ArrowUpRight, Check, ChevronDown, ChevronRight, CircleAlert,
  CircleHelp, Copy, Ellipsis, GitBranch, Hash, ListOrdered, Menu, MessageSquare, Moon, PanelLeftClose,
  PanelRight, PanelRightClose, Pause, Pencil, Play, Plug, Plus, Reply, RotateCcw, Search, Settings2, SkipForward, SlidersHorizontal,
  Sparkles, Star, Sun, Trash2, UsersRound, X, Zap,
} from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { Composer } from './composer.tsx';
import { DEFAULT_PREFS, MODE_HELP, MODES } from './domain.ts';
import type { Message, Mode, Participant, Preferences, ProviderId, ProviderInfo, ProviderSettings, Room, SendRequest } from './domain.ts';
import { EditParticipant, LimitsEditor, ProviderPanel, RoomEditor, SettingsPanel, UsagePanel } from './panels.tsx';
import { AgoraMark, api, Avatar, download, IconButton, Markdown, messageTime, Modal, ParticipantAvatar } from './ui.tsx';
import { MAX_INLINE_IMAGE_BYTES } from './attachments.ts';
import { attachmentRoute } from './uploads.ts';
import './style.css';

type Active = { roomId: string; calls: number };
type State = { rooms: Room[]; preferences: Preferences; presets: Participant[]; activeRoom: string; active: Active[] };
type Screen = 'create' | 'edit-room' | 'participant' | 'providers' | 'settings' | 'usage' | 'limits' | 'search' | 'edit-message' | 'delete-room' | 'delete-message';
type Result = { roomId: string; messageId?: string; name: string; excerpt: string };
const byUpdated = (a: Room, b: Room) => b.updatedAt.localeCompare(a.updatedAt);
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

function Options({ label, children }: { label: string; children: ReactNode }) {
  return <details className="options" onKeyDown={e => {
    if (e.key === 'Escape') { e.currentTarget.open = false; e.currentTarget.querySelector('summary')?.focus(); }
  }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
    <summary className="icon-button" aria-label={label} title={label}><Ellipsis size={19}/></summary>
    <div className="popover action-menu" onClick={event => {
      if ((event.target as HTMLElement).closest('button')) event.currentTarget.closest('details')!.open = false;
    }}>{children}</div>
  </details>;
}
function DateDivider({ at }: { at: string }) {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  const label = today ? 'Today' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
  return <div className="date-divider"><span/><time dateTime={at}>{label}</time><span/></div>;
}
function MessageRow({ message, previous, target, jump, onReply, onEdit, onDelete, onBranch, onRegenerate, onSkip, selected }: {
  message: Message; previous?: Message; target?: Message; jump: (id: string) => void; onReply: () => void; onEdit: () => void;
  onDelete: () => void; onBranch: () => void; onRegenerate: () => void; onSkip: () => void; selected: boolean;
}) {
  const user = message.authorId === 'you';
  const newDay = !previous || new Date(message.createdAt).toDateString() !== new Date(previous.createdAt).toDateString();
  return <>
    {newDay && <DateDivider at={message.createdAt}/>}
    <article className={'message-row' + (selected ? ' message-selected' : '')} id={'message-' + message.id} aria-label={message.name + ' message'}>
      <Avatar name={message.name} tone={message.tone} avatar={message.avatar}/>
      <div className="message-body">
        <div className="message-meta"><strong>{message.name}</strong>
          {message.provider && <span className={'message-provider ' + (message.provider === 'mock' ? 'demo-label' : '')}>{message.provider === 'mock' ? 'MOCK' : message.provider}</span>}
          <time dateTime={message.createdAt}>{messageTime(message)}</time>{message.edited && <span className="edited-label">edited</span>}
          {message.phase && !['Respond', 'Discuss'].includes(message.phase) && <span className="edited-label">{message.phase}</span>}
          {message.model && <details className="message-details"><summary aria-label={'Model details for ' + message.name}>{message.model}{message.reasoning && ' · ' + message.reasoning}</summary>
            <p>{message.route ?? 'Participant settings'}</p></details>}
        </div>
        {target && (user || target.authorId !== 'you') && <button className="reply-preview" onClick={() => jump(target.id)}>
          <Reply size={13}/><b>{target.name}</b><span>{target.text.replace(/[*_`#]/g, '') || target.attachments.map(file => file.name).join(', ')}</span>
        </button>}
        {message.text && <Markdown text={message.text}/>}
        {message.attachments.length > 0 && <div className="message-files">{message.attachments.map((file, index) => {
          const path = file.id ? '/api' + attachmentRoute(message.roomId, file.id) : undefined;
          const image = file.image ?? (path && file.mime.startsWith('image/') && file.size <= MAX_INLINE_IMAGE_BYTES ? path + '?inline=true' : undefined);
          return <div key={file.id ?? index}>
            {image ? (path ? <a href={path} download={file.name} aria-label={'Download ' + file.name}><img src={image} alt={file.name} loading="lazy"/></a>
              : <img src={image} alt={file.name} loading="lazy"/>)
              : path ? <a className="button attachment-download" href={path} download={file.name}>
                <ArrowDownToLine size={13} aria-hidden="true"/> <span>{file.name}{file.partial && ' · partial text'}</span>
              </a> : <button className="button" onClick={() => download(file.name + (file.partial && file.mime === 'application/pdf' ? '.txt' : ''), file.text ?? '', 'text/plain')}>
                <ArrowDownToLine size={13} aria-hidden="true"/> {file.name}{file.partial && ' · extract'}
              </button>}
          </div>;
        })}</div>}
        {message.status === 'streaming' && <span className="typing" role="status"><i/><i/><i/><span>{message.text ? 'Streaming' : 'Thinking'}</span></span>}
        {message.error && <div className={'message-error ' + (message.status === 'failed' ? 'danger-text' : '')}><CircleAlert size={14}/> {message.error}</div>}
      </div>
      <div className="message-actions">
        <IconButton label={'Reply to ' + message.name} onClick={onReply}><Reply size={16}/></IconButton>
        <Options label={'Actions for ' + message.name + ' message'}>
          <button className="mobile-reply" onClick={onReply}><Reply/> Reply</button>
          {user && <button onClick={onEdit}><Pencil/> Edit message</button>}
          {!user && message.status !== 'streaming' && <button onClick={onRegenerate}><RotateCcw/> Regenerate reply</button>}
          {message.status === 'streaming' && <button onClick={onSkip}><SkipForward/> Skip this answer</button>}
          <button onClick={onBranch}><GitBranch/> Branch from here</button>
          {message.text && <button onClick={() => void navigator.clipboard.writeText(message.text).catch(() => download('message.md', message.text, 'text/markdown'))}><Copy/> Copy text</button>}
          {message.status !== 'streaming' && <button className="danger-text" onClick={onDelete}><Trash2/> Delete message</button>}
        </Options>
      </div>
    </article>
  </>;
}
function SearchDialog({ onClose, onPick, rooms }: { onClose: () => void; onPick: (id: string, message?: string) => void; rooms: Room[] }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!query.trim()) { setResults([]); setError(''); return; }
    let alive = true;
    setError('');
    const timeout = setTimeout(() => void api<Result[]>('/search?q=' + encodeURIComponent(query)).then(
      found => { if (alive) setResults(found); }, issue => { if (alive) setError(errorMessage(issue)); },
    ), 150);
    return () => { alive = false; clearTimeout(timeout); };
  }, [query]);
  const visible = query.trim() ? results : rooms.slice(0, 6).map(room => ({ roomId: room.id, name: room.name, excerpt: room.purpose } satisfies Result));
  return <Modal title="Search Agora" onClose={onClose} wide><div className="modal-body">
    <label className="search-input"><Search size={19}/><input autoFocus aria-label="Search rooms and messages" placeholder="Find a room or a message…" value={query}
      onChange={e => setQuery(e.target.value)} onKeyDown={e => {
        const first: Result | undefined = visible[0];
        if (e.key === 'Enter' && first) { onPick(first.roomId, first.messageId); onClose(); }
      }}/></label>
    <div className="search-results">{error && <p role="alert" className="danger-text">{error}</p>}
      {!error && !visible.length && <p className="form-note">{query.trim() ? 'No matching rooms or messages.' : 'No rooms yet.'}</p>}
      {(visible as Result[]).map((result, index) => <button key={result.roomId + (result.messageId ?? index)} type="button" onClick={() => { onPick(result.roomId, result.messageId); onClose(); }}>
        {result.messageId ? <MessageSquare size={17}/> : <Hash size={17}/>}<span><strong>{result.name}</strong>{result.excerpt && <small>{result.excerpt}</small>}</span><ArrowUpRight size={15}/>
      </button>)}</div>
  </div></Modal>;
}
function EditMessage({ message, onSave, onClose }: { message: Message; onSave: (text: string) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState(message.text);
  const [error, setError] = useState('');
  return <Modal title="Edit message" onClose={onClose}><form onSubmit={e => {
    e.preventDefault(); void onSave(text).then(onClose, issue => setError(errorMessage(issue)));
  }}><div className="modal-body fields"><label>Message<textarea autoFocus rows={5} value={text} maxLength={16000} onChange={e => setText(e.target.value)}/></label>
    {error && <p role="alert" className="danger-text">{error}</p>}</div><div className="modal-footer"><button className="button primary">Save message</button></div></form></Modal>;
}

function App() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [roomId, setRoomId] = useState('');
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFS);
  const prefsRef = useRef(prefs);
  const [presets, setPresets] = useState<Participant[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [fetchedRoom, setFetchedRoom] = useState('');
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [active, setActive] = useState<Active[]>([]);
  const [screen, setScreen] = useState<Screen>();
  const [person, setPerson] = useState<Participant>();
  const [focusedMessage, setFocusedMessage] = useState<Message>();
  const [reply, setReply] = useState<Message>();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [session, setSession] = useState(false);
  const [favorites, setFavorites] = useState(true);
  const [allRooms, setAllRooms] = useState(true);
  const [narrowPane, setNarrowPane] = useState<'left' | 'right'>();
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 1000px)').matches);
  const [theme, setTheme] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const [selected, setSelected] = useState('');
  const [away, setAway] = useState(false);
  const roomRef = useRef('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollLock = useRef(false);
  const pendingJump = useRef('');
  const immediate = useRef(false);
  const room = rooms.find(item => item.id === roomId);
  const running = active.find(job => job.roomId === roomId);
  const current = messages.filter(message => message.roomId === roomId);
  const streaming = current.filter(item => item.status === 'streaming');
  const dismiss = () => setScreen(undefined);
  const report = (error: unknown) => setNotice({ text: errorMessage(error), error: true });
  const inform = (text: string) => setNotice({ text, error: false });
  const perform = (task: () => Promise<unknown>) => { void task().catch(report); };
  const upsert = (message: Message) => setMessages(previous => previous.some(item => item.id === message.id)
    ? previous.map(item => item.id === message.id ? message : item)
    : [...previous, message].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  function navigate(id: string, message?: string, visit = true) {
    if (id === roomRef.current && message) { jump(message); setNarrowPane(undefined); return; }
    pendingJump.current = message ?? '';
    immediate.current = true;
    scrollLock.current = false;
    setAway(false); setSelected(''); setReply(undefined); setNarrowPane(undefined);
    roomRef.current = id;
    setMessages([]); setRoomId(id);
    if (id && visit) perform(() => api('/rooms/' + id + '/visit', 'POST'));
  }
  async function refresh(reset = false) {
    const state = await api<State>('/state');
    setRooms(state.rooms); setPrefs(state.preferences); prefsRef.current = state.preferences;
    setPresets(state.presets); setActive(state.active);
    if (reset || !state.rooms.some(item => item.id === roomRef.current)) {
      const id = state.rooms.find(item => item.id === state.activeRoom)?.id ?? state.rooms[0]?.id ?? '';
      if (id !== roomRef.current) navigate(id, undefined, false);
    }
    return state;
  }
  const refreshProviders = () => api<ProviderInfo[]>('/providers').then(setProviders);
  const load = () => {
    setLoading(true); setFailed(false);
    void refresh(true).catch(error => { setFailed(true); report(error); }).finally(() => setLoading(false));
    perform(refreshProviders);
  };
  useEffect(load, []);
  useEffect(() => {
    const media = matchMedia('(max-width: 1000px)');
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const resize = () => setNarrow(media.matches);
    const recolor = () => setTheme(scheme.matches ? 'dark' : 'light');
    media.addEventListener('change', resize); scheme.addEventListener('change', recolor);
    return () => { media.removeEventListener('change', resize); scheme.removeEventListener('change', recolor); };
  }, []);
  useEffect(() => {
    if (!roomId) return;
    let live = true;
    void api<{ messages: Message[] }>('/rooms/' + roomId).then(data => {
      if (!live) return;
      setFetchedRoom(roomId);
      setMessages(previous => {
        const combined = new Map(data.messages.map(message => [message.id, message]));
        for (const message of previous) if (message.roomId === roomId) combined.set(message.id, message);
        return Array.from(combined.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      });
    }, error => { if (live) { setFetchedRoom(roomId); report(error); } });
    return () => { live = false; };
  }, [roomId]);
  useEffect(() => {
    const stream = new EventSource('/api/events');
    let firstConnection = true;
    stream.onopen = () => {
      if (firstConnection) { firstConnection = false; return; }
      const id = roomRef.current;
      if (id) void api<{ messages: Message[] }>('/rooms/' + id).then(data => {
        if (roomRef.current === id) setMessages(data.messages);
      }).catch(report);
    };
    stream.addEventListener('message', event => {
      const item = JSON.parse(event.data) as Message;
      if (item.roomId === roomRef.current) upsert(item);
    });
    stream.addEventListener('active', event => setActive(JSON.parse(event.data)));
    stream.addEventListener('notice', event => {
      const data = JSON.parse(event.data);
      if (data.roomId === roomRef.current) inform(data.message);
    });
    return () => stream.close();
  }, []);
  useEffect(() => {
    const currentTheme = prefs.theme === 'system' ? theme : prefs.theme;
    document.documentElement.dataset.theme = currentTheme;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', currentTheme === 'dark' ? '#1a211d' : '#fdfdfb');
  }, [prefs.theme, theme]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), notice.error ? 6500 : 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const shortcuts = (event: KeyboardEvent) => {
      if (event.isComposing || !(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === 'k') { event.preventDefault(); setScreen('search'); }
      if (event.key === '/' && !document.querySelector('dialog[open]')) { event.preventDefault(); inputRef.current?.focus(); }
    };
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, []);
  useEffect(() => {
    if (!narrow || !narrowPane) return;
    const activeElement = document.activeElement;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setNarrowPane(undefined); };
    window.addEventListener('keydown', close);
    document.querySelector<HTMLElement>((narrowPane === 'left' ? '.left-panel' : '.right-panel') + ' .icon-button')?.focus();
    return () => {
      window.removeEventListener('keydown', close);
      if (activeElement instanceof HTMLElement && !document.querySelector('dialog[open]')) activeElement.focus();
    };
  }, [narrow, narrowPane]);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (pendingJump.current) {
      if (document.getElementById('message-' + pendingJump.current)) {
        jump(pendingJump.current);
        pendingJump.current = '';
      }
      return;
    }
    if (!scrollLock.current && (!immediate.current || running)) list.scrollTop = list.scrollHeight;
    immediate.current = false;
  }, [messages, roomId, !!running]);
  function jump(id: string) {
    const item = document.getElementById('message-' + id);
    if (!item) return;
    scrollLock.current = true;
    item.scrollIntoView({ block: 'center' });
    setSelected(id);
  }
  async function savePrefs(next: Preferences) {
    setPrefs(next); prefsRef.current = next;
    await api('/preferences', 'PUT', next);
  }
  async function saveRoom(next: Room) {
    const stored = await api<Room>('/rooms/' + next.id, 'PUT', next);
    setRooms(previous => previous.map(item => item.id === stored.id ? stored : item).sort(byUpdated));
  }
  async function clone(message?: string) {
    if (!room) return;
    const next = await api<Room>('/rooms/' + room.id + '/duplicate', 'POST', { message });
    setRooms(previous => [next, ...previous]); navigate(next.id);
  }
  async function exportRoom(format: 'md' | 'json') {
    if (!room) return;
    const response = await fetch('/api/rooms/' + room.id + '/export?format=' + format);
    if (!response.ok) throw new Error('Room export failed.');
    download(room.name.replace(/[^\p{L}\p{N} -]/gu, '').trim() + '.' + format, await response.text(), format === 'md' ? 'text/markdown' : 'application/json');
  }
  function togglePane(side: 'left' | 'right') {
    const key = side === 'left' ? 'hideLeft' : 'hideRight';
    if (narrow) { setNarrowPane(narrowPane === side ? undefined : side); return; }
    perform(() => savePrefs({ ...prefsRef.current, [key]: !prefsRef.current[key] }));
  }
  function resizePane(side: 'left' | 'right', value: number) {
    const next = { ...prefsRef.current, [side]: Math.min(side === 'left' ? 420 : 460, Math.max(side === 'left' ? 196 : 240, value)) };
    prefsRef.current = next;
    setPrefs(next);
  }
  function separator(side: 'left' | 'right') {
    const label = side === 'left' ? 'Room sidebar width' : 'Participant sidebar width';
    return <div className={'resize resize-' + side} role="separator" tabIndex={0} aria-label={label} aria-orientation="vertical" aria-valuenow={prefs[side]}
      aria-valuemin={side === 'left' ? 196 : 240} aria-valuemax={side === 'left' ? 420 : 460}
      onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault(); }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resizePane(side, side === 'left' ? e.clientX : innerWidth - e.clientX); }}
      onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) perform(() => savePrefs(prefsRef.current)); }}
      onKeyDown={e => { if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault(); resizePane(side, prefsRef.current[side] + (e.key === 'ArrowRight' ? 12 : -12) * (side === 'left' ? 1 : -1));
        perform(() => savePrefs(prefsRef.current));
      } }}/>;
  }
  function addParticipant(value?: Participant) { setPerson(value); setScreen('participant'); }
  function renderRoom(item: Room, pinned = false) {
    return <button key={item.id} className={'room-link' + (item.id === roomId ? ' current' : '')} aria-current={item.id === roomId ? 'page' : undefined}
      onClick={() => { if (item.id !== roomId) navigate(item.id); else setNarrowPane(undefined); }}>
      {item.branchedFrom ? <GitBranch size={16}/> : <Hash size={17}/>}<span>{item.name}</span>
      {pinned && <Star className="room-star" size={12}/>}
    </button>;
  }
  const leftVisible = !narrow && !prefs.hideLeft || narrow && narrowPane === 'left';
  const rightVisible = (!narrow && !prefs.hideRight || narrow && narrowPane === 'right') && !!room;
  const used = running?.calls ?? 0;
  return <div className="app" style={{ '--left-width': prefs.left + 'px', '--right-width': prefs.right + 'px' } as CSSProperties}>
    <a className="skip-link" href="#conversation">Skip to conversation</a>
    {narrowPane && narrow && <button className="screen-shade" aria-label="Close sidebar" onClick={() => setNarrowPane(undefined)}/>}
    {leftVisible && <aside className="left-panel" aria-label="Rooms and workspace">
      <div className="brand-row"><div className="brand"><span className="brand-icon"><AgoraMark/></span><span>Agora</span></div>
        <IconButton label="Collapse room sidebar" onClick={() => togglePane('left')}><PanelLeftClose size={17}/></IconButton></div>
      <div className="left-start">
        <button className="new-room" onClick={() => { setScreen('create'); setNarrowPane(undefined); }}><Plus size={17}/> New room</button>
        <button className="quick-search" onClick={() => setScreen('search')}><Search size={17}/> Search <kbd>Ctrl K</kbd></button>
      </div>
      <nav className="room-nav" aria-label="Chat rooms">
        <button className="section-label" onClick={() => setFavorites(!favorites)} aria-expanded={favorites}>
          {favorites ? <ChevronDown size={13}/> : <ChevronRight size={13}/>} Favorites</button>
        {favorites && <div className="room-links">{rooms.filter(item => item.favorite).map(item => renderRoom(item, true))}
          {!rooms.some(item => item.favorite) && <p className="nav-empty">No favorites yet</p>}</div>}
        <div className="section-row"><button className="section-label" onClick={() => setAllRooms(!allRooms)} aria-expanded={allRooms}>
          {allRooms ? <ChevronDown size={13}/> : <ChevronRight size={13}/>} Rooms</button>
          <IconButton label="Create room" onClick={() => setScreen('create')}><Plus size={15}/></IconButton></div>
        {allRooms && <div className="room-links">{rooms.filter(item => !item.favorite).slice().sort(byUpdated).map(item => renderRoom(item))}
          {!rooms.some(item => !item.favorite) && <p className="nav-empty">No other rooms</p>}</div>}
      </nav>
      <div className="left-bottom">
        <button onClick={() => { setScreen('providers'); perform(refreshProviders); }}><Plug size={17}/> Providers</button>
        <button onClick={() => setScreen('settings')}><Settings2 size={17}/> Settings</button>
        <div className="workspace-foot"><Avatar name="You" tone="sand" small/><span><strong>Personal workspace</strong><small><i/> {providers.some(item => item.id !== 'mock' && item.ready) ? 'Connections enabled' : 'Local demo'}</small></span>
          <IconButton label="Toggle color theme" onClick={() => perform(() => savePrefs({ ...prefs, theme: (prefs.theme === 'system' ? theme : prefs.theme) === 'dark' ? 'light' : 'dark' }))}>
            {(prefs.theme === 'system' ? theme : prefs.theme) === 'dark' ? <Sun size={17}/> : <Moon size={17}/>}</IconButton></div>
      </div>
      {!narrow && separator('left')}
    </aside>}
    <main className="conversation" id="conversation" tabIndex={-1} inert={narrow && !!narrowPane} aria-label={room ? room.name + ' conversation' : 'Agora'}>
      <header className="chat-header">
        <div className="header-leading">
          {(!leftVisible || narrow) && <IconButton label="Open room sidebar" onClick={() => togglePane('left')}><Menu size={20}/></IconButton>}
          <span className="room-symbol"><Hash size={22}/></span>
          <div className="room-heading"><h1>{room?.name ?? 'Agora'}</h1>
            <div>{room ? <><span>{room.participants.length + 1} {room.participants.length ? 'participants' : 'participant'}</span><i/> <span>{room.mode}</span></> : <span>Your group chat workspace</span>}</div>
          </div>
          {room && <IconButton label={room.favorite ? 'Remove from favorites' : 'Add to favorites'} className={room.favorite ? 'favorite-button' : ''}
            onClick={() => perform(() => saveRoom({ ...room, favorite: !room.favorite }))}><Star size={17}/></IconButton>}
        </div>
        <div className="header-tools">
          <IconButton label="Search messages" onClick={() => setScreen('search')}><Search size={18}/></IconButton>
          {room && <Options label="Room actions">
            <button onClick={() => setScreen('edit-room')}><Pencil/> Edit room</button>
            <button onClick={() => perform(() => clone())}><Copy/> Duplicate room</button>
            <button onClick={() => perform(() => exportRoom('md'))}><ArrowDownToLine/> Export Markdown</button>
            <button onClick={() => perform(() => exportRoom('json'))}><ArrowDownToLine/> Export JSON</button>
            {current.some(message => message.attachments.some(file => file.id)) && <button onClick={() => {
              const link = document.createElement('a');
              link.href = '/api/rooms/' + room.id + '/export?format=tar'; link.click();
            }}><ArrowDownToLine/> Export with attachments</button>}
            <button onClick={() => perform(() => saveRoom({ ...room, paused: !room.paused }))}>{room.paused ? <Play/> : <Pause/>}{room.paused ? 'Resume replies' : 'Pause replies'}</button>
            <button className="danger-text" onClick={() => setScreen('delete-room')}><Trash2/> Delete room</button>
          </Options>}
          {room && <><span className="header-divider"/><IconButton label={rightVisible ? 'Collapse participant sidebar' : 'Open participant sidebar'}
            onClick={() => togglePane('right')}>{rightVisible ? <PanelRightClose size={19}/> : <PanelRight size={19}/>}</IconButton></>}
        </div>
      </header>
      {room && <>
        <div className="message-scroll" ref={listRef} onScroll={e => {
          const node = e.currentTarget;
          const shifted = node.scrollHeight - node.scrollTop - node.clientHeight > 85;
          scrollLock.current = shifted; setAway(shifted);
        }}>
          <div className="message-list">
            {fetchedRoom !== roomId && !current.length ? <p className="room-loading" role="status">Loading conversation…</p> : !current.length ? <div className="empty-chat"><span className="empty-icon"><Hash size={30}/></span>
              <h2>{room.name}</h2><p>{room.purpose || 'Start the conversation with a question, an idea, or a file.'}</p>
              {!room.participants.length && <button className="button primary" onClick={() => addParticipant()}><Plus size={17}/> Add a participant</button>}
            </div> : current.map((message, index) => <MessageRow key={message.id} message={message} previous={current[index - 1]}
              target={message.replyTo ? current.find(item => item.id === message.replyTo) : undefined} jump={jump} selected={selected === message.id}
              onReply={() => { setReply(message); inputRef.current?.focus(); }}
              onEdit={() => { setFocusedMessage(message); setScreen('edit-message'); }}
              onDelete={() => { setFocusedMessage(message); setScreen('delete-message'); }}
              onBranch={() => perform(() => clone(message.id))}
              onRegenerate={() => perform(() => api('/rooms/' + room.id + '/messages/' + message.id + '/regenerate', 'POST'))}
              onSkip={() => perform(() => api('/rooms/' + room.id + '/skip', 'POST', { message: message.id }))}/>)}
          </div>
        </div>
        {away && <button className="jump-bottom button" onClick={() => { scrollLock.current = false; setAway(false); listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }}>
          <ArrowDown size={15}/> Latest messages</button>}
        <Composer key={room.id} room={room} reply={reply} clearReply={() => setReply(undefined)} inputRef={inputRef} active={!!running}
          onError={report} onAdd={() => addParticipant()} onStop={() => perform(() => api('/rooms/' + room.id + '/stop', 'POST'))}
          onSend={async (input: SendRequest) => {
            const message = await api<Message>('/rooms/' + room.id + '/messages', 'POST', input);
            scrollLock.current = false; setAway(false); upsert(message);
            setRooms(previous => previous.map(item => item.id === room.id ? { ...item, updatedAt: message.createdAt } : item).sort(byUpdated));
          }}/>
      </>}
      {!room && <div className="workspace-empty"><div className="empty-chat"><span className="empty-icon"><AgoraMark/></span>
        <h2>{loading ? 'Opening Agora…' : failed ? 'Could not open Agora' : 'A room for your ideas'}</h2>
        {!loading && !failed && <><p>Create a room and invite the AI participants you want to work with.</p><button className="button primary" onClick={() => setScreen('create')}><Plus size={17}/> New room</button></>}
        {failed && <button className="button" onClick={load}>Try again</button>}
      </div></div>}
    </main>
    {rightVisible && room && <aside className="right-panel" aria-label="Room controls">
      {!narrow && separator('right')}
      <div className="right-top">
        <div className="right-tabs" aria-label="Room control views">
          <button aria-pressed={!session} onClick={() => setSession(false)}><UsersRound size={16}/> Participants</button>
          <button aria-pressed={session} onClick={() => setSession(true)}><SlidersHorizontal size={15}/> Session</button>
        </div>
        {narrow && <IconButton label="Close participant drawer" onClick={() => setNarrowPane(undefined)}><X size={18}/></IconButton>}
      </div>
      <div className="right-scroll">
        {!session && <section className="people-section">
          <div className="right-heading"><h2>In this room <span>{room.participants.length + 1}</span></h2>
            <IconButton label="Add AI participant" onClick={() => addParticipant()}><Plus size={17}/></IconButton></div>
          <div className="people-list">
            <div className="person-row self"><Avatar name="You" tone="sand" small/><div><strong>You</strong><small>Human participant</small></div><span className="person-status good" title="You"/></div>
            {room.participants.map(item => {
              const live = streaming.some(message => message.authorId === item.id);
              const ready = providers.find(provider => provider.id === item.provider)?.ready;
              return <button key={item.id} className="person-row" onClick={() => addParticipant(item)} aria-label={'Edit ' + item.name}>
                <ParticipantAvatar person={item} small live={live}/><div><strong>{item.name}</strong><small>{live ? 'Speaking…' : item.role || item.model || 'AI participant'}</small></div>
                <span className={'person-status ' + (ready ? 'good' : '')} title={ready ? 'Ready' : 'Unavailable'} aria-label={ready ? 'Ready' : 'Unavailable'}/>
              </button>;
            })}
          </div>
          <button className="add-person" onClick={() => addParticipant()}><Plus size={16}/> Add participant</button>
        </section>}
        <section className="conversation-section">
          <div className="right-heading"><h2>Conversation</h2><IconButton label="Conversation controls" onClick={() => setScreen('limits')}><Settings2 size={16}/></IconButton></div>
          <label className="side-label" htmlFor="room-mode">Mode</label>
          <div className="mode-control"><MessageSquare size={16}/><select id="room-mode" value={room.mode} onChange={e => perform(() => saveRoom({ ...room, mode: e.target.value as Mode }))}>
            {MODES.map(mode => <option key={mode}>{mode}</option>)}
          </select><ChevronDown size={14}/></div>
          {session && <p className="form-note mode-help">{MODE_HELP[room.mode]}</p>}
          <div className="side-actions">
            <button onClick={() => setScreen('limits')}><ListOrdered size={16}/><span>Speaking order</span><small>{room.mode === 'Manual' ? 'Manual' : room.mode === 'Independent' || room.parallel && room.mode === 'Group Chat' ? 'Parallel' : room.mode === 'Auto' ? 'Automatic' : 'Sequential'}</small><ChevronRight size={14}/></button>
            <button onClick={() => setScreen('settings')}><Sparkles size={16}/><span>AutoRouter</span><small>{room.participants.some(item => item.autoRoute) ? 'On' : 'Off'}</small><ChevronRight size={14}/></button>
            {session && <>
              <button onClick={() => perform(() => saveRoom({ ...room, paused: !room.paused }))}>{room.paused ? <Play size={16}/> : <Pause size={16}/>}<span>{room.paused ? 'Resume replies' : 'Pause replies'}</span></button>
              <button disabled={!streaming.length} onClick={() => perform(() => api('/rooms/' + room.id + '/skip', 'POST'))}><SkipForward size={16}/><span>Skip current answer</span></button>
            </>}
          </div>
        </section>
        <section className="budget-section">
          <div className="right-heading"><h2>Call budget</h2><IconButton label="About call budget" onClick={() => setScreen('limits')}><CircleHelp size={16}/></IconButton></div>
          <button className="budget-display" onClick={() => setScreen('limits')}>
            <span><Zap size={15}/> Calls per message</span><strong>{used} <em>/</em> {room.limits.calls}</strong>
            <div className="budget-track" aria-hidden="true">{Array.from({ length: room.limits.calls }, (_, i) => <i className={i < used ? 'filled' : ''} key={i}/>)}</div>
          </button>
          <button className="usage-link" onClick={() => setScreen('usage')}><Activity size={16}/> Usage & routing <ArrowUpRight size={14}/></button>
        </section>
      </div>
      <div className="right-footer"><i className={room.paused ? 'paused-dot' : ''}/>{room.paused ? 'Replies paused' : running ? 'Generating replies' : 'Ready to chat'}</div>
    </aside>}
    {notice && <div className={'toast' + (notice.error ? ' toast-error' : '')} role={notice.error ? 'alert' : 'status'}>
      {notice.error ? <CircleAlert size={17}/> : <Check size={17}/>}<span>{notice.text}</span><IconButton label="Dismiss notification" onClick={() => setNotice(undefined)}><X size={16}/></IconButton>
    </div>}
    {(screen === 'create' || screen === 'edit-room') && <RoomEditor room={screen === 'edit-room' ? room : undefined} onClose={dismiss} onSave={async value => {
      if (screen === 'edit-room' && room) { await saveRoom({ ...room, ...value }); return; }
      const next = await api<Room>('/rooms', 'POST', value);
      setRooms(previous => [next, ...previous]); navigate(next.id);
    }}/>}
    {screen === 'participant' && room && <EditParticipant person={person} providers={providers} presets={presets} rooms={rooms} room={room}
      onClose={dismiss} report={report} onSave={value => saveRoom({ ...room, participants: person ?
        room.participants.map(p => p.id === person.id ? value : p) : [...room.participants, value] })}
      onPreset={async value => { setPresets(await api<Participant[]>('/presets', 'POST', value)); inform('Participant preset saved.'); }}
      onRemovePreset={async id => { setPresets(await api<Participant[]>('/presets/' + id, 'DELETE')); }}
      onRemove={person ? async () => { await saveRoom({ ...room, participants: room.participants.filter(item => item.id !== person.id) }); dismiss(); } : undefined}/>}
    {screen === 'search' && <SearchDialog onClose={dismiss} rooms={rooms} onPick={navigate}/>}
    {screen === 'limits' && room && <LimitsEditor room={room} onClose={dismiss} onSave={saveRoom}/>}
    {screen === 'usage' && <UsagePanel room={room} onClose={dismiss} report={report}/>}
    {screen === 'providers' && <ProviderPanel providers={providers} onClose={dismiss} update={async (id: ProviderId, settings: ProviderSettings) => {
      const next = await api<ProviderInfo>('/providers/' + id, 'PUT', settings);
      setProviders(previous => previous.map(item => item.id === id ? next : item)); inform('Provider settings saved.');
    }} check={async id => {
      const next = await api<ProviderInfo>('/providers/' + id + '/check', 'POST');
      setProviders(previous => previous.map(item => item.id === id ? next : item)); inform(next.message);
    }}/>}
    {screen === 'settings' && <SettingsPanel prefs={prefs} providers={providers} onClose={dismiss} onSave={savePrefs}
      stopAll={() => perform(async () => { await api('/stop', 'POST'); inform('Generation stopped in every room.'); })}
      onImport={async (file, replace) => {
        const path = '/import?replace=' + String(replace);
        if (file.name.toLowerCase().endsWith('.tar')) {
          const response = await fetch('/api' + path, { method: 'POST', headers: { 'Content-Type': 'application/x-tar' }, body: file });
          if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? 'Could not import the archive.');
        } else {
          if (file.size > 24 * 1024 * 1024) throw new Error('Agora imports JSON metadata up to 24 MiB.');
          await api(path, 'POST', JSON.parse(await file.text()));
        }
        if (replace) {
          const oldRoom = roomRef.current;
          roomRef.current = '';
          setRoomId(''); setMessages([]);
          const state = await refresh(true);
          if (state.rooms.some(item => item.id === oldRoom)) navigate(oldRoom);
        } else await refresh();
        await refreshProviders();
        inform(replace ? 'Workspace restored.' : 'Rooms imported.');
      }}/>}
    {screen === 'edit-message' && focusedMessage && room && <EditMessage message={focusedMessage} onClose={dismiss}
      onSave={async text => upsert(await api<Message>('/rooms/' + room.id + '/messages/' + focusedMessage.id, 'PUT', { text }))}/>}
    {(screen === 'delete-room' || screen === 'delete-message') && room && <Modal title={screen === 'delete-room' ? 'Delete room?' : 'Delete message?'} onClose={dismiss}>
      <div className="modal-body"><p>{screen === 'delete-room' ? 'Delete ' + room.name + ', including its messages and usage history.' : 'This message will be removed from the room.'}</p></div>
      <div className="modal-footer"><button className="button" onClick={dismiss}><ArrowLeft size={15}/> Cancel</button>
        <button className="button destructive" onClick={() => perform(async () => {
          if (screen === 'delete-room') { await api('/rooms/' + room.id, 'DELETE'); await refresh(); }
          else if (focusedMessage) {
            await api('/rooms/' + room.id + '/messages/' + focusedMessage.id, 'DELETE');
            setMessages(previous => previous.filter(item => item.id !== focusedMessage.id));
            if (reply?.id === focusedMessage.id) setReply(undefined);
          }
          dismiss();
        })}>Delete</button></div>
    </Modal>}
  </div>;
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<StrictMode><App/></StrictMode>);
