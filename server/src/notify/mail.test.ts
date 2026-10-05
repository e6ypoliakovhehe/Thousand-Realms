import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { connect as netConnect } from 'node:net';
import { test } from 'node:test';
import { addressOf, composeLetter, createSmtpMailer, encodeHeader, smtpFromEnv } from './mail.ts';

/** A tiny SMTP server: it says what a real one says and writes down what it was told. */
function fakeSmtp(options: { starttls?: boolean; failAt?: string } = {}): Promise<{ server: Server; port: number; said: string[]; letters: string[] }> {
  const said: string[] = [];
  const letters: string[] = [];
  const server = createServer((socket: Socket) => {
    let buffer = '';
    let inData = false;
    let letter = '';
    socket.write('220 fake ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let at: number;
      while ((at = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            letters.push(letter);
            letter = '';
            socket.write('250 queued\r\n');
          } else letter += `${line}\r\n`;
          continue;
        }
        said.push(line);
        const verb = line.split(' ')[0]!.toUpperCase();
        if (options.failAt === verb) {
          socket.write('535 no\r\n');
          continue;
        }
        if (verb === 'EHLO') socket.write(`250-fake\r\n${options.starttls ? '250-STARTTLS\r\n' : ''}250 AUTH PLAIN\r\n`);
        else if (verb === 'AUTH') socket.write('235 ok\r\n');
        else if (verb === 'MAIL' || verb === 'RCPT') socket.write('250 ok\r\n');
        else if (verb === 'DATA') {
          inData = true;
          socket.write('354 go\r\n');
        } else if (verb === 'QUIT') {
          socket.write('221 bye\r\n');
          socket.end();
        } else socket.write('502 ?\r\n');
      }
    });
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, port: (server.address() as AddressInfo).port, said, letters })));
}

const plain = (host: string, port: number): Socket => netConnect({ host, port });

test('a letter goes through the SMTP dialogue: login, sender, recipient, a UTF-8 letter', async () => {
  const smtp = await fakeSmtp();
  try {
    const mailer = createSmtpMailer(
      { host: '127.0.0.1', port: smtp.port, user: 'game@example.com', pass: 's3cret', from: 'Thousand Realms <game@example.com>' },
      { connect: plain, insecure: true, now: () => Date.UTC(2026, 9, 5, 12) },
    );
    assert.equal(await mailer.send('player@example.org', 'Код входа: 123456', 'Ваш код: 123456\n.\nКонец'), true);
    assert.deepEqual(smtp.said.slice(0, 5), [
      'EHLO thousandrealms',
      `AUTH PLAIN ${Buffer.from('\0game@example.com\0s3cret').toString('base64')}`,
      'MAIL FROM:<game@example.com>',
      'RCPT TO:<player@example.org>',
      'DATA',
    ]);
    const letter = smtp.letters[0]!;
    assert.match(letter, /^From: Thousand Realms <game@example.com>\r\n/);
    assert.match(letter, /\r\nTo: <player@example.org>\r\n/);
    assert.match(letter, /\r\nSubject: =\?UTF-8\?B\?/);
    assert.match(letter, /\r\nDate: Mon, 05 Oct 2026 12:00:00 \+0000\r\n/);
    const body = letter.split('\r\n\r\n')[1]!.replace(/\r\n/g, '');
    assert.equal(Buffer.from(body, 'base64').toString('utf8'), 'Ваш код: 123456\r\n.\r\nКонец');
  } finally {
    smtp.server.close();
  }
});

test('a refusal of the server, a server with no encryption and a broken address send nothing', async () => {
  const refusing = await fakeSmtp({ failAt: 'AUTH' });
  const open = await fakeSmtp();
  const errors: string[] = [];
  try {
    const config = { host: '127.0.0.1', user: 'u', pass: 'p', from: 'game@example.com' };
    const refused = createSmtpMailer({ ...config, port: refusing.port }, { connect: plain, insecure: true, onError: (reason) => errors.push(reason) });
    assert.equal(await refused.send('a@b.co', 'x', 'y'), false);
    assert.deepEqual(errors, ['auth: 535']);
    assert.equal(refusing.letters.length, 0);

    // Not port 465 and no STARTTLS offered: the password is never sent over an open line.
    const careful = createSmtpMailer({ ...config, port: open.port }, { connect: plain, onError: (reason) => errors.push(reason) });
    assert.equal(await careful.send('a@b.co', 'x', 'y'), false);
    assert.match(errors[1]!, /no STARTTLS/);
    assert.ok(!open.said.some((line) => line.startsWith('AUTH')));

    assert.equal(await refused.send('a@b.co\r\nBcc: c@d.co', 'x', 'y'), false);
  } finally {
    refusing.server.close();
    open.server.close();
  }
});

test('settings come from the environment; headers and letters are written the SMTP way', () => {
  assert.equal(smtpFromEnv({}), null);
  assert.deepEqual(smtpFromEnv({ SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'g@example.com', SMTP_USER: 'u', SMTP_PASS: 'p' }), {
    host: 'smtp.example.com',
    port: 465,
    user: 'u',
    pass: 'p',
    from: 'g@example.com',
  });
  assert.throws(() => smtpFromEnv({ SMTP_HOST: 'h', MAIL_FROM: 'g@e.co', SMTP_PORT: 'x' }), /SMTP_PORT/);
  assert.equal(addressOf('Game <g@e.co>'), 'g@e.co');
  assert.equal(addressOf('g@e.co'), 'g@e.co');
  assert.equal(encodeHeader('Plain'), 'Plain');
  const long = encodeHeader('Код входа в Thousand Realms: 123456, действует десять минут');
  assert.ok(long.split('\r\n ').every((word) => word.length <= 75 && word.startsWith('=?UTF-8?B?')));
  // A line of the letter that starts with a dot gets a second one, or the server would end the letter there.
  assert.match(composeLetter('g@e.co', 'a@b.co', '.x', 'y', 0), /^Subject: \.x/m);
  assert.doesNotMatch(composeLetter('g@e.co', 'a@b.co', 'x', 'y', 0), /^\.[^.]/m);
});
