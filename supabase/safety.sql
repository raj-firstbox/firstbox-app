-- Firstbox app (Dec 2026): safety net. Safe to run again.
-- 1. Every change and every delete keeps the earlier version in docs_history (who and when), so nothing is lost for good:
--    the owner can see it in Settings › Backups & history and put an earlier version back. Photos are not kept (too big).
--    While someone keeps typing in the same thing, one copy per 10 minutes is enough; deletes are always kept.
-- 2. Accounts (bank & cash, expenses, journal entries) are for the owner only for now — the database enforces it, not just the screen.
create table if not exists public.docs_history (
  hid        bigserial primary key,
  col        text not null,
  id         text not null,
  data       jsonb,
  op         text not null,
  changed_at timestamptz not null default now(),
  changed_by uuid default auth.uid(),
  by_name    text
);
create index if not exists docs_history_doc  on public.docs_history (col, id, changed_at desc);
create index if not exists docs_history_time on public.docs_history (changed_at desc);
alter table public.docs_history enable row level security;
revoke all on public.docs_history from anon, authenticated;
grant select on public.docs_history to authenticated;
drop policy if exists docs_history_read on public.docs_history;
create policy docs_history_read on public.docs_history for select to authenticated using (public.my_role() = 'owner');

create or replace function public.docs_keep_history() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.col in ('samplePics', 'podPics') then return coalesce(new, old); end if;
  if tg_op = 'UPDATE' then
    if new.data is not distinct from old.data then return new; end if;
    if exists (select 1 from public.docs_history h where h.col = old.col and h.id = old.id and h.op = 'update'
               and h.changed_by is not distinct from auth.uid() and h.changed_at > now() - interval '10 minutes') then return new; end if;
  end if;
  insert into public.docs_history (col, id, data, op, changed_by, by_name)
  values (old.col, old.id, old.data, lower(tg_op), auth.uid(),
          (select coalesce(nullif(m.name, ''), m.email) from public.members m where m.user_id = auth.uid()));
  return coalesce(new, old);
end $$;
drop trigger if exists docs_history_trg on public.docs;
create trigger docs_history_trg before update or delete on public.docs
  for each row execute function public.docs_keep_history();

-- Put an earlier version back (owner only). The version being replaced is itself kept in the history.
create or replace function public.restore_doc(p_hid bigint) returns void
language plpgsql security definer set search_path = public as $$
declare r public.docs_history;
begin
  if public.my_role() <> 'owner' then raise exception 'Only the owner can restore'; end if;
  select * into r from public.docs_history where hid = p_hid;
  if not found then raise exception 'That version no longer exists'; end if;
  insert into public.docs (col, id, data, updated_at, updated_by) values (r.col, r.id, r.data, now(), auth.uid())
  on conflict (col, id) do update set data = excluded.data, updated_at = now(), updated_by = auth.uid();
end $$;
revoke all on function public.restore_doc(bigint) from public, anon;
grant execute on function public.restore_doc(bigint) to authenticated;

-- 3. The rules for the shared documents (same as setup.sql): accounts, expenses and journals no longer open to the accounts team.
drop policy if exists docs_read   on public.docs;
drop policy if exists docs_insert on public.docs;
drop policy if exists docs_update on public.docs;
drop policy if exists docs_delete on public.docs;
create policy docs_read on public.docs for select to authenticated using (
  public.is_admin()
  or (public.my_role() = 'jobcards'  and col in ('jobcards','stock','stockLog','shared','orders','poRates','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b','tmpCards'))
  or (public.my_role() = 'sales'     and (col in ('samples','samplePics','orders','jobcards','pastwork','priceBook','shared','leadIndex')
                                            or (col = 'leads' and data->>'ownerId' = auth.uid()::text)))   -- Raj, Dec 2026: each salesperson sees only their own clients
  or (public.my_role() = 'manager'   and col in ('jobcards','stock','stockLog','shared','orders','samples','samplePics','leads','pastwork','priceBook'))
  or (public.my_role() = 'inventory' and col in ('jobcards','stock','stockLog','shared','orders','samples','samplePics'))
);
create policy docs_insert on public.docs for insert to authenticated with check (
  public.is_admin()
  or (public.my_role() = 'jobcards'  and col in ('jobcards','stock','stockLog','orders','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b','tmpCards'))
  or (public.my_role() = 'sales'     and (col in ('samples','samplePics') or (col in ('leads','leadIndex') and data->>'ownerId' = auth.uid()::text)))
  or (public.my_role() = 'inventory' and col in ('stock','stockLog','samples'))   -- (saving is insert-or-update)
);
create policy docs_update on public.docs for update to authenticated
  using (
    public.is_admin()
    or (public.my_role() = 'jobcards'  and col in ('jobcards','stock','stockLog','orders','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b','tmpCards'))
    or (public.my_role() = 'sales'     and (col in ('samples','samplePics') or (col in ('leads','leadIndex') and data->>'ownerId' = auth.uid()::text)))
    or (public.my_role() = 'inventory' and col in ('stock','stockLog','samples'))   -- stock team can mark a sample ready
  )
  with check (
    public.is_admin()
    or (public.my_role() = 'jobcards'  and col in ('jobcards','stock','stockLog','orders','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b','tmpCards'))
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


select 'Safety net ready' as result;
