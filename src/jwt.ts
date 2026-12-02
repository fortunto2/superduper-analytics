/**
 * The two steps every signed JWT here shares, whatever the algorithm: base64url, and turning a
 * PEM private key into the DER that `crypto.subtle.importKey("pkcs8", …)` wants.
 *
 * Google signs RS256 and App Store Connect ES256, with different claims and a different thing
 * done with the result, so the signing itself stays with each caller. No JWT library: the
 * Worker runtime already has every primitive, and a dependency here would be holding a
 * private key.
 */

/** Base64url without padding, of a string (as UTF-8) or of raw bytes. */
export function b64url(data: ArrayBuffer | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A PEM key with its armour and newlines stripped; what is left is base64 DER. */
export function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (c) =>
    c.charCodeAt(0),
  );
}
