/**
 * The two signed tokens the cron jobs live on. Neither had a test: a wrong claim or a broken
 * PEM strip shows up as "the job logged nothing" a day later. Keys are generated here, so the
 * signature is checked with the matching public half rather than trusted.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { b64url, pemToDer } from "../src/jwt";
import { googleToken } from "../src/search/console";
import { ascToken } from "../src/stores/appstore";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");

const fromB64url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json = (part: string) => JSON.parse(new TextDecoder().decode(fromB64url(part))) as Record<string, unknown>;

async function pem(key: CryptoKey): Promise<string> {
  const der = (await crypto.subtle.exportKey("pkcs8", key)) as ArrayBuffer;
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  // Wrapped at 64 columns with armour, as a real .p8 or service-account key arrives.
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
}

afterEach(() => vi.unstubAllGlobals());

describe("b64url and pemToDer", () => {
  it("encodes without padding and with the URL alphabet", () => {
    expect(b64url("a")).toBe("YQ");
    expect(b64url(new Uint8Array([0xfb, 0xff, 0xfe]).buffer)).toBe("-__-");
    expect(b64url("ж")).toBe("0LY");
  });

  it("strips armour and line breaks, whatever the label", () => {
    const body = btoa("hello der");
    for (const label of ["PRIVATE KEY", "EC PRIVATE KEY"]) {
      const der = pemToDer(`-----BEGIN ${label}-----\r\n${body.slice(0, 5)}\n${body.slice(5)}\r\n-----END ${label}-----`);
      expect(new TextDecoder().decode(der)).toBe("hello der");
    }
  });
});

describe("ascToken", () => {
  it("is an ES256 JWT Apple would accept: kid, ten minutes, the right audience, a valid signature", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const token = await ascToken("KEY123", "issuer-uuid", await pem(pair.privateKey), NOW);
    const [header = "", claims = "", signature = ""] = token.split(".");

    expect(json(header)).toEqual({ alg: "ES256", kid: "KEY123", typ: "JWT" });
    expect(json(claims)).toEqual({
      iss: "issuer-uuid",
      iat: NOW / 1000,
      exp: NOW / 1000 + 600,
      aud: "appstoreconnect-v1",
    });
    expect(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        pair.publicKey,
        fromB64url(signature),
        new TextEncoder().encode(`${header}.${claims}`),
      ),
    ).toBe(true);
  });
});

describe("googleToken", () => {
  // One pair for the file: RSA-2048 generation is the slowest thing here.
  let pair: CryptoKeyPair;
  beforeAll(async () => {
    pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
  });

  it("asks for nothing when the service account is not configured", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    expect(await googleToken({}, NOW)).toBeUndefined();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("trades a signed RS256 assertion for the access token, with the scope it was asked for", async () => {
    let sent: URLSearchParams | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      sent = init?.body as URLSearchParams;
      return new Response(JSON.stringify({ access_token: "ya29.test" }));
    }));

    const token = await googleToken(
      { GOOGLE_SA_EMAIL: "sa@example.iam.gserviceaccount.com", GOOGLE_SA_KEY: await pem(pair.privateKey) },
      NOW,
      "https://www.googleapis.com/auth/analytics.readonly",
    );
    expect(token).toBe("ya29.test");
    expect(sent?.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");

    const [header = "", claims = "", signature = ""] = (sent?.get("assertion") ?? "").split(".");
    expect(json(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(json(claims)).toMatchObject({
      iss: "sa@example.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/analytics.readonly",
      iat: NOW / 1000,
      exp: NOW / 1000 + 3600,
    });
    expect(
      await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        pair.publicKey,
        fromB64url(signature),
        new TextEncoder().encode(`${header}.${claims}`),
      ),
    ).toBe(true);
  });

  it("answers undefined, not a throw, when Google refuses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("invalid_grant", { status: 400 })));
    expect(
      await googleToken({ GOOGLE_SA_EMAIL: "sa@example.com", GOOGLE_SA_KEY: await pem(pair.privateKey) }, NOW),
    ).toBeUndefined();
  });
});
