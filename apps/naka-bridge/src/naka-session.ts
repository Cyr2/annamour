import { z } from "zod";
import type { NakaAnswer, NakaCaller } from "./bridge.ts";

/** One request to Naka's API from the browser page (path after `/api/v1/`). */
export interface NakaRequest {
  method?: "GET" | "POST";
  body?: unknown;
  token?: string;
  profileId?: string;
}

/** The browser page, seen from the session: raw requests and video files. */
export interface NakaHttp {
  request(apiPath: string, init: NakaRequest): Promise<NakaAnswer>;
  fetchMedia(url: URL): Promise<NakaAnswer>;
}

export interface NakaCredentials {
  email: string;
  password: string;
}

export interface NakaSessionOptions {
  http: NakaHttp;
  /** A token pasted by hand: used as long as Naka accepts it. */
  token?: string;
  /** Kept when set; otherwise the account's first profile is used. */
  profileId?: string;
  /** The account's email and password: the bridge signs in again by itself when the token stops working. */
  credentials?: NakaCredentials;
  now: () => number;
}

/** A refused sign-in is not retried before this: repeated failures could get the account locked. */
export const RETRY_AFTER_FAILURE_MS = 10 * 60_000;

// Naka answers `{ user, token }`; its tokens (`oat_…`) have no refresh token nor announced expiry.
const LoginAnswer = z.object({ token: z.string().min(1) });
const ProfilesAnswer = z.object({
  profiles: z.array(z.object({ id: z.number(), isLocked: z.boolean().optional() })),
});

const NOT_CONNECTED: NakaAnswer = { status: 503, body: JSON.stringify({ error: "Naka account not connected" }) };

function parseJson(text: string | Uint8Array): unknown {
  try {
    return JSON.parse(String(text));
  } catch {
    return null;
  }
}

const succeeded = (answer: NakaAnswer) => answer.status >= 200 && answer.status < 300;

/**
 * Naka's account, as the bridge uses it: the token in memory, a new sign-in
 * when Naka refuses it (401), never more than one at a time, and a pause
 * after a refused one. Neither the password nor the token is ever logged.
 */
export class NakaSession implements NakaCaller {
  private readonly http: NakaHttp;
  private readonly credentials: NakaCredentials | undefined;
  private readonly configuredProfileId: string | undefined;
  private readonly now: () => number;
  private token: string | undefined;
  private profileId: string | undefined;
  private signingIn: Promise<boolean> | null = null;
  private failedAt: number | undefined;

  constructor({ http, token, profileId, credentials, now }: NakaSessionOptions) {
    this.http = http;
    this.credentials = credentials;
    this.configuredProfileId = profileId;
    this.now = now;
    // A token without its profile cannot be used: signing in will find the profile.
    this.token = profileId ? token : undefined;
    this.profileId = profileId;
  }

  /** Signs in at startup when there is no token to start with. */
  async connect(): Promise<void> {
    if (!this.token) await this.signIn();
  }

  async call(apiPath: string): Promise<NakaAnswer> {
    if (!this.token && !(await this.signIn())) return NOT_CONNECTED;
    const usedToken = this.token;
    const answer = await this.send(apiPath);
    if (answer.status !== 401 || !this.credentials) return answer;
    // Another call may already have signed in again while this one was out: then replay at once.
    if (this.token === usedToken && !(await this.signIn())) return answer;
    return this.send(apiPath);
  }

  fetchMedia(url: URL): Promise<NakaAnswer> {
    return this.http.fetchMedia(url);
  }

  private send(apiPath: string): Promise<NakaAnswer> {
    return this.http.request(apiPath, { token: this.token, profileId: this.profileId });
  }

  private signIn(): Promise<boolean> {
    this.signingIn ??= this.trySignIn().finally(() => {
      this.signingIn = null;
    });
    return this.signingIn;
  }

  private async trySignIn(): Promise<boolean> {
    if (!this.credentials) return false;
    if (this.failedAt !== undefined && this.now() - this.failedAt < RETRY_AFTER_FAILURE_MS) return false;
    try {
      const login = await this.http.request("auth/login", { method: "POST", body: this.credentials });
      const parsed = LoginAnswer.safeParse(parseJson(login.body));
      if (!succeeded(login) || !parsed.success) return this.refused(String(login.status));
      const token = parsed.data.token;
      const profileId = this.configuredProfileId ?? (await this.firstProfile(token));
      if (!profileId) return this.refused("aucun profil");
      // Naka's site selects the profile after signing in; the API may refuse a profile the session never chose.
      await this.http.request(`profiles/${profileId}/select`, { method: "POST", token, profileId });
      this.token = token;
      this.profileId = profileId;
      this.failedAt = undefined;
      console.info("Naka: connecté");
      return true;
    } catch {
      // The browser failed (often at startup, before the virtual screen is up): Naka refused nothing, no pause.
      console.warn("Naka: connexion impossible (navigateur)");
      return false;
    }
  }

  private async firstProfile(token: string): Promise<string | undefined> {
    const answer = await this.http.request("profiles", { token });
    const parsed = ProfilesAnswer.safeParse(parseJson(answer.body));
    const profile = parsed.success ? parsed.data.profiles.find((candidate) => !candidate.isLocked) : undefined;
    return profile ? String(profile.id) : undefined;
  }

  private refused(reason: string): false {
    this.failedAt = this.now();
    console.warn(`Naka: connexion refusée (${reason})`);
    return false;
  }
}
