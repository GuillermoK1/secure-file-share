<script setup lang="ts">
import { onMounted, useTemplateRef } from 'vue';
import { isOpen } from './state';

// `stay` is for a section that only appears next to the view's own heading.
const props = defineProps<{ level: 1 | 2 | 3; stay?: boolean }>();

// When a view changes, its heading gets the focus, but not when the page first opens.
const heading = useTemplateRef<HTMLElement>('heading');
const focus = () => heading.value?.focus();
onMounted(() => {
  if (!props.stay && isOpen()) focus();
});
defineExpose({ focus });
</script>

<template>
  <component :is="`h${level}`" ref="heading" tabindex="-1"><slot /></component>
</template>
