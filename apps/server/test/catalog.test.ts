import { API, CATALOG_API, type CreateAccountResponse } from "@annamour/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BridgeAnswer,
  bridgeFetcher,
  NakaCatalog,
  playableSources,
  toCatalogEpisodes,
} from "../src/catalog/naka-catalog.ts";
import { ConfigError, loadConfig } from "../src/config.ts";
import type { TextFetcher } from "../src/safe-fetch.ts";
import { jsonRequest, media, sessionCookieOf, testApp, testStore } from "./helpers.ts";

const INTERSTELLAR = {
  id: 543,
  tmdbId: 157336,
  mediaType: "movie",
  title: "Interstellar",
  releaseDate: "2014-11-05",
  posterPath: "/poster.jpg",
  runtime: 169,
  numberOfSeasons: null,
};
const EUPHORIA = { id: 91, mediaType: "tv", title: "Euphoria", firstAirDate: "2019-06-16", numberOfSeasons: 3 };
const SOURCES = {
  sources: [{ url: "/api/v1/r2/movies/157336-unr8i/master.m3u8?token=t&exp=1", isHls: true }],
  contentId: 543,
};

/** A bridge that answers from a table of Naka API paths, and remembers what was asked. */
function fakeBridge(answers: Record<string, BridgeAnswer | unknown>) {
  const calls: string[] = [];
  const fetch = async (apiPath: string): Promise<BridgeAnswer> => {
    calls.push(apiPath);
    const answer = answers[apiPath];
    if (answer === undefined) return { status: 500, body: "" };
    if (typeof answer === "object" && answer !== null && "status" in answer && "body" in answer) {
      return answer as BridgeAnswer;
    }
    return { status: 200, body: JSON.stringify(answer) };
  };
  return { fetch, calls };
}

describe("the Naka catalog", () => {
  it("turns a search into titles with their year, poster and length", async () => {
    const { fetch } = fakeBridge({ "browse/search?q=inter": { data: [INTERSTELLAR, EUPHORIA, { broken: true }] } });
    expect(await new NakaCatalog(fetch).search("inter")).toEqual([
      {
        id: 543,
        type: "movie",
        title: "Interstellar",
        year: 2014,
        posterUrl: "https://image.tmdb.org/t/p/w342/poster.jpg",
        runtime: 169,
        tmdbId: 157336,
      },
      { id: 91, type: "tv", title: "Euphoria", year: 2019, seasons: 3 },
    ]);
  });

  it("asks for a film's sources and returns its playlist on naka.cx", async () => {
    const { fetch, calls } = fakeBridge({ "streaming/sources/543?type=movie": SOURCES });
    const [url] = await new NakaCatalog(fetch).videoUrls({ id: 543, type: "movie", title: "Interstellar" });
    expect(url?.href).toBe("https://naka.cx/api/v1/r2/movies/157336-unr8i/master.m3u8?token=t&exp=1");
    expect(calls).toEqual(["streaming/sources/543?type=movie"]);
  });

  it("asks for one episode of a series", async () => {
    const { fetch, calls } = fakeBridge({ "streaming/sources/91?type=tv&season=2&episode=5": SOURCES });
    await new NakaCatalog(fetch).videoUrls({ id: 91, type: "tv", title: "Euphoria", season: 2, episode: 5 });
    expect(calls).toEqual(["streaming/sources/91?type=tv&season=2&episode=5"]);
  });

  it("plays Naka's own copies, the free ones first and the sharpest of them first, never another host's", () => {
    const sources = [
      { url: "/voe.m3u8", type: "voe-clone", isHls: true },
      { url: "/premium.m3u8", type: "encoded", access: "premium", maxQuality: "4K", isHls: true },
      { url: "/720.m3u8", type: "encoded", maxQuality: "720p", isHls: true },
      { url: "/1080.m3u8", type: "encoded", maxQuality: "1080p", isHls: true },
      { url: "/mp4", type: "encoded", isHls: false },
      { url: "/lightbox.m3u8", type: "darki-clone" },
      { broken: true },
    ];
    expect(playableSources(sources)).toEqual(["/1080.m3u8", "/720.m3u8", "/premium.m3u8"]);
    // Before its V2, Naka named no type: such a copy is still played.
    expect(playableSources([{ url: "/old.m3u8", isHls: true }])).toEqual(["/old.m3u8"]);
  });

  it("finds the team's favourites and the community's choice wherever Naka puts the titles", async () => {
    const { fetch, calls } = fakeBridge({
      "browse/home": {
        featured: [INTERSTELLAR],
        staffPicks: [
          { content: "On adore", media: { ...INTERSTELLAR } },
          { content: "Sans TMDB", media: EUPHORIA },
        ],
      },
      "community/choice": { week: 47, winners: [{ votes: 12, ...INTERSTELLAR, id: 544 }] },
    });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const picks = await new NakaCatalog(fetch).picks();
    info.mockRestore();
    expect(picks.map((p) => [p.by, p.title.id])).toEqual([
      ["team", 543],
      ["community", 544],
    ]);
    expect(calls).toEqual(["browse/home", "community/choice"]);
  });

  it("has no picks when Naka refuses them", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(await new NakaCatalog(async () => ({ status: 401, body: "" })).picks()).toEqual([]);
    info.mockRestore();
  });

  it("leaves out the episodes Naka has no video of, but keeps one being put back online", () => {
    const episodes = [
      { episode_number: 1, available: true },
      { episode_number: 2, available: false },
      { episode_number: 3, available: false, pending: true },
      { episode_number: 4 },
    ];
    expect(toCatalogEpisodes(episodes).map((e) => e.number)).toEqual([1, 3, 4]);
  });

  it("does not blame the token when Naka asks for its anti-robot check, and says so when a video is being put back", async () => {
    const play = { id: 1, type: "movie" as const, title: "X" };
    const answer = (status: number, body: string) => new NakaCatalog(async () => ({ status, body })).videoUrls(play);
    await expect(answer(403, '{"code":"CAPTCHA_REQUIRED"}')).rejects.toThrow(/vérification anti-robot/);
    await expect(answer(403, '{"code":"FORBIDDEN"}')).rejects.toThrow(/NAKA_TOKEN/);
    await expect(answer(503, '{"code":"mirror_pending"}')).rejects.toThrow(/pas encore de vidéo/);
  });

  it("lists a season's episodes", async () => {
    const episodes = [{ episodeNumber: 1, name: "Pilote" }, { episodeNumber: 2 }];
    const { fetch } = fakeBridge({ "browse/91/season/1": { episodes } });
    expect(await new NakaCatalog(fetch).season(91, 1)).toEqual([{ number: 1, title: "Pilote" }, { number: 2 }]);
  });

  it("finds the episodes wherever Naka puts them", () => {
    const one = [{ episode_number: 1, title: "Un" }];
    expect(toCatalogEpisodes(one)).toEqual([{ number: 1, title: "Un" }]);
    expect(toCatalogEpisodes({ data: { episodes: one } })).toEqual([{ number: 1, title: "Un" }]);
    expect(toCatalogEpisodes({ data: one })).toHaveLength(1);
    expect(toCatalogEpisodes({ other: 1 })).toEqual([]);
    expect(toCatalogEpisodes("nope")).toEqual([]);
    expect(toCatalogEpisodes([{ name: "sans numéro" }])).toEqual([]);
  });

  it("says when a title has no video yet", async () => {
    const noSource = { status: 400, body: '{"message":"No sources found"}' };
    const play = { id: 1, type: "movie" as const, title: "X" };
    await expect(
      new NakaCatalog(fakeBridge({ "streaming/sources/1?type=movie": noSource }).fetch).videoUrls(play),
    ).rejects.toThrow(/pas encore de vidéo/);
    await expect(
      new NakaCatalog(fakeBridge({ "streaming/sources/1?type=movie": { sources: [] } }).fetch).videoUrls(play),
    ).rejects.toThrow(/pas encore de vidéo/);
  });

  it("tells what to do when Naka refuses, is busy or answers nonsense", async () => {
    const answer = (status: number, body = "{}") => new NakaCatalog(async () => ({ status, body })).search("dune");
    await expect(answer(401)).rejects.toThrow(/NAKA_TOKEN/);
    await expect(answer(429)).rejects.toThrow(/dans une minute/);
    await expect(answer(503)).rejects.toThrow(/Naka ne répond pas/);
    await expect(answer(200, "<html>")).rejects.toThrow(/Naka ne répond pas/);
    await expect(answer(200, '{"unexpected":true}')).rejects.toThrow(/Naka ne répond pas/);
    const down = new NakaCatalog(() => Promise.reject(new Error("ECONNREFUSED")));
    await expect(down.search("dune")).rejects.toThrow(/Naka ne répond pas/);
  });
});

describe("the bridge over HTTP", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the Naka path with the shared secret", async () => {
    const fetch = vi.fn(async () => new Response('{"data":[]}', { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const answer = await bridgeFetcher("http://naka-bridge:3000", "s3cret")("browse/search?q=dune");
    expect(answer).toEqual({ status: 200, body: '{"data":[]}' });
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.href).toBe("http://naka-bridge:3000/naka/browse/search?q=dune");
    expect(init.headers).toEqual({ "x-bridge-secret": "s3cret" });
  });
});

describe("the bridge settings", () => {
  it("are optional, but go together", () => {
    expect(loadConfig({}).nakaBridge).toBeUndefined();
    expect(loadConfig({ NAKA_BRIDGE_URL: "http://naka-bridge:3000", NAKA_BRIDGE_SECRET: "s" }).nakaBridge).toEqual({
      url: "http://naka-bridge:3000",
      secret: "s",
    });
    expect(() => loadConfig({ NAKA_BRIDGE_URL: "http://naka-bridge:3000" })).toThrow(ConfigError);
  });
});

const fetchText: TextFetcher = async () => "#EXTM3U\n#EXTINF:120,\ns0.ts\n#EXT-X-ENDLIST";

function setup(answers: Record<string, unknown> = {}, withCatalog = true) {
  const bridge = fakeBridge(answers);
  const clock = { now: 1_000_000 };
  const { app } = testApp({
    fetchText,
    now: () => clock.now,
    ...(withCatalog ? { catalog: new NakaCatalog(bridge.fetch) } : {}),
  });
  async function signedIn() {
    const response = await app.request(API.createAccount, jsonRequest("POST", { name: "Darius", color: "peach" }));
    const { account } = (await response.json()) as CreateAccountResponse;
    return { id: account.id, cookie: sessionCookieOf(response) };
  }
  return { app, bridge, clock, signedIn };
}

describe("searching the catalog from the PWA", () => {
  it("is for signed-in people only", async () => {
    const { app } = setup();
    expect((await app.request(`${CATALOG_API.search}?q=dune`)).status).toBe(401);
  });

  it("answers the titles, and remembers a search for a while", async () => {
    const { app, bridge, clock, signedIn } = setup({ "browse/search?q=Inter": { data: [INTERSTELLAR] } });
    const { cookie } = await signedIn();
    const search = () => app.request(`${CATALOG_API.search}?q=Inter`, { headers: { cookie } });
    const response = await search();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ titles: [{ id: 543, title: "Interstellar" }] });
    await search();
    expect(bridge.calls).toHaveLength(1);
    clock.now += 11 * 60 * 1000;
    await search();
    expect(bridge.calls).toHaveLength(2);
  });

  it("says what is wrong with Naka in a 503, never a 502 that Cloudflare would replace with its own page", async () => {
    const { app, signedIn } = setup({ "browse/search?q=dune": { status: 401, body: "" } });
    const { cookie } = await signedIn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await app.request(`${CATALOG_API.search}?q=dune`, { headers: { cookie } });
    warn.mockRestore();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/NAKA_TOKEN/) });
  });

  it("asks for two letters at least", async () => {
    const { app, signedIn } = setup();
    const { cookie } = await signedIn();
    const response = await app.request(`${CATALOG_API.search}?q=a`, { headers: { cookie } });
    expect(response.status).toBe(400);
  });

  it("says to paste a link when no catalog is set up", async () => {
    const { app, signedIn } = setup({}, false);
    const { cookie } = await signedIn();
    const response = await app.request(`${CATALOG_API.search}?q=dune`, { headers: { cookie } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/colle le lien/) });
  });

  it("slows down someone searching too fast", async () => {
    const { app, signedIn } = setup({ "browse/search?q=dune": { data: [] } });
    const { cookie } = await signedIn();
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) {
      statuses.push((await app.request(`${CATALOG_API.search}?q=dune`, { headers: { cookie } })).status);
    }
    expect(statuses.at(-1)).toBe(429);
  });

  it("does not count the title sheets, which never ask Naka, against the searches", async () => {
    const { app, signedIn } = setup({ "browse/search?q=dune": { data: [] } });
    const { cookie } = await signedIn();
    for (let i = 0; i < 40; i++) {
      await app.request(`${CATALOG_API.details}?type=movie&title=Dune`, { headers: { cookie } });
    }
    expect((await app.request(`${CATALOG_API.search}?q=dune`, { headers: { cookie } })).status).toBe(200);
  });

  it("lists a season's episodes", async () => {
    const { app, signedIn } = setup({ "browse/91/season/2": { episodes: [{ episodeNumber: 1 }] } });
    const { cookie } = await signedIn();
    const response = await app.request("/api/catalog/91/seasons/2", { headers: { cookie } });
    expect(await response.json()).toEqual({ episodes: [{ number: 1 }] });
    expect((await app.request("/api/catalog/91/seasons/zero", { headers: { cookie } })).status).toBe(400);
  });
});

describe("starting a séance from the catalog", () => {
  it("falls back on Naka's next copy when the first one's playlist cannot be read", async () => {
    const sources = {
      sources: [
        { url: "https://cdn.example/broken/master.m3u8", type: "encoded", maxQuality: "1080p" },
        { url: "https://cdn.example/good/master.m3u8", type: "encoded", maxQuality: "720p" },
      ],
    };
    const bridge = fakeBridge({ "streaming/sources/543?type=movie": sources });
    const asked: string[] = [];
    const { app } = testApp({
      fetchText: async (url) => {
        asked.push(url.href);
        if (url.pathname.startsWith("/broken")) throw new Error("403");
        return fetchText(url);
      },
      catalog: new NakaCatalog(bridge.fetch),
    });
    const created = await app.request(API.createAccount, jsonRequest("POST", { name: "Darius", color: "peach" }));
    const cookie = sessionCookieOf(created);
    const play = { id: 543, type: "movie", title: "Interstellar" };
    const response = await app.request(CATALOG_API.play, jsonRequest("POST", play, { cookie }));
    expect(response.status).toBe(201);
    expect(asked[0]).toContain("/broken/");
    expect(asked.at(-1)).toContain("/good/");
  });

  it("imports the title's video and names the séance after it", async () => {
    const { app, signedIn } = setup({ "streaming/sources/91?type=tv&season=1&episode=3": SOURCES });
    const { cookie } = await signedIn();
    const play = { id: 91, type: "tv", title: "Euphoria", season: 1, episode: 3 };
    const response = await app.request(CATALOG_API.play, jsonRequest("POST", play, { cookie }));
    expect(response.status).toBe(201);
    const { code } = (await response.json()) as { code: string };
    const room = await (await app.request(`/api/rooms/${code}`)).json();
    expect(room).toMatchObject({ media: { title: "Euphoria · S1 · É3", duration: 120 } });
  });

  it("keeps the title's poster for « On reprend », but only one from the catalog's own images", async () => {
    const { app, signedIn } = setup({ "streaming/sources/543?type=movie": SOURCES });
    const { cookie } = await signedIn();
    const poster = "https://image.tmdb.org/t/p/w342/poster.jpg";
    const start = (posterUrl: string) =>
      app.request(
        CATALOG_API.play,
        jsonRequest("POST", { id: 543, type: "movie", title: "Interstellar", posterUrl }, { cookie }),
      );
    expect((await start(poster)).status).toBe(201);
    expect((await start("https://example.com/tracker.gif")).status).toBe(201);

    const { sessions } = (await (await app.request(API.sessions, { headers: { cookie } })).json()) as {
      sessions: { posterUrl?: string }[];
    };
    expect(sessions.map((s) => s.posterUrl ?? null).sort()).toEqual([poster, null].sort());
  });

  it("refuses a series without its episode", async () => {
    const { app, signedIn } = setup();
    const { cookie } = await signedIn();
    const play = { id: 91, type: "tv", title: "Euphoria" };
    expect((await app.request(CATALOG_API.play, jsonRequest("POST", play, { cookie }))).status).toBe(400);
  });
});

describe("adding a catalog title to a séance's queue", () => {
  const EPISODE_1 = "streaming/sources/91?type=tv&season=1&episode=1";
  const EPISODE_2 = "streaming/sources/91?type=tv&season=1&episode=2";
  const DUNE = "streaming/sources/7?type=movie";

  async function seriesSession(answers: Record<string, unknown>) {
    const ctx = setup({ [EPISODE_1]: SOURCES, ...answers });
    const { cookie } = await ctx.signedIn();
    const play = { id: 91, type: "tv", title: "Euphoria", season: 1, episode: 1 };
    const created = await ctx.app.request(CATALOG_API.play, jsonRequest("POST", play, { cookie }));
    const { code } = (await created.json()) as { code: string };
    const add = (body: unknown, room = code) =>
      ctx.app.request(`/api/catalog/rooms/${room}/episodes`, jsonRequest("POST", body, { cookie }));
    const snapshot = async () => (await ctx.app.request(`/api/rooms/${code}`)).json();
    return { ...ctx, code, add, snapshot };
  }

  it("queues the next episode of the series, remembering where it comes from", async () => {
    const { add, snapshot } = await seriesSession({ [EPISODE_2]: SOURCES });
    const next = { id: 91, type: "tv", title: "Euphoria", season: 1, episode: 2 };
    const response = await add(next);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ episode: 1 });
    expect(await snapshot()).toMatchObject({
      episodes: [
        { label: "S1 · É1", catalog: { id: 91, season: 1, episode: 1 } },
        { label: "S1 · É2", catalog: next },
      ],
    });
  });

  it("queues a film by its title", async () => {
    const { add, snapshot } = await seriesSession({ [DUNE]: SOURCES });
    expect((await add({ id: 7, type: "movie", title: "Dune" })).status).toBe(201);
    expect(await snapshot()).toMatchObject({ episodes: [{}, { label: "Dune" }] });
  });

  it("hears which device queues it, without keeping that device with the title", async () => {
    const { add, snapshot } = await seriesSession({ [DUNE]: SOURCES });
    const dune = { id: 7, type: "movie", title: "Dune" };
    expect((await add({ ...dune, clientId: "client-leo-1" })).status).toBe(201);
    const { episodes } = (await snapshot()) as { episodes: Array<{ catalog?: unknown }> };
    expect(episodes[1]?.catalog).toEqual(dune);
  });

  it("asks nothing of Naka for a séance that does not exist", async () => {
    const { add, bridge } = await seriesSession({ [DUNE]: SOURCES });
    const before = bridge.calls.length;
    expect((await add({ id: 7, type: "movie", title: "Dune" }, "ZZZZ")).status).toBe(404);
    expect((await add({ id: 7, type: "movie", title: "Dune" }, "nope")).status).toBe(404);
    expect(bridge.calls).toHaveLength(before);
  });
});

describe("a séance's catalog titles on disk", () => {
  it("come back when the séance is reopened from the database", () => {
    const { store, repository } = testStore();
    const ref = { id: 91, type: "tv" as const, title: "Euphoria", season: 1, episode: 1 };
    const room = store.create("Euphoria", media, 0, { label: "S1 · É1", catalog: ref });
    store.addEpisode(room, "Lien collé", media);
    const reopened = repository.find(room.code);
    expect(reopened?.episodes.map((e) => e.catalog)).toEqual([ref, undefined]);
  });
});
