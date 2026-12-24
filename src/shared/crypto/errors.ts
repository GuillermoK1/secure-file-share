const MESSAGES = {
  'recovery-code-format': 'That does not look like a recovery code. Check it and try again.',
  'owner-key-unlock':
    'The key could not be unlocked. Check the recovery code. If it is correct, the saved key has been changed or damaged.',
  'link-invalid': 'This link is incomplete or damaged. Ask for it to be sent again.',
  'file-open':
    'This file could not be opened. It may be damaged, or it was made for a different key or request.',
  'version-unsupported': 'This was made by a newer version of the app. Reload the page and try again.',
  'input-invalid': 'Some of the data for this action is not valid. Reload the page and try again.',
} as const;

export type CryptoErrorCode = keyof typeof MESSAGES;

export class CryptoError extends Error {
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode) {
    super(MESSAGES[code]);
    this.name = 'CryptoError';
    this.code = code;
  }
}
