-- Raj, Dec 2026: a salesperson can see the e-mail enquiries given to them (only those). Replies and changes go through the
-- lead-intake Edge Function, so nothing else is opened. Safe to run more than once.
drop policy if exists docs_inq_sales_read on public.docs;
create policy docs_inq_sales_read on public.docs for select to authenticated
  using (public.my_role() = 'sales' and col = 'inbox' and data->>'to' = auth.uid()::text);
