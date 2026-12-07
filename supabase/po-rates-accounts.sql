-- Raj (Dec 2026): the accounts team (jobcards) can see PO rates (poRates). Read only — only the owner/admin changes rates.
-- Safe to run more than once. Same rule as in setup.sql / safety.sql.
drop policy if exists docs_read on public.docs;
create policy docs_read on public.docs for select to authenticated using (
  public.is_admin()
  or (public.my_role() = 'jobcards'  and col in ('jobcards','stock','stockLog','shared','orders','poRates','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b'))
  or (public.my_role() = 'sales'     and col in ('leads','samples','samplePics','orders','jobcards','pastwork','priceBook','shared'))
  or (public.my_role() = 'manager'   and col in ('jobcards','stock','stockLog','shared','orders','samples','samplePics','leads','pastwork','priceBook'))
  or (public.my_role() = 'inventory' and col in ('jobcards','stock','stockLog','shared','orders','samples','samplePics'))
);
