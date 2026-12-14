import tls from 'node:tls';
import { config } from '../../config.js';

/** Email delivery. Transport "log" prints messages (development); "smtp" uses implicit TLS (port 465). */
export async function sendEmail({ to, subject, text }) {
  const c = config.email;
  if (c.transport !== 'smtp') {
    console.log(`[email:log] to=${to} subject=${subject}`);
    return { skipped: true, reason: 'email_transport_log' };
  }
  return smtpSend({ host: c.host, port: c.port, user: c.user, pass: c.pass, from: c.from, to, subject, text });
}

const encodeHeader = (s) => `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`;

function smtpSend({ host, port, user, pass, from, to, subject, text }) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port, servername: host });
    sock.setTimeout(20000, () => { sock.destroy(); reject(new Error('smtp timeout')); });
    let buf = '';
    const steps = [
      [null, 220],
      [`EHLO mansour-maintenance`, 250],
      ...(user ? [['AUTH LOGIN', 334], [Buffer.from(user).toString('base64'), 334], [Buffer.from(pass || '').toString('base64'), 235]] : []),
      [`MAIL FROM:<${from}>`, 250],
      [`RCPT TO:<${to}>`, 250],
      ['DATA', 354],
      [[
        `From: ${from}`, `To: ${to}`, `Subject: ${encodeHeader(subject)}`,
        'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
        Buffer.from(text).toString('base64').replace(/.{76}/g, '$&\r\n'), '.',
      ].join('\r\n'), 250],
      ['QUIT', 221],
    ];
    let i = 0;
    const next = () => {
      i++;
      if (i >= steps.length) { sock.end(); resolve({ ok: true }); return; }
      sock.write(steps[i][0] + '\r\n');
    };
    sock.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\r\n'); buf = lines.pop();
      for (const line of lines) {
        if (/^\d{3}-/.test(line)) continue; // multi-line reply
        const code = Number(line.slice(0, 3));
        if (code !== steps[i][1]) { sock.destroy(); reject(new Error(`smtp: ${line}`)); return; }
        next();
      }
    });
    sock.on('error', reject);
  });
}
