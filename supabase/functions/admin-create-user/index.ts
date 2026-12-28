import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPER_ADMIN_EMAIL = "cbatista@sekunet.com";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "No autenticado" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  // 1) Validar token del usuario que hace la petición
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const { data: { user: caller }, error: authErr } = await supabaseAdmin.auth.getUser(token);
  if (authErr || !caller) return json({ error: "Sesión inválida" }, 401);

  // 2) Verificar que sea admin o super admin
  const isSuperAdmin = caller.email?.toLowerCase() === SUPER_ADMIN_EMAIL;
  const { data: callerPerfil } = await supabaseAdmin
    .from("perfiles")
    .select("rol")
    .eq("id", caller.id)
    .maybeSingle();

  if (!isSuperAdmin && callerPerfil?.rol !== "admin") {
    return json({ error: "No tienes permisos de administrador" }, 403);
  }

  // 3) Validar datos del nuevo usuario
  const { email, password, nombre, apellido, rol } = await req.json();
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanNombre = String(nombre || "").trim();
  const cleanApellido = String(apellido || "").trim();

  if (!cleanNombre) return json({ error: "El nombre es requerido." }, 400);
  if (!cleanEmail) return json({ error: "El correo es requerido." }, 400);
  if (!password || String(password).length < 6) {
    return json({ error: "La contraseña debe tener al menos 6 caracteres." }, 400);
  }

  // Solo el super admin puede crear otro admin (misma regla que al editar)
  const finalRol = isSuperAdmin && rol === "admin" ? "admin" : "usuario";

  // 4) Crear usuario en Auth (con service_role)
  const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
    email: cleanEmail,
    password: String(password),
    email_confirm: true,
    user_metadata: { nombre: cleanNombre, apellido: cleanApellido },
  });

  if (createErr || !created.user) {
    return json({ error: createErr?.message || "Error al crear usuario" }, 400);
  }

  // 5) Crear perfil de forma segura (upsert por si existe trigger)
  const { error: perfilErr } = await supabaseAdmin
    .from("perfiles")
    .upsert({
      id: created.user.id,
      nombre: cleanNombre,
      apellido: cleanApellido,
      correo: cleanEmail,
      rol: finalRol,
    });

  if (perfilErr) {
    await supabaseAdmin.auth.admin.deleteUser(created.user.id);
    return json({ error: "Error al crear perfil: " + perfilErr.message }, 500);
  }

  return json({ id: created.user.id, correo: cleanEmail, rol: finalRol }, 201);
});
