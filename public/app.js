(function () {
  if (window.__GESTION_HUMANA_APP_LOADED__) return;
  window.__GESTION_HUMANA_APP_LOADED__ = true;

  // ============================================================================
  // 1. CONFIGURACIÓN POR CLIENTE (PARÁMETROS EDITABLES AL REPLICAR EL PROYECTO)
  // ============================================================================
  const runtimeConfig = window.__GESTION_HUMANA_CONFIG__ || {};

  const firebaseConfig = runtimeConfig.firebaseConfig || {
    apiKey: "",
    authDomain: "",
    projectId: "",
    storageBucket: "",
    messagingSenderId: "",
    appId: "",
  };

  // URL del API Gateway que protege al servicio privado de Cloud Run
  const GATEWAY_URL = String(runtimeConfig.gatewayUrl || "").trim().replace(/\/+$/, "");

  // Dominio que se autocompleta si el asesor escribe solo su usuario sin "@..."
  const DOMINIO_SINTETICO = runtimeConfig.dominioSintetico || "konecta.com";

  // Tiempo máximo sin actividad (teclado, clic, scroll o mouse) antes de cerrar sesión
  // Pon 0 si en algún entorno deseas desactivar el cierre por inactividad
  const MINUTOS_INACTIVIDAD = Number(runtimeConfig.minutosInactividad ?? 30);
  const MS_INACTIVIDAD = MINUTOS_INACTIVIDAD * 60 * 1000;

  // URL canónica del portal de login
  const LOGIN_PORTAL_URL = `${window.location.origin}/`;

  // ============================================================================
  // 2. INICIALIZACIÓN DE FIREBASE Y ESTADO GLOBAL DE LA SESIÓN
  // ============================================================================
  if (!firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
  }
  const auth = firebase.auth();

  // Referencias a los elementos del formulario de login (index.html de Hosting)
  const form = document.getElementById("login-form");
  const estadoEl = document.getElementById("estado");
  const btnLogin = document.getElementById("btn-login");

  // Referencias al panel de recuperación de contraseña
  const recoveryPanel = document.getElementById("recovery-panel");
  const recoveryEmailInput = document.getElementById("recovery-email");
  const btnAbrirRecuperacion = document.getElementById("btn-abrir-recuperacion");
  const btnCancelarRecuperacion = document.getElementById("btn-cancelar-recuperacion");
  const btnEnviarRecuperacion = document.getElementById("btn-enviar-recuperacion");

  let tokenActivo = null;           // Último ID Token JWT válido emitido por Firebase
  let cargandoApp = false;          // Evita disparar dos cargas simultáneas del backend
  let timerInactividad = null;      // Referencia al temporizador de auto-logout
  let cerrandoSesion = false;       // Semáforo para evitar cierres de sesión duplicados

  // Conservamos el fetch original del navegador y una caché en memoria para logos/íconos
  const fetchNativo = window.fetch.bind(window);
  const cacheBlobAssets = new Map();

  // ============================================================================
  // 3. AUDITORÍA EN BIGQUERY (/api/auth/login-audit)
  // ============================================================================
  async function registrarAuditoriaLogin(email, resultado, detalle = "", idToken = null) {
    if (!GATEWAY_URL) return;
    try {
      const headers = { "Content-Type": "application/json" };
      if (idToken) {
        headers["Authorization"] = `Bearer ${idToken}`;
        headers["X-App-Authorization"] = `Bearer ${idToken}`;
      }
      const res = await fetchNativo(`${GATEWAY_URL}/api/auth/login-audit`, {
        method: "POST",
        headers,
        keepalive: true,
        body: JSON.stringify({ email, resultado, detalle }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.usuario) {
          window.__gestion_humana_app_UsuarioActivo = data.usuario;
        }
      }
    } catch (_) {
      // Nunca bloqueamos la operación del usuario si ocurre un corte momentáneo de red
    }
  }

  // ============================================================================
  // 4. CONTROL DE CIERRE DE SESIÓN (MANUAL Y AUTOMÁTICO POR INACTIVIDAD)
  // ============================================================================
  function reiniciarTemporizadorInactividad() {
    if (!MS_INACTIVIDAD || MS_INACTIVIDAD <= 0) return;
    if (!auth.currentUser || cerrandoSesion) return;

    if (timerInactividad) clearTimeout(timerInactividad);
    timerInactividad = setTimeout(() => {
      ejecutarCierreSesion(
        "CIERRE_INACTIVIDAD",
        `Sesión cerrada automáticamente tras ${MINUTOS_INACTIVIDAD} min de inactividad`,
        true
      );
    }, MS_INACTIVIDAD);
  }

  function monitorearActividadEnDocumento(docTarget) {
    if (!docTarget || !MS_INACTIVIDAD || MS_INACTIVIDAD <= 0) return;
    const eventos = ["mousedown", "keydown", "scroll", "touchstart"];
    eventos.forEach((ev) => {
      docTarget.addEventListener(ev, reiniciarTemporizadorInactividad, { passive: true });
    });

    let ultimoMovimiento = 0;
    docTarget.addEventListener(
      "mousemove",
      () => {
        const ahora = Date.now();
        if (ahora - ultimoMovimiento > 15000) {
          ultimoMovimiento = ahora;
          reiniciarTemporizadorInactividad();
        }
      },
      { passive: true }
    );
  }

  monitorearActividadEnDocumento(document);

  function limpiarPersistenciaLocal(motivoInactividad = "") {
    try {
      sessionStorage.clear();
    } catch (_) {}

    try {
      Object.keys(localStorage).forEach((k) => {
        if (
          k.startsWith("firebase:") ||
          k === "app_token" ||
          k === "user_session"
        ) {
          localStorage.removeItem(k);
        }
      });
    } catch (_) {}

    try {
      if (window.indexedDB && typeof window.indexedDB.deleteDatabase === "function") {
        window.indexedDB.deleteDatabase("firebaseLocalStorageDb");
      }
    } catch (_) {}

    if (motivoInactividad) {
      try {
        sessionStorage.setItem("gestion_humana_app__logout_reason", motivoInactividad);
      } catch (_) {}
    }
  }

  async function ejecutarCierreSesion(
    motivoResultado = "CIERRE_SESION",
    detalle = "Cierre de sesión manual desde botón Salir",
    porInactividad = false
  ) {
    if (cerrandoSesion) return;
    cerrandoSesion = true;
    cargandoApp = false;
    tokenActivo = null;

    if (timerInactividad) {
      clearTimeout(timerInactividad);
      timerInactividad = null;
    }

    try {
      const user = auth.currentUser;
      const email = user?.email || "";
      const tok = user ? await user.getIdToken(false) : null;
      if (email || tok) {
        await Promise.race([
          registrarAuditoriaLogin(email, motivoResultado, detalle, tok),
          new Promise((resolve) => setTimeout(resolve, 800)),
        ]);
      }
    } catch (_) {}

    try {
      await Promise.race([
        auth.signOut(),
        new Promise((resolve) => setTimeout(resolve, 800)),
      ]);
    } catch (_) {}

    const aviso = porInactividad
      ? `Tu sesión se cerró por seguridad tras ${MINUTOS_INACTIVIDAD} minutos de inactividad.`
      : "";
    limpiarPersistenciaLocal(aviso);

    cacheBlobAssets.forEach((blobUrl) => {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch (_) {}
    });
    cacheBlobAssets.clear();

    const iframePrevio = document.getElementById("gestion_humana_app_-app-container");
    if (iframePrevio) {
      try {
        iframePrevio.src = "about:blank";
        iframePrevio.remove();
      } catch (_) {}
    }

    window.location.replace(LOGIN_PORTAL_URL);
  }

  // ============================================================================
  // 5. FUNCIONES EXPUESTAS EN WINDOW PARA EL IFRAME SAME-ORIGIN
  // ============================================================================
  window.__gestion_humana_app_GatewayUrl = GATEWAY_URL;

  window.__gestion_humana_app_GetToken = async () => {
    if (cerrandoSesion) return null;
    if (auth.currentUser) {
      try {
        const fresh = await auth.currentUser.getIdToken(false);
        if (fresh) tokenActivo = fresh;
      } catch (_) {}
    }
    return tokenActivo;
  };

  window.__gestion_humana_app_NotificarActividad = reiniciarTemporizadorInactividad;

  window.__gestion_humana_app_SignOut = () =>
    ejecutarCierreSesion("CIERRE_SESION", "Cierre de sesión manual desde botón Salir", false);

  // ============================================================================
  // 6. UTILIDADES DE INTERFAZ DE LOGIN, RECUPERACIÓN Y RUTAS
  // ============================================================================
  function mostrarEstado(texto, esError = false) {
    if (!estadoEl) return;
    estadoEl.style.display = "block";
    estadoEl.classList.toggle("es-error", Boolean(esError));
    estadoEl.textContent = texto;
  }

  function mostrarSesionPendienteGateway(user) {
    if (!estadoEl) return;
    const correo = user?.email || "usuario autenticado";
    estadoEl.style.display = "block";
    estadoEl.classList.remove("es-error");
    estadoEl.innerHTML = "";

    const msg = document.createElement("div");
    msg.textContent = `Sesión iniciada en Firebase como ${correo}. El API Gateway aún no está configurado (gatewayUrl vacío), por lo que no se carga el iframe del backend.`;

    const btnSalir = document.createElement("button");
    btnSalir.type = "button";
    btnSalir.textContent = "Cerrar sesión";
    btnSalir.style.cssText =
      "margin-top:10px;padding:7px 12px;border-radius:8px;border:1px solid #2800c8;background:#fff;color:#2800c8;font-weight:500;cursor:pointer;";
    btnSalir.addEventListener("click", () => {
      ejecutarCierreSesion("CIERRE_SESION", "Cierre manual en modo sin Gateway", false);
    });

    estadoEl.appendChild(msg);
    estadoEl.appendChild(btnSalir);
  }

  function setCargando(cargando) {
    if (btnLogin) btnLogin.disabled = cargando;
  }

  function normalizarCorreo(entrada) {
    const limpio = String(entrada || "").trim().toLowerCase();
    if (!limpio) return "";
    return limpio.includes("@") ? limpio : `${limpio}@${DOMINIO_SINTETICO}`;
  }

  function alternarPanelRecuperacion(mostrar) {
    if (!recoveryPanel) return;
    recoveryPanel.classList.toggle("is-open", Boolean(mostrar));
    if (form) form.style.display = mostrar ? "none" : "block";
    if (estadoEl) estadoEl.style.display = "none";

    if (mostrar && recoveryEmailInput) {
      const actual = (document.getElementById("email")?.value || "").trim();
      if (actual) recoveryEmailInput.value = actual;
      recoveryEmailInput.focus();
    }
  }

  async function enviarRecuperacionClave() {
    const raw = recoveryEmailInput?.value || document.getElementById("email")?.value || "";
    const email = normalizarCorreo(raw);
    if (!email) {
      return mostrarEstado("Ingresa tu usuario o correo corporativo.", true);
    }

    if (btnEnviarRecuperacion) btnEnviarRecuperacion.disabled = true;
    if (btnCancelarRecuperacion) btnCancelarRecuperacion.disabled = true;
    mostrarEstado("Enviando solicitud de recuperación...");

    try {
      await auth.sendPasswordResetEmail(email, {
        url: LOGIN_PORTAL_URL,
        handleCodeInApp: false,
      });
      mostrarEstado(
        `Si la cuenta ${email} está activa, enviamos un enlace para restablecer la contraseña. Revisa tu bandeja de entrada y spam.`
      );
    } catch (error) {
      if (error?.code === "auth/invalid-email") {
        mostrarEstado("El formato del correo no es válido.", true);
      } else if (error?.code === "auth/too-many-requests") {
        mostrarEstado("Se excedió el límite de intentos. Espera unos minutos e inténtalo de nuevo.", true);
      } else {
        mostrarEstado(
          `Si la cuenta ${email} está activa, enviamos un enlace para restablecer la contraseña. Revisa tu bandeja de entrada y spam.`
        );
      }
    } finally {
      if (btnEnviarRecuperacion) btnEnviarRecuperacion.disabled = false;
      if (btnCancelarRecuperacion) btnCancelarRecuperacion.disabled = false;
    }
  }

  function esUrlExternaCDN(urlStr) {
    if (!urlStr) return true;
    const s = String(urlStr).trim();
    if (
      !s ||
      s.startsWith("chrome-extension:") ||
      s.startsWith("moz-extension:") ||
      s.startsWith("blob:") ||
      s.startsWith("data:") ||
      s.startsWith("//")
    ) {
      return true;
    }
    if (s.startsWith("http://") || s.startsWith("https://")) {
      return !s.startsWith(window.location.origin) && (!GATEWAY_URL || !s.startsWith(GATEWAY_URL));
    }
    return false;
  }

  function normalizarRutaBackend(urlStr) {
    if (!urlStr || esUrlExternaCDN(urlStr)) return null;
    let ruta = String(urlStr).trim();
    if (ruta.startsWith(window.location.origin)) {
      ruta = ruta.substring(window.location.origin.length);
    } else if (GATEWAY_URL && ruta.startsWith(GATEWAY_URL)) {
      ruta = ruta.substring(GATEWAY_URL.length);
    }
    ruta = ruta.replace(/^\.\//, "/");
    if (!ruta.startsWith("/")) ruta = `/${ruta}`;
    return ruta;
  }

  async function fetchTextoAutenticado(url, idToken) {
    const res = await fetchNativo(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) throw new Error(`Error ${res.status} al cargar ${url}`);
    return res.text();
  }

  async function fetchBlobUrlAutenticado(url, idToken) {
    if (cacheBlobAssets.has(url)) return cacheBlobAssets.get(url);
    try {
      const res = await fetchNativo(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) return null;
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html")) return null;

      let blob = await res.blob();
      if (/\.svg(\?.*)?$/i.test(url) && !(blob.type || "").includes("svg")) {
        blob = new Blob([await blob.arrayBuffer()], { type: "image/svg+xml" });
      }
      const blobUrl = URL.createObjectURL(blob);
      cacheBlobAssets.set(url, blobUrl);
      return blobUrl;
    } catch (_) {
      return null;
    }
  }

  // ============================================================================
  // 7. SCRIPT PUENTE INYECTADO DENTRO DEL IFRAME DE LA APLICACIÓN
  // ============================================================================
  function construirCodigoPuenteIframe() {
    return `
(function() {
  const GATEWAY_URL = window.parent.__gestion_humana_app_GatewayUrl;
  const ORIGIN_BASE = window.parent.location.origin;
  const fetchOriginal = window.fetch.bind(window);
  const cacheImagenes = new Map();
  const PIXEL_TRANSPARENTE = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  let disparandoLogout = false;

  function esExterna(u) {
    if (!u) return true;
    const s = String(u).trim();
    if (!s || s.startsWith("blob:") || s.startsWith("data:") || s.startsWith("chrome-extension:") || s.startsWith("moz-extension:") || s.startsWith("//")) {
      return true;
    }
    if (s.startsWith("http://") || s.startsWith("https://")) {
      return !s.startsWith(ORIGIN_BASE) && (!GATEWAY_URL || !s.startsWith(GATEWAY_URL));
    }
    return false;
  }

  function normalizarRuta(u) {
    if (!u || esExterna(u)) return null;
    let r = String(u).trim();
    if (r.startsWith(ORIGIN_BASE)) r = r.substring(ORIGIN_BASE.length);
    else if (GATEWAY_URL && r.startsWith(GATEWAY_URL)) r = r.substring(GATEWAY_URL.length);
    r = r.replace(/^\\.\\//, "/");
    if (!r.startsWith("/")) r = "/" + r;
    return r;
  }

  function debeInterceptarFetch(u) {
    if (!u || esExterna(u)) return false;
    const s = String(u).trim();
    if (s.includes("firebasejs") || s.includes("googleapis.com")) return false;
    const r = normalizarRuta(s);
    if (!r || r === "/") return false;
    return (
      r.startsWith("/api/") ||
      r === "/api" ||
      r.startsWith("/assets/") ||
      r.startsWith("/static/") ||
      /\\.(css|js|mjs|json|png|jpe?g|gif|webp|svg|ico|woff2?|ttf)(\\?.*)?$/i.test(r)
    );
  }

  window.fetch = async function(input, init) {
    init = init || {};
    const rawUrl = typeof input === "string" ? input : (input instanceof URL ? input.href : input.url);
    if (!debeInterceptarFetch(rawUrl) || !GATEWAY_URL) {
      return fetchOriginal(input, init);
    }
    if (window.parent && typeof window.parent.__gestion_humana_app_NotificarActividad === "function") {
      window.parent.__gestion_humana_app_NotificarActividad();
    }
    const ruta = normalizarRuta(rawUrl);
    const urlDestino = GATEWAY_URL + ruta;
    const token = window.parent && window.parent.__gestion_humana_app_GetToken ? await window.parent.__gestion_humana_app_GetToken() : null;

    const headersBase = init.headers || (input instanceof Request ? input.headers : undefined) || {};
    const headers = new Headers(headersBase);
    if (token) {
      headers.set("Authorization", "Bearer " + token);
      headers.set("X-App-Authorization", "Bearer " + token);
    }
    const opciones = Object.assign({}, init, { headers: headers });
    if (input instanceof Request && !init.method) {
      opciones.method = input.method;
    }
    return fetchOriginal(urlDestino, opciones);
  };

  async function obtenerBlobImagen(url) {
    if (cacheImagenes.has(url)) return cacheImagenes.get(url);
    try {
      const token = window.parent && window.parent.__gestion_humana_app_GetToken ? await window.parent.__gestion_humana_app_GetToken() : null;
      const res = await fetchOriginal(url, {
        method: "GET",
        headers: token ? { Authorization: "Bearer " + token } : {}
      });
      if (!res.ok) return null;
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html")) return null;
      let blob = await res.blob();
      if (/\\.svg(\\?.*)?$/i.test(url) && !(blob.type || "").includes("svg")) {
        blob = new Blob([await blob.arrayBuffer()], { type: "image/svg+xml" });
      }
      const blobUrl = URL.createObjectURL(blob);
      cacheImagenes.set(url, blobUrl);
      return blobUrl;
    } catch (_) {
      return null;
    }
  }

  async function procesarImagen(img) {
    if (!img || !GATEWAY_URL) return;
    const srcRaw = img.getAttribute("src");
    if (!srcRaw || esExterna(srcRaw)) return;
    if (img.dataset.gwLoading === srcRaw) return;

    const ruta = normalizarRuta(srcRaw);
    if (!ruta) return;

    img.dataset.gwLoading = srcRaw;
    const onerrorPrevio = img.onerror;
    img.onerror = null;
    img.setAttribute("src", PIXEL_TRANSPARENTE);

    const candidatos = ruta.startsWith("/assets/")
      ? [GATEWAY_URL + ruta]
      : [GATEWAY_URL + ruta, GATEWAY_URL + "/assets" + ruta];

    for (const url of candidatos) {
      const blobUrl = await obtenerBlobImagen(url);
      if (blobUrl) {
        img.dataset.gwLoading = blobUrl;
        img.style.display = "";
        img.setAttribute("src", blobUrl);
        return;
      }
    }
    if (typeof onerrorPrevio === "function") {
      img.onerror = onerrorPrevio;
      onerrorPrevio.call(img);
    }
  }

  new MutationObserver(function(mutations) {
    for (const m of mutations) {
      if (m.type === "attributes" && m.target.tagName === "IMG") {
        procesarImagen(m.target);
      } else if (m.type === "childList") {
        m.addedNodes.forEach(function(n) {
          if (n.nodeType !== 1) return;
          if (n.tagName === "IMG") procesarImagen(n);
          else if (n.querySelectorAll) n.querySelectorAll("img").forEach(procesarImagen);
        });
      }
      if (document.title && window.parent && window.parent.document.title !== document.title) {
        window.parent.document.title = document.title;
      }
    }
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src"]
  });

  window.addEventListener("DOMContentLoaded", function() {
    if (document.title && window.parent) window.parent.document.title = document.title;
    document.querySelectorAll("img").forEach(procesarImagen);
  });

  ["mousedown", "keydown", "scroll", "touchstart"].forEach(function(ev) {
    document.addEventListener(ev, function() {
      if (window.parent && typeof window.parent.__gestion_humana_app_NotificarActividad === "function") {
        window.parent.__gestion_humana_app_NotificarActividad();
      }
    }, { passive: true });
  });

  document.addEventListener("click", function(e) {
    const boton = e.target && e.target.closest ? e.target.closest("button") : null;
    if (!boton) return;
    const texto = (boton.textContent || "").trim().toLowerCase();
    if (texto.includes("cerrar sesión") || texto.includes("cerrar sesion") || texto === "salir") {
      e.preventDefault();
      e.stopPropagation();
      if (disparandoLogout) return;
      disparandoLogout = true;
      boton.disabled = true;
      if (window.parent && typeof window.parent.__gestion_humana_app_SignOut === "function") {
        window.parent.__gestion_humana_app_SignOut();
      }
    }
  }, true);
})();
`;
  }

  // ============================================================================
  // 8. ENSAMBLAJE Y MONTAJE DEL FRONTEND DE CLOUD RUN EN EL NAVEGADOR
  // ============================================================================
  async function renderizarHtmlConToken(htmlTexto, idToken) {
    const doc = new DOMParser().parseFromString(htmlTexto, "text/html");

    const localCssLinks = Array.from(doc.querySelectorAll('link[rel="stylesheet"][href]')).filter(
      (el) => !esUrlExternaCDN(el.getAttribute("href"))
    );

    await Promise.all(
      localCssLinks.map(async (linkEl) => {
        const ruta = normalizarRutaBackend(linkEl.getAttribute("href"));
        const cssText = await fetchTextoAutenticado(`${GATEWAY_URL}${ruta}`, idToken);
        const styleEl = doc.createElement("style");
        styleEl.textContent = cssText;
        linkEl.replaceWith(styleEl);
      })
    );

    const localScripts = Array.from(doc.querySelectorAll("script[src]")).filter(
      (el) => !esUrlExternaCDN(el.getAttribute("src"))
    );

    await Promise.all(
      localScripts.map(async (scriptEl) => {
        const ruta = normalizarRutaBackend(scriptEl.getAttribute("src"));
        const jsText = await fetchTextoAutenticado(`${GATEWAY_URL}${ruta}`, idToken);
        const jsBlobUrl = URL.createObjectURL(
          new Blob([jsText], { type: "application/javascript" })
        );
        scriptEl.setAttribute("src", jsBlobUrl);
      })
    );

    const nodosAssets = Array.from(
      doc.querySelectorAll('link[rel*="icon"][href], img[src]')
    ).filter((nodo) => {
      const attr = nodo.tagName.toLowerCase() === "img" ? "src" : "href";
      return !esUrlExternaCDN(nodo.getAttribute(attr));
    });

    await Promise.all(
      nodosAssets.map(async (nodo) => {
        const attr = nodo.tagName.toLowerCase() === "img" ? "src" : "href";
        const ruta = normalizarRutaBackend(nodo.getAttribute(attr));
        if (!ruta) return;
        const blobUrl = await fetchBlobUrlAutenticado(`${GATEWAY_URL}${ruta}`, idToken);
        if (blobUrl) nodo.setAttribute(attr, blobUrl);
      })
    );

    const bridgeScript = doc.createElement("script");
    bridgeScript.textContent = construirCodigoPuenteIframe();
    doc.head.insertBefore(bridgeScript, doc.head.firstChild);

    const baseEl = doc.createElement("base");
    baseEl.setAttribute("href", `${window.location.origin}/`);
    doc.head.insertBefore(baseEl, doc.head.firstChild);

    if (doc.title) document.title = doc.title;

    const htmlFinal = "<!DOCTYPE html>\n" + doc.documentElement.outerHTML;
    const htmlBlobUrl = URL.createObjectURL(
      new Blob([htmlFinal], { type: "text/html;charset=utf-8" })
    );

    document.documentElement.style.cssText =
      "margin:0;padding:0;width:100%;height:100%;overflow:hidden;";
    document.body.className = "";
    document.body.style.cssText =
      "margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#F1F5F9;";
    document.body.innerHTML = "";

    const iframe = document.createElement("iframe");
    iframe.id = "gestion_humana_app_-app-container";
    iframe.src = htmlBlobUrl;
    iframe.style.cssText =
      "position:fixed;top:0;left:0;width:100vw;height:100vh;border:0;margin:0;padding:0;display:block;";

    iframe.addEventListener("load", () => {
      try {
        if (iframe.contentDocument) {
          monitorearActividadEnDocumento(iframe.contentDocument);
        }
      } catch (_) {}
      reiniciarTemporizadorInactividad();
    });

    document.body.appendChild(iframe);
  }

  async function cargarAppConUsuario(user, forzarRefresh = false) {
    if (cargandoApp || cerrandoSesion) return;
    cargandoApp = true;
    setCargando(true);

    try {
      tokenActivo = await user.getIdToken(forzarRefresh);

      if (!GATEWAY_URL) {
        cargandoApp = false;
        setCargando(false);
        if (form) form.style.display = "block";
        mostrarSesionPendienteGateway(user);
        return;
      }

      mostrarEstado("Acceso verificado. Cargando aplicación...");

      const res = await fetchNativo(`${GATEWAY_URL}/`, {
        method: "GET",
        headers: { Authorization: `Bearer ${tokenActivo}` },
      });

      const texto = await res.text();
      if (!res.ok) throw new Error(`Error ${res.status}: ${texto}`);

      if ((res.headers.get("content-type") || "").includes("text/html")) {
        await renderizarHtmlConToken(texto, tokenActivo);
        reiniciarTemporizadorInactividad();
      } else {
        mostrarEstado(texto);
        cargandoApp = false;
        setCargando(false);
      }
    } catch (error) {
      cargandoApp = false;
      setCargando(false);
      mostrarEstado(`Error al cargar la aplicación:\n${error.message}`, true);
    }
  }

  // ============================================================================
  // 9. GESTIÓN DE ESTADO DE SESIÓN, RECUPERACIÓN Y SUBMIT DEL FORMULARIO
  // ============================================================================
  const avisoInactividad = sessionStorage.getItem("gestion_humana_app__logout_reason");
  if (avisoInactividad) {
    sessionStorage.removeItem("gestion_humana_app__logout_reason");
    mostrarEstado(avisoInactividad, true);
  }

  if (btnAbrirRecuperacion) {
    btnAbrirRecuperacion.addEventListener("click", () => alternarPanelRecuperacion(true));
  }
  if (btnCancelarRecuperacion) {
    btnCancelarRecuperacion.addEventListener("click", () => alternarPanelRecuperacion(false));
  }
  if (btnEnviarRecuperacion) {
    btnEnviarRecuperacion.addEventListener("click", enviarRecuperacionClave);
  }

  auth.onAuthStateChanged(async (user) => {
    if (cerrandoSesion) return;

    if (user && !cargandoApp) {
      if (recoveryPanel) recoveryPanel.classList.remove("is-open");
      if (GATEWAY_URL && form) form.style.display = "none";
      mostrarEstado("Restaurando sesión...");

      if (GATEWAY_URL && !sessionStorage.getItem("gestion_humana_app__audit_logged")) {
        sessionStorage.setItem("gestion_humana_app__audit_logged", "1");
        try {
          const tok = await user.getIdToken(false);
          await registrarAuditoriaLogin(
            user.email || "",
            "SESION_RESTAURADA",
            "Ingreso con sesión activa en navegador",
            tok
          );
        } catch (_) {}
      }

      cargarAppConUsuario(user, false);
    } else if (!user && form) {
      sessionStorage.removeItem("gestion_humana_app__audit_logged");
      if (!recoveryPanel || !recoveryPanel.classList.contains("is-open")) {
        form.style.display = "block";
      }
    }
  });

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = normalizarCorreo(document.getElementById("email")?.value);
      const password = document.getElementById("password")?.value || "";
      if (!email || !password) {
        return mostrarEstado("Ingresa usuario y contraseña.", true);
      }

      setCargando(true);
      mostrarEstado("Autenticando...");
      try {
        const cred = await auth.signInWithEmailAndPassword(email, password);
        sessionStorage.setItem("gestion_humana_app__audit_logged", "1");
        const idToken = await cred.user.getIdToken(true);

        await registrarAuditoriaLogin(email, "EXITOSO", "Login desde portal Firebase", idToken);
        await cargarAppConUsuario(cred.user, false);
      } catch (error) {
        await registrarAuditoriaLogin(email, "FALLIDO", error.code || error.message, null);
        setCargando(false);
        mostrarEstado(`Error de autenticación:\n${error.message}`, true);
      }
    });
  }
})();