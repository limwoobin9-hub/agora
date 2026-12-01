import { useEffect, useRef, useState } from 'react';
import { AtSign, ArrowUp, ChevronDown, CircleStop, FileText, Paperclip, Plus, X, Zap } from 'lucide-react';
import { ATTACHMENT_ACCEPT, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, attachmentMime, attachmentSizeError, validAttachmentName } from './attachments.ts';
import type { Message, Room, SendRequest, StoredAttachment } from './domain.ts';
import { api, IconButton, ParticipantAvatar } from './ui.tsx';
import { attachmentRoute, uploadAttachment } from './uploads.ts';

interface DraftFile { key: string; name: string; percent?: number; attachment?: StoredAttachment }

export function Composer({ room, reply, clearReply, active, onSend, onStop, onError, onAdd, inputRef }: {
  room: Room; reply?: Message; clearReply: () => void; active: boolean; onSend: (input: SendRequest) => Promise<void>;
  onStop: () => void; onError: (error: unknown) => void; onAdd: () => void; inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<DraftFile[]>([]);
  const draft = useRef<DraftFile[]>([]);
  const transfers = useRef(new Map<string, AbortController>());
  const sending = useRef(false);
  const [targets, setTargets] = useState<string[]>([]);
  const [targetMenu, setTargetMenu] = useState(false);
  const [mention, setMention] = useState<{ at: number; query: string }>();
  const [choice, setChoice] = useState(0);
  const [calls, setCalls] = useState<number>();
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const options = mention ? room.participants.filter(person => person.name.toLowerCase().startsWith(mention.query.toLowerCase())) : [];
  const liveTargets = targets.filter(id => room.participants.some(person => person.id === id));
  const uploading = files.some(file => !file.attachment);
  const current: SendRequest = { text, attachments: files.flatMap(file => file.attachment ? [{ id: file.attachment.id }] : []),
    replyTo: reply?.id, targets: liveTargets };
  const enabled = (!!text.trim() || current.attachments.length > 0) && !busy && !uploading;

  function updateFiles(update: (previous: DraftFile[]) => DraftFile[]) {
    draft.current = update(draft.current);
    setFiles(draft.current);
  }
  const discard = (file: StoredAttachment) => api(attachmentRoute(room.id, file.id), 'DELETE');
  useEffect(() => () => {
    for (const controller of transfers.current.values()) controller.abort();
    transfers.current.clear();
    if (!sending.current) {
      for (const file of draft.current) if (file.attachment) void discard(file.attachment).catch(() => {});
    }
    draft.current = [];
  }, [room.id]);

  async function queueFiles(selected: File[]) {
    if (!selected.length || transfers.current.size || sending.current) return;
    if (selected.length + draft.current.length > MAX_ATTACHMENTS) {
      onError(new Error('You can attach up to ' + MAX_ATTACHMENTS + ' files.'));
      return;
    }
    for (const file of selected) {
      const error = attachmentSizeError(file.size) ??
        (!validAttachmentName(file.name) ? 'Choose a file with a shorter name and no slashes.'
          : !attachmentMime(file.name) ? 'Choose a text, source code, PDF, PNG, or JPEG file.' : undefined);
      if (error) { onError(new Error(file.name + ' · ' + error)); return; }
    }
    const jobs = selected.map(file => {
      const key = crypto.randomUUID();
      const controller = new AbortController();
      transfers.current.set(key, controller);
      return { key, file, controller };
    });
    updateFiles(previous => [...previous, ...jobs.map(job => ({ key: job.key, name: job.file.name }))]);
    for (const { key, file, controller } of jobs) {
      if (controller.signal.aborted) continue;
      updateFiles(previous => previous.map(item => item.key === key ? { ...item, percent: 0 } : item));
      try {
        const attachment = await uploadAttachment(room.id, file, controller.signal, percent => {
          updateFiles(previous => previous.map(item => item.key === key && item.percent !== percent ? { ...item, percent } : item));
        });
        if (controller.signal.aborted) void discard(attachment).catch(() => {});
        else updateFiles(previous => previous.map(item => item.key === key ? { ...item, attachment } : item));
      } catch (error) {
        if (!controller.signal.aborted) {
          updateFiles(previous => previous.filter(item => item.key !== key));
          onError(error);
        }
      } finally { transfers.current.delete(key); }
    }
  }
  function removeFile(file: DraftFile) {
    if (file.attachment) {
      void discard(file.attachment).catch(onError);
    } else {
      transfers.current.get(file.key)?.abort();
      transfers.current.delete(file.key);
    }
    updateFiles(previous => previous.filter(item => item.key !== file.key));
  }
  useEffect(() => {
    if (uploading || !text.trim() && !files.length) { setCalls(undefined); return; }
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
    if (!enabled || sending.current || transfers.current.size) return;
    sending.current = true;
    setBusy(true);
    try { await onSend(current); setText(''); updateFiles(() => []); setMention(undefined); clearReply(); }
    catch (error) { onError(error); }
    finally { sending.current = false; setBusy(false); inputRef.current?.focus(); }
  }
  return <div className="composer-shell">
    <form className="composer" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {!room.participants.length && <div className="composer-context">This room has no AI participants. <button className="link-button" type="button" onClick={onAdd}>Add a participant</button></div>}
      {room.paused && <div className="composer-context">AI replies are paused. Your messages will still be saved.</div>}
      {reply && <div className="composer-context"><div><strong>Replying to {reply.name}</strong> <span>{reply.text}</span></div><IconButton label="Cancel reply" onClick={clearReply}><X size={15}/></IconButton></div>}
      {files.length > 0 && <div className="attachment-tray">
        {files.length > 4 && <p className="attachment-count">{files.length} of {MAX_ATTACHMENTS} files</p>}
        <div className="draft-attachments" role="group" aria-label="Draft attachments">
          {files.map(file => <div className="file-chip" key={file.key}>
            <FileText size={14} aria-hidden="true"/>
            <div className="file-chip-content">
              <span className="file-chip-name" title={file.name}>{file.name}</span>
              {!file.attachment && <div className="file-chip-progress">
                {file.percent === undefined ? <span>Queued</span> : <>
                  <progress aria-label={'Upload ' + file.name} max={100} value={file.percent < 100 ? file.percent : undefined}/>
                  <span>{file.percent < 100 ? file.percent + '%' : 'Processing…'}</span>
                </>}
              </div>}
              {file.attachment?.mime === 'application/pdf' && file.attachment.chunks === 0 &&
                <span className="file-chip-progress">No selectable text</span>}
            </div>
            <IconButton label={(file.attachment ? 'Remove ' : 'Cancel upload of ') + file.name} disabled={busy} onClick={() => removeFile(file)}><X size={13}/></IconButton>
          </div>)}
        </div>
      </div>}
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
          <input type="file" ref={fileRef} multiple hidden aria-label="Upload attachments" accept={ATTACHMENT_ACCEPT}
            onChange={event => {
              const selected = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void queueFiles(selected);
            }}/>
          <IconButton label="Attach files" title={`Attach up to ${MAX_ATTACHMENTS} files, ${MAX_ATTACHMENT_BYTES / 1_000_000} MB each`} disabled={busy || uploading || files.length >= MAX_ATTACHMENTS}
            onClick={() => fileRef.current?.click()}><Paperclip size={17}/></IconButton>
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
          {uploading && <span className="call-estimate" role="status">Uploading…</span>}
          {calls !== undefined && !uploading && <span className="call-estimate"><Zap size={13}/> {calls} {calls === 1 ? 'call' : 'calls'}</span>}
          {active && <IconButton className="stop-button" label="Stop generation" onClick={onStop}><CircleStop size={18}/></IconButton>}
          <button className="send-button" type="submit" aria-label="Send message" title="Send message" disabled={!enabled}><ArrowUp size={19}/></button>
        </div>
      </div>
    </form>
    <div className="composer-caption"><span><kbd>Enter</kbd> to send · <kbd>Shift+Enter</kbd> for a new line</span><span>AI can make mistakes.</span></div>
  </div>;
}
