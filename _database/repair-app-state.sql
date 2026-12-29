-- FAZIYO PG, single-owner database. Run in this project's Supabase SQL editor.
-- Confirm that the existing admin profiles belong to authorized owners first.
-- Only app_state is changed. No tenant records or payment details are written.
-- Owners must be in the admin list when this runs AND still have that role.
-- Re-run after intentionally adding another admin. Existing restrictive policies
-- stay in force. Do not disable RLS or put a service-role key in the website.
begin;
set local lock_timeout = '5s';

do $repair$
declare
  owners uuid[];
  owner_rule text;
  read_rule text;
  write_rule text;
  policy_name text;
begin
  if not exists (
    select from information_schema.columns where table_schema='public'
    and table_name='app_state' and column_name='data' and data_type in ('json','jsonb')
  ) or not exists (
    select from information_schema.columns where table_schema='public'
    and table_name='app_state' and column_name='key' and data_type in ('text','character varying')
  ) then
    raise exception 'Expected public.app_state(key text, data jsonb). No changes made.';
  end if;
  if not has_column_privilege('authenticated','public.profiles','role','select')
     or not has_column_privilege('authenticated','public.profiles','id','select')
     or not has_column_privilege('authenticated','public.registrations','user_id','select')
     or not has_column_privilege('authenticated','public.registrations','submitted_at','select')
     or not has_column_privilege('authenticated','public.registrations','id','select')
     or not has_column_privilege('authenticated','public.registrations','status','select') then
    raise exception 'Check existing profile and registration read permissions before proceeding.';
  end if;
  select array_agg(p.id::uuid) into owners
  from public.profiles p join auth.users u on u.id = p.id::uuid
  where p.role::text = 'admin';
  if coalesce(cardinality(owners),0) = 0 then
    raise exception 'No existing admin accounts. Verify the project and profiles first.';
  end if;

  owner_rule := format($rule$
    ((select auth.uid()) = any (%L::uuid[])
     and exists (select 1 from public.profiles p
       where p.id::text = (select auth.uid())::text and p.role::text = 'admin'))
  $rule$, owners);
  write_rule := format($rule$
    (%s and (key in ('admin','pub') or key like 't:%%'))
  $rule$, owner_rule);
  read_rule := format($rule$
    (%s or (key in ('pub','t:' || (select auth.uid())::text)
      and (select r.status::text from public.registrations r
        where r.user_id::text = (select auth.uid())::text
        order by r.submitted_at desc, r.id desc limit 1) = 'approved'))
  $rule$, write_rule);

  alter table public.app_state enable row level security;
  -- Replace only this repair's policies. Restrictive checks guard against
  -- unintended access through other, permissive policies on this same table.
  foreach policy_name in array array[
    'faziyo_state_scope_v1','faziyo_state_delete_guard_v1','faziyo_state_anon_guard_v1',
    'faziyo_state_read_v1','faziyo_state_insert_v1','faziyo_state_update_v1'
  ] loop
    execute format('drop policy if exists %I on public.app_state',policy_name);
  end loop;
  execute format('create policy faziyo_state_scope_v1 on public.app_state as restrictive for all to authenticated using (%s) with check (%s)',read_rule,write_rule);
  execute format('create policy faziyo_state_delete_guard_v1 on public.app_state as restrictive for delete to authenticated using (%s)',write_rule);
  create policy faziyo_state_anon_guard_v1 on public.app_state as restrictive for all to anon using (false) with check (false);
  execute format('create policy faziyo_state_read_v1 on public.app_state for select to authenticated using (%s)',read_rule);
  execute format('create policy faziyo_state_insert_v1 on public.app_state for insert to authenticated with check (%s)',write_rule);
  execute format('create policy faziyo_state_update_v1 on public.app_state for update to authenticated using (%s) with check (%s)',write_rule,write_rule);

  -- PostgREST upsert uses INSERT and UPDATE for both fields. No new DELETE
  -- privileges, anonymous grants or changes to other tables are required.
  grant select (key,data), insert (key,data), update (key,data) on public.app_state to authenticated;
end;
$repair$;
notify pgrst, 'reload schema';
-- Ask PostgreSQL to plan the same read as the website under its actual role.
-- Missing grants or recursive policies abort this transaction. Return no data.
set local role authenticated;
select key, data from public.app_state where key = 'pub' limit 0;
commit;
