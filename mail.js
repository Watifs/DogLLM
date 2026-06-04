// Email integration: read the inbox over IMAP and send over SMTP.
// Uses imapflow (IMAP), nodemailer (SMTP), and mailparser (message parsing).
// Credentials live in local settings only. For Gmail use an App Password.
const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const { simpleParser } = require('mailparser');

function imapClient(cfg) {
  if (!cfg.imapHost || !cfg.emailUser) throw new Error('IMAP not configured (set host + user in Settings).');
  return new ImapFlow({
    host: cfg.imapHost,
    port: Number(cfg.imapPort) || 993,
    secure: cfg.imapSecure !== false,
    auth: { user: cfg.emailUser, pass: cfg.emailPass },
    logger: false,
  });
}

async function testConnection(cfg) {
  const client = imapClient(cfg);
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  let count = 0;
  try { count = client.mailbox.exists; } finally { lock.release(); }
  await client.logout();
  return { ok: true, inbox: count };
}

async function listRecent(cfg, n = 20) {
  const client = imapClient(cfg);
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  const out = [];
  try {
    const total = client.mailbox.exists;
    if (total > 0) {
      const start = Math.max(1, total - n + 1);
      for await (const msg of client.fetch(`${start}:*`, { envelope: true, flags: true, uid: true })) {
        const env = msg.envelope || {};
        out.push({
          uid: msg.uid,
          subject: env.subject || '(no subject)',
          from: (env.from && env.from[0]) ? (env.from[0].name || env.from[0].address) : 'unknown',
          fromAddr: (env.from && env.from[0]) ? env.from[0].address : '',
          date: env.date ? new Date(env.date).getTime() : 0,
          seen: msg.flags ? msg.flags.has('\\Seen') : true,
        });
      }
    }
  } finally {
    lock.release();
  }
  await client.logout();
  return out.sort((a, b) => b.date - a.date);
}

async function getMessage(cfg, uid) {
  const client = imapClient(cfg);
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  let parsed = null;
  try {
    const { content } = await client.download(uid, undefined, { uid: true });
    parsed = await simpleParser(content);
  } finally {
    lock.release();
  }
  await client.logout();
  return {
    subject: parsed.subject || '(no subject)',
    from: parsed.from?.text || '',
    to: parsed.to?.text || '',
    date: parsed.date ? parsed.date.getTime() : 0,
    text: parsed.text || '',
    html: parsed.html || '',
  };
}

async function sendMail(cfg, { to, subject, body }) {
  if (!cfg.smtpHost || !cfg.emailUser) throw new Error('SMTP not configured (set host + user in Settings).');
  const transporter = nodemailer.createTransport({
    host: cfg.smtpHost,
    port: Number(cfg.smtpPort) || 587,
    secure: cfg.smtpSecure === true || Number(cfg.smtpPort) === 465,
    auth: { user: cfg.emailUser, pass: cfg.emailPass },
  });
  const info = await transporter.sendMail({
    from: cfg.emailFrom || cfg.emailUser,
    to,
    subject,
    text: body,
  });
  return { ok: true, messageId: info.messageId };
}

module.exports = { testConnection, listRecent, getMessage, sendMail };
