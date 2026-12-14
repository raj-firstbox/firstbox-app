-- WhatsApp chats for the sales team (Raj, Dec 2026). Paste into Supabase › SQL Editor › New query, then press Run.
-- Safe to run again. Adds rules ON TOP of the existing ones: a salesperson can read the WhatsApp chat and messages
-- of clients assigned to them (the client's lead has their login as ownerId), mark them read / pause the bot,
-- and open the photos / voice notes. Replies still go through the bot's server function, which checks the same thing.

-- true when the client (lead) belongs to the person signed in. Runs with the owner's rights so it can look up the lead.
create or replace function public.wa_mine(lead_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(lead_id, '') <> '' and exists (
    select 1 from public.docs d where d.col = 'leads' and d.id = lead_id and d.data->>'ownerId' = auth.uid()::text);
$$;
revoke all on function public.wa_mine(text) from public, anon;
grant execute on function public.wa_mine(text) to authenticated;

drop policy if exists docs_wa_sales_read on public.docs;
create policy docs_wa_sales_read on public.docs for select to authenticated using (
  public.my_role() = 'sales' and col in ('waChats', 'waMsgs') and public.wa_mine(data->>'leadId'));

drop policy if exists docs_wa_sales_update on public.docs;
create policy docs_wa_sales_update on public.docs for update to authenticated
  using (public.my_role() = 'sales' and col = 'waChats' and public.wa_mine(data->>'leadId'))
  with check (public.my_role() = 'sales' and col = 'waChats' and public.wa_mine(data->>'leadId'));

-- photos / voice notes are stored as <phone>/<message>.<ext>; the chat's id is the phone
drop policy if exists wa_media_read_sales on storage.objects;
create policy wa_media_read_sales on storage.objects for select to authenticated using (
  bucket_id = 'whatsapp-media' and public.my_role() = 'sales' and exists (
    select 1 from public.docs c where c.col = 'waChats' and c.id = split_part(name, '/', 1) and public.wa_mine(c.data->>'leadId')));

-- the app saves with "insert or update", so the same check is needed for insert
drop policy if exists docs_wa_sales_insert on public.docs;
create policy docs_wa_sales_insert on public.docs for insert to authenticated with check (
  public.my_role() = 'sales' and col = 'waChats' and public.wa_mine(data->>'leadId'));
