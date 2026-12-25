<script setup lang="ts">
const CAN = 'Can read the files';
const CANNOT = "Can't read the files";
const BOXES = [
  {
    name: 'Client browser',
    does: 'Opens the link, with no account. Encrypts each file for the owner.',
    access: CAN,
    sends: "Encrypted files and the link's token",
  },
  {
    name: 'Client Worker, public',
    does: 'Checks every link and enforces the limits. Has no way to list, download or delete files for a client.',
    access: CANNOT,
    sends: 'Encrypted files',
  },
  {
    name: 'Storage in the European Union',
    does: 'R2 keeps the encrypted files. The D1 database keeps the requests, the encrypted file names and the log.',
    access: CANNOT,
    sends: 'Encrypted files',
  },
  {
    name: 'Owner Worker, behind Cloudflare Access',
    does: 'Lets in one email address only, and checks every sign-in itself. Deletes expired requests every 10 minutes.',
    access: CANNOT,
    sends: 'Encrypted files',
  },
  {
    name: 'Owner browser',
    does: 'Creates requests and links. Unlocks the private key and decrypts the files.',
    access: CAN,
  },
];
</script>

<template>
  <ol class="drawing">
    <li v-for="box in BOXES" :key="box.name">
      <div class="box" :class="{ reads: box.access === CAN }">
        <p><strong>{{ box.name }}</strong></p>
        <p>{{ box.does }}</p>
        <p>{{ box.access }}</p>
      </div>
      <!-- The arrow itself is drawn by the style sheet. -->
      <p v-if="box.sends" class="arrow">{{ box.sends }}</p>
    </li>
  </ol>
</template>
