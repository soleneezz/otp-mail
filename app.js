import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (id) => document.getElementById(id);
const MAX_AGE_MS = 5 * 60 * 1000; // ต้องตรงกับ MAX_AGE_MIN ใน Edge Function

let accounts = [];
let results = {}; // account_id -> แถวจากตาราง otp_results
let cards = []; // อ้างอิงการ์ดในหน้าหลัก ไว้อัปเดตตัวเลขทุกวินาที
let editingId = null;
let delArm = null;
let subscribed = false;

function mk(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function fmtAge(s) {
  return s < 60 ? s + " วินาทีที่แล้ว" : Math.floor(s / 60) + " นาที " + (s % 60) + " วินาทีที่แล้ว";
}

function fmtClock(iso) {
  return new Date(iso).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

async function api(body) {
  const { data, error } = await sb.functions.invoke("mail-api", { body });
  if (error) {
    let msg = error.message;
    try {
      const j = await error.context.json();
      if (j && j.error) msg = j.error;
    } catch (_) { /* ใช้ข้อความเดิม */ }
    throw new Error(msg);
  }
  if (data && data.error) throw new Error(data.error);
  return data;
}

/* ---------- โหลดข้อมูล ---------- */
async function loadAccounts() {
  const { data, error } = await sb
    .from("mail_accounts")
    .select("*")
    .order("position")
    .order("created_at");
  if (!error) accounts = data;
}

async function loadResults() {
  const { data, error } = await sb.from("otp_results").select("*");
  if (!error) {
    results = {};
    data.forEach((r) => (results[r.account_id] = r));
  }
}

/* ---------- หน้าหลัก ---------- */
function paint(ref) {
  if (ref.busy) return;
  const r = results[ref.acc.id];
  const hasData = r && (r.code || r.link);
  const fresh = hasData && r.mail_at && Date.now() - new Date(r.mail_at).getTime() < MAX_AGE_MS;
  if (fresh) {
    const sec = Math.max(0, Math.floor((Date.now() - new Date(r.mail_at).getTime()) / 1000));
    if (r.code) {
      ref.codeEl.textContent = r.code;
      ref.codeEl.classList.add("has");
    } else {
      ref.codeEl.textContent = "------";
      ref.codeEl.classList.remove("has");
    }
    ref.code = r.code || null;
    const safe = r.link && /^https:\/\//i.test(r.link);
    ref.linkBtn.hidden = !safe;
    if (safe) ref.linkBtn.href = r.link;
    else ref.linkBtn.removeAttribute("href");
    ref.infoEl.textContent =
      "ได้รับเมื่อ " + fmtAge(sec) + (r.code ? "" : safe ? " (ในเมลไม่มีเลข กดปุ่มเปิดลิงก์)" : "");
    return;
  }
  ref.code = null;
  ref.linkBtn.hidden = true;
  ref.linkBtn.removeAttribute("href");
  ref.codeEl.textContent = "------";
  ref.codeEl.classList.remove("has");
  if (!r) ref.infoEl.textContent = "ยังไม่ได้ดึงเลข";
  else if (hasData) ref.infoEl.textContent = "หมดอายุแล้ว กดดึงใหม่ (ดึงเมื่อ " + fmtClock(r.fetched_at) + ")";
  else ref.infoEl.textContent = (r.message || "ไม่พบเลข") + " (ดึงเมื่อ " + fmtClock(r.fetched_at) + ")";
}

function renderMain() {
  const g = $("grid");
  g.textContent = "";
  cards = [];
  if (!accounts.length) {
    g.appendChild(mk("div", "card center", "ยังไม่มีเมล ไปเพิ่มที่แท็บหลังบ้านก่อน"));
    return;
  }
  accounts.forEach((acc) => {
    const card = mk("div", "card center");
    card.appendChild(mk("h2", "name", acc.label));
    card.appendChild(mk("div", "mail", acc.email));
    const codeEl = mk("div", "code", "------");
    const infoEl = mk("div", "info", "");
    const getBtn = mk("button", "btn full", "ดึงเลขล่าสุด");
    const copyBtn = mk("button", "btn ghost full", "คัดลอก");
    copyBtn.style.marginTop = "8px";
    const linkBtn = mk("a", "btn ghost full", "เปิดลิงก์ในเมล");
    linkBtn.target = "_blank";
    linkBtn.rel = "noopener noreferrer";
    linkBtn.style.marginTop = "8px";
    linkBtn.hidden = true;
    card.append(codeEl, infoEl, getBtn, copyBtn, linkBtn);
    g.appendChild(card);

    const ref = { acc, codeEl, infoEl, linkBtn, code: null, busy: false };
    cards.push(ref);
    paint(ref);

    getBtn.onclick = async () => {
      ref.busy = true;
      getBtn.disabled = true;
      infoEl.textContent = "กำลังดึงเลข...";
      try {
        const d = await api({ action: "fetch", id: acc.id });
        results[acc.id] = d.result;
        ref.busy = false;
        paint(ref);
      } catch (e) {
        ref.busy = false;
        infoEl.textContent = "ผิดพลาด: " + e.message;
      }
      getBtn.disabled = false;
    };

    copyBtn.onclick = () => {
      if (!ref.code) return;
      try { navigator.clipboard.writeText(ref.code); } catch (_) { /* ข้าม */ }
      copyBtn.textContent = "คัดลอกแล้ว ✓";
      setTimeout(() => (copyBtn.textContent = "คัดลอก"), 1500);
    };
  });
}

setInterval(() => cards.forEach(paint), 1000);

/* ---------- หลังบ้าน ---------- */
function badge(a) {
  if (a.status === "ok") return mk("span", "badge ok", "เชื่อมต่อได้");
  if (a.status === "bad") return mk("span", "badge bad", "ล็อกอินไม่ได้ ตรวจ App Password");
  if (a.status === "testing") return mk("span", "badge wait", "กำลังทดสอบ...");
  return mk("span", "badge wait", "ยังไม่ได้ทดสอบ");
}

async function saveOrder() {
  await Promise.all(accounts.map((a, i) => sb.from("mail_accounts").update({ position: i }).eq("id", a.id)));
}

function renderList() {
  const l = $("list");
  l.textContent = "";
  if (!accounts.length) {
    l.appendChild(mk("p", "sub", "ยังไม่มีเมล กด + เพิ่มเมล"));
    return;
  }
  accounts.forEach((a, i) => {
    const r = mk("div", "row");
    const g = mk("div", "grow");
    g.appendChild(mk("div", "t", i + 1 + ". " + a.label));
    g.appendChild(
      mk(
        "div",
        "s",
        a.email +
          (a.sender ? "  ·  ผู้ส่ง " + a.sender : "") +
          (a.link_pattern ? "  ·  ลิงก์ " + a.link_pattern : ""),
      ),
    );
    g.appendChild(badge(a));

    const acts = mk("div", "acts");
    const up = mk("button", "btn ghost sm", "↑");
    const dn = mk("button", "btn ghost sm", "↓");
    up.setAttribute("aria-label", "เลื่อนขึ้น");
    dn.setAttribute("aria-label", "เลื่อนลง");
    const test = mk("button", "btn ghost sm", "ทดสอบ");
    const ed = mk("button", "btn ghost sm", "แก้ไข");
    const del = mk("button", "btn danger sm", delArm === a.id ? "ยืนยันลบ?" : "ลบ");

    up.onclick = async () => {
      if (i === 0) return;
      [accounts[i - 1], accounts[i]] = [accounts[i], accounts[i - 1]];
      renderAll();
      await saveOrder();
    };
    dn.onclick = async () => {
      if (i === accounts.length - 1) return;
      [accounts[i + 1], accounts[i]] = [accounts[i], accounts[i + 1]];
      renderAll();
      await saveOrder();
    };
    test.onclick = async () => {
      a.status = "testing";
      renderList();
      try {
        await api({ action: "test", id: a.id });
        a.status = "ok";
      } catch (e) {
        a.status = "bad";
      }
      renderList();
    };
    ed.onclick = () => openForm(a);
    del.onclick = async () => {
      if (delArm === a.id) {
        delArm = null;
        await sb.from("mail_accounts").delete().eq("id", a.id);
        accounts = accounts.filter((x) => x.id !== a.id);
        renderAll();
      } else {
        delArm = a.id;
        renderList();
      }
    };
    acts.append(up, dn, test, ed, del);
    r.append(g, acts);
    l.appendChild(r);
  });
}

function renderAll() {
  renderList();
  renderMain();
}

function openForm(a) {
  editingId = a ? a.id : null;
  $("formTitle").textContent = a ? "แก้ไขเมล" : "เพิ่มเมล";
  $("f-label").value = a ? a.label : "";
  $("f-email").value = a ? a.email : "";
  $("f-pass").value = "";
  $("f-pass").placeholder = a ? "เว้นว่าง = ใช้รหัสเดิม" : "ไม่แสดงให้เห็นหลังบันทึก";
  $("f-sender").value = a ? a.sender : "";
  $("f-host").value = a ? a.imap_host : "imap.gmail.com";
  $("f-link").value = a ? a.link_pattern || "" : "";
  $("formErr").textContent = "";
  $("formCard").hidden = false;
  $("f-label").focus();
}

$("addBtn").onclick = () => openForm(null);
$("cancelBtn").onclick = () => ($("formCard").hidden = true);

$("saveBtn").onclick = async () => {
  const btn = $("saveBtn");
  $("formErr").textContent = "";
  btn.disabled = true;
  try {
    await api({
      action: "save",
      id: editingId,
      label: $("f-label").value,
      email: $("f-email").value,
      password: $("f-pass").value,
      sender: $("f-sender").value,
      imap_host: $("f-host").value,
      link_pattern: $("f-link").value,
    });
    $("f-pass").value = "";
    $("formCard").hidden = true;
    await loadAccounts();
    renderAll();
  } catch (e) {
    $("formErr").textContent = e.message;
  }
  btn.disabled = false;
};

/* ---------- แท็บ ---------- */
function show(tab) {
  const main = tab === "main";
  $("viewMain").hidden = !main;
  $("viewAdmin").hidden = main;
  $("tabMain").classList.toggle("on", main);
  $("tabAdmin").classList.toggle("on", !main);
}
$("tabMain").onclick = () => show("main");
$("tabAdmin").onclick = () => show("admin");

/* ---------- ล็อกอิน / Realtime ---------- */
function subscribe() {
  if (subscribed) return;
  subscribed = true;
  sb.channel("otp-live")
    .on("postgres_changes", { event: "*", schema: "public", table: "mail_accounts" }, async () => {
      if ($("formCard").hidden === false) return; // กำลังกรอกฟอร์มอยู่ อย่าเพิ่งรีเฟรชทับ
      await loadAccounts();
      renderAll();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "otp_results" }, async () => {
      await loadResults();
      cards.forEach(paint);
    })
    .subscribe();
}

async function enter() {
  $("login").hidden = true;
  $("app").hidden = false;
  await Promise.all([loadAccounts(), loadResults()]);
  renderAll();
  subscribe();
}

function showLogin() {
  $("app").hidden = true;
  $("login").hidden = false;
}

$("goLogin").onclick = async () => {
  $("loginErr").textContent = "";
  const { error } = await sb.auth.signInWithPassword({
    email: $("loginEmail").value.trim(),
    password: $("loginPass").value,
  });
  if (error) $("loginErr").textContent = "อีเมลหรือรหัสผ่านไม่ถูกต้อง";
  else {
    $("loginPass").value = "";
    enter();
  }
};
$("loginPass").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("goLogin").click();
});
$("logout").onclick = async () => {
  await sb.auth.signOut();
  showLogin();
};

(async function init() {
  const { data } = await sb.auth.getSession();
  if (data.session) enter();
  else showLogin();
})();
