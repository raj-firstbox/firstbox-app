-- Raj, Dec 2026: each salesperson sees and changes only their own clients (leads with data.ownerId = their login).
-- Everyone in sales can read leadIndex (client name + owner + a fingerprint of the phone number, no details) to avoid duplicates.
-- Owner / admins still see everything. Run once in Supabase > SQL Editor. Re-runnable. Same rules as setup.sql.
drop policy if exists docs_read   on public.docs;
drop policy if exists docs_insert on public.docs;
drop policy if exists docs_update on public.docs;
drop policy if exists docs_delete on public.docs;
create policy docs_read on public.docs for select to authenticated using (
  public.is_admin()
  or (public.my_role() = 'jobcards'  and col in ('jobcards','stock','stockLog','shared','orders','poRates','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b'))
  or (public.my_role() = 'sales'     and (col in ('samples','samplePics','orders','jobcards','pastwork','priceBook','shared','leadIndex')
                                            or (col = 'leads' and data->>'ownerId' = auth.uid()::text)))   -- Raj, Dec 2026: each salesperson sees only their own clients
  or (public.my_role() = 'manager'   and col in ('jobcards','stock','stockLog','shared','orders','samples','samplePics','leads','pastwork','priceBook'))
  or (public.my_role() = 'inventory' and col in ('jobcards','stock','stockLog','shared','orders','samples','samplePics'))
);
create policy docs_insert on public.docs for insert to authenticated with check (
  public.is_admin()
  or (public.my_role() = 'jobcards'  and col in ('jobcards','stock','stockLog','orders','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b'))
  or (public.my_role() = 'sales'     and (col in ('samples','samplePics') or (col in ('leads','leadIndex') and data->>'ownerId' = auth.uid()::text)))
  or (public.my_role() = 'inventory' and col in ('stock','stockLog','samples'))   -- (saving is insert-or-update)
);
create policy docs_update on public.docs for update to authenticated
  using (
    public.is_admin()
    or (public.my_role() = 'jobcards'  and col in ('jobcards','stock','stockLog','orders','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b'))
    or (public.my_role() = 'sales'     and (col in ('samples','samplePics') or (col in ('leads','leadIndex') and data->>'ownerId' = auth.uid()::text)))
    or (public.my_role() = 'inventory' and col in ('stock','stockLog','samples'))   -- stock team can mark a sample ready
  )
  with check (
    public.is_admin()
    or (public.my_role() = 'jobcards'  and col in ('jobcards','stock','stockLog','orders','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b'))
    or (public.my_role() = 'sales'     and (col in ('samples','samplePics') or (col in ('leads','leadIndex') and data->>'ownerId' = auth.uid()::text)))
    or (public.my_role() = 'inventory' and col in ('stock','stockLog','samples'))
  );
create policy docs_delete on public.docs for delete to authenticated using (
  public.is_admin()
  or (public.my_role() = 'inventory' and col = 'stock')
  or (public.my_role() in ('inventory','sales') and col = 'samplePics')   -- photos go when a sample is marked ready
  or (public.my_role() = 'sales' and col in ('leads','leadIndex') and data->>'ownerId' = auth.uid()::text)   -- a salesperson deletes only their own clients (Raj, Dec 2026)
  or (public.my_role() = 'jobcards' and col in ('podPics','invoices','purchases'))   -- accounts team: delivery photos, bills, purchase bills (Raj, Dec 2026)
);

