<script setup lang="ts">
// The fixed text is exactly that of docs/demo-page.md, and a test compares the two.
import { DELETE_AFTER_DAYS, EVENT_KEEP_DAYS } from '../../../shared/limits';
import Drawing from './Drawing.vue';
import TryIt from './TryIt.vue';
</script>

<template>
  <main>
    <h1>Secure file requests: demo</h1>
    <p>
      An accountant or lawyer sends a client a link. The client uploads documents, and only the person who asked can
      open them.
    </p>
    <p>
      This page runs the tool's own encryption code in your browser, on made-up sample files. Nothing is uploaded, and
      the page's security policy blocks the usual ways to send data in the background. To check, open the network tab in
      your browser's developer tools before you start.
    </p>

    <TryIt />

    <section>
      <h2>Why the link can't open files</h2>
      <p>
        The client's browser locks each file with the owner's public key. Only the owner's private key can unlock it,
        and that key is never in the link. Someone who intercepts the link can't read what the client sent.
      </p>
      <p>
        The server can't open the files either. It stores the owner's private key only in locked form, and the recovery
        code that unlocks it is never sent to the server.
      </p>
      <p>
        The encryption is HPKE, a published standard (RFC 9180), with P-256 keys and AES-256-GCM. A changed byte, a
        swapped file or a wrong key gives an error, never a damaged file.
      </p>
    </section>

    <section>
      <h2>How the parts fit together</h2>
      <p>Files can be read only in the two browsers. A Worker is a small program on Cloudflare's servers.</p>
      <Drawing />
      <p>The pages are built with Vue 3 and TypeScript.</p>
    </section>

    <section>
      <h2>What this design doesn't protect against</h2>
      <ul>
        <li>A lost recovery code. Nobody can recover the files, not even the owner.</li>
        <li>
          Changed website code. Someone who takes over the Cloudflare account, or the account that holds the code, could
          publish a page that leaks files.
        </li>
        <li>Harmful files. The server can't scan what it can't read, so the owner gets a warning before each download.</li>
        <li>
          A link in the wrong hands. It can't open files, but it can be used to send unwanted ones until it expires or
          the owner closes it.
        </li>
        <li>
          Details that stay readable. The server can read the reference, the types of documents asked for, the file
          sizes and the times.
        </li>
        <li>
          An unaudited library. The encryption library, @hpke/core, passes the standard's official test vectors, but it
          has not been formally audited.
        </li>
      </ul>
    </section>

    <section>
      <h2>Data protection</h2>
      <p>
        The tool supports GDPR duties. It encrypts files before they are sent, stores them in the European Union and
        deletes them at the latest {{ DELETE_AFTER_DAYS }} days after the link expires or is closed. It keeps a log
        without names or IP addresses for {{ EVENT_KEEP_DAYS }} days. A business that uses it still has its own duties
        under the GDPR.
      </p>
    </section>
  </main>
</template>
