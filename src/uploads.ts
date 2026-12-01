import type { StoredAttachment } from './domain.ts';

export function attachmentRoute(roomId: string, fileId?: string) {
  return '/rooms/' + encodeURIComponent(roomId) + '/attachments' + (fileId ? '/' + encodeURIComponent(fileId) : '');
}

export function uploadAttachment(roomId: string, file: File, signal: AbortSignal, progress: (percent: number) => void) {
  return new Promise<StoredAttachment>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open('POST', '/api' + attachmentRoute(roomId));
    xhr.responseType = 'json';
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Agora-Filename', encodeURIComponent(file.name));
    xhr.upload.onprogress = event => progress(Math.min(100, Math.floor(event.loaded * 100 / file.size)));
    xhr.upload.onload = () => progress(100);
    xhr.onload = () => {
      if (xhr.status === 201 && xhr.response?.id) resolve(xhr.response);
      else reject(new Error(xhr.response?.error ?? 'Could not upload ' + file.name + '.'));
    };
    xhr.onerror = () => reject(new Error('The upload connection was interrupted.'));
    xhr.onabort = () => reject(signal.reason ?? new DOMException('Upload cancelled.', 'AbortError'));
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(file);
  });
}
