// Sends one plain-text e-mail through the mailbox's own server (Raj, Dec 2026: replies from the app). Implicit TLS, port 465.
type Conn = { read(p: Uint8Array): Promise<number | null>; write(p: Uint8Array): Promise<number>; close(): void };
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (t: string) => { let s = ''; for (const c of enc.encode(t)) s += String.fromCharCode(c); return btoa(s); };
const one = (s: string) => s.replace(/[\r\n\0]+/g, ' ').trim();   // a header is always one line
// Non-English letters in a header: encoded words of at most 45 bytes, never cutting a letter in half.
const word = (s: string) => {
  s = one(s); if (/^[\x20-\x7e]*$/.test(s)) return s;
  const out: string[] = []; let cur = '';
  for (const ch of s) { if (enc.encode(cur + ch).length > 45) { out.push(cur); cur = ''; } cur += ch; }
  out.push(cur); return out.map((x) => '=?UTF-8?B?' + b64(x) + '?=').join('\r\n ');
};
export const goodAddress = (a: string) => /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(a) && a.length < 200;

export type Mail = { from: string; fromName: string; to: string; subject: string; text: string; id: string; inReplyTo?: string; references?: string[] };
export function buildMail(m: Mail): string {
  const refs = (m.references || []).filter((r) => /^<[^<>\s]+>$/.test(r)).slice(-15);
  return [
    'From: "' + (/^[\x20-\x7e]*$/.test(m.fromName) ? one(m.fromName).replace(/["\\]/g, '') : 'FirstBox') + '" <' + m.from + '>',
    'To: <' + m.to + '>', 'Subject: ' + word(m.subject), 'Date: ' + new Date().toUTCString().replace('GMT', '+0000'), 'Message-ID: ' + m.id,
    ...(m.inReplyTo && /^<[^<>\s]+>$/.test(m.inReplyTo) ? ['In-Reply-To: ' + m.inReplyTo] : []), ...(refs.length ? ['References: ' + refs.join('\r\n ')] : []),
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    (b64(m.text.replace(/\r?\n/g, '\r\n')).match(/.{1,76}/g) || []).join('\r\n'), '',
  ].join('\r\n');
}
export async function sendMail(c: Conn, user: string, pass: string, to: string, raw: string): Promise<void> {
  let buf = '';
  const reply = async (): Promise<[number, string]> => {
    for (;;) {
      const m = /^(?:\d{3}-[^\n]*\n)*(\d{3})(?: [^\n]*)?\r?\n/.exec(buf);
      if (m) { buf = buf.slice(m[0].length); return [+m[1], m[0].trim().slice(0, 200)]; }
      const p = new Uint8Array(4096), n = await c.read(p); if (n === null) throw new Error('The mail server closed the connection.'); buf += dec.decode(p.subarray(0, n));
    }
  };
  const put = async (t: string) => { const b = enc.encode(t); for (let i = 0; i < b.length;) i += await c.write(b.subarray(i)); };
  const say = async (t: string, ok: number, what: string) => { await put(t + '\r\n'); const [k, l] = await reply(); if (k !== ok) throw new Error(what + ' (' + l + ')'); };
  const [k, l] = await reply(); if (k !== 220) throw new Error('The mail server refused (' + l + ')');
  await say('EHLO firstbox.app', 250, 'The mail server refused');
  await say('AUTH PLAIN ' + b64('\0' + user + '\0' + pass), 235, 'Hostinger did not accept the e-mail address or password');
  await say('MAIL FROM:<' + user + '>', 250, 'The mail server refused the sender');
  await say('RCPT TO:<' + to + '>', 250, 'The mail server refused the address ' + to);
  await say('DATA', 354, 'The mail server refused');
  await say(raw.replace(/^\./gm, '..').replace(/\r\n$/, '') + '\r\n.', 250, 'The mail server did not take the e-mail');
  try { await put('QUIT\r\n'); } catch { /* already sent */ }
}
