-- Firstbox (Raj, Dec 2026): the sales team may delete a client / lead in Sales & marketing.
-- Paste into Supabase › SQL Editor › Run. Safe to run more than once. Same delete rule as setup.sql / safety.sql.
drop policy if exists docs_delete on public.docs;
create policy docs_delete on public.docs for delete to authenticated using (
  public.is_admin()
  or (public.my_role() = 'inventory' and col = 'stock')
  or (public.my_role() in ('inventory','sales') and col = 'samplePics')   -- photos go when a sample is marked ready
  or (public.my_role() = 'sales' and col = 'leads')                    -- sales team can delete a client / lead
  or (public.my_role() = 'jobcards' and col = 'podPics')                -- delivery photos (signed receiving copy) can be replaced
);
