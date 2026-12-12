import { CatalogQuery, type CatalogTitle } from "@annamour/protocol";
import { useEffect, useState } from "react";
import { searchCatalog } from "../../../api/catalog.ts";
import { errorMessage } from "../../../api/http.ts";

/**
 * Waits for a real pause in typing before searching: on a phone, letters come
 * slowly and a mistyped name gets erased, which at 350 ms cost a search per letter.
 */
export const SEARCH_DEBOUNCE_MS = 800;
/** As long as the server keeps a search: erasing back to an earlier name costs no call at all. */
const REMEMBER_MS = 10 * 60 * 1000;
const REMEMBERED_MAX = 50;

export type CatalogSearchState =
  | { status: "idle" }
  | { status: "searching" }
  | { status: "done"; titles: CatalogTitle[] }
  | { status: "error"; message: string };

const remembered = new Map<string, { at: number; titles: CatalogTitle[] }>();

/** The titles of a search made a moment ago, the same name whatever its case or spaces. */
export function rememberedSearch(query: string, now = Date.now()): CatalogTitle[] | undefined {
  const kept = remembered.get(searchKey(query));
  return kept && now - kept.at < REMEMBER_MS ? kept.titles : undefined;
}

export function rememberSearch(query: string, titles: CatalogTitle[], now = Date.now()): void {
  if (remembered.size >= REMEMBERED_MAX) remembered.clear();
  remembered.set(searchKey(query), { at: now, titles });
}

const searchKey = (query: string) => query.trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");

/** Searches the catalog as `query` changes; an older answer never replaces a newer one. */
export function useCatalogSearch(query: string): CatalogSearchState {
  const [state, setState] = useState<CatalogSearchState>({ status: "idle" });

  useEffect(() => {
    const parsed = CatalogQuery.safeParse(query);
    if (!parsed.success) {
      setState({ status: "idle" });
      return;
    }
    const known = rememberedSearch(parsed.data);
    if (known) {
      setState({ status: "done", titles: known });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setState({ status: "searching" });
      try {
        const titles = await searchCatalog(parsed.data, controller.signal);
        rememberSearch(parsed.data, titles);
        setState({ status: "done", titles });
      } catch (error) {
        if (!controller.signal.aborted) setState({ status: "error", message: errorMessage(error) });
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  return state;
}
