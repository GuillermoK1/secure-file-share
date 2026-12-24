// Made-up build values for tests only. A deployment has to set the real ones itself.
export const SAMPLE_VALUES = {
  CLIENT_ORIGIN: 'http://localhost:8790',
  RECIPIENT_NAME: 'Example Accounting',
  PRIVACY_CONTACT: 'privacy@example.com',
};

/** A value that is already set wins. */
export function fillSampleValues(env) {
  for (const [name, value] of Object.entries(SAMPLE_VALUES)) env[name] ??= value;
  return env;
}
