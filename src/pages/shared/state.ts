import { nextTick, ref } from 'vue';

/** An unexpected error happened somewhere in the page. */
export const broken = ref(false);

/** Read out by screen readers. */
export const announcement = ref('');

let opened = false;

/** True once the first view is on screen. A page that has just opened doesn't move the focus. */
export const isOpen = () => opened;

/** Called for every view. Only the first one is announced: later ones get the focus on their heading. */
export async function showFirst(name: string): Promise<void> {
  if (opened) return;
  // After the view is on screen, so that its heading stays where it is.
  await nextTick();
  opened = true;
  await announce(name);
}

export async function announce(text: string): Promise<void> {
  // Emptied first, so that the same text is read again.
  announcement.value = '';
  await nextTick();
  announcement.value = text;
}
