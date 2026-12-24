<script setup lang="ts">
import { ref, useId } from 'vue';
import { createLinkToken, hashLinkToken } from '../../shared/crypto/link-token';
import { buildClientLink } from '../../shared/crypto/link';
import { DOCUMENT_TYPES, REFERENCE_PATTERN, type DocumentType } from '../../shared/fields';
import { DEFAULT_LIFETIME_DAYS, MAX_LIFETIME_DAYS, MAX_REFERENCE_CHARS, MIN_LIFETIME_DAYS } from '../../shared/limits';
import CopyField from './CopyField.vue';
import { DOCUMENT_LABELS, formatDate } from '../shared/format';
import { messageOf } from '../shared/http';
import ViewHeading from '../shared/ViewHeading.vue';
import { createRequest } from './api';
import { keyPair } from './session';

const emit = defineEmits<{ changed: [] }>();

const referenceId = useId();
const hintId = useId();
const lifetimeId = useId();
const lifetimes = Array.from({ length: MAX_LIFETIME_DAYS - MIN_LIFETIME_DAYS + 1 }, (_, i) => MIN_LIFETIME_DAYS + i);

const reference = ref('');
const documentTypes = ref<DocumentType[]>([]);
const lifetimeDays = ref(DEFAULT_LIFETIME_DAYS);
const error = ref('');
const busy = ref(false);
const created = ref<{ reference: string; link: string; expiresAt: number } | null>(null);

function problem(name: string): string {
  if (!name) return 'Enter a reference.';
  if (name.length > MAX_REFERENCE_CHARS || !REFERENCE_PATTERN.test(name)) {
    return 'Use letters without accents, digits, spaces and . _ / - in the reference, starting with a letter or digit.';
  }
  return documentTypes.value.length ? '' : 'Choose at least one document type.';
}

async function create() {
  if (busy.value) return;
  const name = reference.value.trim();
  error.value = problem(name);
  const pair = keyPair.value;
  if (error.value || !pair) return;
  busy.value = true;
  try {
    // A new token every time, also after an error.
    const token = createLinkToken();
    const link = await buildClientLink(__CLIENT_ORIGIN__, token, pair.publicKey);
    const { expiresAt } = await createRequest({
      reference: name,
      documentTypes: DOCUMENT_TYPES.filter((type) => documentTypes.value.includes(type)),
      lifetimeDays: lifetimeDays.value,
      tokenHash: await hashLinkToken(token),
    });
    created.value = { reference: name, link, expiresAt };
    reference.value = '';
    documentTypes.value = [];
    lifetimeDays.value = DEFAULT_LIFETIME_DAYS;
    emit('changed');
  } catch (failure) {
    error.value = messageOf(failure);
  }
  busy.value = false;
}

function done() {
  created.value = null;
  busy.value = false;
}
</script>

<template>
  <section v-if="created">
    <ViewHeading :level="2">Link for {{ created.reference }}</ViewHeading>
    <p class="warning">
      <strong>Copy the link now. It cannot be shown again.</strong> If it gets lost, delete this request and create a
      new one.
    </p>
    <CopyField label="Client link" :value="created.link" button="Copy link" />
    <p>Send it to your client. It works until {{ formatDate(created.expiresAt) }}.</p>
    <button type="button" class="primary" @click="done">Done</button>
  </section>

  <section v-else>
    <ViewHeading :level="2">New request</ViewHeading>
    <form @submit.prevent="create">
      <label :for="referenceId">Reference</label>
      <p :id="hintId" class="hint">
        Use a neutral one, such as 2026-014. Never a client's name, because the server can read it.
      </p>
      <input
        :id="referenceId"
        v-model="reference"
        type="text"
        :maxlength="MAX_REFERENCE_CHARS"
        :aria-describedby="hintId"
        autocomplete="off"
        spellcheck="false"
      >
      <fieldset>
        <legend>Documents to ask for</legend>
        <p class="hint">Ask only for what you need.</p>
        <label v-for="type in DOCUMENT_TYPES" :key="type" class="choice">
          <input v-model="documentTypes" type="checkbox" :value="type">
          {{ DOCUMENT_LABELS[type] }}
        </label>
      </fieldset>
      <label :for="lifetimeId">Link lifetime</label>
      <select :id="lifetimeId" v-model="lifetimeDays">
        <option v-for="days in lifetimes" :key="days" :value="days">{{ days }} {{ days === 1 ? 'day' : 'days' }}</option>
      </select>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button type="submit" class="primary" :disabled="busy">Create link</button>
    </form>
  </section>
</template>
