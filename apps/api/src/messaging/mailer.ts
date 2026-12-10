import { Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import type { Env } from '../config/env.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

/** Outgoing email. Messages must never carry medical data (docs/11): links and codes only. */
export abstract class Mailer {
  abstract send(message: MailMessage): Promise<void>;
}

/**
 * MAIL_DRIVER=log: nothing leaves the server; the message is written to the log so a developer can read the code.
 * Refused in production by env validation. Keeps the last messages in memory for automated tests.
 */
export class LogMailer extends Mailer {
  private readonly logger = new Logger('Mail');
  readonly outbox: MailMessage[] = [];

  async send(message: MailMessage): Promise<void> {
    this.outbox.push(message);
    if (this.outbox.length > 50) this.outbox.shift();
    this.logger.warn(`[MAIL_DRIVER=log, not sent] to=${message.to} subject="${message.subject}"\n${message.text}`);
  }
}

/** MAIL_DRIVER=smtp: any SMTP provider. Credentials come from the environment only. */
export class SmtpMailer extends Mailer {
  private readonly transport: Transporter;

  constructor(private readonly env: Env) {
    super();
    this.transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      requireTLS: !env.SMTP_SECURE,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
    });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.env.MAIL_FROM, to: message.to, subject: message.subject, text: message.text });
  }
}

export const createMailer = (env: Env): Mailer => (env.MAIL_DRIVER === 'smtp' ? new SmtpMailer(env) : new LogMailer());
