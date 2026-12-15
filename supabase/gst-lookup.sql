-- Firstbox app: fetch a client's name and address from their GSTIN (bills › Billed To, Clients).
-- Raj (Dec 2026): uses gstinapi.in (GET https://www.gstinapi.in/v1/gstin/{gstin}, header x-api-key) — the same API key as
-- the e-way bill connection. A key saved earlier for AppyFlow (appyflow.in) is still used when no gstinapi.in key is saved.
-- Keys sit in a table nobody can read through the app; only these functions use them. Safe to run again.
create extension if not exists http with schema extensions;

create table if not exists public.app_secrets (
  name text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;

-- Owner / admin save (or clear) the key from ⚙ Billing details. A gstinapi.in key (gak_…) is kept as 'gstinapi_key',
-- shared with the e-way bill connection; anything else is taken as an AppyFlow key secret.
create or replace function public.set_gst_api_key(p_key text)
returns void
language plpgsql security definer set search_path = public as $$
declare v_key text := trim(coalesce(p_key, ''));
begin
  if public.my_role() not in ('owner','admin') then raise exception 'Only the owner or an admin can set the GST lookup key'; end if;
  if v_key = '' then delete from public.app_secrets where name in ('gstinapi_key', 'appyflow'); return; end if;
  if v_key !~ '^[A-Za-z0-9._-]{6,200}$' then raise exception 'That key does not look right. Copy it again from the gstinapi.in dashboard.'; end if;
  if v_key ~* '^gak_' then
    insert into public.app_secrets (name, value) values ('gstinapi_key', v_key) on conflict (name) do update set value = excluded.value, updated_at = now();
  else
    insert into public.app_secrets (name, value) values ('appyflow', v_key) on conflict (name) do update set value = excluded.value, updated_at = now();
  end if;
end $$;

create or replace function public.gst_key_set()
returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_role() in ('owner','admin','jobcards','sales') and exists (select 1 from public.app_secrets where name in ('gstinapi_key', 'appyflow'));
$$;

-- Which service is in use: 'gstinapi', 'appyflow' or null (owner / admin / accounts team).
create or replace function public.gst_key_source()
returns text
language sql stable security definer set search_path = public as $$
  select case when public.my_role() not in ('owner','admin','jobcards','sales') then null
              when exists (select 1 from public.app_secrets where name = 'gstinapi_key') then 'gstinapi'
              when exists (select 1 from public.app_secrets where name = 'appyflow') then 'appyflow' end;
$$;

-- Owner, admin, accounts team and (Raj, Dec 2026: sample proforma requests) sales team logins. Always answers in the same shape the app reads
-- (AppyFlow's taxpayerInfo: lgnm, tradeNam, sts, pradr.addr.{bnm, pncd, …}).
create or replace function public.gst_lookup(p_gstin text)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_g   text := upper(trim(coalesce(p_gstin, '')));
  v_key text;
  v_res extensions.http_response;
  v_j   jsonb;
  v_d   jsonb;
begin
  if public.my_role() not in ('owner','admin','jobcards','sales') then raise exception 'Not allowed'; end if;
  if v_g !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$' then raise exception 'That is not a valid GSTIN'; end if;
  begin perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '20000'); exception when others then null; end;

  select value into v_key from public.app_secrets where name = 'gstinapi_key';
  if v_key is not null then
    v_res := extensions.http((
      'GET', 'https://www.gstinapi.in/v1/gstin/' || v_g,
      array[extensions.http_header('x-api-key', v_key)], null, null
    )::extensions.http_request);
    begin v_j := v_res.content::jsonb; exception when others then v_j := null; end;
    if v_res.status = 401 or v_res.status = 403 then raise exception 'gstinapi.in did not accept the API key. Save it again in ⚙ Billing details.'; end if;
    if v_res.status = 402 then raise exception 'No lookup credits left on gstinapi.in. Recharge on their website.'; end if;
    if v_res.status = 404 then raise exception 'No details found for this GSTIN'; end if;
    if v_res.status <> 200 or v_j is null then raise exception 'The GST lookup service did not answer (status %). Try again in a minute.', v_res.status; end if;
    if coalesce((v_j->>'success')::boolean, true) = false then
      raise exception '%', coalesce(v_j->>'error', v_j->>'message', 'GST lookup failed');
    end if;
    v_d := coalesce(v_j->'data', v_j);
    if coalesce(v_d->>'legal_name', v_d->>'trade_name', '') = '' then raise exception 'No details found for this GSTIN'; end if;
    return jsonb_build_object(
      'gstin', v_g,
      'lgnm', v_d->>'legal_name',
      'tradeNam', v_d->>'trade_name',
      'sts', v_d->>'status',
      'pradr', jsonb_build_object('addr', jsonb_build_object('bnm', v_d->>'address', 'pncd', v_d->>'pincode')),
      'source', 'gstinapi');
  end if;

  select value into v_key from public.app_secrets where name = 'appyflow';
  if v_key is null then raise exception 'GST lookup is not set up yet (⚙ Billing details)'; end if;
  v_res := extensions.http_get('https://appyflow.in/api/verifyGST?gstNo=' || v_g || '&key_secret=' || v_key);
  if v_res.status <> 200 then raise exception 'The GST lookup service did not answer (status %)', v_res.status; end if;
  begin v_j := v_res.content::jsonb; exception when others then raise exception 'The GST lookup service sent an unexpected answer'; end;
  if coalesce((v_j->>'error')::boolean, false) then raise exception '%', coalesce(v_j->>'message', 'GST lookup failed'); end if;
  if v_j->'taxpayerInfo' is null then raise exception 'No details found for this GSTIN'; end if;
  return v_j->'taxpayerInfo';
end $$;

revoke all on function public.set_gst_api_key(text) from public, anon;
revoke all on function public.gst_key_set() from public, anon;
revoke all on function public.gst_key_source() from public, anon;
revoke all on function public.gst_lookup(text) from public, anon;
grant execute on function public.set_gst_api_key(text) to authenticated;
grant execute on function public.gst_key_set() to authenticated;
grant execute on function public.gst_key_source() to authenticated;
grant execute on function public.gst_lookup(text) to authenticated;

select 'GST lookup ready (gstinapi.in)' as result;
