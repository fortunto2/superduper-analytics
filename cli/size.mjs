/**
 * Бюджет снипета — на том, что посетитель ДЕЙСТВИТЕЛЬНО скачивает.
 *
 * Cloudflare отдаёт brotli всем современным браузерам; gzip достаётся редким старым клиентам.
 * Тест внутри workerd мерить brotli не умеет — там есть только CompressionStream с gzip, — и
 * поэтому там стоит сторож от копипасты, а не бюджет. Настоящий бюджет здесь: он считает
 * brotli и запускается в `make check`, то есть до деплоя и без сети.
 *
 * Сырой потолок здесь НЕ проверяется намеренно: его умеет тест, и один порог в двух местах
 * однажды разъедется, а сообщение об ошибке будет спорить само с собой.
 */
import { brotliCompressSync, gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";

// 1200 → 1750 on 06.12.2026 for error capture (window error, unhandledrejection, failed
// resources): +516 brotli. Considered a lazy second script loaded on the first error (~150
// bytes here), rejected for now: a page that dies on load is exactly when a second request may
// never happen, and that page is the one worth seeing.
// 1750 → 1880 on 30.12.2026: a query is cut whole and an inline file loses its content before they
// leave the browser (+120 brotli). The short rule stopped at the first colon or bracket and sent the
// rest, tokens included. The dead guards around the script tag were dropped in the same pass.
const BROTLI_MAX = 1880;

const source = readFileSync(new URL("../src/snippet.ts", import.meta.url), "utf8");
const body = source.match(/export const SNIPPET = `([\s\S]*?)`;\n/)?.[1];
if (body === undefined) {
  console.error("snippet: не нашёл строку SNIPPET в src/snippet.ts");
  process.exit(1);
}

const bytes = Buffer.from(body, "utf8");
const brotli = brotliCompressSync(bytes).length;
const gzip = gzipSync(bytes).length;

console.log(`snippet: ${bytes.length} сырых, ${brotli} brotli, ${gzip} gzip`);

let bad = false;
if (brotli > BROTLI_MAX) {
  console.error(`  brotli ${brotli} > ${BROTLI_MAX} — это то, что скачивает посетитель`);
  bad = true;
}
process.exit(bad ? 1 : 0);
