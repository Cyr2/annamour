import { type BrowserContext, chromium, type Page } from "playwright";
import type { NakaAnswer } from "./bridge.ts";
import type { NakaHttp, NakaRequest } from "./naka-session.ts";

const NAKA_ORIGIN = "https://naka.cx";
const CHALLENGE_TITLE = /just a moment|un instant/i;
const CHALLENGE_WAIT_MS = 45_000;
/** Kept between calls (and restarts, if on a volume) so Cloudflare's clearance cookie is reused. */
const PROFILE_DIR = process.env.BROWSER_PROFILE_DIR ?? "/tmp/naka-profile";

interface PageAnswer extends NakaAnswer {
  challenged: boolean;
}

/** Still challenged after a fresh visit: the bridge says so instead of passing Cloudflare's 403 on. */
const CHALLENGE_FAILED: NakaAnswer = {
  status: 503,
  body: JSON.stringify({ error: "Cloudflare challenge not passed" }),
};

/**
 * One browser page kept open on naka.cx. Cloudflare lets a real, headed
 * browser through, so the API is called from inside the page, with the
 * cookies and fingerprint of the visit. Run under Xvfb. Naka's team allowed
 * getting past their anti-bot as long as their site never suffers from it.
 */
export class NakaPage implements NakaHttp {
  private context: BrowserContext | null = null;
  private page: Page | null = null;

  async request(apiPath: string, init: NakaRequest): Promise<NakaAnswer> {
    try {
      return await this.requestOnce(apiPath, init);
    } catch (cause) {
      // A crashed or closed browser: start over once with a fresh one.
      console.warn("Naka page lost, reopening", cause);
      await this.close();
      return this.requestOnce(apiPath, init);
    }
  }

  /**
   * One video segment, fetched by the page like its own player does (Naka's
   * video host sends CORS headers), handed back as bytes.
   */
  async fetchMedia(url: URL): Promise<NakaAnswer> {
    const page = await this.openPage();
    const answer = await page.evaluate(async (href) => {
      const response = await fetch(href, { credentials: "omit" });
      const blob = await response.blob();
      // A data URL is the cheapest way to carry binary out of the page.
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return { status: response.status, base64: dataUrl.slice(dataUrl.indexOf(",") + 1) };
    }, url.href);
    if (answer.status !== 200) return { status: answer.status, body: "" };
    return { status: 200, body: Buffer.from(answer.base64, "base64"), contentType: "video/mp2t" };
  }

  async close(): Promise<void> {
    const context = this.context;
    this.context = null;
    this.page = null;
    await context?.close().catch(() => undefined);
  }

  private async requestOnce(apiPath: string, init: NakaRequest): Promise<NakaAnswer> {
    const page = await this.openPage();
    const answer = await this.fetchIn(page, apiPath, init);
    if (!answer.challenged) return answer;
    // Cloudflare wants a fresh check: visiting the site lets the browser pass it and renews the clearance.
    console.info("Cloudflare challenge on the API, visiting naka.cx again");
    await this.visit(page);
    const retried = await this.fetchIn(page, apiPath, init);
    return retried.challenged ? CHALLENGE_FAILED : retried;
  }

  private async openPage(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    this.context ??= await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: false,
      locale: "fr-FR",
      viewport: { width: 1280, height: 800 },
      // Playwright's automation markers (navigator.webdriver…) make Cloudflare's check fail every time.
      ignoreDefaultArgs: ["--enable-automation"],
      args: ["--disable-blink-features=AutomationControlled"],
    });
    const page = this.context.pages()[0] ?? (await this.context.newPage());
    await this.visit(page);
    this.page = page;
    return page;
  }

  private async visit(page: Page): Promise<void> {
    await page.goto(NAKA_ORIGIN, { waitUntil: "domcontentloaded", timeout: CHALLENGE_WAIT_MS });
    try {
      await page.waitForFunction((pattern) => !new RegExp(pattern, "i").test(document.title), CHALLENGE_TITLE.source, {
        timeout: CHALLENGE_WAIT_MS,
      });
    } catch (cause) {
      console.warn(`Cloudflare challenge still shown on naka.cx: "${await page.title()}"`);
      throw cause;
    }
    console.info(`Naka page ready: ${await page.title()}`);
  }

  private fetchIn(
    page: Page,
    apiPath: string,
    { method = "GET", body, token, profileId }: NakaRequest,
  ): Promise<PageAnswer> {
    return page.evaluate(
      async ({ url, method, json, token, profileId }) => {
        const headers: Record<string, string> = { accept: "application/json" };
        if (token) headers.authorization = `Bearer ${token}`;
        if (profileId) headers["x-profile-id"] = profileId;
        if (json !== undefined) headers["content-type"] = "application/json";
        const response = await fetch(url, { method, headers, body: json });
        return {
          status: response.status,
          body: await response.text(),
          challenged: response.headers.get("cf-mitigated") === "challenge",
        };
      },
      {
        url: `/api/v1/${apiPath}`,
        method,
        json: body === undefined ? undefined : JSON.stringify(body),
        token,
        profileId,
      },
    );
  }
}
