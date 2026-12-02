import { z } from 'zod';
import { gmailSmtp } from '../outreach/smtp.js';

export interface AccountEmail {
  to: string;
  subject: string;
  text: string;
}
export interface AccountMailer {
  configured: boolean;
  send(email: AccountEmail, idempotencyKey: string): Promise<void>;
}
export interface AccountConfig {
  encryptionKey?: string;
  mailer?: AccountMailer;
  transport?: typeof fetch;
}
export function configuredAccountMailer(
  transport: typeof fetch = fetch,
  env: Record<string, string | undefined> = process.env,
): AccountMailer {
  const from = env.AUTH_EMAIL_FROM?.trim(),
    key = env.RESEND_API_KEY;
  if (key && from)
    return {
      configured: true,
      async send(email, idempotencyKey) {
        let response: Response;
        try {
          response = await transport('https://api.resend.com/emails', {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(20000),
            headers: {
              Authorization: `Bearer ${key}`,
              'Content-Type': 'application/json',
              'Idempotency-Key': idempotencyKey,
            },
            body: JSON.stringify({
              from,
              to: [email.to],
              subject: email.subject,
              text: email.text,
            }),
          });
        } catch {
          throw new Error('Account email delivery is unavailable');
        }
        if (!response.ok) throw new Error('Account email delivery was refused');
        if (
          !z.object({ id: z.string().min(1) }).safeParse(await response.json())
            .success
        )
          throw new Error('Account email delivery could not be confirmed');
      },
    };
  const smtpUser = env.AUTH_SMTP_USER,
    smtpPassword = env.AUTH_SMTP_PASSWORD,
    smtpHost = env.AUTH_SMTP_HOST;
  if (smtpHost && smtpUser && smtpPassword) {
    const smtp = gmailSmtp({
      host: smtpHost,
      port: Number(env.AUTH_SMTP_PORT ?? 465),
      user: smtpUser,
      appPassword: smtpPassword,
      timeoutMs: 20000,
    });
    return {
      configured: true,
      async send(email) {
        try {
          await smtp.send({
            to: email.to,
            subject: email.subject,
            body: email.text,
          });
        } catch {
          throw new Error('Account email delivery is unavailable');
        }
      },
    };
  }
  return {
    configured: false,
    async send() {
      throw new Error('Account email delivery is unavailable');
    },
  };
}
