<script setup lang="ts">
// The real encryption on made-up samples. Everything stays in memory and nothing is sent.
import { computed, nextTick, ref, shallowRef, useId, useTemplateRef, watch } from 'vue';
import { encodeBase64url } from '../../../shared/crypto/encoding';
import { CryptoError } from '../../../shared/crypto/errors';
import { encryptFile, openFile, type SealedFile } from '../../../shared/crypto/file';
import { buildClientLink } from '../../../shared/crypto/link';
import { createLinkToken, hashLinkToken } from '../../../shared/crypto/link-token';
import { createOwnerKey, unlockOwnerKey } from '../../../shared/crypto/owner-key';
import { DOCUMENT_LABELS } from '../../shared/format';
import { cleanName } from '../../shared/names';
import { announce, announcement, broken } from '../../shared/state';
import ViewHeading from '../../shared/ViewHeading.vue';
import { SAMPLES, type Sample } from './samples';
import Shown from './Shown.vue';

interface Link {
  url: string;
  tokenHash: string;
  requestId: string;
  keys: CryptoKeyPair;
}
interface Stored {
  sample: Sample;
  fileId: string;
  sealed: SealedFile;
}
interface Result {
  lines: string[];
  contents?: string;
}

const ORIGIN = 'https://files.example.com';
const REFERENCE = '2026-014';
const supported = window.isSecureContext && Boolean(globalThis.crypto?.subtle);

const sampleId = useId();
const chosenName = ref(SAMPLES[0].name);
const chosen = computed(() => SAMPLES.find((sample) => sample.name === chosenName.value)!);
const link = shallowRef<Link | null>(null);
const stored = shallowRef<Stored | null>(null);
const result = shallowRef<Result | null>(null);
let running = false;
/** Goes up when the sample changes, so that a slow result for the old one is dropped. */
let version = 0;

const bytesOf = (text: string) => new TextEncoder().encode(text);

/** A second press while a step is running does nothing. An error reaches the page's error handler. */
async function step(work: () => Promise<void>) {
  if (running) return;
  running = true;
  try {
    await work();
  } finally {
    running = false;
  }
}

async function newKeys() {
  const { recoveryCode, lockedKey } = await createOwnerKey();
  return unlockOwnerKey(lockedKey, recoveryCode);
}

const createLink = () =>
  step(async () => {
    link.value = null;
    stored.value = null;
    result.value = null;
    chosenName.value = SAMPLES[0].name;
    announcement.value = '';
    const keys = await newKeys();
    const token = createLinkToken();
    link.value = {
      url: await buildClientLink(ORIGIN, token, keys.publicKey),
      tokenHash: await hashLinkToken(token),
      requestId: crypto.randomUUID(),
      keys,
    };
    await announce('The sample link is ready.');
  });

function changeSample() {
  version += 1;
  stored.value = null;
  result.value = null;
  announcement.value = '';
}

const encrypt = () =>
  step(async () => {
    const { keys, requestId } = link.value!;
    const sample = chosen.value;
    const started = version;
    stored.value = null;
    result.value = null;
    announcement.value = '';
    const fileId = crypto.randomUUID();
    const sealed = await encryptFile({
      publicKey: keys.publicKey,
      requestId,
      fileId,
      name: sample.name,
      type: sample.type,
      data: bytesOf(sample.text),
    });
    if (started !== version) return;
    stored.value = { sample, fileId, sealed };
    await announce('The file is encrypted.');
  });

/** One real attempt to open what step 3 shows. */
function open(keyPair: CryptoKeyPair, { fileId, sealed }: Stored, sealedData = sealed.sealedData) {
  const { enc, sealedInfo } = sealed;
  return openFile({ keyPair, requestId: link.value!.requestId, fileId, enc, sealedInfo, sealedData });
}

/** Only the expected error counts as a refusal. */
async function refusal(attempt: Promise<unknown>): Promise<string> {
  try {
    await attempt;
  } catch (failure) {
    if (failure instanceof CryptoError && failure.code === 'file-open') return failure.message;
    throw failure;
  }
  throw new Error('The file was opened');
}

const attempt = (work: () => Promise<Result>) =>
  step(async () => {
    const started = version;
    result.value = null;
    announcement.value = '';
    const outcome = await work();
    if (started !== version) return;
    result.value = outcome;
    await announce(outcome.lines.join(' '));
  });

const openWithAnotherKey = () =>
  attempt(async () => {
    const current = stored.value!;
    const message = await refusal(open(await newKeys(), current));
    return { lines: [`A new key was made and tried. Refused: ${message}`] };
  });

const openChanged = () =>
  attempt(async () => {
    const current = stored.value!;
    const changed = current.sealed.sealedData.slice();
    changed[0]! ^= 1;
    const message = await refusal(open(link.value!.keys, current, changed));
    return { lines: [`One byte of the encrypted contents was changed. Refused: ${message}`] };
  });

const openAsOwner = () =>
  attempt(async () => {
    const current = stored.value!;
    const { sample } = current;
    const { name, data } = await open(link.value!.keys, current);
    const original = bytesOf(sample.text);
    if (data.length !== original.length || !original.every((byte, at) => data[at] === byte)) {
      throw new Error('The bytes differ');
    }
    return {
      lines: [`Opened: ${cleanName(name)}`, 'Every byte matches the original.'],
      contents: new TextDecoder().decode(data),
    };
  });

// The button that had the focus is gone, so the message's heading gets it.
const failed = useTemplateRef('failed');
watch(broken, () => void nextTick(() => failed.value?.focus()));
const reload = () => location.reload();
</script>

<template>
  <div class="try-it">
    <p class="visually-hidden" aria-live="polite">{{ announcement }}</p>

    <section v-if="!supported">
      <h2>This browser cannot encrypt files</h2>
      <p role="alert">Open this page in a current version of Chrome, Edge, Firefox or Safari.</p>
    </section>

    <section v-else-if="broken">
      <ViewHeading ref="failed" :level="2" stay>Something went wrong</ViewHeading>
      <p role="alert">Reload the page and try again.</p>
      <button type="button" class="primary" @click="reload">Reload</button>
    </section>

    <section v-else>
      <h2>Try it</h2>

      <div class="step">
        <h3>1. The owner creates a link</h3>
        <p>The owner's browser creates a key pair and a link. The private key never leaves that browser unlocked.</p>
        <button type="button" class="primary" @click="createLink">Create a sample link</button>
        <template v-if="link">
          <Shown label="Sample link" :value="link.url" />
          <p>
            This link is only an example. It has two pieces after the #, and browsers don't send that part when they
            load a page.
          </p>
          <p>The first piece is a token. It lets the client add files. The server stores only its SHA-256 hash.</p>
          <p>The second piece is the owner's public key. It can lock files, but not open them.</p>
        </template>
      </div>

      <div v-if="link" class="step">
        <h3>2. The client encrypts a file</h3>
        <label :for="sampleId">Sample file</label>
        <select :id="sampleId" v-model="chosenName" @change="changeSample">
          <option v-for="sample in SAMPLES" :key="sample.name" :value="sample.name">{{ sample.name }}</option>
        </select>
        <Shown label="Contents of the sample file" :value="chosen.text" />
        <button type="button" class="primary" @click="encrypt">Encrypt this file</button>
      </div>

      <template v-if="link && stored">
        <div class="step">
          <h3>3. What the server would store</h3>
          <p>
            In this demo, none of this leaves the page. The real tool also stores random ids, dates and a log of what
            happened.
          </p>
          <p><strong>The server can read</strong></p>
          <Shown label="Reference" :value="REFERENCE" />
          <Shown label="Document type" :value="DOCUMENT_LABELS[stored.sample.documentType]" />
          <Shown label="Size of the encrypted file" :value="`${stored.sealed.sealedData.length} bytes`" />
          <Shown label="Hash of the link's token" :value="link.tokenHash" />
          <Shown label="Hash of the encrypted file" :value="stored.sealed.sha256" />
          <Shown label="Public value for this file" :value="encodeBase64url(stored.sealed.enc)" />
          <p><strong>The server can't read</strong></p>
          <Shown label="Encrypted name and type" :value="encodeBase64url(stored.sealed.sealedInfo)" />
          <Shown label="Encrypted contents" :value="encodeBase64url(stored.sealed.sealedData)" />
        </div>

        <div class="step">
          <h3>4. Who can open it</h3>
          <p>Each button really tries to open the encrypted file, with the same code as the owner's page.</p>
          <button type="button" @click="openWithAnotherKey">Open with a different key</button>
          <button type="button" @click="openChanged">Open with one byte changed</button>
          <button type="button" @click="openAsOwner">Open with the owner's key</button>
          <div v-if="result" class="result">
            <p v-for="line in result.lines" :key="line"><strong>{{ line }}</strong></p>
            <pre v-if="result.contents !== undefined" class="shown code">{{ result.contents }}</pre>
          </div>
        </div>
      </template>
    </section>
  </div>
</template>
