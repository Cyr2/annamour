import { describe, expect, it } from "vitest";
import { rememberedSearch, rememberSearch } from "./useCatalogSearch.ts";

const dune = [{ id: 1, type: "movie" as const, title: "Dune" }];

describe("a search made a moment ago", () => {
  it("is answered again without a call, whatever the case or the spaces, when the name is erased back to it", () => {
    rememberSearch("Dune", dune, 1000);
    expect(rememberedSearch("  dune ", 2000)).toEqual(dune);
    expect(rememberedSearch("Dun", 2000)).toBeUndefined();
  });

  it("is asked again after ten minutes", () => {
    rememberSearch("Ragnarok", dune, 0);
    expect(rememberedSearch("Ragnarok", 10 * 60 * 1000 + 1)).toBeUndefined();
  });
});
