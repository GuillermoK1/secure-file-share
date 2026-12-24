import { encodeBase64url } from '../../shared/crypto/encoding';
import type { SealedFile } from '../../shared/crypto/file';
import type { DocumentType } from '../../shared/fields';
import { Failure, NO_CONNECTION, readJson, refusal, send, UNEXPECTED } from '../shared/http';

export interface RequestInfo {
  requestId: string;
  reference: string;
  documentTypes: DocumentType[];
  expiresAt: number;
  deleteAt: number;
  filesLeft: number;
  maxFileBytes: number;
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export async function getRequest(token: string): Promise<RequestInfo> {
  return readJson<RequestInfo>(
    await send('/api/u/request', { headers: bearer(token) }),
    200,
    (answer) =>
      typeof answer['requestId'] === 'string' &&
      Array.isArray(answer['documentTypes']) &&
      typeof answer['filesLeft'] === 'number' &&
      typeof answer['maxFileBytes'] === 'number',
  );
}

export async function reserve(token: string, id: string, file: SealedFile): Promise<void> {
  const response = await send('/api/u/files', {
    method: 'POST',
    headers: { ...bearer(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      size: file.sealedData.length,
      sha256: file.sha256,
      enc: encodeBase64url(file.enc),
      sealedInfo: encodeBase64url(file.sealedInfo),
    }),
  });
  await readJson(response, 201, (answer) => answer['id'] === id);
}

/**
 * Sends the encrypted file and returns when it was received.
 * XMLHttpRequest, because fetch cannot report how much has been sent.
 */
export function upload(
  token: string,
  id: string,
  data: Uint8Array<ArrayBuffer>,
  progress: (percent: number) => void,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const address = new URL(`/api/u/files/${id}`, location.href).href;
    request.open('PUT', address);
    request.setRequestHeader('Authorization', `Bearer ${token}`);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(Math.round((event.loaded / event.total) * 100));
    };
    request.onerror = () => reject(new Failure(NO_CONNECTION));
    request.onabort = () => reject(new Failure(NO_CONNECTION));
    request.onload = () => {
      // XMLHttpRequest can't be told to refuse a redirect, so an answer from elsewhere doesn't count.
      if (request.responseURL !== address) return reject(new Failure(UNEXPECTED));
      if (request.status !== 200) return reject(refusal(request.status, request.responseText));
      try {
        const answer = JSON.parse(request.responseText) as { id?: unknown; receivedAt?: unknown };
        if (answer.id === id && typeof answer.receivedAt === 'number') return resolve(answer.receivedAt);
      } catch {
        // Not JSON.
      }
      reject(new Failure(UNEXPECTED));
    };
    request.send(data);
  });
}
