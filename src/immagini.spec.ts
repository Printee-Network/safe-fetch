import { DIMENSIONE_MASSIMA_IMMAGINE, scaricaImmagine } from "./immagini";
import type { Dipendenze } from "./scarica";

const URL_IMMAGINE = "https://cdn.example.com/f.png";

const dipendenze = (risposta: () => Response): Dipendenze => ({
  lookup: async (host) =>
    ({ "cdn.example.com": ["93.184.216.34"], "interno.example.com": ["10.0.0.5"] })[host]?.map((address) => ({
      address,
      family: 4,
    })) ?? [],
  fetch: (async (url: URL) =>
    String(url) === URL_IMMAGINE ? risposta() : new Response("", { status: 404 })) as unknown as typeof fetch,
});

const immagine = (headers: Record<string, string> = {}) => () =>
  new Response(new Uint8Array(4), { status: 200, headers: { "content-type": "image/png", ...headers } });

describe("scaricaImmagine", () => {
  it("inoltra la risposta di un'immagine", async () => {
    const esito = await scaricaImmagine(URL_IMMAGINE, { dipendenze: dipendenze(immagine()) });
    expect(esito).toBeInstanceOf(Response);
  });

  it("400 per URL assenti, non validi o che risolvono nella rete privata", async () => {
    const dip = { dipendenze: dipendenze(immagine()) };
    expect(await scaricaImmagine(null, dip)).toEqual({ status: 400, motivo: "destinazione non ammessa" });
    expect(await scaricaImmagine("non un url", dip)).toMatchObject({ status: 400 });
    expect(await scaricaImmagine("https://interno.example.com/f.png", dip)).toMatchObject({ status: 400 });
  });

  it("502 se il server remoto non risponde ok", async () => {
    const esito = await scaricaImmagine(URL_IMMAGINE, {
      dipendenze: dipendenze(() => new Response("", { status: 500 })),
    });
    expect(esito).toEqual({ status: 502, motivo: "upstream 500" });
  });

  it("502 anche con 200 ma senza corpo", async () => {
    const esito = await scaricaImmagine(URL_IMMAGINE, {
      dipendenze: dipendenze(() => new Response(null, { status: 200, headers: { "content-type": "image/png" } })),
    });
    expect(esito).toMatchObject({ status: 502 });
  });

  it("415 se non è un'immagine: una pagina HTML o un tipo assente non passano", async () => {
    const html = await scaricaImmagine(URL_IMMAGINE, {
      dipendenze: dipendenze(immagine({ "content-type": "text/html" })),
    });
    expect(html).toMatchObject({ status: 415 });
    const senzaTipo = await scaricaImmagine(URL_IMMAGINE, {
      dipendenze: dipendenze(() => new Response(new Uint8Array(4), { status: 200 })),
    });
    expect(senzaTipo).toMatchObject({ status: 415 });
  });

  it("504 se il server non risponde in tempo, 502 se non si raggiunge", async () => {
    const lento: Dipendenze = {
      ...dipendenze(immagine()),
      // Non risponde mai: si ferma solo quando scade il segnale.
      fetch: ((_url: URL, init?: RequestInit) =>
        new Promise((_, rifiuta) =>
          init?.signal?.addEventListener("abort", () => rifiuta(init.signal?.reason)),
        )) as typeof fetch,
    };
    expect(await scaricaImmagine(URL_IMMAGINE, { dipendenze: lento, timeoutMs: 20 })).toMatchObject({ status: 504 });

    const giu: Dipendenze = {
      ...dipendenze(immagine()),
      fetch: (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch,
    };
    expect(await scaricaImmagine(URL_IMMAGINE, { dipendenze: giu })).toMatchObject({ status: 502 });
  });

  it("413 oltre il tetto dichiarato", async () => {
    const esito = await scaricaImmagine(URL_IMMAGINE, {
      dipendenze: dipendenze(immagine({ "content-length": String(DIMENSIONE_MASSIMA_IMMAGINE + 1) })),
    });
    expect(esito).toMatchObject({ status: 413 });
  });
});
