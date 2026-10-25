import { readFileSync, mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { getDb, initSchema } from "../../db/index.js";

// The CommonJS instance (error-class identity must match what photos.js throws).
const {
  run,
  photosQuery,
  parseSparql,
  parseImageInfo,
  isFreeLicense,
  plainText,
  safeUrl,
  WikimediaStopError,
} = createRequire(import.meta.url)("./photos.js");

const fx = (name) =>
  JSON.parse(readFileSync(join(process.cwd(), "scrapers", "wikimedia", "__fixtures__", name)));

describe("parsers (real Wikidata/Commons responses)", () => {
  it("parseSparql maps Transfermarkt id -> Commons title", () => {
    const m = parseSparql(fx("sparql.json"));
    expect(m.get("416386")).toBe("File:Abdou Harroui.jpg");
    expect(m.get("1153105")).toBe("File:Yassir Zabiri (cropped).jpg");
    expect(m.has("999999999")).toBe(false); // unknown id: no photo
  });

  it("parseImageInfo extracts thumbnail, page, plain-text author and licence", () => {
    const m = parseImageInfo(fx("imageinfo.json"));
    const h = m.get("File:Abdou Harroui.jpg");
    expect(h.thumbUrl).toMatch(/^https:\/\/[a-z]+\.wikimedia\.org\//);
    expect(h.pageUrl).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
    expect(h.license).toBe("CC BY-SA 4.0");
    expect(h.licenseUrl).toMatch(/^https:\/\/creativecommons\.org\//);
    expect(h.artist).not.toMatch(/[<>]/); // HTML stripped
    expect(m.get("File:RC Lens - AS Nancy-Lorraine (19-01-2019) 31.jpg").license).toBe("CC0");
  });

  it("returns empty maps for empty or malformed input", () => {
    expect(parseSparql(null).size).toBe(0);
    expect(parseImageInfo({ query: { pages: [{ title: "File:x", imageinfo: [{}] }] } }).size).toBe(
      0,
    );
  });
});

describe("safety helpers", () => {
  it("photosQuery only interpolates digit ids (no SPARQL injection)", () => {
    const q = photosQuery(["123", '1" } DELETE { ?s ?p ?o', "456"]);
    expect(q).toContain('"123" "456"');
    expect(q).not.toContain("DELETE");
  });

  it("isFreeLicense accepts only free licences", () => {
    for (const ok of ["CC0", "CC BY-SA 4.0", "CC BY 2.0", "CC BY-SA 3.0 nl", "Public domain"]) {
      expect(isFreeLicense(ok)).toBe(true);
    }
    for (const no of ["CC BY-NC 2.0", "CC BY-ND 4.0", "Fair use", "", null]) {
      expect(isFreeLicense(no)).toBe(false);
    }
  });

  it("plainText strips markup and decodes entities", () => {
    expect(plainText('<a href="//x" onclick="evil()">Rick &amp; Co</a><script>x</script>')).toBe(
      "Rick & Cox",
    );
  });

  it("safeUrl allows https on listed hosts only", () => {
    expect(safeUrl("//upload.wikimedia.org/a.jpg", ["wikimedia.org"])).toBe(
      "https://upload.wikimedia.org/a.jpg",
    );
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("http://upload.wikimedia.org/a.jpg", ["wikimedia.org"])).toBeNull();
    expect(safeUrl("https://evil-wikimedia.org/a.jpg", ["wikimedia.org"])).toBeNull();
  });
});

describe("run", () => {
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  function setup() {
    const outDir = mkdtempSync(join(tmpdir(), "atlas-photos-"));
    dirs.push(outDir);
    const db = initSchema(getDb(":memory:"));
    const add = db.prepare(
      "INSERT INTO players (id, name, transfermarkt_id, eligibility_status) VALUES (?, ?, ?, 'eligible')",
    );
    add.run(1, "Free", "11");
    add.run(2, "NonFree", "22");
    add.run(3, "None", "33");
    return { db, outDir };
  }
  const info = (license) => ({
    thumbUrl: "https://upload.wikimedia.org/t.jpg",
    pageUrl: "https://commons.wikimedia.org/wiki/File:X.jpg",
    artist: "Someone",
    license,
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
  });
  const fakeClient = (overrides = {}) => ({
    photos: vi.fn(
      async () =>
        new Map([
          ["11", "File:Free.jpg"],
          ["22", "File:NonFree.jpg"],
        ]),
    ),
    imageInfo: vi.fn(
      async () =>
        new Map([
          ["File:Free.jpg", info("CC BY-SA 4.0")],
          ["File:NonFree.jpg", info("CC BY-NC 2.0")],
        ]),
    ),
    download: vi.fn(async () => ({ bytes: Buffer.from("jpg"), ext: "jpg" })),
    ...overrides,
  });
  const row = (db, id) => db.prepare("SELECT * FROM player_photos WHERE player_id = ?").get(id);

  it("downloads free photos with attribution and records the rest as checked", async () => {
    const { db, outDir } = setup();
    const counts = await run({ db, client: fakeClient(), outDir });
    expect(counts).toMatchObject({ checked: 3, withPhoto: 1, downloaded: 1, notFree: 1 });
    expect(row(db, 1)).toMatchObject({ file: "1.jpg", artist: "Someone", license: "CC BY-SA 4.0" });
    expect(existsSync(join(outDir, "1.jpg"))).toBe(true);
    expect(row(db, 2).file).toBeNull(); // non-free licence: never downloaded
    expect(row(db, 3).file).toBeNull();
  });

  it("is incremental: nothing due within 30 days; unchanged photos aren't re-downloaded", async () => {
    const { db, outDir } = setup();
    await run({ db, client: fakeClient(), outDir });
    const again = fakeClient();
    expect((await run({ db, client: again, outDir })).checked).toBe(0);
    await run({ db, client: again, outDir, force: true });
    expect(again.download).not.toHaveBeenCalled(); // same title, file present
  });

  it("removes a photo that is gone from Wikidata", async () => {
    const { db, outDir } = setup();
    await run({ db, client: fakeClient(), outDir });
    writeFileSync(join(outDir, "1.jpg"), "jpg");
    await run({ db, client: fakeClient({ photos: async () => new Map() }), outDir, force: true });
    expect(row(db, 1).file).toBeNull();
    expect(existsSync(join(outDir, "1.jpg"))).toBe(false);
  });

  it("stops on a refusal and keeps nothing half-written", async () => {
    const { db, outDir } = setup();
    const client = fakeClient({
      photos: async () => {
        throw new WikimediaStopError("Wikimedia refused us (429)");
      },
    });
    expect((await run({ db, client, outDir })).stopped).toBe("blocked");
    expect(row(db, 1)).toBeUndefined();
  });
});
