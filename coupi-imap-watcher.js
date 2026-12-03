/**
 * CouPI-Style Bank Email Alert Watcher (Zero External Dependencies)
 * Connects via TLS to Gmail/IMAP, checks unread bank credit emails,
 * extracts the exact Rs.XX.XX amount + 12-digit UTR, and triggers
 * POST /api/coupi/webhook/email-match to auto-verify diner orders.
 *
 * Usage:
 *   IMAP_USER="your@gmail.com" IMAP_PASS="your_16_char_app_password" node coupi-imap-watcher.js
 */

const tls = require('node:tls');
const fs = require('node:fs');
const path = require('node:path');

// Auto-load .env if present
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
      const idx = trimmed.indexOf('=');
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (k && !process.env[k]) process.env[k] = v;
    }
  });
}

const IMAP_HOST = process.env.IMAP_HOST || 'imap.gmail.com';
const IMAP_PORT = Number(process.env.IMAP_PORT || 993);
const IMAP_USER = process.env.IMAP_USER || '';
const IMAP_PASS = process.env.IMAP_PASS || '';
const WEBHOOK_URL = process.env.COUPI_WEBHOOK_URL || 'http://localhost:3000/api/coupi/webhook/email-match';
const WEBHOOK_SECRET = process.env.COUPI_WEBHOOK_SECRET || '';
const POLL_MS = Number(process.env.COUPI_POLL_MS || 5000);

if (!IMAP_USER || !IMAP_PASS) {
  console.error('❌ Missing IMAP_USER or IMAP_PASS environment variables.');
  console.error('Example: IMAP_USER="you@gmail.com" IMAP_PASS="abcd efgh ijkl mnop" node coupi-imap-watcher.js');
  process.exit(1);
}

function sendImapCommand(socket, tag, command) {
  return new Promise((resolve) => {
    let buffer = '';
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      if (buffer.includes(`${tag} OK`) || buffer.includes(`${tag} NO`) || buffer.includes(`${tag} BAD`)) {
        socket.off('data', onData);
        resolve(buffer);
      }
    };
    socket.on('data', onData);
    socket.write(`${tag} ${command}\r\n`);
  });
}

async function pollInboxOnce() {
  return new Promise((resolve, reject) => {
    const socket = tls.connect(IMAP_PORT, IMAP_HOST, { rejectUnauthorized: true }, async () => {
      try {
        await new Promise(r => socket.once('data', r)); // Server greeting
        const loginRes = await sendImapCommand(socket, 'A1', `LOGIN "${IMAP_USER}" "${IMAP_PASS}"`);
        if (!loginRes.includes('A1 OK')) {
          throw new Error('IMAP Login failed. Check App Password.');
        }

        await sendImapCommand(socket, 'A2', 'SELECT INBOX');
        const searchRes = await sendImapCommand(socket, 'A3', 'SEARCH UNSEEN');
        const matchLine = searchRes.split('\n').find(l => l.startsWith('* SEARCH'));
        const ids = matchLine ? matchLine.replace('* SEARCH', '').trim().split(/\s+/).filter(Boolean) : [];

        for (const msgId of ids.slice(-5)) {
          const fetchRes = await sendImapCommand(socket, `F${msgId}`, `FETCH ${msgId} BODY[TEXT]`);
          const isCredit = /credited|received|upi/i.test(fetchRes);
          const amtMatch = fetchRes.match(/(?:rs\.?|inr|₹)\s*([0-9]+(?:\.[0-9]{1,2})?)/i);
          if (isCredit && amtMatch) {
            const amount = parseFloat(amtMatch[1]);
            const utrMatch = fetchRes.match(/\b([0-9]{12})\b/);
            console.log(`[CouPI IMAP] Found bank credit email: ₹${amount.toFixed(2)}`);

            await fetch(WEBHOOK_URL, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                amount,
                utrNumber: utrMatch ? utrMatch[1] : undefined,
                text: fetchRes.slice(0, 500),
                secret: WEBHOOK_SECRET
              })
            }).then(r => r.json()).then(res => {
              if (res.success) {
                console.log(`[CouPI IMAP] ✓ Auto-verified Order ${res.matchedOrder} (₹${res.payableAmount})`);
              }
            }).catch(() => {});
          }
        }

        await sendImapCommand(socket, 'A9', 'LOGOUT');
        socket.end();
        resolve();
      } catch (err) {
        socket.destroy();
        reject(err);
      }
    });

    socket.on('error', reject);
  });
}

console.log(`📡 CouPI IMAP Bank Alert Watcher started for ${IMAP_USER}`);
console.log(`🔗 Forwarding matched credits -> ${WEBHOOK_URL}`);

setInterval(() => {
  pollInboxOnce().catch(err => console.warn('[CouPI IMAP Poll]', err.message));
}, POLL_MS);
