import { type OpzioniRisposta, scaricaRisposta } from "./scarica";

/**
 * Scaricamento di un'immagine da inoltrare al browser (un proxy per un `<img>` o un canvas),
 * **senza farne un proxy aperto**. Un proxy che restituisce qualunque URL con il `Content-Type` del
 * server remoto ha due difetti:
 *
 *  - **SSRF**: dall'esterno si raggiungono i servizi della rete interna;
 *  - **esecuzione nell'origine dell'app**: una pagina HTML di un attaccante, servita dal proxy, gira
 *    sul dominio dell'app e può chiamarne le rotte come l'utente.
 *
 * Il primo lo chiude `scaricaRisposta` (rete privata vietata, redirect ricontrollati); qui si aggiunge
 * il controllo sul contenuto per il caso «immagine»: solo `image/*`, sotto un tetto sulla dimensione
 * **dichiarata** (`content-length`; una risposta senza o che mente passa in streaming).
 * Chi inoltra la risposta mette comunque `X-Content-Type-Options: nosniff`.
 */

export const DIMENSIONE_MASSIMA_IMMAGINE = 15 * 1024 * 1024;

/**
 * Tempo massimo per tutto lo scaricamento, corpo compreso. Il proxy può stare su una pagina senza
 * sessione: senza tetto, un server che risponde lentissimo terrebbe occupata la richiesta.
 */
export const TIMEOUT_IMMAGINE_MS = 15_000;

/** Perché l'immagine non si inoltra, con lo stato HTTP da rispondere. */
export type Rifiuto = { readonly status: number; readonly motivo: string };

/**
 * Come `scaricaRisposta` (`init`, es. `cache: "no-store"` di Next; `dipendenze` per i test), più il
 * tetto di tempo.
 */
export type OpzioniImmagine = Pick<OpzioniRisposta, "init" | "dipendenze"> & {
  /** Default `TIMEOUT_IMMAGINE_MS`. */
  timeoutMs?: number;
};

/** Condizioni sulla risposta, in lista: la prima che fallisce decide. */
const CONTROLLI: readonly ((res: Response) => Rifiuto | null)[] = [
  (res) => (res.ok && res.body ? null : { status: 502, motivo: `upstream ${res.status}` }),
  (res) =>
    (res.headers.get("content-type") ?? "").startsWith("image/")
      ? null
      : { status: 415, motivo: "la risorsa non è un'immagine" },
  (res) =>
    Number(res.headers.get("content-length") ?? 0) <= DIMENSIONE_MASSIMA_IMMAGINE
      ? null
      : { status: 413, motivo: "immagine troppo grande" },
];

const comeUrl = (grezzo: string | null): URL | null => {
  try {
    return grezzo ? new URL(grezzo) : null;
  } catch {
    return null;
  }
};

/** Il server remoto non risponde in tempo (504) o non si raggiunge (502). */
const rifiutoDaErrore = (errore: unknown): Rifiuto =>
  // `DOMException` del segnale: si guarda il nome, non la classe (fra realm diversi `instanceof` mente).
  (errore as { name?: unknown } | null)?.name === "TimeoutError"
    ? { status: 504, motivo: "il server dell'immagine non ha risposto in tempo" }
    : { status: 502, motivo: "server dell'immagine non raggiungibile" };

/** La risposta da inoltrare, oppure il rifiuto. `grezzo` è l'URL così come arriva dalla richiesta. */
export const scaricaImmagine = async (
  grezzo: string | null,
  { init, dipendenze, timeoutMs = TIMEOUT_IMMAGINE_MS }: OpzioniImmagine = {},
): Promise<Response | Rifiuto> => {
  const url = comeUrl(grezzo);
  if (!url) return { status: 400, motivo: "destinazione non ammessa" };

  const segnale = AbortSignal.timeout(timeoutMs);
  const res = await scaricaRisposta(url, { init, dipendenze, segnale }).catch(rifiutoDaErrore);
  if (!res) return { status: 400, motivo: "destinazione non ammessa" };
  if (!(res instanceof Response)) return res;

  const rifiuto = CONTROLLI.map((controllo) => controllo(res)).find(Boolean);
  if (!rifiuto) return res;
  // Il corpo scartato si chiude: altrimenti la connessione resta aperta fino al garbage collector.
  await res.body?.cancel().catch(() => undefined);
  return rifiuto;
};
