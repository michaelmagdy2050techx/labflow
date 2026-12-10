import argon2 from 'argon2';

const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string): Promise<string> => argon2.hash(password, OPTIONS);

/** Hash of a random string: verifying against it costs the same time as a real account. */
let dummy: Promise<string> | null = null;

export async function verifyPassword(hash: string | null | undefined, password: string): Promise<boolean> {
  if (!hash) {
    dummy ??= argon2.hash('labflow-timing-equaliser', OPTIONS);
    await argon2.verify(await dummy, password).catch(() => false);
    return false;
  }
  return argon2.verify(hash, password).catch(() => false);
}

/** Minimum policy (docs/11 §2). Breached-password screening is added with the password-reset flow. */
export function passwordProblem(password: string): string | null {
  if (password.length < 10) return 'كلمة السر لازم تكون 10 حروف على الأقل';
  if (password.length > 200) return 'كلمة السر طويلة جداً';
  return null;
}
