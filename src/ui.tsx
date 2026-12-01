import { memo, useEffect, useId, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Asterisk, Atom, AudioLines, Check, Copy, Flower2, X } from 'lucide-react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import type { Message, Participant, Tone } from './domain.ts';
import 'katex/dist/katex.min.css';
import '@fontsource-variable/figtree';

export async function api<T>(path: string, method = 'GET', body: unknown = {}) {
  const response = await fetch('/api' + path, method === 'GET' ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) {
    const issue = await response.json().catch(() => ({}));
    throw new Error(issue.error ?? 'Agora could not complete this request.');
  }
  return response.json() as Promise<T>;
}
export function IconButton({ label, children, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" className={'icon-button ' + className} aria-label={label} title={label} {...props}>{children}</button>;
}
export function AgoraMark() {
  return <svg viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <path d="M5.5 20.5v-5.8a8.5 8.5 0 1 1 17 0v5.8M10 20.5v-5.8a4 4 0 1 1 8 0v5.8M14 15v5.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/>
    <path d="M4.5 21.6h19" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
  </svg>;
}
export function Avatar({ name, tone, avatar, small = false, live = false }: { name: string; tone: Tone; avatar?: string; small?: boolean; live?: boolean }) {
  const Mark = tone === 'mint' ? Asterisk : tone === 'violet' ? Flower2 : tone === 'blue' ? Atom : AudioLines;
  return <span className={'avatar tone-' + tone + (small ? ' avatar-small' : '') + (live ? ' avatar-live' : '')} aria-hidden="true">
    {avatar ? <img src={avatar} alt="" width={34} height={34} /> : name === 'You' || tone === 'rose' || tone === 'sand' ? Array.from(name)[0]?.toUpperCase() : <Mark strokeWidth={2} />}
  </span>;
}
export function ParticipantAvatar({ person, small, live }: { person: Participant; small?: boolean; live?: boolean }) {
  return <Avatar name={person.name} tone={person.tone} avatar={person.avatar} small={small} live={live}/>;
}
function CopyBlock({ children, content }: { children: ReactNode; content: string }) {
  const [copied, setCopied] = useState(false);
  return <div className="code-block"><pre>{children}</pre><IconButton label={copied ? 'Copied' : 'Copy code'} onClick={() => {
    void navigator.clipboard.writeText(content).then(() => setCopied(true), () => setCopied(false));
  }}>{copied ? <Check size={14}/> : <Copy size={14}/>}</IconButton></div>;
}
function RemoteImage({ src, alt }: { src: string; alt?: string }) {
  const [enabled, setEnabled] = useState(false);
  return enabled ? <img src={src} alt={alt ?? ''} loading="lazy" referrerPolicy="no-referrer"/>
    : <button className="link-button" type="button" onClick={() => setEnabled(true)}>Load image{alt ? ' · ' + alt : ''}</button>;
}
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex, rehypeHighlight]} skipHtml
    urlTransform={(value, key) => key === 'src' && !/^https:\/\//i.test(value) ? '' : defaultUrlTransform(value)}
    components={{
      a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener"/>,
      img: ({ node: _node, src, alt }) => src ? <RemoteImage src={src} alt={alt}/> : null,
      table: ({ node: _node, ...props }) => <div className="table-scroll"><table {...props}/></div>,
      pre: ({ node, children }) => {
        const gather = (value: { value?: string; children?: unknown[] }): string => value.value ??
          value.children?.map(child => gather(child as typeof value)).join('') ?? '';
        return <CopyBlock content={node ? gather(node) : ''}>{children}</CopyBlock>;
      },
    }}>{text}</ReactMarkdown></div>;
});

export function Modal({ title, subtitle, children, onClose, wide = false }: {
  title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} aria-labelledby={heading} className={'modal' + (wide ? ' modal-wide' : '')}
    onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal-surface">
      <div className="modal-head"><div><h2 id={heading}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
        <IconButton label="Close dialog" onClick={onClose}><X size={19}/></IconButton></div>
      {children}
    </section>
  </dialog>;
}
export function messageTime(message: Message) {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(message.createdAt));
}
export function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
