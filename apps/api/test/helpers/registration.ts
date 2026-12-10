import { LogMailer, Mailer } from '../../src/messaging/mailer.js';
import type { TestApp } from './app.js';
import type { HostClient } from './http.js';

/** Messages "sent" with MAIL_DRIVER=log (the test default). */
export const outbox = (t: TestApp) => (t.app.get(Mailer) as LogMailer).outbox;

/** Requests a registration code for `email` and reads it from the outbox, like the owner would from their inbox. */
export async function emailCode(t: TestApp, site: HostClient, email: string): Promise<{ id: string; code: string }> {
  const r = await site.post('/api/v1/public/registrations/email-verification', { email });
  if (r.status !== 201) throw new Error(`email-verification failed: ${JSON.stringify(r.body)}`);
  const mail = outbox(t).filter((m) => m.to === email.toLowerCase()).at(-1);
  const code = mail && /(?:^|\n)(\d{6})(?:\n|$)/.exec(mail.text)?.[1];
  if (!code) throw new Error('no code in outbox');
  return { id: r.body.verificationId as string, code };
}

/** A well-formed placeholder for requests expected to fail before the code is checked. */
export const unusedVerification = { id: '00000000-0000-7000-8000-000000000000', code: '000000' };
