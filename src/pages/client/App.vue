<script setup lang="ts">
import { ref, shallowRef, watchEffect } from 'vue';
import { parseClientLink } from '../../shared/crypto/link';
import { MAX_FILES_PER_REQUEST } from '../../shared/limits';
import { DOCUMENT_LABELS, formatDate, formatSize } from '../shared/format';
import { messageOf } from '../shared/http';
import { announcement, broken, showFirst } from '../shared/state';
import ViewHeading from '../shared/ViewHeading.vue';
import { getRequest, type RequestInfo } from './api';
import PrivacyLink from './PrivacyLink.vue';
import SendFiles from './SendFiles.vue';

type View =
  | { name: 'loading' }
  | { name: 'unsupported' }
  | { name: 'problem'; message: string; advice: string; retry: boolean }
  | { name: 'ready'; token: string; publicKey: CryptoKey; request: RequestInfo };

const view = shallowRef<View>({ name: 'loading' });
const recipient = __RECIPIENT_NAME__;
const attempts = ref(0);
const ASK_AGAIN = 'Ask the person who sent it to send you a new link.';

async function load() {
  attempts.value += 1;
  view.value = { name: 'loading' };
  if (!window.isSecureContext || !globalThis.crypto?.subtle) {
    view.value = { name: 'unsupported' };
    return;
  }
  try {
    // Read from the address each time, so that nothing has to be stored.
    const { token, publicKey } = await parseClientLink(location.hash);
    view.value = { name: 'ready', token, publicKey, request: await getRequest(token) };
  } catch (failure) {
    // A CryptoError and a Failure both carry a code.
    const { code } = failure as { code?: string };
    const dead = code === 'link-invalid' || code === 'link-unavailable';
    view.value = { name: 'problem', message: messageOf(failure), advice: dead ? ASK_AGAIN : '', retry: !dead };
  }
}

watchEffect(() => {
  const current = view.value;
  if (current.name === 'ready') void showFirst(`Request ${current.request.reference}`);
  else if (current.name === 'problem') void showFirst('The files cannot be sent');
  else if (current.name === 'unsupported') void showFirst('This browser cannot encrypt files');
});

addEventListener('hashchange', () => location.reload());
const reload = () => location.reload();

void load();
</script>

<template>
  <main>
    <h1>Send files securely</h1>
    <p class="visually-hidden" aria-live="polite">{{ announcement }}</p>

    <section v-if="broken">
      <ViewHeading :level="2">Something went wrong</ViewHeading>
      <p role="alert">Reload the page and try again.</p>
      <button type="button" class="primary" @click="reload">Reload</button>
    </section>

    <p v-else-if="view.name === 'loading'">Loading…</p>

    <section v-else-if="view.name === 'unsupported'">
      <ViewHeading :level="2">This browser cannot encrypt files</ViewHeading>
      <p role="alert">Open the link in a current version of Chrome, Edge, Firefox or Safari.</p>
    </section>

    <section v-else-if="view.name === 'problem'" :key="attempts">
      <ViewHeading :level="2">The files cannot be sent</ViewHeading>
      <p role="alert">{{ view.message }} {{ view.advice }}</p>
      <button v-if="view.retry" type="button" class="primary" @click="load">Try again</button>
      <PrivacyLink />
    </section>

    <template v-else>
      <section>
        <ViewHeading :level="2">Request {{ view.request.reference }}</ViewHeading>
        <p><strong>{{ recipient }}</strong> receives your files, for reference {{ view.request.reference }}.</p>
        <p>{{ recipient }} asks for these documents to do its work for you:</p>
        <ul>
          <li v-for="type in view.request.documentTypes" :key="type">{{ DOCUMENT_LABELS[type] }}</li>
        </ul>
        <p>Your files are encrypted on this device. Only {{ recipient }} can open them.</p>
        <p>
          The link stops working on {{ formatDate(view.request.expiresAt) }}.<br>
          The files are deleted on {{ formatDate(view.request.deleteAt) }} at the latest.
        </p>
        <p>
          Limits: up to {{ MAX_FILES_PER_REQUEST }} files, each {{ formatSize(view.request.maxFileBytes) }} at most.
        </p>
        <PrivacyLink />
      </section>
      <SendFiles :token="view.token" :public-key="view.publicKey" :request="view.request" />
    </template>
  </main>
</template>
