-- Firstbox WhatsApp lead bot (Raj, Dec 2026). Paste into Supabase › SQL Editor › New query, then press Run. Safe to run again.
-- 1. A private place for the photos / files clients send on WhatsApp. The bot (Edge Function "whatsapp-webhook") saves them;
--    only the owner and admins can open them in the app.
insert into storage.buckets (id, name, public)
values ('whatsapp-media', 'whatsapp-media', false)
on conflict (id) do nothing;

drop policy if exists wa_media_read on storage.objects;
create policy wa_media_read on storage.objects for select to authenticated
  using (bucket_id = 'whatsapp-media' and public.is_admin());

-- 2. Chats (waChats) and messages (waMsgs) live in the same docs table as everything else. The owner and admins already
--    read and write every collection (supabase/setup.sql), so nothing else is needed. The bot writes with the service key.
