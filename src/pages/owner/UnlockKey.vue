<script setup lang="ts">
import { ref } from 'vue';
import { unlockOwnerKey, type LockedKey } from '../../shared/crypto/owner-key';
import { messageOf } from '../shared/http';
import { announce } from '../shared/state';
import CodeField from './CodeField.vue';
import { keyPair } from './session';

const props = defineProps<{ lockedKey: LockedKey }>();

const typed = ref('');
const error = ref('');
const busy = ref(false);

async function unlock() {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    keyPair.value = await unlockOwnerKey(props.lockedKey, typed.value);
    typed.value = '';
    void announce('Unlocked.');
  } catch (failure) {
    error.value = messageOf(failure);
  }
  busy.value = false;
}
</script>

<template>
  <section>
    <h2>Unlock</h2>
    <p>
      Enter your recovery code to create requests and open files. Without it, you can still see the list and the
      log, and close and delete requests.
    </p>
    <form @submit.prevent="unlock">
      <CodeField v-model="typed" label="Recovery code" />
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button type="submit" class="primary" :disabled="busy">Unlock</button>
    </form>
  </section>
</template>
