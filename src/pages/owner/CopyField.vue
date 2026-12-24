<script setup lang="ts">
import { ref, useId, useTemplateRef } from 'vue';
import { announce } from '../shared/state';

const props = defineProps<{ label: string; value: string; button: string }>();

const labelId = useId();
const text = useTemplateRef<HTMLElement>('text');
const note = ref('');

async function copy() {
  note.value = '';
  try {
    await navigator.clipboard.writeText(props.value);
    note.value = 'Copied.';
  } catch {
    text.value?.focus();
    getSelection()?.selectAllChildren(text.value!);
    note.value = 'Copying did not work. The text is selected, so you can copy it yourself.';
  }
  await announce(note.value);
}
</script>

<template>
  <p :id="labelId" class="label">{{ label }}</p>
  <!-- Not a form field: Firefox writes the contents of text fields to disk. -->
  <div ref="text" class="shown code" role="group" tabindex="0" :aria-labelledby="labelId">{{ value }}</div>
  <button type="button" @click="copy">{{ button }}</button>
  <p v-if="note">{{ note }}</p>
</template>
