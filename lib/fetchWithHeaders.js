const { chromeUserAgent } = require("./userAgent");

const DEFAULT_HEADERS = {
  "User-Agent": chromeUserAgent(),
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  Connection: "keep-alive",
  "Cache-Control": "no-cache",
};

async function fetchWithHeaders(url, options = {}) {
  const { returnJson, headers: optHeaders, ...rawFetchOptions } = options;

  const response = await fetch(url, {
    ...rawFetchOptions,
    headers: {
      ...DEFAULT_HEADERS,
      ...(optHeaders || {}),
    },
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const err = new Error(
      `Request failed (${response.status} ${response.statusText}) for ${url}\n${body.slice(0, 300)}`,
    );
    err.status = response.status; // lets callers tell a refusal (403/429) from an outage
    throw err;
  }

  if (returnJson) {
    return response.json();
  }

  return response.text();
}

module.exports = {
  fetchWithHeaders,
  DEFAULT_HEADERS,
};
