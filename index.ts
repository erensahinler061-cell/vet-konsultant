// Vet Konsültasyon: yönetim fonksiyonu (Supabase Edge Function, adı: yonetim)
// Kullanıcı/klinik ekleme gibi yetkili işlemler yalnızca burada yapılır. Hizmet anahtarı Supabase'in kendi
// ortamından gelir; bu dosyada ve GitHub'da hiçbir gizli anahtar YOKTUR.
import { createClient } from "npm:@supabase/supabase-js@2";

const maxUsers = () => parseInt(Deno.env.get("MAX_USERS_PER_CLINIC") || "15", 10); // klinik başına en çok kullanıcı
const ROLES = ["admin", "vet", "assistant"];
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
class Fail extends Error { constructor(public msg: string, public status = 400) { super(msg); } }

const str = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const isMail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 120;
const USER_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;
// "ali.vet" gibi kullanıcı adı ya da e-posta kabul edilir
const parseIdent = (v: unknown): { email?: string; username?: string } => {
  const s = str(v, 120).toLowerCase();
  if (s.includes("@")) { if (!isMail(s)) throw new Fail("Geçerli bir e-posta adresi yazın."); return { email: s }; }
  if (!USER_RE.test(s)) throw new Fail("Kullanıcı adı 3-30 karakter olmalı; yalnızca küçük harf (a-z, Türkçe karakter olmadan), rakam, nokta, tire ve alt çizgi kullanın. Ya da e-posta adresi yazın.");
  return { username: s };
};
const userDomains = () => (Deno.env.get("USERNAME_DOMAINS") || "vetpilot.invalid,vetpilot.example.org").split(",").map((x) => x.trim()).filter(Boolean);
const checkPw = (p: unknown) => {
  if (typeof p !== "string" || p.length < 10 || p.length > 72) throw new Fail("Geçici şifre en az 10 karakter olmalı.");
  return p;
};

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Yalnızca POST kabul edilir." }, 405);
  const url = Deno.env.get("SUPABASE_URL")!, anon = Deno.env.get("SUPABASE_ANON_KEY")!, service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return json({ error: "Oturum gerekli." }, 401);

  const userClient = createClient(url, anon, { global: { headers: { Authorization: auth } } });
  const { data: u, error: ue } = await userClient.auth.getUser();
  if (ue || !u?.user) return json({ error: "Oturum geçersiz, yeniden giriş yapın." }, 401);
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

  const { data: me, error: meErr } = await admin.from("profiles").select("clinic_id, role, is_owner, active").eq("id", u.user.id).single();
  if (meErr || !me) return json({ error: "Profiliniz okunamadı. Sebep: " + String(meErr?.message || "kayıt yok").slice(0, 120) }, 403);
  if (!me.active || me.role !== "admin") return json({ error: "Bu işlem için yönetici yetkisi gerekir. (rol: " + me.role + ", aktif: " + me.active + ")" }, 403);
  const isOwner = !!me.is_owner;

  let b: Record<string, any>;
  try { const raw = await req.text(); if (raw.length > 5000) return json({ error: "İstek çok büyük." }, 413); b = JSON.parse(raw); }
  catch { return json({ error: "Geçersiz istek." }, 400); }

  const log = (clinic_id: string, action: string, target = "", detail = "") =>
    admin.from("admin_log").insert({ clinic_id, actor: u.user.id, action, target: target.slice(0, 120), detail: detail.slice(0, 200) });

  // Hedef klinik: klinik yöneticisi yalnızca kendi kliniğini, pilot sahibi herhangi birini seçebilir
  const targetClinic = (): string => {
    if (!isOwner) return me.clinic_id;
    const c = str(b.clinic_id, 60);
    return c || me.clinic_id;
  };
  const clinicUsers = async (clinic_id: string) => {
    const { data } = await admin.from("profiles").select("id, full_name, role, is_owner, active, created_at, username").eq("clinic_id", clinic_id).order("created_at");
    const { data: ul } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    const mail: Record<string, string> = {};
    (ul?.users ?? []).forEach((x: any) => { mail[x.id] = x.email; });
    return (data ?? []).map((p: any) => ({ id: p.id, ad: p.full_name, eposta: p.username ? p.username : (mail[p.id] ?? ""), kadi: !!p.username, rol: p.role, aktif: p.active, sahip: p.is_owner, olusturma: p.created_at }));
  };
  const loadTarget = async () => {
    const id = str(b.user_id, 60);
    if (!id) throw new Fail("Kullanıcı seçilmedi.");
    const { data: t } = await admin.from("profiles").select("id, clinic_id, role, is_owner, active, full_name").eq("id", id).single();
    if (!t) throw new Fail("Kullanıcı bulunamadı.", 404);
    if (!isOwner && t.clinic_id !== me.clinic_id) throw new Fail("Bu kullanıcı üzerinde yetkiniz yok.", 403);
    if (t.is_owner && !isOwner) throw new Fail("Bu kullanıcı üzerinde yetkiniz yok.", 403);
    return t;
  };
  const activeAdmins = async (clinic_id: string) => {
    const { count } = await admin.from("profiles").select("id", { count: "exact", head: true }).eq("clinic_id", clinic_id).eq("role", "admin").eq("active", true);
    return count ?? 0;
  };
  const makeUser = async (clinic_id: string, ident: { email?: string; username?: string }, full_name: string, role: string, password: string) => {
    const { count } = await admin.from("profiles").select("id", { count: "exact", head: true }).eq("clinic_id", clinic_id);
    if ((count ?? 0) >= maxUsers()) throw new Fail("Bu klinik için kullanıcı sınırına ulaşıldı (" + maxUsers() + ").");
    let loginEmail = ident.email || "";
    let cu: any = null, lastMsg = "";
    if (ident.username) {
      const { count: dup } = await admin.from("profiles").select("id", { count: "exact", head: true }).eq("username", ident.username);
      if ((dup ?? 0) > 0) throw new Fail("Bu kullanıcı adı zaten kullanılıyor.");
      for (const dom of userDomains()) {
        const em = ident.username + "@" + dom;
        const r = await admin.auth.admin.createUser({ email: em, password, email_confirm: true, user_metadata: { full_name } });
        if (r.data?.user) { cu = r.data; loginEmail = em; break; }
        lastMsg = String(r.error?.message || "");
        if (/already|registered|exists/i.test(lastMsg)) throw new Fail("Bu kullanıcı adı zaten kullanılıyor.");
      }
      if (!cu) throw new Fail("Kullanıcı adıyla hesap açılamadı (" + lastMsg.slice(0, 100) + "). E-posta adresiyle açmayı deneyin.");
    } else {
      const r = await admin.auth.admin.createUser({ email: ident.email!, password, email_confirm: true, user_metadata: { full_name } });
      if (r.error || !r.data?.user) {
        const m = String(r.error?.message || "");
        throw new Fail(/already|registered|exists/i.test(m) ? "Bu e-posta adresiyle zaten bir hesap var." : "Hesap oluşturulamadı: " + m.slice(0, 120));
      }
      cu = r.data;
    }
    const row: Record<string, unknown> = { id: cu.user.id, clinic_id, full_name, role };
    if (ident.username) { row.username = ident.username; row.login_email = loginEmail; }
    const { error: pe } = await admin.from("profiles").insert(row);
    if (pe) { await admin.auth.admin.deleteUser(cu.user.id); throw new Fail(/username|duplicate|unique/i.test(String(pe.message)) ? "Bu kullanıcı adı zaten kullanılıyor." : "Kullanıcı kliniğe bağlanamadı, işlem geri alındı."); }
    return cu.user.id as string;
  };

  // Bir kliniğin depolamadaki tüm dosyalarını siler (kalan dosya olmayana kadar döner)
  const purgeStorage = async (clinic_id: string, bucketName = "media") => {
    const bucket = admin.storage.from(bucketName);
    for (let round = 0; round < 20; round++) {
      const files: string[] = [];
      const { data: top } = await bucket.list(clinic_id, { limit: 1000 });
      for (const e of top ?? []) {
        if (e.id) files.push(`${clinic_id}/${e.name}`);
        else {
          const { data: sub } = await bucket.list(`${clinic_id}/${e.name}`, { limit: 1000 });
          for (const f of sub ?? []) if (f.id) files.push(`${clinic_id}/${e.name}/${f.name}`);
        }
      }
      if (!files.length) break;
      await bucket.remove(files);
    }
  };

  try {
    const action = str(b.action, 30);
    if (action === "list") {
      const cid = targetClinic();
      const { data: cl } = await admin.from("clinics").select("id, name").eq("id", cid).single();
      if (!cl) throw new Fail("Klinik bulunamadı.", 404);
      const out: Record<string, unknown> = { klinik: cl, kullanicilar: await clinicUsers(cid), sahip: isOwner };
      if (isOwner) {
        const { data: all } = await admin.from("clinics").select("id, name, created_at").order("created_at");
        const { data: pf } = await admin.from("profiles").select("clinic_id, active");
        const { data: pt } = await admin.from("patients").select("clinic_id");
        out.klinikler = (all ?? []).map((c: any) => ({
          id: c.id, ad: c.name,
          kullanici: (pf ?? []).filter((p: any) => p.clinic_id === c.id && p.active).length,
          hasta: (pt ?? []).filter((p: any) => p.clinic_id === c.id).length,
        }));
      }
      const { data: lg } = await admin.from("admin_log").select("action, target, detail, created_at").eq("clinic_id", cid).order("created_at", { ascending: false }).limit(15);
      out.gunluk = lg ?? [];
      return json(out);
    }

    if (action === "create_user") {
      const ident = parseIdent(b.email), name = str(b.full_name, 80), role = str(b.role, 20), cid = targetClinic();
      if (!name) throw new Fail("Ad soyad yazın.");
      if (!ROLES.includes(role)) throw new Fail("Geçersiz rol.");
      const id = await makeUser(cid, ident, name, role, checkPw(b.password));
      await log(cid, "kullanici_ekle", ident.email || ident.username || "", role);
      return json({ ok: true, id });
    }

    if (action === "update_user") {
      const t = await loadTarget();
      const self = t.id === u.user.id;
      const patch: Record<string, unknown> = {};
      const detail: string[] = [];
      if (b.role !== undefined) {
        const role = str(b.role, 20);
        if (!ROLES.includes(role)) throw new Fail("Geçersiz rol.");
        if (self) throw new Fail("Kendi rolünüzü değiştiremezsiniz.");
        if (t.role === "admin" && role !== "admin" && t.active && (await activeAdmins(t.clinic_id)) <= 1) throw new Fail("Kliniğin son yöneticisinin rolü değiştirilemez.");
        patch.role = role; detail.push("rol=" + role);
      }
      if (b.active !== undefined) {
        const act = b.active === true;
        if (self && !act) throw new Fail("Kendi hesabınızı pasif yapamazsınız.");
        if (!act && t.role === "admin" && t.active && (await activeAdmins(t.clinic_id)) <= 1) throw new Fail("Kliniğin son yöneticisi pasif yapılamaz.");
        patch.active = act; detail.push("aktif=" + act);
      }
      if (b.full_name !== undefined) { const n = str(b.full_name, 80); if (!n) throw new Fail("Ad soyad boş olamaz."); patch.full_name = n; detail.push("ad"); }
      // Giriş adı (kullanıcı adı ya da e-posta) değişikliği
      let identChanged = false;
      if (b.ident !== undefined) {
        if (self) throw new Fail("Kendi giriş adınızı buradan değiştiremezsiniz; başka bir yönetici değiştirebilir.");
        const idn = parseIdent(b.ident);
        if (idn.username) {
          const { data: dup } = await admin.from("profiles").select("id").eq("username", idn.username);
          if ((dup ?? []).some((r: any) => r.id !== t.id)) throw new Fail("Bu kullanıcı adı zaten kullanılıyor.");
          let loginEmail = "", lastMsg = "";
          for (const dom of userDomains()) {
            const em = idn.username + "@" + dom;
            const r = await admin.auth.admin.updateUserById(t.id, { email: em, email_confirm: true });
            if (!r.error) { loginEmail = em; break; }
            lastMsg = String(r.error?.message || "");
            if (/already|registered|exists/i.test(lastMsg)) throw new Fail("Bu kullanıcı adı zaten kullanılıyor.");
          }
          if (!loginEmail) throw new Fail("Kullanıcı adı değiştirilemedi (" + lastMsg.slice(0, 100) + ").");
          const { error: pe } = await admin.from("profiles").update({ username: idn.username, login_email: loginEmail }).eq("id", t.id);
          if (pe) throw new Fail("Kullanıcı adı kaydedilemedi.");
        } else {
          const r = await admin.auth.admin.updateUserById(t.id, { email: idn.email!, email_confirm: true });
          if (r.error) throw new Fail(/already|registered|exists/i.test(String(r.error.message)) ? "Bu e-posta başka bir hesapta kullanılıyor." : "E-posta değiştirilemedi.");
          const { error: pe } = await admin.from("profiles").update({ username: null, login_email: null }).eq("id", t.id);
          if (pe) throw new Fail("E-posta kaydedilemedi.");
        }
        identChanged = true; detail.push("giriş adı");
      }
      if (!Object.keys(patch).length && !identChanged) throw new Fail("Değişiklik yok.");
      if (Object.keys(patch).length) {
        const { error } = await admin.from("profiles").update(patch).eq("id", t.id);
        if (error) throw new Fail("Güncellenemedi.");
      }
      if (patch.active !== undefined) await admin.auth.admin.updateUserById(t.id, { ban_duration: patch.active ? "none" : "876000h" });
      await log(t.clinic_id, "kullanici_guncelle", t.full_name || t.id, detail.join(", "));
      return json({ ok: true });
    }

    if (action === "reset_password") {
      const t = await loadTarget();
      if (t.id === u.user.id) throw new Fail("Kendi şifrenizi Hesabım sayfasından değiştirin.");
      const { error } = await admin.auth.admin.updateUserById(t.id, { password: checkPw(b.password) });
      if (error) throw new Fail("Şifre değiştirilemedi.");
      await log(t.clinic_id, "sifre_sifirla", t.full_name || t.id);
      return json({ ok: true });
    }

    if (action === "create_clinic") {
      if (!isOwner) throw new Fail("Yeni klinik yalnızca pilot sahibi tarafından oluşturulabilir.", 403);
      const name = str(b.name, 80), aname = str(b.admin_name, 80);
      if (name.length < 2) throw new Fail("Klinik adı yazın.");
      const ident = parseIdent(b.admin_email);
      if (!aname) throw new Fail("Yönetici adını yazın.");
      const pw = checkPw(b.password);
      const { data: cl, error: cerr } = await admin.from("clinics").insert({ name }).select("id").single();
      if (cerr || !cl) throw new Fail(/duplicate|unique/i.test(String(cerr?.message)) ? "Bu isimde bir klinik zaten var." : "Klinik oluşturulamadı.");
      try { await makeUser(cl.id, ident, aname, "admin", pw); }
      catch (e) { await admin.from("clinics").delete().eq("id", cl.id); throw e; }
      await log(cl.id, "klinik_olustur", name, ident.email || ident.username || "");
      return json({ ok: true, id: cl.id });
    }

    if (action === "delete_user") {
      const t = await loadTarget();
      if (t.id === u.user.id) throw new Fail("Kendi hesabınızı silemezsiniz.");
      if (t.is_owner) throw new Fail("Pilot sahibi hesabı silinemez.", 403);
      if (t.role === "admin" && t.active && (await activeAdmins(t.clinic_id)) <= 1) throw new Fail("Kliniğin son yöneticisi silinemez.");
      const { error } = await admin.auth.admin.deleteUser(t.id);
      if (error) throw new Fail("Üye silinemedi.");
      await admin.from("profiles").delete().eq("id", t.id); // hesapla birlikte zaten silinir; güvence
      await log(t.clinic_id, "uye_sil", t.full_name || t.id);
      return json({ ok: true });
    }

    // Kliniğin hasta/konsültasyon/dosya verisini siler; klinik ve kullanıcı hesapları kalır (yalnızca pilot sahibi)
    if (action === "purge_clinic") {
      if (!isOwner) throw new Fail("Klinik verisi silme yalnızca pilot sahibi içindir.", 403);
      const cid = str(b.clinic_id, 60);
      if (!cid) throw new Fail("Klinik seçilmedi.");
      const { data: cl } = await admin.from("clinics").select("id, name").eq("id", cid).single();
      if (!cl) throw new Fail("Klinik bulunamadı.", 404);
      if (str(b.confirm_name, 80) !== cl.name) throw new Fail("Yazdığınız ad klinik adıyla eşleşmedi, hiçbir şey silinmedi.");
      const { count: pc } = await admin.from("patients").select("id", { count: "exact", head: true }).eq("clinic_id", cid);
      await purgeStorage(cid);
      await purgeStorage(cid, "sohbet");
      await admin.from("sohbet_konusma").delete().eq("klinik_id", cid); // sohbet iletileri ve üyelikler birlikte silinir (genel kanal bir sonraki girişte yeniden kurulur)
      const { error } = await admin.from("patients").delete().eq("clinic_id", cid); // konsültasyon, dosya, aşı kayıtları birlikte silinir
      if (error) throw new Fail("Klinik verisi silinemedi.");
      await log(cid, "veri_sil", cl.name, (pc ?? 0) + " hasta");
      return json({ ok: true, hasta: pc ?? 0 });
    }

    if (action === "delete_clinic") {
      if (!isOwner) throw new Fail("Klinik silme yalnızca pilot sahibi içindir.", 403);
      const cid = str(b.clinic_id, 60);
      if (!cid) throw new Fail("Klinik seçilmedi.");
      if (cid === me.clinic_id) throw new Fail("Kendi kliniğinizi silemezsiniz.");
      const { data: cl } = await admin.from("clinics").select("id, name").eq("id", cid).single();
      if (!cl) throw new Fail("Klinik bulunamadı.", 404);
      if (str(b.confirm_name, 80) !== cl.name) throw new Fail("Yazdığınız ad klinik adıyla eşleşmedi, hiçbir şey silinmedi.");
      const { data: ps } = await admin.from("profiles").select("id, is_owner").eq("clinic_id", cid);
      if ((ps ?? []).some((p: any) => p.is_owner)) throw new Fail("Pilot sahibinin kliniği silinemez.", 403);
      await purgeStorage(cid);
      await purgeStorage(cid, "sohbet");
      for (const p of ps ?? []) await admin.auth.admin.deleteUser(p.id);
      const { error } = await admin.from("clinics").delete().eq("id", cid);
      if (error) throw new Fail("Klinik silinemedi.");
      await log(me.clinic_id, "klinik_sil", cl.name);
      return json({ ok: true });
    }

    throw new Fail("Bilinmeyen işlem.");
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.msg }, e.status);
    return json({ error: "Beklenmeyen bir hata oluştu." }, 500);
  }
}

Deno.serve(handler);
