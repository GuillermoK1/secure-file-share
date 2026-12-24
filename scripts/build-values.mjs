// Checks for the values that are built into the pages. None has a default.

/** The same rule as buildClientLink: an exact https origin, or http for localhost. */
export function checkClientOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  const secure = url?.protocol === 'https:' || (url?.protocol === 'http:' && url.hostname === 'localhost');
  if (!secure || url.origin !== value) {
    throw new Error(
      'CLIENT_ORIGIN must be the exact address that client links point to, such as https://files.example.com ' +
        '(no path or slash at the end; http only for localhost).',
    );
  }
  return value;
}

export function checkRecipientName(value) {
  const valid =
    typeof value === 'string' &&
    value.trim() === value &&
    [...value].length >= 1 &&
    [...value].length <= 80 &&
    !/[\p{Cc}\p{Cs}]/u.test(value);
  if (!valid) {
    throw new Error(
      'RECIPIENT_NAME must say who receives the files: 1 to 80 characters, with no space at either end.',
    );
  }
  return value;
}

export function checkPrivacyContact(value) {
  const valid =
    typeof value === 'string' && value.length <= 254 && /^[A-Za-z0-9._+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z0-9-]+$/.test(value);
  if (!valid) {
    throw new Error(
      'PRIVACY_CONTACT must be one plain email address for questions about personal data, such as privacy@example.com.',
    );
  }
  return value;
}
