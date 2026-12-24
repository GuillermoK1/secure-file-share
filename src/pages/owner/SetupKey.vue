<script setup lang="ts">
import { ref } from 'vue';
import { createOwnerKey, unlockOwnerKey, type LockedKey } from '../../shared/crypto/owner-key';
import CopyField from './CopyField.vue';
import { Failure, messageOf } from '../shared/http';
import ViewHeading from '../shared/ViewHeading.vue';
import { getKey, saveKey } from './api';
import CodeField from './CodeField.vue';
import { keyPair } from './session';

const emit = defineEmits<{ done: [lockedKey: LockedKey] }>();

const step = ref<'explain' | 'show' | 'type' | 'taken'>('explain');
const code = ref('');
const typed = ref('');
const error = ref('');
const busy = ref(false);
let locked: LockedKey | null = null;

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await action();
  } catch (failure) {
    error.value = messageOf(failure);
  }
  busy.value = false;
}

const create = () =>
  run(async () => {
    const created = await createOwnerKey();
    locked = created.lockedKey;
    code.value = created.recoveryCode;
    step.value = 'show';
  });

function goTo(next: 'show' | 'type') {
  error.value = '';
  step.value = next;
}

const sameKey = (a: LockedKey, b: LockedKey) =>
  a.version === b.version && a.salt === b.salt && a.nonce === b.nonce && a.ciphertext === b.ciphertext;

/** True if the new key is the saved one now, false if another one is. */
async function store(lockedKey: LockedKey): Promise<boolean> {
  try {
    await saveKey(lockedKey);
    return true;
  } catch (failure) {
    if (!(failure instanceof Failure) || failure.code !== 'key-exists') {
      throw new Failure(`${messageOf(failure)} Keep your recovery code: it may already be in use.`);
    }
  }
  // It can be this very key, saved by an earlier try whose answer got lost.
  const saved = await getKey().catch(() => null);
  if (!saved) {
    throw new Failure(
      'A key has already been saved, but it could not be read. Keep your recovery code: it may already be in use. ' +
        'Try again.',
    );
  }
  return sameKey(saved, lockedKey);
}

// The key is saved only after the typed code has opened it.
const save = () =>
  run(async () => {
    const lockedKey = locked!;
    const pair = await unlockOwnerKey(lockedKey, typed.value);
    const stored = await store(lockedKey);
    typed.value = '';
    code.value = '';
    if (!stored) {
      locked = null;
      step.value = 'taken';
      return;
    }
    keyPair.value = pair;
    emit('done', lockedKey);
  });
</script>

<template>
  <section v-if="step === 'explain'">
    <ViewHeading :level="2">Set up your key</ViewHeading>
    <p>Files are encrypted before they leave your client's device. Only your key can open them.</p>
    <p>
      Your key is protected by a <strong>recovery code</strong>, which you will see once, in the next step. Save it
      in a password manager.
    </p>
    <p class="warning">
      <strong>A lost code cannot be replaced.</strong> Without it, nobody can open the files: not you, and not us.
    </p>
    <button type="button" class="primary" :disabled="busy" @click="create">Create my recovery code</button>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>

  <section v-else-if="step === 'show'">
    <ViewHeading :level="2">Save your recovery code</ViewHeading>
    <p>Save this code now, somewhere safe. A lost code cannot be replaced.</p>
    <CopyField label="Your recovery code" :value="code" button="Copy code" />
    <button type="button" class="primary" @click="goTo('type')">I have saved it</button>
  </section>

  <section v-else-if="step === 'type'">
    <ViewHeading :level="2">Type your recovery code</ViewHeading>
    <p>This checks that the code you saved works.</p>
    <form @submit.prevent="save">
      <CodeField v-model="typed" label="Recovery code" />
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button type="submit" class="primary" :disabled="busy">Check the code and save my key</button>
      <button type="button" @click="goTo('show')">Show the code again</button>
    </form>
  </section>

  <section v-else>
    <ViewHeading :level="2">A key already exists</ViewHeading>
    <p role="alert">
      A key has already been saved, perhaps in another tab. The code you just saw is not used. Reload the page.
    </p>
  </section>
</template>
