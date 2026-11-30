from contextlib import contextmanager

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import DATABASE_URL

pool = ConnectionPool(DATABASE_URL, min_size=1, max_size=10, kwargs={"row_factory": dict_row}, open=False)

SCHEMA = """
create table if not exists sessions (
  token text primary key, addr text not null, expires timestamptz not null);
create table if not exists nonces (
  nonce text primary key, created timestamptz not null default now());
create table if not exists ledger (
  id bigserial primary key,
  addr text not null,
  kind text not null,              -- yield | advance | credit_draw | usage | grant
  usd_micro bigint not null,       -- + credit, - spend
  ref text unique,                 -- tx:logIndex for chain rows, usage id for spends
  meta jsonb not null default '{}'::jsonb,
  at timestamptz not null default now());
create index if not exists ledger_addr on ledger(addr, id desc);
create table if not exists chain_events (
  ref text primary key,            -- txhash:logIndex
  block bigint not null, tx text not null, kind text not null, addr text not null,
  data jsonb not null, at timestamptz not null);
create index if not exists chain_events_at on chain_events(at desc);
create table if not exists cursor (name text primary key, block bigint not null);
create table if not exists rate_posts (
  id bigserial primary key, rate numeric not null, tx text, at timestamptz not null default now());
create table if not exists anchors (
  hour timestamptz primary key, root text not null, rows int not null, tx text, at timestamptz not null default now());
create table if not exists api_keys (
  id bigserial primary key, addr text not null, name text not null, prefix text not null,
  hash text unique not null, daily_cap_micro bigint, paused boolean not null default false,
  created timestamptz not null default now(), last_used timestamptz);
alter table api_keys add column if not exists per_call_cap_micro bigint;
alter table api_keys add column if not exists monthly_cap_micro bigint;
alter table api_keys add column if not exists allowed_models jsonb not null default '[]'::jsonb;
alter table api_keys add column if not exists successor_addr text;
alter table api_keys add column if not exists expires_at timestamptz;
alter table api_keys add column if not exists mandate_tx text;
alter table api_keys add column if not exists key_hash text;

create table if not exists usage (
  id bigserial primary key, addr text, key_id bigint, source text not null, model text not null,
  tokens_in int not null default 0, tokens_out int not null default 0,
  cost_micro bigint not null, ip text, at timestamptz not null default now());
alter table usage add column if not exists direct_cost_micro bigint not null default 0;
alter table usage add column if not exists saved_micro bigint not null default 0;
alter table usage add column if not exists routed_from text;
alter table usage add column if not exists escrow_status text not null default 'settled';
create index if not exists usage_addr on usage(addr, at desc);
create index if not exists usage_at on usage(at desc);
create table if not exists prices (
  at timestamptz primary key, hype_usd numeric not null);
alter table usage add column if not exists markup_bps int not null default 800;

-- feature flags, token metrics, and floor snapshots
create table if not exists settings (key text primary key, value jsonb not null, at timestamptz not null default now());
create table if not exists khype_holders (addr text primary key, bal numeric not null, first_block bigint, last_block bigint);
create index if not exists khype_holders_bal on khype_holders(bal desc);
create table if not exists floor_feeds (
  id bigserial primary key, day date unique not null, markup_usd_micro bigint not null,
  hype_wei numeric not null, tx text, at timestamptz not null default now());
create table if not exists community_pools (
  id bigserial primary key, name text not null, token text not null, symbol text not null,
  decimals int not null default 18, min_balance numeric not null, daily_micro bigint not null,
  budget_micro bigint not null, funded_tx text, active boolean not null default true,
  created timestamptz not null default now());
create table if not exists community_grants (
  pool_id bigint not null, addr text not null, day date not null, usd_micro bigint not null,
  at timestamptz not null default now(), primary key (pool_id, addr, day));
create table if not exists post_drafts (
  id bigserial primary key, kind text not null, day date not null, text text not null,
  used boolean not null default false, at timestamptz not null default now(), unique (kind, day));

-- 15-update $STIPEND suite: custom routing, caching, guardrails, teams, credit market, floor telemetry
alter table api_keys add column if not exists routing_policy text not null default 'balanced';
alter table api_keys add column if not exists fallback_models jsonb not null default '[]'::jsonb;
alter table api_keys add column if not exists cache_ttl_sec int not null default 0;
alter table api_keys add column if not exists max_rpm int;
alter table api_keys add column if not exists max_5m_micro bigint;
alter table api_keys add column if not exists webhook_url text;
alter table api_keys add column if not exists team_id bigint;
alter table api_keys add column if not exists auto_paused_reason text;

alter table usage add column if not exists cached_tokens int not null default 0;
alter table usage add column if not exists cache_saved_micro bigint not null default 0;
alter table usage add column if not exists cache_hit boolean not null default false;
alter table usage add column if not exists free_tier_used boolean not null default false;

create table if not exists response_cache (
  cache_key text primary key, addr text not null, model text not null,
  response jsonb not null, expires timestamptz not null, created timestamptz not null default now());
create index if not exists response_cache_exp on response_cache(expires);

create table if not exists teams (
  id bigserial primary key, name text not null, owner_addr text not null,
  created timestamptz not null default now());
create table if not exists team_members (
  team_id bigint not null, addr text not null, role text not null default 'member',
  daily_cap_micro bigint, added timestamptz not null default now(), primary key (team_id, addr));

create table if not exists credit_requests (
  id bigserial primary key, borrower text not null, amount_hype numeric not null,
  fee_bps int not null default 200, period_days int not null default 14,
  purpose text not null, status text not null default 'open', line_id bigint,
  created timestamptz not null default now());

create table if not exists floor_snapshots (
  hour timestamptz primary key, reserve_hype numeric not null, circulating numeric not null,
  backing_per_m numeric not null, total_burned numeric not null, spot_usd numeric, hype_usd numeric);

-- Wave 2 (Updates 16-30): models market index, movers, background alerts, ZDR, studio, autopilot, rebate pot
alter table api_keys add column if not exists zdr_only boolean not null default false;
alter table usage add column if not exists zdr_verified boolean not null default false;
alter table usage add column if not exists modality text not null default 'chat';
alter table usage add column if not exists latency_ms int;

create table if not exists model_snapshots (
  id bigserial primary key,
  at timestamptz not null default now(),
  model_id text not null,
  name text not null,
  lab text not null,
  context_len int not null default 0,
  prompt_per_m numeric not null,
  completion_per_m numeric not null,
  modality text not null default 'text',
  latency_ms int,
  zdr_supported boolean not null default false);
create index if not exists model_snapshots_mid_at on model_snapshots(model_id, at desc);
create index if not exists model_snapshots_at on model_snapshots(at desc);

create table if not exists alert_rules (
  id bigserial primary key,
  owner_key text not null,
  addr text,
  kind text not null,
  target text not null,
  op text not null default 'lte',
  threshold numeric not null,
  webhook_url text,
  active boolean not null default true,
  last_fired timestamptz,
  created timestamptz not null default now());
create index if not exists alert_rules_owner on alert_rules(owner_key, active);

create table if not exists alert_inbox (
  id bigserial primary key,
  owner_key text not null,
  rule_id bigint,
  title text not null,
  detail text not null,
  metric_val numeric,
  read boolean not null default false,
  at timestamptz not null default now());
create index if not exists alert_inbox_owner on alert_inbox(owner_key, at desc);

create table if not exists autopilot_rules (
  addr text primary key,
  auto_credit_stake boolean not null default false,
  auto_credit_min_usd numeric not null default 1.0,
  auto_sweep_surplus boolean not null default false,
  surplus_cap_usd numeric not null default 25.0,
  low_balance_usd numeric not null default 2.0,
  low_balance_webhook text,
  last_alert timestamptz,
  updated timestamptz not null default now());

create table if not exists rebate_epochs (
  week_start date primary key,
  pot_usd_micro bigint not null default 0,
  non_holder_margin_micro bigint not null default 0,
  distributed boolean not null default false,
  distributed_at timestamptz,
  meta jsonb not null default '{}'::jsonb);

create table if not exists studio_renders (
  id bigserial primary key,
  addr text not null,
  model text not null,
  prompt text not null,
  aspect text not null default '1:1',
  image_url text not null,
  cost_micro bigint not null default 0,
  at timestamptz not null default now());
create index if not exists studio_renders_addr on studio_renders(addr, at desc);
"""


def init():
    pool.open()
    with pool.connection() as c:
        c.execute(SCHEMA)


@contextmanager
def tx():
    with pool.connection() as c:
        with c.transaction():
            yield c


def one(sql, *args):
    with pool.connection() as c:
        return c.execute(sql, args).fetchone()


def all_(sql, *args):
    with pool.connection() as c:
        return c.execute(sql, args).fetchall()


def balance(addr: str, c=None) -> int:
    q = "select coalesce(sum(usd_micro),0) as b from ledger where addr=%s"
    if c is not None:
        return int(c.execute(q, (addr,)).fetchone()["b"])
    return int(one(q, addr)["b"])
