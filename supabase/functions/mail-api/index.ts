// Supabase Edge Function: อ่านเมลผ่าน IMAP, ดึงเลข OTP, จัดการบัญชีเมล
// action ที่รองรับ: save | test | fetch
import { createClient } from "npm:@supabase/supabase-js@2";
import { ImapFlow } from "npm:imapflow@^1";
import PostalMime from "npm:postal-mime@^2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MAX_AGE_MIN = Number(Deno.env.get("MAX_AGE_MIN") ?? "5");
const OTP_REGEX = new RegExp(Deno.env.get("OTP_REGEX") ?? "(?<!\\d)\\d{6}(?!\\d)");

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

class HttpError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---------- เข้ารหัส / ถอดรหัส App Password (AES-GCM) ----------
async function aesKey() {
  const b64 = Deno.env.get("ENCRYPTION_KEY");
  if (!b64) throw new HttpError("ยังไม่ได้ตั้ง ENCRYPTION_KEY ใน Supabase secrets", 500);
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encrypt(text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), new TextEncoder().encode(text)),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return btoa(String.fromCharCode(...out));
}

async function decrypt(b64: string) {
  const buf = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: buf.slice(0, 12) },
    await aesKey(),
    buf.slice(12),
  );
  return new TextDecoder().decode(pt);
}

// ---------- IMAP ----------
type Account = {
  id: string;
  email: string;
  sender: string;
  imap_host: string;
  status: string;
};

async function withImap<T>(acc: Account, pass: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: acc.imap_host,
    port: 993,
    secure: true,
    auth: { user: acc.email, pass },
    logger: false,
  });
  try {
    await client.connect();
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/auth|credential|invalid|login/i.test(msg)) {
      throw new HttpError("ล็อกอินไม่ได้ ตรวจอีเมลและ App Password อีกครั้ง", 400);
    }
    throw new HttpError("เชื่อมต่อเมลไม่ได้: " + msg, 502);
  }
  try {
    return await fn(client);
  } finally {
    try {
      await client.logout();
    } catch { /* ไม่เป็นไร */ }
  }
}

async function findOtp(client: ImapFlow, sender: string) {
  const lock = await client.getMailboxLock("INBOX", { readOnly: true });
  try {
    const query: Record<string, unknown> = { since: new Date(Date.now() - 24 * 3600 * 1000) };
    if (sender) query.from = sender;
    const uids = await client.search(query, { uid: true });
    if (!uids || uids.length === 0) return null;

    for (const uid of uids.slice(-10).reverse()) {
      const msg = await client.fetchOne(String(uid), { source: true, internalDate: true }, { uid: true });
      if (!msg || !msg.source) continue;
      const mailAt = new Date(msg.internalDate as string | Date);
      if (Date.now() - mailAt.getTime() > MAX_AGE_MIN * 60000) continue;
      const parsed = await PostalMime.parse(msg.source);
      const text = parsed.text || (parsed.html ?? "").replace(/<[^>]+>/g, " ");
      const m = text.match(OTP_REGEX);
      if (m) return { code: m[0], mailAt };
    }
    return null;
  } finally {
    lock.release();
  }
}

// ---------- handler ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    // ต้องเป็นผู้ใช้ที่ล็อกอินจริง (anon key อย่างเดียวไม่พอ)
    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user }, error: authErr } = await userClient.auth.getUser();
    if (authErr || !user) throw new HttpError("ยังไม่ได้ล็อกอิน", 401);

    const admin = createClient(SUPABASE_URL, SERVICE_KEY);
    const b = await req.json();

    async function loadAccount(id: unknown) {
      const { data: acc } = await admin
        .from("mail_accounts")
        .select("*")
        .eq("id", String(id))
        .eq("owner", user!.id)
        .maybeSingle();
      if (!acc) throw new HttpError("ไม่พบบัญชีเมลนี้", 404);
      const { data: sec } = await admin
        .from("mail_secrets")
        .select("secret")
        .eq("account_id", acc.id)
        .maybeSingle();
      if (!sec) throw new HttpError("ยังไม่ได้ตั้ง App Password ของเมลนี้ กดแก้ไขแล้วใส่รหัส", 400);
      return { acc: acc as Account, pass: await decrypt(sec.secret) };
    }

    async function setStatus(acc: Account, status: string) {
      if (acc.status !== status) {
        await admin.from("mail_accounts").update({ status }).eq("id", acc.id);
      }
    }

    switch (b.action) {
      case "save": {
        const label = String(b.label ?? "").trim();
        const email = String(b.email ?? "").trim();
        const sender = String(b.sender ?? "").trim();
        const host = String(b.imap_host ?? "imap.gmail.com").trim() || "imap.gmail.com";
        const password = String(b.password ?? "").replace(/\s+/g, "");
        if (!label || !email.includes("@")) throw new HttpError("กรอกชื่อและอีเมลให้ถูกต้อง");

        let id = b.id as string | undefined;
        if (id) {
          const { data: old } = await admin
            .from("mail_accounts")
            .select("*")
            .eq("id", id)
            .eq("owner", user.id)
            .maybeSingle();
          if (!old) throw new HttpError("ไม่พบบัญชีเมลนี้", 404);
          if (email !== old.email && !password) {
            throw new HttpError("เปลี่ยนอีเมลแล้วต้องใส่ App Password ใหม่ด้วย");
          }
          const status = email !== old.email || password ? "wait" : old.status;
          await admin.from("mail_accounts")
            .update({ label, email, sender, imap_host: host, status })
            .eq("id", id);
        } else {
          if (!password) throw new HttpError("ใส่ App Password ด้วย");
          const { count } = await admin
            .from("mail_accounts")
            .select("id", { count: "exact", head: true })
            .eq("owner", user.id);
          const { data: created, error } = await admin
            .from("mail_accounts")
            .insert({ owner: user.id, label, email, sender, imap_host: host, position: count ?? 0 })
            .select("id")
            .single();
          if (error) throw new HttpError(error.message, 500);
          id = created.id as string;
        }
        if (password) {
          await admin.from("mail_secrets").upsert({ account_id: id, secret: await encrypt(password) });
        }
        return json({ id });
      }

      case "test": {
        const { acc, pass } = await loadAccount(b.id);
        try {
          await withImap(acc, pass, async () => true);
        } catch (e) {
          await setStatus(acc, "bad");
          throw e;
        }
        await setStatus(acc, "ok");
        return json({ ok: true });
      }

      case "fetch": {
        const { acc, pass } = await loadAccount(b.id);
        const found = await withImap(acc, pass, (c) => findOtp(c, acc.sender));
        await setStatus(acc, "ok");
        const row = {
          account_id: acc.id,
          code: found?.code ?? null,
          mail_at: found ? found.mailAt.toISOString() : null,
          fetched_at: new Date().toISOString(),
          message: found ? null : `ไม่พบเลขใน ${MAX_AGE_MIN} นาทีล่าสุด`,
        };
        const { error } = await admin.from("otp_results").upsert(row);
        if (error) throw new HttpError(error.message, 500);
        return json({ result: row });
      }

      default:
        throw new HttpError("action ไม่ถูกต้อง");
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
