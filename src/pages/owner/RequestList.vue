<script setup lang="ts">
import { nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { decodeBase64url } from '../../shared/crypto/encoding';
import { openFile, openFileInfo } from '../../shared/crypto/file';
import { DELETE_AFTER_DAYS, SEAL_OVERHEAD_BYTES } from '../../shared/limits';
import { DOCUMENT_LABELS, formatDate, formatSize, formatTime } from '../shared/format';
import { messageOf } from '../shared/http';
import { cleanName, isUsualType } from '../shared/names';
import { announce } from '../shared/state';
import ViewHeading from '../shared/ViewHeading.vue';
import { closeRequest, deleteRequest, downloadFile, type StoredFile, type StoredRequest } from './api';
import ConfirmDialog from './ConfirmDialog.vue';
import { expired, keyPair } from './session';

const props = defineProps<{ requests: StoredRequest[]; updatedAt: number }>();
const emit = defineEmits<{ changed: []; refresh: [] }>();

type Asked =
  | { kind: 'download'; request: StoredRequest; file: StoredFile; name: string; opener: HTMLElement }
  | { kind: 'close' | 'delete'; request: StoredRequest; opener: HTMLElement };

const asked = shallowRef<Asked | null>(null);
/** Cleaned names by file id. Null means that the name can't be opened. */
const names = shallowRef(new Map<string, string | null>());
const error = ref('');
const busy = ref(false);
const heading = useTemplateRef('heading');

const sealedFields = (request: StoredRequest, file: StoredFile) => ({
  requestId: request.id,
  fileId: file.id,
  // Bad stored data ends up as an input error from the encryption code.
  enc: decodeBase64url(file.enc)!,
  sealedInfo: decodeBase64url(file.sealedInfo)!,
});

watch(
  [() => props.requests, keyPair],
  async ([requests, pair]) => {
    if (!pair) {
      names.value = new Map();
      asked.value = null;
      return;
    }
    const opened = new Map<string, string | null>();
    for (const request of requests) {
      for (const file of request.files) {
        try {
          const info = await openFileInfo({ keyPair: pair, ...sealedFields(request, file) });
          opened.set(file.id, cleanName(info.name));
        } catch {
          opened.set(file.id, null);
        }
      }
    }
    if (keyPair.value === pair && props.requests === requests) names.value = opened;
  },
  { immediate: true },
);

/** Still there after its deletion date, so the cleanup job isn't working. */
const isOverdue = (request: StoredRequest) => request.deleteAt < Date.now();

function stateOf(request: StoredRequest): string {
  if (request.status === 'deleting') return 'Deletion not finished';
  if (isOverdue(request)) return 'Deletion overdue';
  if (request.status === 'closed') return 'Closed';
  return request.expiresAt <= Date.now() ? 'Expired' : 'Open';
}

function nameOf(file: StoredFile): string {
  if (!keyPair.value) return 'Locked file';
  const name = names.value.get(file.id);
  if (name === undefined) return 'Opening the name…';
  return name ?? 'File whose name cannot be opened';
}

function ask(kind: 'close' | 'delete', request: StoredRequest, event: Event) {
  asked.value = { kind, request, opener: event.currentTarget as HTMLElement };
}

function askDownload(request: StoredRequest, file: StoredFile, event: Event) {
  const name = names.value.get(file.id) ?? 'file';
  asked.value = { kind: 'download', request, file, name, opener: event.currentTarget as HTMLElement };
}

/** Saves the file without ever showing it. */
async function save(request: StoredRequest, file: StoredFile) {
  const pair = keyPair.value;
  if (!pair) return;
  const sealedData = await downloadFile(file.id);
  const opened = await openFile({ keyPair: pair, ...sealedFields(request, file), sealedData });
  // Locked while the file was on its way.
  if (keyPair.value !== pair) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([opened.data], { type: 'application/octet-stream' }));
  link.download = cleanName(opened.name);
  link.click();
  // Not at once, because Safari needs time.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  void announce('The file was saved to your downloads.');
}

async function confirm() {
  const current = asked.value;
  asked.value = null;
  if (!current || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    if (current.kind === 'download') {
      void announce('Downloading.');
      await save(current.request, current.file);
    } else if (current.kind === 'close') {
      await closeRequest(current.request.id);
      void announce('The request is closed.');
    } else {
      await deleteRequest(current.request.id);
      void announce('The request and its files are deleted.');
    }
  } catch (failure) {
    error.value = messageOf(failure);
  }
  busy.value = false;
  if (expired.value) return;
  // The button that opened the dialog is disabled during a download, and gone after the other two.
  await nextTick();
  if (current.kind !== 'download') heading.value?.focus();
  // Not if the owner has moved on to something else in the meantime.
  else if (document.activeElement === document.body) current.opener.focus();
  emit('changed');
}
</script>

<template>
  <section>
    <ViewHeading ref="heading" :level="2" stay>Requests</ViewHeading>
    <button type="button" @click="emit('refresh')">Refresh</button>
    <span class="hint">Last updated at {{ formatTime(updatedAt) }}</span>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="!requests.length">No requests yet.</p>
    <p v-if="requests.some(isOverdue)" class="warning">
      Automatic deletion is late. Delete the overdue requests yourself, then check the cleanup job in Cloudflare.
    </p>

    <ul class="plain">
      <li v-for="request in requests" :key="request.id">
        <h3>{{ request.reference }}</h3>
        <p>
          State: <strong>{{ stateOf(request) }}</strong><br>
          Asked for: {{ request.documentTypes.map((type) => DOCUMENT_LABELS[type]).join(', ') }}<br>
          Link expiry: {{ formatDate(request.expiresAt) }}<br>
          Deleted automatically by: {{ formatDate(request.deleteAt) }}
        </p>
        <p v-if="!request.files.length">No files yet.</p>
        <ul v-else>
          <li v-for="file in request.files" :key="file.id">
            <strong>{{ nameOf(file) }}</strong><br>
            {{ formatSize(file.size - SEAL_OVERHEAD_BYTES) }}, arrived {{ formatDate(file.receivedAt) }}<br>
            <button
              v-if="keyPair && names.get(file.id) && request.status !== 'deleting'"
              type="button"
              :disabled="busy"
              :aria-label="`Download ${names.get(file.id)}`"
              @click="askDownload(request, file, $event)"
            >
              Download
            </button>
          </li>
        </ul>
        <button
          v-if="stateOf(request) === 'Open'"
          type="button"
          :disabled="busy"
          :aria-label="`Close request ${request.reference}`"
          @click="ask('close', request, $event)"
        >
          Close
        </button>
        <button
          type="button"
          class="danger"
          :disabled="busy"
          :aria-label="`Delete request ${request.reference}`"
          @click="ask('delete', request, $event)"
        >
          Delete
        </button>
      </li>
    </ul>

    <ConfirmDialog
      v-if="asked?.kind === 'download'"
      title="Download this file?"
      action="Download file"
      :opener="asked.opener"
      @confirm="confirm"
      @cancel="asked = null"
    >
      <p><strong>{{ asked.name }}</strong></p>
      <p>The server cannot check files for harmful content. Open this only if you expected it.</p>
      <p v-if="!isUsualType(asked.name)" class="warning">
        <strong>Warning: this is not a usual document or picture type.</strong> It could harm your computer. Do not
        download it unless you know exactly what it is.
      </p>
    </ConfirmDialog>

    <ConfirmDialog
      v-else-if="asked?.kind === 'close'"
      :title="`Close request ${asked.request.reference}?`"
      action="Close request"
      :opener="asked.opener"
      @confirm="confirm"
      @cancel="asked = null"
    >
      <p>
        The link stops working, so no more files can be sent. The files are deleted {{ DELETE_AFTER_DAYS }} days from
        now at the latest. A closed request cannot be opened again.
      </p>
    </ConfirmDialog>

    <ConfirmDialog
      v-else-if="asked?.kind === 'delete'"
      :title="`Delete request ${asked.request.reference}?`"
      action="Delete request"
      :opener="asked.opener"
      @confirm="confirm"
      @cancel="asked = null"
    >
      <p>The request, its link and all its files are deleted now. This cannot be undone.</p>
    </ConfirmDialog>
  </section>
</template>
