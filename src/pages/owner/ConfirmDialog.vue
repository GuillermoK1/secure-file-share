<script setup lang="ts">
import { onBeforeUnmount, onMounted, useId, useTemplateRef } from 'vue';

const props = defineProps<{ title: string; action: string; opener: HTMLElement }>();
const emit = defineEmits<{ confirm: []; cancel: [] }>();

const titleId = useId();
const dialog = useTemplateRef<HTMLDialogElement>('dialog');

onMounted(() => dialog.value?.showModal());
// Safari doesn't focus a clicked button, so the opener is passed in instead of read from the focus.
onBeforeUnmount(() => {
  dialog.value?.close();
  if (props.opener.isConnected) props.opener.focus();
});
</script>

<template>
  <dialog ref="dialog" :aria-labelledby="titleId" @cancel.prevent="emit('cancel')">
    <h2 :id="titleId">{{ title }}</h2>
    <slot />
    <!-- The safe choice comes first and has the focus. -->
    <button type="button" class="primary" autofocus @click="emit('cancel')">Cancel</button>
    <button type="button" class="danger" @click="emit('confirm')">{{ action }}</button>
  </dialog>
</template>
