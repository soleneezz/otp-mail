-- รันไฟล์นี้ทั้งไฟล์ใน Supabase > SQL Editor (รันครั้งเดียว)

create table public.mail_accounts (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users(id) on delete cascade,
  label text not null,
  email text not null,
  sender text not null default '',
  imap_host text not null default 'imap.gmail.com',
  position int not null default 0,
  status text not null default 'wait',
  created_at timestamptz not null default now()
);

-- เก็บ App Password แบบเข้ารหัส ไม่มี policy = หน้าเว็บอ่านไม่ได้เลย มีแค่ Edge Function เท่านั้นที่เข้าถึงได้
create table public.mail_secrets (
  account_id uuid primary key references public.mail_accounts(id) on delete cascade,
  secret text not null
);

create table public.otp_results (
  account_id uuid primary key references public.mail_accounts(id) on delete cascade,
  code text,
  mail_at timestamptz,
  fetched_at timestamptz not null default now(),
  message text
);

alter table public.mail_accounts enable row level security;
alter table public.mail_secrets enable row level security;
alter table public.otp_results enable row level security;

create policy "own accounts" on public.mail_accounts
  for all to authenticated
  using (owner = auth.uid())
  with check (owner = auth.uid());

create policy "own results read" on public.otp_results
  for select to authenticated
  using (exists (
    select 1 from public.mail_accounts a
    where a.id = account_id and a.owner = auth.uid()
  ));

-- เปิด Realtime ให้สองตาราง
alter publication supabase_realtime add table public.mail_accounts, public.otp_results;
