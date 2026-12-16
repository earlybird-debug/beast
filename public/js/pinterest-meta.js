/* Shared Pinterest partner-search country list (used by the server and Settings). */

export const PINTEREST_COUNTRIES = [
  { code: 'US', name: 'United States' },
  { code: 'AU', name: 'Australia' },
  { code: 'CA', name: 'Canada' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'IE', name: 'Ireland' },
  { code: 'NZ', name: 'New Zealand' },
];

export const PINTEREST_COUNTRY_CODES = new Set(PINTEREST_COUNTRIES.map((country) => country.code));
