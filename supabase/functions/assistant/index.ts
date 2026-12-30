// Firstbox: the owner's assistant (Raj, Dec 2026) — Supabase Edge Function "assistant".
//
//   POST {messages: [...Claude messages], today:'YYYY-MM-DD', team:['Mahender', …]} with the OWNER's login only
//   → {content: [...], stop: 'tool_use'|'end_turn'|…}   (one step of the conversation)
//
// The app keeps the conversation and runs the tools itself, on the data its owner already has open; this function only passes one step to
// Claude. Nothing is read or saved here. draft_* tools show a card in the app; only the owner's press on the card saves anything.
// Secret: ANTHROPIC_API_KEY (as po-reader). Optional: ANTHROPIC_ASSISTANT_MODEL.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { step } from '../_shared/claude.ts';

const env = (k: string, d = '') => Deno.env.get(k) ?? d;
const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });


Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: u } = await sb.auth.getUser(token);
  if (!u?.user) return json({ error: 'Please sign in again.' }, 401);
  const { data: mem } = await sb.from('members').select('role').eq('user_id', u.user.id).maybeSingle();
  if (!mem || mem.role !== 'owner') return json({ error: 'Only the owner can use this.' }, 403);
  let q: any = {}; try { q = await req.json(); } catch { return json({ error: 'Nothing was sent.' }, 400); }
  const m = Array.isArray(q.messages) ? q.messages : [];
  if (!m.length || m[m.length - 1]?.role !== 'user' || m.some((x: any) => !['user', 'assistant'].includes(x?.role) || !x.content)) return json({ error: 'Nothing was sent.' }, 400);
  if (JSON.stringify(m).length > 700_000) return json({ error: 'This conversation is too long. Press Start again.' }, 413);
  try { return json(await step({ messages: m, today: q.today, team: q.team })); } catch (e) { return json({ error: (e as Error).message }, 502); }
});
