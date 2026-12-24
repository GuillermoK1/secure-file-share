<script setup lang="ts">
import { ref, useId } from 'vue';

defineProps<{ label: string }>();
const code = defineModel<string>({ required: true });

const id = useId();
const shown = ref(false);
</script>

<template>
  <label :for="id">{{ label }}</label>
  <!-- A password field, so that the browser doesn't remember the text or send it to a spelling service. -->
  <input
    :id="id"
    v-model="code"
    class="code"
    :type="shown ? 'text' : 'password'"
    autocomplete="off"
    autocapitalize="characters"
    autocorrect="off"
    spellcheck="false"
  >
  <button type="button" :aria-pressed="shown" @click="shown = !shown">Show what I type</button>
</template>
