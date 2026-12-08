// Form helpers for two-factor authentication. No imports, so they can be tested on their own.

const MAX_CODE_LENGTH = 64;

/** What is wrong with a typed code, or `null`. The server checks the code itself. */
export function validateCode(factor: string, code: string): string | null {
  if (code.trim() === '') return 'Enter the code.';
  if (code.length > MAX_CODE_LENGTH) return `Use at most ${MAX_CODE_LENGTH} characters.`;
  if (factor === 'totp' && !/^\d{6}$/.test(code.replace(/\s/g, ''))) {
    return 'Enter the 6 digits shown in your authenticator app.';
  }
  if (factor === 'recovery' && !/^[0-9a-z]{10}$/i.test(code.replace(/[\s-]/g, ''))) {
    return 'A recovery code has 10 letters and digits, like K7M2P-9XQ4T.';
  }
  return null;
}

export interface FactorChoices {
  /** The factor the code field starts with. */
  initial: string;
  /** Whether a recovery code can be used instead. */
  recovery: boolean;
  /** Further factors (added by plugins, or `totp` when it is not first) to switch to. */
  others: string[];
}

export function factorChoices(factors: readonly string[]): FactorChoices {
  const main = factors.filter((id) => id !== 'recovery');
  const initial = main.includes('totp') ? 'totp' : (main[0] ?? 'recovery');
  return {
    initial,
    recovery: factors.includes('recovery'),
    others: main.filter((id) => id !== initial),
  };
}

/** The text key in groups of four, which is easier to type into an app. */
export function groupSecret(secret: string): string {
  return (secret.match(/.{1,4}/g) ?? []).join(' ');
}

/** The contents of the recovery-code download. */
export function recoveryCodesText(codes: readonly string[], account: string): string {
  return [
    `NodePress recovery codes for ${account}`,
    'Each code works once. Keep them somewhere safe.',
    '',
    ...codes,
    '',
  ].join('\n');
}
