-- Firstbox: Design team (Raj, Jan 2027). Paste into Supabase › SQL Editor › New query, then press Run. Safe to run again.
-- 1. A new kind of login: Design team. It sees designs only — no prices, clients' phone numbers, bills or orders.
alter table public.members drop constraint if exists members_role_check;
alter table public.members add constraint members_role_check check (role in ('owner','admin','manager','inventory','jobcards','sales','design','pending','removed'));

create or replace function public.create_member(p_username text, p_password text, p_name text, p_role text)
returns uuid
language plpgsql security definer set search_path = public, extensions, auth as $$
declare
  v_user  text := lower(trim(p_username));
  v_email text := public.login_email(p_username);
  v_id    uuid := gen_random_uuid();
  v_now   timestamptz := now();
begin
  if not public.is_admin() then raise exception 'Only the owner or an admin can add team members'; end if;
  if v_user !~ '^[a-z0-9][a-z0-9._-]{2,29}$' then raise exception 'Username: 3 to 30 letters or numbers (dots, dashes allowed), no spaces'; end if;
  if length(coalesce(p_password, '')) < 8 then raise exception 'Password: at least 8 characters'; end if;
  if p_role not in ('jobcards', 'sales', 'manager', 'inventory', 'design', 'admin') then raise exception 'Choose Accounts team, Sales team, Design team, Manager, Stock team or Admin'; end if;
  if exists (select 1 from auth.users where lower(email) = v_email)
     or exists (select 1 from public.members where lower(username) = v_user) then
    raise exception 'The username "%" is already taken', v_user;
  end if;

  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
          crypt(p_password, gen_salt('bf')), v_now,
          '{"provider":"email","providers":["email"]}'::jsonb,
          jsonb_build_object('name', left(coalesce(p_name, ''), 60), 'username', v_user),
          v_now, v_now, '', '', '', '');

  insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_id, v_id::text, 'email',
          jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true, 'phone_verified', false),
          v_now, v_now, v_now);

  -- the sign-up trigger has made a waiting member row; give it the name, username and role
  insert into public.members (user_id, email, name, role) values (v_id, v_email, '', 'pending') on conflict (user_id) do nothing;
  update public.members
     set name = left(coalesce(nullif(trim(p_name), ''), v_user), 60), username = v_user, role = p_role, updated_at = now()
   where user_id = v_id;
  return v_id;
end $$;

-- 2. Who sees which design.
-- Designs (= design-team.sql): owner / admins all (they pass every rule above); designers all designs; a salesperson the ones of their own clients;
-- the accounts team only looks (job card page). Saving is insert-or-update, so both rules are needed.
drop policy if exists docs_design_read   on public.docs;
drop policy if exists docs_design_insert on public.docs;
drop policy if exists docs_design_update on public.docs;
drop policy if exists docs_design_delete on public.docs;
create policy docs_design_read on public.docs for select to authenticated using (
  (public.my_role() = 'design' and col in ('designs','samplePics'))
  or (public.my_role() = 'jobcards' and col = 'designs')
  or (public.my_role() = 'sales' and col = 'designs' and data->>'salesId' = auth.uid()::text)
);
create policy docs_design_insert on public.docs for insert to authenticated with check (
  col = 'designs' and (public.my_role() = 'design' or (public.my_role() = 'sales' and data->>'salesId' = auth.uid()::text))
);
create policy docs_design_update on public.docs for update to authenticated
  using (col = 'designs' and (public.my_role() = 'design' or (public.my_role() = 'sales' and data->>'salesId' = auth.uid()::text)))
  with check (col = 'designs' and (public.my_role() = 'design' or (public.my_role() = 'sales' and data->>'salesId' = auth.uid()::text)));
create policy docs_design_delete on public.docs for delete to authenticated using (
  col = 'designs' and public.my_role() = 'sales' and data->>'salesId' = auth.uid()::text and data->>'status' = 'new'
);

-- The key Google gives for the connected Drive. No login can read it; only the Edge Function "design-drive".
create table if not exists public.design_drive (id text primary key, data jsonb not null default '{}'::jsonb);
alter table public.design_drive enable row level security;
revoke all on public.design_drive from anon, authenticated;
grant all on public.design_drive to service_role;

select 'Design team ready' as result;
