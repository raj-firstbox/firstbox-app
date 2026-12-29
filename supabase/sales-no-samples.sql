-- Raj, Dec 2026: the sales team has no access to samples (the app hides them; this also locks them in the database).
-- Photos (samplePics) stay open to them: quotation requests use the same place for custom-shape pictures.
-- Safe to run more than once. To undo: run only the "drop policy" line.
drop policy if exists docs_sales_no_samples on public.docs;
create policy docs_sales_no_samples on public.docs as restrictive for all to authenticated
  using (not (public.my_role() = 'sales' and col = 'samples'))
  with check (not (public.my_role() = 'sales' and col = 'samples'));
