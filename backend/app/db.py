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
