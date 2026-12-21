import * as Sentry from "@sentry/cloudflare";
import {
  cachedScrapeResult,
  cronBody,
  handleCron,
  recentScrapedResults,
} from "./cron";
import { Bindings } from "./types";
import { Hono } from "hono";
import view, { etiquette, viewHex, viewWeek } from "./view";
import icalFeed, { calendarView } from "./icalFeed";
import { getTodayPacific, parseDate, shortDateStyle } from "./dates";
import { slackActionEndpoint, slackPolo } from "./slack";
import { discordInteractions, discordRegisterCommands } from "./discord";
import { deletePatch, listPatches, upsertPatch } from "./adminPatches";
import { describeHealth, readScrapeHealth } from "./health";
import { probeUpstream } from "./probeUpstream";
import { ScrapePoloWorkflow as ScrapePoloWorkflowBase } from "./workflows/ScrapePoloWorkflow";
import { isPlatformInterruption } from "./platformErrors";

const sentryOptions = (_env: Bindings): Sentry.CloudflareOptions => ({
  dsn: "https://708e0b09b399cbf9bbe0ebaa2822ff94@o4509873739399168.ingest.us.sentry.io/4511989601992704",
  // Set tracesSampleRate to 1.0 to capture 100% of spans for tracing.
  // Learn more at
  // https://docs.sentry.io/platforms/javascript/configuration/options/#traces-sample-rate
  tracesSampleRate: 1.0,
  // The Workers runtime interrupting a run is not a bug here; see
  // platformErrors.ts for how a persistent problem still gets reported.
  beforeSend: (event, hint) =>
    isPlatformInterruption(hint.originalException) ? null : event,

  dataCollection: {
    // To disable sending user data and HTTP bodies, uncomment the lines below. For more info visit:
    // https://docs.sentry.io/platforms/javascript/guides/cloudflare/configuration/options/#dataCollection
    // userInfo: false,
    // httpBodies: [],
  },
});

export const ScrapePoloWorkflow = Sentry.instrumentWorkflowWithSentry(
  sentryOptions,
  ScrapePoloWorkflowBase,
);

// API
// Add weather? https://developer.apple.com/weatherkit/get-started/

const app = new Hono<{ Bindings: Bindings }>();

app.use(async (c, next) => {
  const url = new URL(c.req.url);
  if (
    url.protocol === "http:" &&
    !["localhost", "127.0.0.1"].includes(url.hostname)
  ) {
    url.protocol = "https:";
    return c.redirect(url.toString(), 302);
  } else {
    await next();
    if (url.protocol === "https:") {
      c.res.headers.set(
        "Strict-Transport-Security",
        "max-age=63072000; includeSubDomains; preload",
      );
    }
  }
});
app.get("/", async (c) =>
  viewWeek(
    c,
    ((n) =>
      n && /^\d{4}-\d{2}-\d{2}$/.test(n)
        ? shortDateStyle.format(parseDate(n))
        : getTodayPacific())(c.req.query("date")),
    ((n) => (n && /^\d+$/.test(n) ? parseInt(n, 10) : undefined))(
      c.req.query("days"),
    ),
  ),
);
app.get("/howto", etiquette);
app.get("/calendar", calendarView({ open: false }));
app.get("/calendar.ics", icalFeed({ open: false }));
app.get("/calendar/closed", calendarView({ open: false }));
app.get("/calendar/closed.ics", icalFeed({ open: false }));
app.get("/calendar/open", calendarView({ open: true }));
app.get("/calendar/open.ics", icalFeed({ open: true }));
app.get("/calendar/all", calendarView({}));
app.get("/calendar/all.ics", icalFeed({}));
app.get("/today", async (c) => viewWeek(c, getTodayPacific()));
// Is the scrape working right now? `cache_age_seconds` cannot answer that:
// scrape_results only gets a row when the schedule *changes*, so a healthy
// scrape that sees no changes for a week reports a week-old age. This reads
// scrape_health, which records every successful run, and returns 503 when the
// data has gone stale so an uptime monitor can watch it — including the case
// the failure counter can never catch, where the cron stops running at all.
app.get("/health", async (c) => {
  const health = describeHealth(
    await readScrapeHealth(c.env),
    new Date().toISOString(),
  );
  return c.json(health, health.healthy ? 200 : 503);
});
app.get("/status.json", async (c) => {
  const cache = await cachedScrapeResult(c.env);
  const now = new Date();
  const health = await readScrapeHealth(c.env);
  const status = {
    now: now.toISOString(),
    scrape: describeHealth(health, now.toISOString()),
    // Every request shape the last successful run tried, failures included,
    // with the cf-ray whose suffix names the colo. This is how to tell a
    // fallback carrying us from a genuinely healthy origin.
    scrape_attempts: health.last_attempts_json
      ? JSON.parse(health.last_attempts_json)
      : null,
    created_at: cache.created_at,
    // Time since the schedule last *changed*, not since the last successful
    // scrape — see `scrape` above for whether the sync is currently working.
    cache_age_seconds: Math.round(
      (now.getTime() - new Date(cache.created_at).getTime()) / 1000,
    ),
    has_unknown_rules: cache.scrape_results.some((y) =>
      y.rules.some((x) => x.type === "unknown_rules"),
    ),
    years: cache.scrape_results.map((y) => y.year),
  };
  return c.text(JSON.stringify(status, null, 2), 200, {
    "Content-Type": "application/json",
  });
});
app.get("/scrape", async (c) =>
  c.text(JSON.stringify(await cachedScrapeResult(c.env)), 200, {
    "Content-Type": "application/json",
  }),
);
app.get("/dump.json", async (c) =>
  c.text(JSON.stringify(await recentScrapedResults(c.env)), 200, {
    "Content-Type": "application/json",
  }),
);
app.get("/force-cron", async (c) => c.json(await cronBody(c.env)));
app.get("/:date{[0-9]{4}-[0-9]{2}-[0-9]{2}}", async (c) =>
  view(c, c.req.param().date),
);
function optionalDateParam(date: string) {
  return date === "" || date === "today" ? getTodayPacific() : date;
}
app.get("/api/hex", async (c) => viewHex(c, getTodayPacific()));
app.get("/api/hex/:hexdate{[0-9]{4}-[0-9]{2}-[0-9]{2}|today}", async (c) =>
  viewHex(c, optionalDateParam(c.req.param().hexdate)),
);

app.post("/slack/polo", slackPolo);
app.post("/slack/action-endpoint", slackActionEndpoint);
app.post("/discord/interactions", discordInteractions);
app.post("/discord/register-commands", discordRegisterCommands);

app.get("/admin/probe-upstream", probeUpstream);
app.get("/admin/patches", listPatches);
app.post("/admin/patches", upsertPatch);
app.delete("/admin/patches/:date{[0-9]{4}-[0-9]{2}-[0-9]{2}}", deletePatch);

// Note: no message type parameter — Sentry.withSentry accepts
// ExportedHandler<Env>; the queue handler below is currently unused anyway.
const mod: ExportedHandler<Bindings> = {
  async queue(batch, env) {
    // if (batch.queue === "slack-files") {
    //   await processSlackFilesBatch(batch, env);
    // }
  },
  async scheduled(event, env, ctx): Promise<void> {
    ctx.waitUntil(handleCron(event, env));
  },
  async fetch(request: Request, env, ctx): Promise<Response> {
    return app.fetch(request, env, ctx);
  },
};

export default Sentry.withSentry(sentryOptions, mod);
