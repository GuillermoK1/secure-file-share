<script setup lang="ts">
// The text is exactly that of docs/privacy-notice.md, and a test compares the two.
import { D1_RECOVERY_DAYS, DELETE_AFTER_DAYS, EVENT_KEEP_DAYS, MAX_LIFETIME_DAYS } from '../../shared/limits';

const recipient = __RECIPIENT_NAME__;
const contact = __PRIVACY_CONTACT__;
</script>

<template>
  <main>
    <h1>Privacy notice</h1>
    <p>Last changed: 24 December 2026</p>
    <p>This notice is about the files and data you send through a link from {{ recipient }}.</p>

    <section>
      <h2>Who is responsible</h2>
      <p>
        {{ recipient }} asks for your documents and decides how they are used. For any question or request about your
        data, write to <a :href="`mailto:${contact}`">{{ contact }}</a>.
      </p>
    </section>

    <section>
      <h2>What is collected, and why</h2>
      <ul>
        <li>
          Your files, with their names and types. {{ recipient }} needs the documents it asks for to do its work for
          you. They are encrypted on your device, and only {{ recipient }} can open them.
        </li>
        <li>The reference and the list of documents asked for. They tell you what to send.</li>
        <li>
          A log of what happened and when, such as "file received". It shows who did what. It has no names, file names
          or IP addresses.
        </li>
      </ul>
      <p>
        The legal basis is normally your contract with {{ recipient }}, or steps you asked for before signing one
        (Article 6(1)(b) of the GDPR). For some documents it is a legal duty (Article 6(1)(c)). {{ recipient }} can
        tell you which one applies to a document.
      </p>
      <p>
        You don't have to use this tool. You can ask {{ recipient }} for another way to hand over your documents.
        Without a document, {{ recipient }} may not be able to do the work that needs it.
      </p>
    </section>

    <section>
      <h2>Who else is involved</h2>
      <p>
        Cloudflare, Inc., a company in the United States, runs the servers on behalf of {{ recipient }}. Your files,
        the reference, the list of documents and the log are stored in the European Union. Your files and their names
        are stored only in encrypted form, and Cloudflare has no key to open them.
      </p>
      <p>
        Your connection may pass through a Cloudflare server outside the European Union. Like any web host, Cloudflare
        sees your IP address while it delivers the page. This tool does not store it. Cloudflare's data processing
        agreement covers transfers to other countries, through the EU-U.S. Data Privacy Framework and the European
        Commission's standard contractual clauses.
      </p>
      <p>This tool has no analytics and no advertising. It makes no automated decisions about you.</p>
    </section>

    <section>
      <h2>How long it is kept</h2>
      <ul>
        <li>
          Your files, their names, the reference and the list of documents are deleted automatically, at the latest
          {{ DELETE_AFTER_DAYS }} days after the link expires or is closed. A link works for {{ MAX_LIFETIME_DAYS }}
          days at most.
        </li>
        <li>What is left of an upload that did not finish is removed within about two hours.</li>
        <li>The log is kept for {{ EVENT_KEEP_DAYS }} days.</li>
        <li>
          Deleted database records can be recovered for {{ D1_RECOVERY_DAYS }} more days. These are the reference, the
          list of documents, the encrypted file names and the log. Your files are not in that database, so they cannot
          be recovered.
        </li>
        <li>
          {{ recipient }} keeps the copies it downloads in its own records, for as long as its work or the law
          requires. Ask {{ recipient }} how long that is.
        </li>
      </ul>
    </section>

    <section>
      <h2>Cookies</h2>
      <p>
        The pages you use set no cookies and store nothing on your device. {{ recipient }} signs in on a separate page,
        which uses a sign-in cookie from Cloudflare Access. That cookie is never set for you.
      </p>
    </section>

    <section>
      <h2>Your rights</h2>
      <p>
        You can ask {{ recipient }} for a copy of your data, to correct or delete it, to limit how it is used, to object
        to its use, or to give it to you in a form you can take elsewhere. Write to <a :href="`mailto:${contact}`">{{ contact }}</a>.
      </p>
      <p>You can also complain to the data protection authority of your country.</p>
    </section>
  </main>
</template>
