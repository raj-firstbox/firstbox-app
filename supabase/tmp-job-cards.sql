-- Temporary job cards (Raj, Dec 2026). Paste into Supabase › SQL Editor › New query, then press Run. Safe to run again.
-- Lets the accounts team (job cards login) read, add and change temporary job cards (collection tmpCards).
-- Owner and admins already can. Only the owner / admins can delete one.
drop policy if exists docs_tmp_read on public.docs;
create policy docs_tmp_read on public.docs for select to authenticated using (
  col = 'tmpCards' and public.my_role() = 'jobcards');
drop policy if exists docs_tmp_insert on public.docs;
create policy docs_tmp_insert on public.docs for insert to authenticated with check (
  col = 'tmpCards' and public.my_role() = 'jobcards');
drop policy if exists docs_tmp_update on public.docs;
create policy docs_tmp_update on public.docs for update to authenticated
  using (col = 'tmpCards' and public.my_role() = 'jobcards')
  with check (col = 'tmpCards' and public.my_role() = 'jobcards');
