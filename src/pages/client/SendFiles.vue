<script setup lang="ts">
import { computed, markRaw, onUnmounted, ref, useId, useTemplateRef, watch } from 'vue';
import { encryptFile } from '../../shared/crypto/file';
import { countFiles, formatDate, formatSize } from '../shared/format';
import { Failure, messageOf } from '../shared/http';
import { cleanName } from '../shared/names';
import { announce } from '../shared/state';
import { getRequest, reserve, upload, type RequestInfo } from './api';

const props = defineProps<{ token: string; publicKey: CryptoKey; request: RequestInfo }>();
interface Item {
  key: number;
  name: string;
  size: number;
  /** Dropped once the file has arrived. */
  file: File | null;
  state: 'waiting' | 'encrypting' | 'sending' | 'received' | 'failed';
  percent: number;
  receivedAt?: number;
  reason?: string;
}

/** Failures that would hit every other file too. */
const STOPPING = ['link-unavailable', 'file-limit', 'storage-full', 'daily-limit'];

const inputId = useId();
const input = useTemplateRef<HTMLInputElement>('input');
const items = ref<Item[]>([]);
const refused = ref<string[]>([]);
const filesLeft = ref(props.request.filesLeft);
const sending = ref(false);
const stopped = ref('');
/** The link no longer works, so nothing more can be sent. */
const dead = ref(false);
const summary = ref('');
let added = 0;

const pending = computed(() => items.value.filter((item) => item.state !== 'received'));
const arrived = computed(() => items.value.length - pending.value.length);
const room = computed(() => Math.max(0, filesLeft.value - pending.value.length));

function choose(event: Event) {
  const chosen = event.target as HTMLInputElement;
  refused.value = [];
  stopped.value = '';
  for (const file of chosen.files ?? []) {
    const name = cleanName(file.name);
    if (file.size === 0) refused.value.push(`${name} was not added: it is empty.`);
    else if (file.size > props.request.maxFileBytes) {
      refused.value.push(`${name} was not added: it is over ${formatSize(props.request.maxFileBytes)}.`);
    } else if (room.value === 0) {
      refused.value.push(`${name} was not added: this request cannot take more files.`);
    } else {
      summary.value = '';
      items.value.push({ key: ++added, name, size: file.size, file: markRaw(file), state: 'waiting', percent: 0 });
    }
  }
  chosen.value = '';
  void announce(`${countFiles(pending.value.length)} ready to send.`);
}

function remove(item: Item) {
  items.value = items.value.filter((other) => other !== item);
  input.value?.focus();
}

/** Read, encrypt with a new file id, reserve, send. */
async function sendOne(item: Item) {
  const { file } = item;
  if (!file) return;
  item.state = 'encrypting';
  item.percent = 0;
  delete item.reason;
  void announce(`Encrypting ${item.name}.`);
  let data: ArrayBuffer;
  try {
    data = await file.arrayBuffer();
  } catch {
    throw new Failure('This file could not be read. Remove it and choose it again.');
  }
  const id = crypto.randomUUID();
  const sealed = await encryptFile({
    publicKey: props.publicKey,
    requestId: props.request.requestId,
    fileId: id,
    name: file.name,
    type: file.type,
    data,
  });
  await reserve(props.token, id, sealed);
  item.state = 'sending';
  void announce(`Sending ${item.name}.`);
  item.receivedAt = await upload(props.token, id, sealed.sealedData, (percent) => (item.percent = percent));
  item.state = 'received';
  item.file = null;
  filesLeft.value -= 1;
  void announce(`${item.name} was received.`);
}

function stop(failure: Failure) {
  stopped.value = failure.message;
  if (failure.code === 'link-unavailable') dead.value = true;
}

/** The places left can differ after a failure. */
async function recount() {
  try {
    filesLeft.value = (await getRequest(props.token)).filesLeft;
  } catch (failure) {
    if (failure instanceof Failure && failure.code === 'link-unavailable') stop(failure);
  }
}

async function sendAll() {
  if (sending.value) return;
  sending.value = true;
  stopped.value = '';
  summary.value = '';
  refused.value = [];
  let failed = false;
  for (const item of [...pending.value]) {
    try {
      await sendOne(item);
    } catch (failure) {
      failed = true;
      item.state = 'failed';
      if (failure instanceof Failure && STOPPING.includes(failure.code ?? '')) {
        item.reason = 'Sending stopped.';
        stop(failure);
        break;
      }
      item.reason = messageOf(failure);
      void announce(`${item.name} was not sent.`);
    }
  }
  if (failed) await recount();
  sending.value = false;
  summary.value = arrived.value ? `${countFiles(arrived.value)} arrived.` : 'No files have arrived.';
  void announce(summary.value);
}

const warn = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = true;
};
watch(sending, (now) => {
  if (now) addEventListener('beforeunload', warn);
  else removeEventListener('beforeunload', warn);
});
onUnmounted(() => removeEventListener('beforeunload', warn));

function status(item: Item): string {
  if (item.state === 'received') return `Received, ${formatDate(item.receivedAt!)}`;
  if (item.state === 'failed') return `Not sent. ${item.reason}`;
  return { waiting: 'Waiting', encrypting: 'Encrypting', sending: 'Sending' }[item.state];
}
</script>

<template>
  <section>
    <h2>Your files</h2>
    <template v-if="!dead && filesLeft > 0">
      <label :for="inputId">Choose files to send</label>
      <p class="hint">You can add {{ room }} more {{ room === 1 ? 'file' : 'files' }}.</p>
      <input :id="inputId" ref="input" type="file" multiple :disabled="sending" @change="choose">
    </template>
    <p v-else-if="!dead">This request has all the files it can take.</p>

    <div v-if="refused.length" class="error" role="alert">
      <p v-for="(line, index) in refused" :key="index">{{ line }}</p>
    </div>

    <ul class="plain">
      <li v-for="item in items" :key="item.key">
        <strong>{{ item.name }}</strong> ({{ formatSize(item.size) }})<br>
        {{ status(item) }}
        <progress v-if="item.state === 'sending'" max="100" :value="item.percent" :aria-label="`Sending ${item.name}`" />
        <div v-if="!sending && !dead && item.state !== 'received'">
          <button type="button" :aria-label="`Remove ${item.name}`" @click="remove(item)">Remove</button>
        </div>
      </li>
    </ul>

    <p v-if="stopped" class="error" role="alert">
      Sending stopped. {{ stopped }}
      <template v-if="dead">Ask the person who sent the link to send you a new one.</template>
    </p>
    <button v-if="pending.length && !dead" type="button" class="primary" :disabled="sending" @click="sendAll">
      Send {{ countFiles(pending.length) }}
    </button>

    <p v-if="summary && !sending">
      <strong>{{ summary }}</strong>
      <template v-if="arrived && !pending.length"> You can close this page.</template>
    </p>
  </section>
</template>
