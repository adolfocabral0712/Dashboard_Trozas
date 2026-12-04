const RUTAS = {
  "/api/produccion": {
    secret: "DROPBOX_PRODUCCION_URL",
    tipo: "excel"
  },

  "/api/recibo": {
    secret: "DROPBOX_RECIBO_URL",
    tipo: "excel"
  },

  "/api/despachos": {
    secret: "DROPBOX_DESPACHOS_URL",
    tipo: "despachos"
  },

  "/api/mediciones-pulpa": {
    secret: "DROPBOX_MEDICIONES_PULPA_URL",
    tipo: "mediciones"
  }
};

function responderJSON(datos, status = 200) {
  return new Response(JSON.stringify(datos), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function prepararEnlaceDropbox(valor) {
  const url = new URL(String(valor).trim());

  if (url.protocol !== "https:") {
    throw new Error("El enlace debe usar HTTPS.");
  }

  if (
    url.hostname === "www.dropbox.com" ||
    url.hostname === "dropbox.com"
  ) {
    url.hostname = "dl.dropbox.com";
  }

  if (
    url.hostname === "dl.dropbox.com" ||
    url.hostname === "dl.dropboxusercontent.com"
  ) {
    url.searchParams.set("dl", "1");
  }

  return url.href;
}

function normalizar(valor) {
  return String(valor ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ruta = RUTAS[url.pathname];

    // ========================================================
    // ARCHIVOS DEL DASHBOARD
    // ========================================================

    if (!ruta) {
      if (url.pathname.startsWith("/api/")) {
        return responderJSON(
          {
            error: "Ruta no encontrada."
          },
          404
        );
      }

      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }

      return new Response(
        "Falta configurar ASSETS para servir public/index.html.",
        {
          status: 503,
          headers: {
            "Content-Type": "text/plain; charset=utf-8"
          }
        }
      );
    }

    // ========================================================
    // VALIDACIONES
    // ========================================================

    if (request.method !== "GET") {
      return new Response(null, {
        status: 405,
        headers: {
          Allow: "GET"
        }
      });
    }

    if (
      !env[ruta.secret] ||
      !String(env[ruta.secret]).trim()
    ) {
      return responderJSON(
        {
          error:
            "Falta configurar el Secret " +
            ruta.secret +
            " en Cloudflare."
        },
        500
      );
    }

    const control = new AbortController();

    const temporizador = setTimeout(() => {
      control.abort();
    }, 60000);

    try {
      // ======================================================
      // DESCARGAR DESDE DROPBOX
      // ======================================================

      const respuesta = await fetch(
        prepararEnlaceDropbox(env[ruta.secret]),
        {
          method: "GET",
          redirect: "follow",
          signal: control.signal,

          headers: {
            Accept:
              ruta.tipo === "excel"
                ? "application/octet-stream,*/*"
                : "application/json,text/plain,*/*",

            "Cache-Control": "no-cache"
          },

          cf: {
            cacheTtl: 0,
            cacheEverything: false
          }
        }
      );

      if (!respuesta.ok) {
        return responderJSON(
          {
            error:
              "Dropbox respondió HTTP " +
              respuesta.status +
              " al consultar " +
              ruta.secret +
              "."
          },
          502
        );
      }

      const tipoContenido = (
        respuesta.headers.get("Content-Type") || ""
      ).toLowerCase();

      if (tipoContenido.includes("text/html")) {
        return responderJSON(
          {
            error:
              "Dropbox devolvió una página HTML. " +
              "Revisá el enlace de descarga del Secret " +
              ruta.secret +
              "."
          },
          502
        );
      }

      // ======================================================
      // PRODUCCIÓN Y RECIBO: ARCHIVOS EXCEL
      // ======================================================

      if (ruta.tipo === "excel") {
        if (tipoContenido.includes("application/json")) {
          return responderJSON(
            {
              error: "El enlace no devolvió un Excel."
            },
            502
          );
        }

        const bytes = await respuesta.arrayBuffer();

        if (!bytes.byteLength) {
          return responderJSON(
            {
              error: "El Excel descargado está vacío."
            },
            502
          );
        }

        return new Response(bytes, {
          headers: {
            "Content-Type": "application/octet-stream",
            "Cache-Control":
              "no-store, no-cache, must-revalidate",
            "X-Content-Type-Options": "nosniff"
          }
        });
      }

      // ======================================================
      // LEER JSON
      // ======================================================

      let datos;

      try {
        const contenido = (await respuesta.text()).replace(
          /^\uFEFF/,
          ""
        );

        datos = JSON.parse(contenido);
      } catch {
        return responderJSON(
          {
            error:
              "El archivo de " +
              ruta.secret +
              " no contiene JSON válido."
          },
          502
        );
      }

      // ======================================================
      // MEDICIONES PULPA: PILASONLINE.JSON
      // ======================================================

      if (ruta.tipo === "mediciones") {
        if (
          !datos ||
          !Array.isArray(datos.datos) ||
          datos.datos.some(
            registro =>
              !registro ||
              typeof registro !== "object" ||
              Array.isArray(registro)
          )
        ) {
          return responderJSON(
            {
              error:
                "PilasOnline.json debe contener una lista " +
                "datos con sus registros."
            },
            502
          );
        }

        return responderJSON(datos);
      }

      // ======================================================
      // DESPACHOS: SOLO LAS ACACIAS UPM
      // ======================================================

      const registros = Array.isArray(datos)
        ? datos
        : datos?.registros;

      if (
        !Array.isArray(registros) ||
        registros.some(
          registro =>
            !registro ||
            typeof registro !== "object" ||
            Array.isArray(registro)
        )
      ) {
        return responderJSON(
          {
            error:
              "El JSON de Despachos debe contener " +
              "una lista de registros."
          },
          502
        );
      }

      const filtrados = registros.filter(registro =>
        normalizar(registro.predio).includes(
          "las acacias upm"
        )
      );

      return responderJSON({
        actualizado: Array.isArray(datos)
          ? ""
          : datos.actualizado || "",

        registros: filtrados
      });
    } catch (error) {
      return responderJSON(
        {
          error:
            error.name === "AbortError"
              ? "La descarga de Dropbox superó los 60 segundos."
              : "No se pudo descargar el archivo de Dropbox. " +
                "Revisá el Secret y la conexión."
        },
        502
      );
    } finally {
      clearTimeout(temporizador);
    }
  }
};
