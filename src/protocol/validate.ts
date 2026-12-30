// Input rules. The enclave service enforces the same rules; the desktop apps
// use these to report problems before sending.

export const MAX_TITLE = 200;
export const MAX_DESCRIPTION = 10000;
export const MAX_MESSAGE = 10000;
export const MAX_AWARD_BATCH = 100;

export const TAG_GROUPS = [
  { name: "IT and software", tags: ["Software development", "Cloud and hosting", "Information security", "Data and AI", "Hardware"] },
  { name: "Professional services", tags: ["Consulting", "Legal", "Finance and accounting", "Human resources", "Translation"] },
  { name: "Marketing and design", tags: ["Advertising and marketing", "Graphic and UI design", "Video production", "Event planning"] },
  { name: "Manufacturing and procurement", tags: ["Raw materials", "Components", "Contract manufacturing", "Packaging and printing", "Office supplies"] },
  { name: "Engineering and operations", tags: ["Construction and renovation", "Equipment maintenance", "Logistics and transport", "Cleaning and security"] },
  { name: "Other", tags: ["Other"] },
];

const TAGS = new Set(TAG_GROUPS.flatMap((g) => g.tags));

export const isValidId = (s: string) => /^[0-9a-f]{32}$/.test(s);
export const isValidEmail = (s: string) => s.length <= 254 && s.includes("@") && /^[\x21-\x7e]+$/.test(s);
export const isValidPrice = (s: string) => /^(0|[1-9][0-9]{0,14})(\.[0-9]{1,4})?$/.test(s);
export const isValidCurrency = (s: string) => /^[A-Z]{3}$/.test(s);

const isValidText = (s: string, max: number) =>
  s.isWellFormed() && /[^ \t\r\n]/.test(s) && [...s].length <= max && !s.includes("\0");

export const isValidTitle = (s: string) => isValidText(s, MAX_TITLE) && !/[\x00-\x1f\x7f]/.test(s);
export const isValidDescription = (s: string) => isValidText(s, MAX_DESCRIPTION);
export const isValidMessage = (s: string) => isValidText(s, MAX_MESSAGE);
export const isValidTags = (tags: string[]) =>
  tags.length > 0 && new Set(tags).size === tags.length && tags.every((t) => TAGS.has(t));
