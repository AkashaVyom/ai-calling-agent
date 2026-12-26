import crypto from 'node:crypto';
import { sendNotification } from 'web-push';
import { config } from './config.js';

export interface Email {
  to: string;
  /** Shown as the sender. The address itself is always ours. */
  fromName: string;
  subject: string;
  html: string;
  attachment?: { name: string; content: Buffer };
}
export interface PushDevice {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** Everything that leaves our server for another company. Tests use a pretend version. */
export interface Outside {
  emailOn: boolean;
  telegramOn: boolean;
  sendEmail(email: Email): Promise<void>;
  sendTelegram(chatId: string, text: string): Promise<void>;
  telegramBotName(): Promise<string>;
  /** Looks for the group where someone added our bot with this code. */
  findTelegramChat(code: string): Promise<{ id: string; name: string } | null>;
  /** "gone" means the person switched notifications off in the browser. */
  push(device: PushDevice, payload: Record<string, unknown>): Promise<'ok' | 'gone'>;
}

/** Trying again cannot help, for example when the address is wrong. */
export class PermanentProblem extends Error {}

const TIMEOUT_MS = 10_000;

async function telegram<T>(method: string, body: Record<string, unknown> = {}): Promise<T> {
  // The address holds the secret token, so an error must never show the address.
  const res = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => {
    throw new Error('Telegram could not be reached.');
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
  if (data?.ok) return data.result as T;
  const text = `Telegram said: ${data?.description ?? res.status}`;
  throw res.status === 400 || res.status === 403 ? new PermanentProblem(text) : new Error(text);
}

/**
 * The keys that let browsers trust our notifications. They come from SESSION_SECRET, so there is nothing extra to set up,
 * and they stay the same after a restart.
 */
export const pushKeys = (() => {
  const curve = crypto.createECDH('prime256v1');
  curve.setPrivateKey(crypto.createHmac('sha256', config.SESSION_SECRET).update('web-push-key').digest());
  const privateKey = crypto.createHmac('sha256', config.SESSION_SECRET).update('web-push-key').digest('base64url');
  return { publicKey: curve.getPublicKey().toString('base64url'), privateKey };
})();

interface TelegramMessage {
  text?: string;
  chat: { id: number; title?: string; first_name?: string };
}

export const realOutside: Outside = {
  emailOn: Boolean(config.BREVO_API_KEY && config.EMAIL_FROM),
  telegramOn: Boolean(config.TELEGRAM_BOT_TOKEN),

  async sendEmail({ to, fromName, subject, html, attachment }) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': config.BREVO_API_KEY!, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: fromName.slice(0, 70), email: config.EMAIL_FROM },
        to: [{ email: to }],
        subject,
        htmlContent: html,
        ...(attachment ? { attachment: [{ name: attachment.name, content: attachment.content.toString('base64') }] } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS * 2),
    });
    if (res.ok) return;
    const data = (await res.json().catch(() => null)) as { message?: string } | null;
    const text = `Brevo said: ${data?.message ?? res.status}`.slice(0, 300);
    throw res.status === 400 ? new PermanentProblem(text) : new Error(text);
  },

  async sendTelegram(chatId, text) {
    await telegram('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } });
  },

  async telegramBotName() {
    return (await telegram<{ username: string }>('getMe')).username;
  },

  async findTelegramChat(code) {
    const updates = await telegram<Array<{ message?: TelegramMessage }>>('getUpdates', { offset: -100, allowed_updates: ['message'] });
    const found = updates.reverse().find((u) => u.message?.text?.split(/\s+/).includes(code))?.message;
    return found ? { id: String(found.chat.id), name: found.chat.title ?? found.chat.first_name ?? 'Telegram' } : null;
  },

  async push(device, payload) {
    try {
      await sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, JSON.stringify(payload), {
        TTL: 20, urgency: 'high', timeout: TIMEOUT_MS,
        vapidDetails: { subject: `mailto:${config.EMAIL_FROM ?? 'noreply@example.com'}`, ...pushKeys },
      });
      return 'ok';
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) return 'gone';
      throw err;
    }
  },
};
