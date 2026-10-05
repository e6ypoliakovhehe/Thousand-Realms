import { randomBytes } from 'node:crypto';
import { connect as netConnect } from 'node:net';
import type { Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { t, withLang } from '../../../shared/src/i18n.ts';
import type { Lang } from '../../../shared/src/i18n.ts';

/**
 * Letters to players: the codes that log in by e-mail (Р-092). Any SMTP server will do, the
 * owner's choice (Р-094): the game speaks SMTP itself, so no package is added for it. Port 465
 * is TLS from the first byte; any other port must offer STARTTLS, or the letter is not sent:
 * a password never goes over an open line.
 */

/** The letter with a login code, in the player's language. */
export function codeLetter(code: string, lang: Lang): { subject: string; text: string } {
  return withLang(lang, () => ({
    subject: t`Код входа в Thousand Realms: ${code}`,
    text: t`Ваш код для входа в Thousand Realms: ${code}\n\nОн действует 10 минут. Если вы не просили код, ничего делать не нужно: без кода в ваш аккаунт не войти.`,
  }));
}

export interface Mailer {
  /** Sends a plain-text letter. False when it could not be handed to the server; the reason goes to `onError`. */
  send(to: string, subject: string, text: string): Promise<boolean>;
}

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  /** The sender: `game@example.com`, or `Thousand Realms <game@example.com>`. */
  from: string;
}

export interface SmtpDeps {
  /** Opens the connection. Tests give a plain socket to a local server; see `insecure`. */
  connect?: (host: string, port: number, tls: boolean) => Socket;
  /** Tests only: a server with no TLS at all is talked to all the same. */
  insecure?: boolean;
  /** Told why a letter was not sent. Never gets the password. */
  onError?: (reason: string) => void;
  /** Waits for the server this long at each step. */
  timeoutMs?: number;
  /** Current time in milliseconds, for the Date header. */
  now?: () => number;
}

/** The SMTP settings from the environment, or null when they are not all there. */
export function smtpFromEnv(env: Record<string, string | undefined>): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim() ?? '';
  const from = env.MAIL_FROM?.trim() ?? '';
  if (!host || !from) return null;
  const port = Number(env.SMTP_PORT || 465);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`SMTP_PORT must be a port number, got "${env.SMTP_PORT}"`);
  if (/[\r\n]/.test(from)) throw new Error('MAIL_FROM must be one line');
  return { host, port, user: env.SMTP_USER ?? '', pass: env.SMTP_PASS ?? '', from };
}

/** `Name <a@b>` → `a@b`; a bare address stays. */
export function addressOf(from: string): string {
  const match = /<([^<>\s]+)>\s*$/.exec(from);
  return match ? match[1]! : from.trim();
}

/** A header value in UTF-8 that any mail program reads (RFC 2047), cut into short pieces. */
export function encodeHeader(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words: string[] = [];
  let piece = '';
  for (const char of text) {
    // 45 bytes become 60 characters of base64: an encoded word stays under 75.
    if (Buffer.byteLength(piece + char) > 45) {
      words.push(piece);
      piece = '';
    }
    piece += char;
  }
  if (piece) words.push(piece);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`).join('\r\n ');
}

/** The whole letter as it goes after DATA, dots doubled and lines ended the SMTP way. */
export function composeLetter(from: string, to: string, subject: string, text: string, at: number): string {
  const domain = addressOf(from).split('@')[1] ?? 'localhost';
  const fromHeader = /^(.*?)\s*<([^<>]+)>$/.exec(from);
  const body = Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  const lines = [
    `From: ${fromHeader && fromHeader[1] ? `${encodeHeader(fromHeader[1].replace(/^"|"$/g, ''))} <${fromHeader[2]}>` : from}`,
    `To: <${to}>`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date(at).toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(12).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ];
  return lines.join('\r\n').replace(/^\./gm, '..');
}

/** Reads the server's answers one at a time; an answer may span lines (`250-…`, then `250 …`). */
function replies(socket: Socket, timeoutMs: number): { next(): Promise<{ code: number; text: string }>; swap(next: Socket): void } {
  let current = socket;
  let buffer = '';
  let lines: string[] = [];
  const waiting: ((line: string | Error) => void)[] = [];
  const queued: (string | Error)[] = [];
  const push = (item: string | Error): void => {
    const take = waiting.shift();
    if (take) take(item);
    else queued.push(item);
  };
  const listen = (on: Socket): void => {
    current = on;
    // SMTP answers are ASCII: a chunk is read as it comes, with no decoder left on the socket that TLS may take over.
    on.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      let at: number;
      while ((at = buffer.indexOf('\n')) >= 0) {
        push(buffer.slice(0, at).replace(/\r$/, ''));
        buffer = buffer.slice(at + 1);
      }
    });
    on.on('error', (error) => push(error));
    on.on('close', () => push(new Error('closed')));
  };
  listen(socket);
  const line = (): Promise<string> =>
    new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error('timeout')), timeoutMs);
      const settle = (item: string | Error): void => {
        clearTimeout(timer);
        if (item instanceof Error) fail(item);
        else done(item);
      };
      const ready = queued.shift();
      if (ready !== undefined) settle(ready);
      else waiting.push(settle);
    });
  return {
    async next() {
      lines = [];
      for (;;) {
        const got = await line();
        lines.push(got);
        if (!/^\d{3}-/.test(got)) break;
      }
      const last = lines[lines.length - 1]!;
      return { code: Number(last.slice(0, 3)), text: lines.join('\n') };
    },
    swap(next) {
      // The open socket now carries TLS: its own listeners must not read the encrypted bytes.
      for (const event of ['data', 'error', 'close']) current.removeAllListeners(event);
      buffer = '';
      listen(next);
    },
  };
}

export function createSmtpMailer(config: SmtpConfig, deps: SmtpDeps = {}): Mailer {
  const timeoutMs = deps.timeoutMs ?? 20_000;
  const open = deps.connect ?? ((host: string, port: number, tls: boolean) => (tls ? tlsConnect({ host, port, servername: host }) : netConnect({ host, port })));
  const implicitTls = config.port === 465 && !deps.insecure;

  async function deliver(to: string, subject: string, text: string): Promise<void> {
    let socket = open(config.host, config.port, implicitTls);
    try {
      const reader = replies(socket, timeoutMs);
      const expect = async (codes: number[], step: string): Promise<string> => {
        const reply = await reader.next();
        if (!codes.includes(reply.code)) throw new Error(`${step}: ${reply.code}`);
        return reply.text;
      };
      const say = (line: string): void => void socket.write(`${line}\r\n`);
      await expect([220], 'greeting');
      say('EHLO thousandrealms');
      let features = await expect([250], 'ehlo');
      if (!implicitTls && !deps.insecure) {
        if (!/^250[- ]STARTTLS\b/im.test(features)) throw new Error('no STARTTLS: the server offers no encryption');
        say('STARTTLS');
        await expect([220], 'starttls');
        const upgraded = tlsConnect({ socket, servername: config.host });
        reader.swap(upgraded);
        socket = upgraded;
        say('EHLO thousandrealms');
        features = await expect([250], 'ehlo after tls');
      }
      if (config.user) {
        say(`AUTH PLAIN ${Buffer.from(`\0${config.user}\0${config.pass}`).toString('base64')}`);
        await expect([235], 'auth');
      }
      say(`MAIL FROM:<${addressOf(config.from)}>`);
      await expect([250], 'mail from');
      say(`RCPT TO:<${to}>`);
      await expect([250, 251], 'rcpt to');
      say('DATA');
      await expect([354], 'data');
      socket.write(`${composeLetter(config.from, to, subject, text, deps.now?.() ?? Date.now())}\r\n.\r\n`);
      await expect([250], 'message');
      say('QUIT');
    } finally {
      // A server that stopped answering keeps nothing open.
      socket.destroy();
    }
  }

  return {
    async send(to, subject, text) {
      // The address was checked by the caller; a line break here would be a header of its own.
      if (/[\r\n<>]/.test(to)) return false;
      try {
        await deliver(to, subject, text);
        return true;
      } catch (error) {
        // The step and the code only: an answer of the server may repeat what was sent to it.
        deps.onError?.(error instanceof Error ? error.message.slice(0, 120) : 'unknown');
        return false;
      }
    },
  };
}
