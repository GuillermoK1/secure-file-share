<script setup lang="ts">
import { useId } from 'vue';

defineProps<{ label: string; value: string }>();
const labelId = useId();
</script>

<template>
  <p :id="labelId" class="label">{{ label }}</p>
  <!-- Plain text: never something to click, and never a form field. -->
  <pre class="shown code" role="group" :aria-labelledby="labelId">{{ value }}</pre>
</template>
