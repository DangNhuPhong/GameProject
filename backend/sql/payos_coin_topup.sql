-- Apply after character_shop.sql and coin_topup.sql.
begin;
alter table public.coin_topups drop constraint if exists coin_topups_payment_mode_check;
alter table public.coin_topups add constraint coin_topups_payment_mode_check
  check (payment_mode in ('DEMO', 'PAYOS'));
update public.coin_topup_settings set demo_enabled = false where id = true;

create table if not exists public.payos_coin_orders (
  order_code bigint generated always as identity (start with 1000000000 maxvalue 9007199254740991) primary key,
  id uuid not null default gen_random_uuid() unique,
  user_id uuid not null references public.profiles(id),
  package_id text not null references public.coin_packages(id),
  coins integer not null check (coins > 0),
  amount_vnd integer not null check (amount_vnd > 0),
  payment_link_id text unique,
  checkout_url text,
  expires_at timestamptz not null,
  paid_at timestamptz
);
alter table public.payos_coin_orders enable row level security;
revoke all on public.payos_coin_orders from public, anon, authenticated;
grant select, insert, update on public.payos_coin_orders to service_role;
grant usage on sequence public.payos_coin_orders_order_code_seq to service_role;
grant select on public.coin_packages to service_role;

create or replace function public.guard_profile_coin_balance() returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      if coalesce(new.coins, 0) <> 0 then
        raise exception 'Coin balance is managed by the server.';
      end if;
    elsif new.coins is distinct from old.coins then
      raise exception 'Coin balance is managed by the server.';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists guard_profile_coin_balance on public.profiles;
create trigger guard_profile_coin_balance before insert or update on public.profiles
  for each row execute function public.guard_profile_coin_balance();

create or replace function public.settle_payos_coin_order(
  p_order_code bigint, p_amount integer, p_payment_link_id text
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_order public.payos_coin_orders%rowtype;
begin
  select * into v_order from public.payos_coin_orders where order_code = p_order_code for update;
  if not found or v_order.amount_vnd is distinct from p_amount
     or nullif(p_payment_link_id, '') is null
     or (v_order.payment_link_id is not null and v_order.payment_link_id <> p_payment_link_id) then
    return false;
  end if;
  if v_order.paid_at is not null then return true; end if;

  update public.profiles set coins = coalesce(coins, 0) + v_order.coins where id = v_order.user_id;
  insert into public.coin_topups (user_id, request_id, package_id, coins, amount_vnd, payment_mode)
    values (v_order.user_id, v_order.id, v_order.package_id, v_order.coins, v_order.amount_vnd, 'PAYOS');
  update public.payos_coin_orders set paid_at = now(), payment_link_id = p_payment_link_id
    where order_code = p_order_code;
  return true;
end;
$$;
revoke all on function public.settle_payos_coin_order(bigint, integer, text) from public, anon, authenticated;
grant execute on function public.settle_payos_coin_order(bigint, integer, text) to service_role;
commit;
