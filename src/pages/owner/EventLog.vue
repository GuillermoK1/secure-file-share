<script setup lang="ts">
import { computed, ref } from 'vue';
import { formatDate } from '../shared/format';
import type { LogEvent, StoredRequest } from './api';

const props = defineProps<{ events: LogEvent[]; requests: StoredRequest[] }>();

const FIRST = 50;
const EVENTS: Record<string, string> = {
  'key-saved': 'Key saved',
  'request-created': 'Request created',
  'request-closed': 'Request closed',
  'request-deleted': 'Request deleted',
  'request-delete-failed': 'Deletion failed',
  'file-received': 'File received',
  'file-failed': 'File upload failed',
  'file-downloaded': 'File downloaded',
};
const ACTORS: Record<string, string> = { owner: 'by you', client: 'by the client', system: 'automatically' };

/** An unfinished upload that the cleanup job removed. */
const removed = (event: LogEvent) => event.type === 'file-failed' && event.actor === 'system';

const all = ref(false);
const shown = computed(() => (all.value ? props.events : props.events.slice(0, FIRST)));
const references = computed(() => new Map(props.requests.map((request) => [request.id, request.reference])));
</script>

<template>
  <section>
    <h2>Log</h2>
    <p v-if="!events.length">Nothing has happened yet.</p>
    <ul class="plain">
      <li v-for="(event, index) in shown" :key="index">
        {{ formatDate(event.at) }}<br>
        <strong v-if="removed(event)">Unfinished upload removed automatically</strong>
        <template v-else>
          <strong>{{ EVENTS[event.type] ?? event.type }}</strong> {{ ACTORS[event.actor] ?? `by ${event.actor}` }}
        </template>
        <template v-if="event.requestId">
          <br>Request: {{ references.get(event.requestId) ?? 'Deleted request' }}
        </template>
      </li>
    </ul>
    <button v-if="!all && events.length > FIRST" type="button" @click="all = true">
      Show {{ events.length - FIRST }} more
    </button>
  </section>
</template>
