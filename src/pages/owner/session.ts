// What the owner page knows about the sign-in and the key. Nothing here is ever stored.
import { shallowRef, ref } from 'vue';

/** The sign-in ran out. Only a reload gets past this. */
export const expired = ref(false);

/** The unlocked key. A shallow ref, so that Vue never looks inside it. */
export const keyPair = shallowRef<CryptoKeyPair | null>(null);

export function expire(): void {
  keyPair.value = null;
  expired.value = true;
}

addEventListener('pagehide', () => {
  keyPair.value = null;
});
