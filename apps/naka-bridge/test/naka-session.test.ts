import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NakaAnswer } from "../src/bridge.ts";
import {
  type NakaHttp,
  type NakaRequest,
  NakaSession,
  type NakaSessionOptions,
  RETRY_AFTER_FAILURE_MS,
} from "../src/naka-session.ts";

const CREDENTIALS = { email: "moi@exemple.fr", password: "mot-de-passe-secret" };
const ok = (body: unknown): NakaAnswer => ({ status: 200, body: JSON.stringify(body) });
const UNAUTHORIZED: NakaAnswer = { status: 401, body: JSON.stringify({ code: "AUTH_REQUIRED" }) };

/** A fake Naka: accepts `validToken`, signs in with the right password, lists one profile. */
function fakeNaka() {
  const state = {
    validToken: "oat_old",
    nextToken: "oat_new",
    loginStatus: 200,
    logins: 0,
    failBrowser: false,
    loginGrantsAccess: true,
    profiles: [{ id: 7, isLocked: true }, { id: 42 }] as unknown[],
  };
  const requests: Array<{ path: string } & NakaRequest> = [];
  const http: NakaHttp = {
    request: async (path, init) => {
      requests.push({ path, ...init });
      if (state.failBrowser) throw new Error("browser crashed");
      if (path === "auth/login") {
        state.logins++;
        if (state.loginStatus !== 200) return { status: state.loginStatus, body: "{}" };
        if (state.loginGrantsAccess) state.validToken = state.nextToken;
        return ok({ user: {}, token: state.nextToken });
      }
      if (init.token !== state.validToken) return UNAUTHORIZED;
      if (path === "profiles") return ok({ profiles: state.profiles });
      return ok({ path, profile: init.profileId });
    },
    fetchMedia: async () => ({ status: 200, body: new Uint8Array([1]) }),
  };
  return { http, state, requests };
}

function session(http: NakaHttp, options: Partial<NakaSessionOptions> = {}, clock = { now: 0 }) {
  return new NakaSession({ http, credentials: CREDENTIALS, now: () => clock.now, ...options });
}

let logs: string[] = [];
beforeEach(() => {
  logs = [];
  for (const level of ["info", "warn", "error", "log"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
  }
});
afterEach(() => vi.restoreAllMocks());

describe("signing in to Naka by itself", () => {
  it("signs in at startup, takes the account's first open profile, and uses them", async () => {
    const { http, requests } = fakeNaka();
    const naka = session(http);
    await naka.connect();
    expect(requests.map((request) => request.path)).toEqual(["auth/login", "profiles", "profiles/42/select"]);
    expect(await naka.call("browse/search?q=dune")).toEqual(ok({ path: "browse/search?q=dune", profile: "42" }));
    expect(logs).toContain("Naka: connecté");
  });

  it("keeps the profile set in NAKA_PROFILE", async () => {
    const { http, requests } = fakeNaka();
    const naka = session(http, { profileId: "9" });
    expect(await naka.call("browse/home")).toEqual(ok({ path: "browse/home", profile: "9" }));
    expect(requests.map((request) => request.path)).not.toContain("profiles");
  });

  it("uses a pasted token as long as it works, without signing in", async () => {
    const { http, state } = fakeNaka();
    const naka = session(http, { token: "oat_old", profileId: "9" });
    await naka.connect();
    expect((await naka.call("browse/home")).status).toBe(200);
    expect(state.logins).toBe(0);
  });

  it("signs in again when Naka refuses the token, then replays the request once", async () => {
    const { http, state, requests } = fakeNaka();
    state.validToken = "oat_expired_elsewhere";
    const naka = session(http, { token: "oat_old", profileId: "9" });
    expect(await naka.call("browse/home")).toEqual(ok({ path: "browse/home", profile: "9" }));
    expect(state.logins).toBe(1);
    expect(requests.filter((request) => request.path === "browse/home")).toHaveLength(2);
  });

  it("never loops: a 401 after signing in again is passed on as is", async () => {
    const { http, state, requests } = fakeNaka();
    state.validToken = "oat_revoked";
    state.loginGrantsAccess = false;
    const naka = session(http, { token: "oat_old", profileId: "9" });
    expect((await naka.call("browse/home")).status).toBe(401);
    expect(state.logins).toBe(1);
    expect(requests.filter((request) => request.path === "browse/home")).toHaveLength(2);
  });

  it("signs in only once for several requests refused together", async () => {
    const { http, state } = fakeNaka();
    state.validToken = "oat_expired_elsewhere";
    const naka = session(http, { token: "oat_old", profileId: "9" });
    const answers = await Promise.all([naka.call("browse/home"), naka.call("community/choice")]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(state.logins).toBe(1);
  });

  it("waits ten minutes after a refused sign-in before trying again, so the account is never locked", async () => {
    const { http, state } = fakeNaka();
    state.loginStatus = 400;
    const clock = { now: 1000 };
    const naka = session(http, {}, clock);
    expect((await naka.call("browse/home")).status).toBe(503);
    clock.now += RETRY_AFTER_FAILURE_MS - 1;
    expect((await naka.call("browse/home")).status).toBe(503);
    expect(state.logins).toBe(1);
    state.loginStatus = 200;
    clock.now += 1;
    expect((await naka.call("browse/home")).status).toBe(200);
    expect(state.logins).toBe(2);
    expect(logs).toContain("Naka: connexion refusée (400)");
  });

  it("refuses an account whose profiles are all locked", async () => {
    const { http, state } = fakeNaka();
    state.profiles = [{ id: 7, isLocked: true }];
    const naka = session(http);
    expect((await naka.call("browse/home")).status).toBe(503);
    expect(logs).toContain("Naka: connexion refusée (aucun profil)");
  });

  it("does not pause after a browser failure: Naka refused nothing", async () => {
    const { http, state } = fakeNaka();
    state.failBrowser = true;
    const naka = session(http);
    expect((await naka.call("browse/home")).status).toBe(503);
    state.failBrowser = false;
    expect((await naka.call("browse/home")).status).toBe(200);
  });

  it("passes the 401 on when there is no email and password to sign in with", async () => {
    const { http, state } = fakeNaka();
    state.validToken = "oat_expired_elsewhere";
    const naka = new NakaSession({ http, token: "oat_old", profileId: "9", now: () => 0 });
    expect((await naka.call("browse/home")).status).toBe(401);
    await naka.connect();
    expect(state.logins).toBe(0);
  });

  it("fetches video files through the page", async () => {
    const { http } = fakeNaka();
    expect((await session(http).fetchMedia(new URL("https://media.dooms.fit/a.ts"))).status).toBe(200);
  });

  it("never writes the password or a token in the logs", async () => {
    const { http, state } = fakeNaka();
    state.validToken = "oat_expired_elsewhere";
    const naka = session(http, { token: "oat_old", profileId: "9" });
    await naka.call("browse/home");
    state.loginStatus = 403;
    state.validToken = "nothing works";
    await naka.call("browse/home");
    const written = logs.join("\n");
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of [CREDENTIALS.password, CREDENTIALS.email, "oat_"]) expect(written).not.toContain(secret);
  });
});
