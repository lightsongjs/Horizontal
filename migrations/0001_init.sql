-- Schema Horizontal pe Cloudflare D1. Aceleași tabele și coloane ca în Supabase.
-- Momente: text ISO UTC cu milisecunde (`toISOString()`), ca să se compare ca text.
-- Booleene: 0/1. JSON: text. Regulile de acces stau în server/schema.ts.

create table users (
  id text primary key,
  email text not null unique collate nocase,
  role text,                          -- 'admin' sau null
  password_hash text,                 -- pbkdf2$<iterații>$<sare>$<hash>; null = nu se poate loga
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create table sessions (
  token_hash text primary key,        -- SHA-256 al refresh token-ului
  user_id text not null references users(id) on delete cascade,
  created_at text not null,
  expires_at text not null
);
create index sessions_user_idx on sessions(user_id);
create table login_attempts (
  key text primary key,
  fails integer not null,
  reset_at text not null
);

create table projects (
  id text primary key,
  name text not null,
  description text,
  prefix text not null,
  current_wave integer not null default 1,
  accent text,
  type text not null default 'personal' check (type in ('personal','work')),
  reminders_only integer not null default 0,
  -- Podeaua numerotării: cel mai mare număr dat înainte de mutare. Tichetele
  -- închise n-au fost aduse, iar numerele lor nu se refolosesc.
  last_number integer not null default 0
);
create table project_members (
  user_id text not null references users(id) on delete cascade,
  project_id text not null references projects(id) on delete cascade,
  role text not null check (role in ('read','write')),
  can_see_notes integer not null default 0,
  primary key (user_id, project_id)
);
create index project_members_project_idx on project_members(project_id);
create table waves (
  project_id text not null references projects(id) on delete cascade,
  number integer not null,
  name text not null,
  label text,
  position integer not null default 0,
  archived_at text,
  primary key (project_id, number)
);
create table themes (
  project_id text not null references projects(id) on delete cascade,
  key text not null,
  name text not null,
  color text not null,
  primary key (project_id, key)
);
create table assignees (
  id text primary key,
  name text not null,
  user_id text references users(id) on delete set null
);
create unique index assignees_user_idx on assignees(user_id) where user_id is not null;

create table issues (
  id text primary key,
  project_id text not null references projects(id) on delete cascade,
  title text not null,
  details text,
  theme text,
  wave integer not null default 1,
  done integer not null default 0,
  notes text not null default '',
  selectors text not null default '[]',
  scenarios text not null default '[]',
  assignee_id text references assignees(id) on delete set null,
  created_by text references users(id) on delete set null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  urgent integer not null default 0,
  due_at text,
  all_day integer not null default 1,
  remind_at text,
  rrule text,
  pinned_at text,
  ping_every integer check (ping_every is null or ping_every between 1 and 720),
  snoozed_from text,
  reminder_sent_at text,
  unique (id, project_id)
);
create index issues_project_idx on issues(project_id);
create index issues_due_idx on issues(due_at) where due_at is not null;
create index issues_assignee_idx on issues(assignee_id) where assignee_id is not null;
create index issues_remind_idx on issues(remind_at) where remind_at is not null and done = 0;

create table dependencies (
  issue_id text not null references issues(id) on delete cascade,
  depends_on_id text not null references issues(id) on delete cascade,
  primary key (issue_id, depends_on_id)
);
create index dependencies_rev_idx on dependencies(depends_on_id);

create table issue_events (
  id text primary key,
  issue_id text not null,
  project_id text not null,
  kind text not null check (kind in ('comment','handoff')),
  author_id text references users(id) on delete set null,
  body text not null default '',
  created_at text not null,
  edited_at text,
  handoff_from text references assignees(id) on delete set null,
  handoff_to text references assignees(id) on delete set null,
  foreign key (issue_id, project_id) references issues(id, project_id) on delete cascade,
  check ((kind = 'comment' and handoff_from is null and handoff_to is null) or (kind = 'handoff' and body = ''))
);
create index issue_events_thread_idx on issue_events(issue_id, created_at);
create table issue_seen (
  user_id text not null references users(id) on delete cascade,
  issue_id text not null references issues(id) on delete cascade,
  seen_at text not null,
  primary key (user_id, issue_id)
);
create index issue_seen_issue_idx on issue_seen(issue_id);
create table attachments (
  id text primary key,
  issue_id text not null,
  project_id text not null,
  path text not null unique,
  filename text not null,
  size integer not null,
  content_type text not null,
  created_at text not null,
  event_id text references issue_events(id) on delete set null,
  foreign key (issue_id, project_id) references issues(id, project_id) on delete cascade
);
create index attachments_issue_idx on attachments(issue_id);
create index attachments_project_idx on attachments(project_id);
create index attachments_event_idx on attachments(event_id) where event_id is not null;

create table obstacles (
  id text primary key,
  project_id text not null references projects(id) on delete cascade,
  title text not null,
  detail text not null default '',
  owner text not null default '',
  state text not null default 'necunoscut' check (state in ('necunoscut','asteptare','depasit','ocolit')),
  blocking integer not null default 1,
  bypass text,
  evidence text not null default 'necunoscut',
  asked_at text,
  resolved_at text,
  position integer not null default 0
);
create index obstacles_project_idx on obstacles(project_id);
create table obstacle_issues (
  obstacle_id text not null references obstacles(id) on delete cascade,
  issue_id text not null references issues(id) on delete cascade,
  primary key (obstacle_id, issue_id)
);
create index obstacle_issues_issue_idx on obstacle_issues(issue_id);
create table obstacle_deps (
  obstacle_id text not null references obstacles(id) on delete cascade,
  depends_on_id text not null references obstacles(id) on delete cascade,
  primary key (obstacle_id, depends_on_id),
  check (obstacle_id <> depends_on_id)
);

create table issues_trash (
  id text primary key,
  issue_id text not null,
  project_id text not null references projects(id) on delete cascade,
  title text not null,
  deleted_at text not null,
  deleted_by text references users(id) on delete set null,
  issue text not null,
  deps text not null default '[]',
  obstacles text not null default '[]',
  events text not null default '[]',
  attachments text not null default '[]',
  seen text not null default '[]',
  paths text not null default '[]'
);
create index issues_trash_project_idx on issues_trash(project_id, deleted_at desc);
create index issues_trash_deleted_idx on issues_trash(deleted_at);
create table storage_purge (
  path text primary key,
  queued_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table push_subscriptions (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  ua text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_error text,
  last_error_at text
);
create index push_subscriptions_user_idx on push_subscriptions(user_id);
create table device_presence (
  user_id text not null references users(id) on delete cascade,
  device text not null,
  active_at text,
  primary key (user_id, device)
);
create table pinned_items (
  user_id text not null references users(id) on delete cascade,
  kind text not null check (kind in ('filter','project','list')),
  ref text not null,
  position integer not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  primary key (user_id, kind, ref)
);
create table saved_filters (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  icon text not null default 'filter',
  rules text not null default '{}',
  position integer not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index saved_filters_user_idx on saved_filters(user_id, position);
create trigger saved_filters_unpin after delete on saved_filters begin
  delete from pinned_items where user_id = old.user_id and kind = 'filter' and ref = old.id;
end;
