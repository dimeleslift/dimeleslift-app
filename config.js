// Proyecto Supabase "dimeleslift-app" (organización Dimeleslift)
// La anon key es pública por diseño: la seguridad la ponen las reglas del esquema SQL.
window.DLL_CONFIG = {
  SUPABASE_URL: "https://fxtyefeeqhwilsogbvsk.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ4dHllZmVlcWh3aWxzb2didnNrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU2MzA1NDksImV4cCI6MjExMTIwNjU0OX0.bb8Qap_gtW3NT1l2BcYGjOLmu0NNpHpTrW5M_xl-aTk",
  APP_URL: "https://app.dimeleslift.com",
  // Cuenta de Gmail de respaldo (solo si la app no puede enviar el aviso sola)
  MAIL_ACCOUNT: "hola@dimeleslift.com",
  // Anamnesis: enlace de RESPUESTA del Google Forms "ANAMNESIS" (no el de edición).
  // Si Les copia el enlace de "Enviar → enlace" (forms.gle/… o /forms/d/e/…/viewform), puede pegarlo aquí.
  ANAMNESIS_URL: "https://docs.google.com/forms/d/1aYgFqwRUInRb9Nj6WMWYIcI3OQwVeQIYg67D8Eh1t4c/viewform",
  // El formulario pide subir fotos, y Google exige iniciar sesión para eso: dentro de la app (iframe)
  // falla en muchos teléfonos. Por eso se abre en una pestaña nueva. Poner true solo si se quita esa pregunta.
  ANAMNESIS_EMBED: false
};
