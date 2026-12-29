// A very small, read-only IMAP client (Raj, Dec 2026): opens the inbox with EXAMINE and BODY.PEEK, so nothing is ever marked read,
// moved or deleted. Only what lead-intake needs: log in, find new messages, read them, and keep a copy of a sent reply in Sent.
type Conn = { read(p: Uint8Array): Promise<number | null>; write(p: Uint8Array): Promise<number>; close(): void };
const enc = new TextEncoder(), latin = new TextDecoder('latin1');
const q = (s: string) => '"' + s.replace(/[\r\n]/g, '').replace(/(["\\])/g, '\\$1') + '"';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export class Imap {
  buf = new Uint8Array(0); n = 0; uidv = 0;
  constructor(private c: Conn) {}
  private async more() {
    const p = new Uint8Array(32768), k = await this.c.read(p);
    if (k === null) throw new Error('The mail server closed the connection.');
    const b = new Uint8Array(this.buf.length + k); b.set(this.buf); b.set(p.subarray(0, k), this.buf.length); this.buf = b;
  }
  private take(k: number) { const r = this.buf.slice(0, k); this.buf = this.buf.slice(k); return r; }
  private async line(): Promise<string> {
    let from = 0;
    for (;;) {
      const i = this.buf.indexOf(10, from);
      if (i >= 0) return latin.decode(this.take(i + 1)).replace(/\r?\n$/, '');
      from = this.buf.length; await this.more();
    }
  }
  async hello() { const l = await this.line(); if (!/^\* (OK|PREAUTH)/i.test(l)) throw new Error('The mail server refused: ' + l.slice(0, 120)); }
  // Runs one command. Returns the untagged lines and the literals (message bodies) that came back.
  async cmd(text: string): Promise<{ lines: string[]; lits: Uint8Array[] }> {
    const tag = 'a' + (++this.n), out = enc.encode(tag + ' ' + text + '\r\n');
    for (let i = 0; i < out.length;) i += await this.c.write(out.subarray(i));
    const lines: string[] = [], lits: Uint8Array[] = [];
    for (;;) {
      const l = await this.line();
      if (l.startsWith(tag + ' ')) {
        if (/^\S+ OK/i.test(l)) return { lines, lits };
        throw new Error(l.replace(/^\S+ /, '').slice(0, 200));
      }
      lines.push(l);
      const m = /\{(\d+)\}$/.exec(l);
      if (m) { const k = +m[1]; while (this.buf.length < k) await this.more(); lits.push(this.take(k)); }
    }
  }
  // LOGIN first; if refused, AUTHENTICATE PLAIN once (safe with every kind of character in the password).
  async login(user: string, pass: string) {
    try { await this.cmd('LOGIN ' + q(user) + ' ' + q(pass)); return; } catch (first) {
      try {
        const tag = 'a' + (++this.n), send = async (t: string) => { const b = enc.encode(t + '\r\n'); for (let i = 0; i < b.length;) i += await this.c.write(b.subarray(i)); };
        await send(tag + ' AUTHENTICATE PLAIN'); let sent = false;
        for (;;) {
          const l = await this.line();
          if (l.startsWith('+') && !sent) { sent = true; let s = ''; for (const c of enc.encode('\0' + user + '\0' + pass)) s += String.fromCharCode(c); await send(btoa(s)); }
          else if (l.startsWith(tag + ' ')) { if (/^\S+ OK/i.test(l)) return; break; }
        }
      } catch { /* report the first refusal */ }
      throw first;
    }
  }
  async open() {
    const r = await this.cmd('EXAMINE INBOX');
    this.uidv = +((/UIDVALIDITY (\d+)/i.exec(r.lines.join('\n')) || [])[1] || 0);
  }
  // New messages: after lastUid, or (first time) those of the last few days.
  async find(lastUid: number, days: number): Promise<number[]> {
    const d = new Date(Date.now() - days * 864e5);
    const r = await this.cmd('UID SEARCH ' + (lastUid ? 'UID ' + (lastUid + 1) + ':*' : 'SINCE ' + d.getUTCDate() + '-' + MON[d.getUTCMonth()] + '-' + d.getUTCFullYear()));
    return r.lines.filter((l) => /^\* SEARCH/i.test(l)).flatMap((l) => l.split(/\s+/).slice(2).map(Number)).filter((u) => u > lastUid).sort((a, b) => a - b);
  }
  async message(uid: number, max: number): Promise<Uint8Array | null> {
    const r = await this.cmd('UID FETCH ' + uid + ' (BODY.PEEK[]<0.' + max + '>)');
    return r.lits[0] || null;
  }
  // Puts a copy of a reply in the mailbox's Sent folder, so it also shows in the normal mail app.
  async saveSent(raw: string) {
    const r = await this.cmd('LIST "" "*"'), l = r.lines.find((x) => /\\Sent\b/i.test(x)) || r.lines.find((x) => /(^|[."/ ])Sent"?$/i.test(x)), m = l && /(?:"((?:[^"\\]|\\.)*)"|(\S+))$/.exec(l);
    if (!m) return;
    const b = enc.encode(raw), tag = 'a' + (++this.n), put = async (x: Uint8Array) => { for (let i = 0; i < x.length;) i += await this.c.write(x.subarray(i)); };
    await put(enc.encode(tag + ' APPEND ' + (m[1] != null ? '"' + m[1] + '"' : m[2]) + ' (\\Seen) {' + b.length + '}\r\n'));
    for (;;) { const x = await this.line(); if (x.startsWith('+')) { await put(b); await put(enc.encode('\r\n')); } else if (x.startsWith(tag + ' ')) return; }
  }
  async bye() { try { await this.cmd('LOGOUT'); } catch { /* closing anyway */ } try { this.c.close(); } catch { /* closed */ } }
}
