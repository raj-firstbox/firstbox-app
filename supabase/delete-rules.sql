-- Firstbox (Raj, Dec 2026): who may delete what. The sales team may delete a client / lead; the accounts team may delete
-- proforma / tax invoices / challans and purchase bills. Paste into Supabase › SQL Editor › Run. Safe to run more than once (same rule as setup.sql).
drop policy if exists docs_delete on public.docs;
create policy docs_delete on public.docs for delete to authenticated using (
  public.is_admin()
  or (public.my_role() = 'inventory' and col = 'stock')
  or (public.my_role() in ('inventory','sales') and col = 'samplePics')   -- photos go when a sample is marked ready
  or (public.my_role() = 'sales' and col = 'leads')                    -- sales team can delete a client / lead
  or (public.my_role() = 'jobcards' and col in ('podPics','invoices','purchases'))   -- accounts team: delivery photos, bills, purchase bills (Raj, Dec 2026)
);
