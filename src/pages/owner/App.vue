<script setup lang="ts">
import { ref, shallowRef, watchEffect } from 'vue';
import type { LockedKey } from '../../shared/crypto/owner-key';
import { messageOf } from '../shared/http';
import { formatTime } from '../shared/format';
import { announce, announcement, broken, showFirst } from '../shared/state';
import ViewHeading from '../shared/ViewHeading.vue';
import { getKey, listRequests, type Listing } from './api';
import EventLog from './EventLog.vue';
import NewRequest from './NewRequest.vue';
import RequestList from './RequestList.vue';
import { expired, keyPair } from './session';
import SetupKey from './SetupKey.vue';
import UnlockKey from './UnlockKey.vue';

/** Undefined while loading, null before setup. */
const lockedKey = shallowRef<LockedKey | null>();
const listing = shallowRef<Listing>();
const updatedAt = ref(0);
const error = ref('');
let latest = 0;

async function refresh() {
  const mine = ++latest;
  error.value = '';
  try {
    const answer = await listRequests();
    // An older answer that arrives late is dropped.
    if (mine !== latest) return false;
    listing.value = answer;
    updatedAt.value = Date.now();
    return true;
  } catch (failure) {
    error.value = messageOf(failure);
    return false;
  }
}

/** The Refresh button. Other reloads have their own announcement. */
async function update() {
  if (await refresh()) void announce(`List updated at ${formatTime(updatedAt.value)}.`);
}

watchEffect(() => {
  if (expired.value) void showFirst('Your sign-in has expired');
  else if (lockedKey.value === null) void showFirst('Set up your key');
  else if (lockedKey.value) void showFirst('Unlock');
  // The message itself is an alert.
  else if (error.value) void showFirst('');
});

async function load() {
  error.value = '';
  try {
    lockedKey.value = await getKey();
  } catch (failure) {
    error.value = messageOf(failure);
    return;
  }
  if (lockedKey.value) await refresh();
}

function ready(saved: LockedKey) {
  lockedKey.value = saved;
  void refresh();
}

const reload = () => location.reload();

void load();
</script>

<template>
  <main>
    <h1>File requests</h1>
    <p class="visually-hidden" aria-live="polite">{{ announcement }}</p>

    <section v-if="expired">
      <ViewHeading :level="2">Your sign-in has expired</ViewHeading>
      <p role="alert">Reload the page, sign in, and then enter your recovery code again.</p>
      <button type="button" class="primary" @click="reload">Reload</button>
    </section>

    <section v-else-if="broken">
      <ViewHeading :level="2">Something went wrong</ViewHeading>
      <p role="alert">Reload the page and try again.</p>
      <button type="button" class="primary" @click="reload">Reload</button>
    </section>

    <template v-else>
      <div v-if="error" class="card">
        <p class="error" role="alert">{{ error }}</p>
        <button type="button" @click="lockedKey === undefined ? load() : refresh()">Try again</button>
      </div>
      <p v-if="lockedKey === undefined && !error">Loading…</p>
      <SetupKey v-else-if="lockedKey === null" @done="ready" />
      <template v-else-if="lockedKey">
        <NewRequest v-if="keyPair" @changed="refresh" />
        <UnlockKey v-else :locked-key="lockedKey" />
        <template v-if="listing">
          <RequestList :requests="listing.requests" :updated-at="updatedAt" @changed="refresh" @refresh="update" />
          <EventLog :events="listing.events" :requests="listing.requests" />
        </template>
        <p v-else-if="!error">Loading your requests…</p>
      </template>
    </template>
  </main>
</template>
