/** Shared, dependency-free form validation used by the public forms. */

export const MAX_NAME_LENGTH = 100;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_MESSAGE_LENGTH = 5000;
export const MAX_NOTE_LENGTH = 500;

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally rejects ASCII control characters in user input
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const FORBIDDEN_EMAIL_CHARS = /[\s?&#%]/;
const DOMAIN_LABEL_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const TLD_PATTERN = /^[A-Za-z]{2,}$/;
const LOCAL_PART_PATTERN = /^[A-Za-z0-9.!#$'*+/=?^_`{|}~-]+$/;

export type FieldErrors<T extends string> = Partial<Record<T, string>>;

export function isRequired(value: string): boolean {
  return value.trim().length > 0;
}

/** Strict single email check suitable for both form validation and mailto: links. */
export function isValidEmail(value: string): boolean {
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_EMAIL_LENGTH ||
    CONTROL_CHARS.test(trimmed) ||
    FORBIDDEN_EMAIL_CHARS.test(trimmed)
  ) {
    return false;
  }
  const parts = trimmed.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (
    !local ||
    local.length > 64 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !LOCAL_PART_PATTERN.test(local) ||
    /[?&#%]/.test(local)
  ) {
    return false;
  }
  if (!domain || domain.includes("..") || !domain.includes(".")) return false;
  const labels = domain.split(".");
  if (
    labels.some(
      (label) =>
        label.length === 0 ||
        label.length > 63 ||
        !DOMAIN_LABEL_PATTERN.test(label),
    )
  ) {
    return false;
  }
  return TLD_PATTERN.test(labels[labels.length - 1]);
}

export function validateName(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return "Please enter your name.";
  if (trimmed.length < 2) return "Name must be at least 2 characters.";
  if (trimmed.length > MAX_NAME_LENGTH) {
    return `Name must be ${MAX_NAME_LENGTH} characters or fewer.`;
  }
  return undefined;
}

export function validateEmail(value: string): string | undefined {
  if (!isRequired(value)) return "Please enter your email address.";
  if (!isValidEmail(value)) return "Please enter a valid email address.";
  return undefined;
}

export function validateMessage(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return "Please tell us how we can help.";
  if (trimmed.length < 10)
    return "Please provide at least 10 characters of detail.";
  if (trimmed.length > MAX_MESSAGE_LENGTH) {
    return `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer.`;
  }
  return undefined;
}

export function validateNote(value: string): string | undefined {
  if (value.trim().length > MAX_NOTE_LENGTH)
    return "Please keep your note under 500 characters.";
  return undefined;
}

/**
 * The backend reports a repeat submission as a `SubmitResult` variant:
 * `{ __kind__: "created", created }` or `{ __kind__: "duplicate", duplicate }`.
 *
 * The check is deliberately defensive. Only an explicit `duplicate` variant is
 * treated as a duplicate; a `created` variant, an older binding that still
 * returns a bare `Submission`, or any unrecognised shape falls through to the
 * normal success path so a genuinely new submission is never misreported.
 */
export function isDuplicateResult(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { __kind__?: unknown }).__kind__ === "duplicate"
  );
}
