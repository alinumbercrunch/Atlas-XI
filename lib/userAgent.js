// Regular desktop-Chrome user agent strings. Scrapers present as a normal, current
// browser: an outdated version (or "HeadlessChrome") is an easy bot tell.

// Plain-fetch clients (Transfermarkt) have no engine to ask, so they use this. Keep it
// roughly in step with the Chromium that Playwright bundles (`npx playwright --version`).
const CHROME_VERSION = "149.0.0.0";

const PLATFORM_UA = {
  win32: "Windows NT 10.0; Win64; x64",
  darwin: "Macintosh; Intel Mac OS X 10_15_7",
};

function chromeUserAgent(version = CHROME_VERSION, platform = process.platform) {
  const os = PLATFORM_UA[platform] || "X11; Linux x86_64";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;
}

module.exports = { chromeUserAgent, CHROME_VERSION };
