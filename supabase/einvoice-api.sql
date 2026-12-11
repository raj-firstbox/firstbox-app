-- Firstbox app: e-invoices (IRN + signed QR code) for tax invoices, through the GSP gstinapi.in (same API key as the
-- e-way bill connection). The e-invoice API username/password (made on einvoice1.gst.gov.in › API Registration › through GSP)
-- are kept in app_secrets, which nobody can read through the app; only these functions use them.
-- The gstinapi.in API key is the one saved from ⚙ Billing details (GST lookup or e-way bill card); test mode = the e-way bill card's tick
-- (on until it is switched off). Safe to run again.
create extension if not exists http with schema extensions;

create table if not exists public.app_secrets (
  name text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;

-- Owner/admin save the e-invoice API username/password from ⚙ Billing details. null = keep, '' = remove.
create or replace function public.set_einv_api(p_user text, p_pass text)
returns void
language plpgsql security definer set search_path = public as $$
declare v_user text := trim(p_user);
begin
  if public.my_role() not in ('owner','admin') then raise exception 'Only the owner or an admin can set up the e-invoice connection'; end if;
  if v_user is not null then
    if v_user = '' then delete from public.app_secrets where name = 'einv_user';
    elsif length(v_user) > 100 then raise exception 'That username is too long';
    else insert into public.app_secrets (name, value) values ('einv_user', v_user) on conflict (name) do update set value = excluded.value, updated_at = now();
    end if;
  end if;
  if p_pass is not null then
    if p_pass = '' then delete from public.app_secrets where name = 'einv_pass';
    elsif length(p_pass) > 100 then raise exception 'That password is too long';
    else insert into public.app_secrets (name, value) values ('einv_pass', p_pass) on conflict (name) do update set value = excluded.value, updated_at = now();
    end if;
  end if;
end $$;

create or replace function public.einv_api_status()
returns jsonb
language sql stable security definer set search_path = public as $$
  select case when public.my_role() in ('owner','admin','jobcards') then jsonb_build_object(
    'ready', exists (select 1 from public.app_secrets where name = 'gstinapi_key')
         and exists (select 1 from public.app_secrets where name = 'einv_user')
         and exists (select 1 from public.app_secrets where name = 'einv_pass'),
    'key', exists (select 1 from public.app_secrets where name = 'gstinapi_key'),
    'user', (select value from public.app_secrets where name = 'einv_user'),
    'pass', exists (select 1 from public.app_secrets where name = 'einv_pass'),
    'test', coalesce((select value from public.app_secrets where name = 'ewb_test'), '1') = '1')
  else jsonb_build_object('ready', false) end;
$$;

create or replace function public.einv_call(p_path text, p_body jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_key  text;
  v_user text;
  v_pass text;
  v_test boolean;
  v_res  extensions.http_response;
  v_j    jsonb;
begin
  if public.my_role() not in ('owner','admin','jobcards') then raise exception 'Not allowed'; end if;
  if p_path not in ('/v1/einvoice', '/v1/einvoice/cancel', '/v1/einvoice/details', '/v1/einvoice/credentials/test') then raise exception 'Not allowed'; end if;
  select value into v_key from public.app_secrets where name = 'gstinapi_key';
  select value into v_user from public.app_secrets where name = 'einv_user';
  select value into v_pass from public.app_secrets where name = 'einv_pass';
  v_test := coalesce((select value from public.app_secrets where name = 'ewb_test'), '1') = '1';
  if v_key is null or v_user is null or v_pass is null then raise exception 'The e-invoice connection is not set up yet (⚙ Billing details)'; end if;
  if coalesce(p_body->>'gstin', '') !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$' then raise exception 'Firstbox GSTIN is missing or wrong (⚙ Billing details)'; end if;
  begin perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '60000'); exception when others then null; end;
  v_res := extensions.http((
    'POST', 'https://www.gstinapi.in' || p_path,
    array[extensions.http_header('x-api-key', v_key)],
    'application/json',
    (p_body || jsonb_build_object('einv_username', v_user, 'password', v_pass, 'test_mode', v_test))::text
  )::extensions.http_request);
  begin v_j := v_res.content::jsonb; exception when others then
    raise exception 'The e-invoice service did not answer properly (status %). Try again in a minute.', v_res.status;
  end;
  if jsonb_typeof(v_j) <> 'object' then v_j := jsonb_build_object('success', false, 'error', v_res.content); end if;
  return v_j || jsonb_build_object('http_status', v_res.status, 'test_mode', coalesce((v_j->>'test_mode')::boolean, v_test));
end $$;

-- p_type: INV (tax invoice), CDN (credit note), DBN (debit note)
create or replace function public.einv_generate(p_gstin text, p_payload jsonb, p_type text default 'INV')
returns jsonb
language sql security definer set search_path = public as $$
  select public.einv_call('/v1/einvoice', jsonb_build_object('gstin', upper(trim(p_gstin)), 'payload', p_payload,
    'txn_type', case when upper(coalesce(p_type, '')) in ('CDN', 'DBN') then upper(p_type) else 'INV' end));
$$;

-- reason: 1 duplicate, 2 data entry mistake, 3 order cancelled, 4 other. The portal allows it only within 24 hours.
create or replace function public.einv_cancel(p_gstin text, p_irn text, p_reason text, p_remark text)
returns jsonb
language sql security definer set search_path = public as $$
  select public.einv_call('/v1/einvoice/cancel', jsonb_build_object('gstin', upper(trim(p_gstin)), 'irn', trim(p_irn),
    'cancel_reason', coalesce(nullif(trim(p_reason), ''), '2'), 'cancel_remark', left(coalesce(p_remark, ''), 100)));
$$;

create or replace function public.einv_details(p_gstin text, p_irn text)
returns jsonb
language sql security definer set search_path = public as $$
  select public.einv_call('/v1/einvoice/details', jsonb_build_object('gstin', upper(trim(p_gstin)), 'irn', trim(p_irn)));
$$;

create or replace function public.einv_test(p_gstin text)
returns jsonb
language sql security definer set search_path = public as $$
  select public.einv_call('/v1/einvoice/credentials/test', jsonb_build_object('gstin', upper(trim(p_gstin))));
$$;

revoke all on function public.set_einv_api(text, text) from public, anon;
revoke all on function public.einv_api_status() from public, anon;
revoke all on function public.einv_call(text, jsonb) from public, anon, authenticated;
revoke all on function public.einv_generate(text, jsonb, text) from public, anon;
revoke all on function public.einv_cancel(text, text, text, text) from public, anon;
revoke all on function public.einv_details(text, text) from public, anon;
revoke all on function public.einv_test(text) from public, anon;
grant execute on function public.set_einv_api(text, text) to authenticated;
grant execute on function public.einv_api_status() to authenticated;
grant execute on function public.einv_generate(text, jsonb, text) to authenticated;
grant execute on function public.einv_cancel(text, text, text, text) to authenticated;
grant execute on function public.einv_details(text, text) to authenticated;
grant execute on function public.einv_test(text) to authenticated;

select 'E-invoice connection ready' as result;
