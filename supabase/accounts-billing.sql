-- Billing details for the accounts team (Raj, Dec 2026). Paste into Supabase › SQL Editor › New query, then press Run.
-- Safe to run again. Adds rules ON TOP of the existing ones: the accounts team may save Billing details (shared/billing).
-- Clients and suppliers they could already read and edit. The gstinapi.in keys stay owner / admin only.
drop policy if exists docs_acc_billing_insert on public.docs;
create policy docs_acc_billing_insert on public.docs for insert to authenticated with check (
  public.my_role() = 'jobcards' and col = 'shared' and id = 'billing');
drop policy if exists docs_acc_billing_update on public.docs;
create policy docs_acc_billing_update on public.docs for update to authenticated
  using (public.my_role() = 'jobcards' and col = 'shared' and id = 'billing')
  with check (public.my_role() = 'jobcards' and col = 'shared' and id = 'billing');
