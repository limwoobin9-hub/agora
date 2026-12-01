import { useEffect, useRef, useState } from 'react';
import { AtSign, ArrowUp, ChevronDown, CircleStop, FileText, Paperclip, Plus, X, Zap } from 'lucide-react';
import type { Attachment, Message, Room, SendInput } from './domain.ts';
import { api, IconButton, ParticipantAvatar } from './ui.tsx';

function readData(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read ' + file.name));
    reader.readAsDataURL(file);
  });
}
async function attachment(file: File): Promise<Attachment> {
  if (!file.size || file.size > 1_500_000) throw new Error('Each attachment must be between 1 byte and 1.5 MB.');
  if (/[/\\\u0000-\u001f]/.test(file.name) || file.name.length > 120) throw new Error('Choose a file with a shorter name and no slashes.');
  if (/\.(png|jpe?g)$/i.test(file.name)) {
    const mime = /\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg';
    const data = await readData(file);
    return { name: file.name, size: file.size, mime, image: 'data:' + mime + ';base64,' + data.split(',')[1] };
  }
  if (/\.pdf$/i.test(file.name)) {
    const data = await readData(file);
    return api('/attachments/pdf', 'POST', { name: file.name, base64: data.split(',')[1] });
  }
  if (!/\.(txt|md|markdown|json|csv|ts|tsx|js|jsx|html|css|py|rs|go|java|kt|c|cpp|h|sql|yaml|yml|xml|rb|sh|toml|log|swift)$/i.test(file.name)) {
    throw new Error('Choose a text, source code, PDF, PNG, or JPEG file.');
  }
  const text = await file.text();
  if (text.includes('\0')) throw new Error('This attachment does not contain readable text.');
  return { name: file.name, mime: 'text/plain', size: file.size, text: text.slice(0, 16000), partial: text.length > 16000 };
}

export function Composer({ room, reply, clearReply, active, onSend, onStop, onError, onAdd, inputRef }: {
  room: Room; reply?: Message; clearReply: () => void; active: boolean; onSend: (input: SendInput) => Promise<void>;
  onStop: () => void; onError: (error: unknown) => void; onAdd: () => void; inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [targets, setTargets] = useState<string[]>([]);
  const [targetMenu, setTargetMenu] = useState(false);
  const [mention, setMention] = useState<{ at: number; query: string }>();
  const [choice, setChoice] = useState(0);
  const [calls, setCalls] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const options = mention ? room.participants.filter(person => person.name.toLowerCase().startsWith(mention.query.toLowerCase())) : [];
  const liveTargets = targets.filter(id => room.participants.some(person => person.id === id));
  const current: SendInput = { text, attachments: files, replyTo: reply?.id, targets: liveTargets };
  const enabled = (!!text.trim() || files.length > 0) && !busy && !reading;
  useEffect(() => {
    if (!text.trim() && !files.length) { setCalls(undefined); return; }
    let alive = true;
    const timer = setTimeout(() => void api<{ calls: number }>('/rooms/' + room.id + '/estimate', 'POST', current).then(
      result => { if (alive) setCalls(result.calls); }, () => {},
    ), 230);
    return () => { alive = false; clearTimeout(timer); };
  }, [room, reply?.id, text, files, targets]);
  function syncMention(node: HTMLTextAreaElement) {
    const prefix = node.value.slice(0, node.selectionStart);
    const match = /(?:^|\s)@([^@\n]{0,50})$/.exec(prefix);
    setMention(match ? { at: prefix.lastIndexOf('@'), query: match[1] } : undefined);
    setChoice(0);
  }
  function choose(name: string) {
    const at = mention?.at ?? inputRef.current?.selectionStart ?? text.length;
    const end = inputRef.current?.selectionStart ?? text.length;
    const next = text.slice(0, at) + '@' + name + ' ' + text.slice(end);
    setText(next); setMention(undefined);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(at + name.length + 2, at + name.length + 2);
    });
  }
  async function submit() {
    if (!enabled) return;
    setBusy(true);
    try { await onSend(current); setText(''); setFiles([]); setMention(undefined); clearReply(); }
    catch (error) { onError(error); }
    finally { setBusy(false); inputRef.current?.focus(); }
  }
  return <div className="composer-shell">
    <form className="composer" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {!room.participants.length && <div className="composer-context">This room has no AI participants. <button className="link-button" type="button" onClick={onAdd}>Add a participant</button></div>}
      {room.paused && <div className="composer-context">AI replies are paused. Your messages will still be saved.</div>}
      {reply && <div className="composer-context"><div><strong>Replying to {reply.name}</strong> <span>{reply.text}</span></div><IconButton label="Cancel reply" onClick={clearReply}><X size={15}/></IconButton></div>}
      {files.length > 0 && <div className="draft-attachments">{files.map((file, index) => <span className="file-chip" key={index}>
        <FileText size={14}/>{file.name}{file.partial && ' · extract'}
        <IconButton label={'Remove ' + file.name} onClick={() => setFiles(files.filter((_, pos) => index !== pos))}><X size={13}/></IconButton>
      </span>)}</div>}
      <div className="input-wrap">
        {mention && options.length > 0 && <div className="popover mention-popover" role="listbox" aria-label="Mention suggestions">
          {options.map((person, i) => <button type="button" key={person.id} role="option" aria-selected={choice === i} className={choice === i ? 'picked' : ''}
            id={'mention-' + person.id} onMouseDown={event => event.preventDefault()} onClick={() => choose(person.name)}>
            <ParticipantAvatar person={person} small/><span>{person.name}<small>{person.role}</small></span>
          </button>)}
        </div>}
        <textarea ref={inputRef} aria-label="Message" placeholder={'Message ' + room.name + '…'} value={text} rows={text.split('\n').length > 2 ? 4 : 2} maxLength={16000}
          aria-autocomplete={options.length ? 'list' : undefined} aria-activedescendant={options[choice] ? 'mention-' + options[choice].id : undefined}
          onChange={event => { setText(event.currentTarget.value); syncMention(event.currentTarget); }}
          onClick={event => syncMention(event.currentTarget)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (options.length && ['ArrowDown', 'ArrowUp', 'Tab', 'Enter', 'Escape'].includes(event.key) && !event.shiftKey) {
              event.preventDefault();
              if (event.key === 'Escape') { setMention(undefined); return; }
              if (event.key === 'Tab' || event.key === 'Enter') { choose(options[choice]?.name ?? options[0].name); return; }
              setChoice((choice + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
              return;
            }
            if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit(); }
          }}/>
      </div>
      <div className="composer-tools">
        <div className="composer-tools-left">
          <input type="file" ref={fileRef} multiple hidden aria-label="Upload attachments"
            accept=".txt,.md,.json,.csv,.pdf,.png,.jpg,.jpeg,.ts,.tsx,.js,.jsx,.html,.css,.py,.rs,.go,.java,.c,.cpp,.sql,.yaml,.rb,.sh,.toml"
            onChange={async event => {
              const selected = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              if (!selected.length) return;
              if (selected.length + files.length > 3) { onError(new Error('You can attach up to three files.')); return; }
              setReading(true);
              try { setFiles([...files, ...await Promise.all(selected.map(attachment))]); } catch (error) { onError(error); }
              finally { setReading(false); }
            }}/>
          <IconButton label="Attach files" disabled={reading} onClick={() => fileRef.current?.click()}><Paperclip size={17}/></IconButton>
          <IconButton label="Mention a participant" disabled={!room.participants.length} onClick={() => {
            const start = inputRef.current?.selectionStart ?? text.length;
            const prefix = start && !/\s/.test(text[start - 1]) ? ' ' : '';
            setText(text.slice(0, start) + prefix + '@' + text.slice(start));
            setMention({ at: start + prefix.length, query: '' }); setChoice(0);
            requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.setSelectionRange(start + prefix.length + 1, start + prefix.length + 1); });
          }}><AtSign size={17}/></IconButton>
          <div className="composer-divider"/>
          <div className="target-control">
            <button type="button" className="target-button" aria-expanded={targetMenu} disabled={!room.participants.length}
              onClick={() => { setTargetMenu(!targetMenu); setMention(undefined); }}>
              {liveTargets.length ? liveTargets.length === 1 ? room.participants.find(person => person.id === liveTargets[0])?.name : liveTargets.length + ' selected'
                : room.mode === 'Manual' ? 'Select speakers' : 'Everyone'}<ChevronDown size={13}/>
            </button>
            {targetMenu && <div className="popover target-menu">
              <button type="button" onClick={() => { setTargets(room.mode === 'Manual' ? room.participants.map(person => person.id) : []); setTargetMenu(false); }}>
                <Plus size={15}/> {room.mode === 'Manual' ? 'Select everyone in order' : 'Use mentions and room order'}
              </button>
              {room.participants.map(person => <button type="button" key={person.id} aria-pressed={liveTargets.includes(person.id)}
                onClick={() => setTargets(targets.includes(person.id) ? targets.filter(id => id !== person.id) : [...targets, person.id])}>
                <ParticipantAvatar person={person} small/>{person.name}<span className="target-number">{liveTargets.includes(person.id) ? liveTargets.indexOf(person.id) + 1 : ''}</span>
              </button>)}
              <button type="button" onClick={() => setTargetMenu(false)}>Done</button>
            </div>}
          </div>
        </div>
        <div className="composer-tools-right">
          {reading && <span className="call-estimate">Reading…</span>}
          {calls !== undefined && !reading && <span className="call-estimate"><Zap size={13}/> {calls} {calls === 1 ? 'call' : 'calls'}</span>}
          {active && <IconButton className="stop-button" label="Stop generation" onClick={onStop}><CircleStop size={18}/></IconButton>}
          <button className="send-button" type="submit" aria-label="Send message" title="Send message" disabled={!enabled}><ArrowUp size={19}/></button>
        </div>
      </div>
    </form>
    <div className="composer-caption"><span><kbd>Enter</kbd> to send · <kbd>Shift+Enter</kbd> for a new line</span><span>AI can make mistakes.</span></div>
  </div>;
}
