import { readdirSync } from "node:fs";
import { join } from "node:path";
import { playerImage, isFreePhoto, initials } from "./avatar.js";

// A SofaScore photo that exists locally, if any were downloaded on this machine.
const localPhotos = (() => {
  try {
    return readdirSync(join(process.cwd(), "web", "public", "players"));
  } catch {
    return [];
  }
})();
const localId = localPhotos[0]?.replace(/\.webp$/, "");

describe("avatar helpers", () => {
  it("initials takes the first two name parts, uppercased", () => {
    expect(initials("Yassir Zabiri")).toBe("YZ");
    expect(initials("Bilal Nadir")).toBe("BN");
    expect(initials("Ronaldinho")).toBe("R");
    expect(initials("")).toBe("");
  });

  it("playerImage returns null without any photo", () => {
    expect(playerImage({ sofascoreId: null })).toBeNull();
    expect(playerImage({ sofascoreId: 0 })).toBeNull();
    expect(playerImage({ sofascoreId: 99999999 })).toBeNull(); // no downloaded file
    expect(playerImage()).toBeNull();
  });

  it("shows no Commons photo while they're switched off (the default)", () => {
    const p = { sofascoreId: 99999999, photoFile: "7.jpg" };
    expect(playerImage(p, { publicBuild: true, freePhotos: false })).toBeNull();
    expect(playerImage(p, { publicBuild: false, freePhotos: false })).toBeNull();
  });

  it("uses the free Commons photo when there's no SofaScore one", () => {
    const url = playerImage(
      { sofascoreId: 99999999, photoFile: "7.jpg" },
      { publicBuild: false, freePhotos: true },
    );
    expect(url).toBe("/photos/7.jpg");
    expect(isFreePhoto(url)).toBe(true);
  });

  it("the public build never references a SofaScore photo", () => {
    const p = { sofascoreId: localId ?? 99999999, photoFile: "7.jpg" };
    expect(playerImage(p, { publicBuild: true, freePhotos: true })).toBe("/photos/7.jpg");
    expect(playerImage({ sofascoreId: p.sofascoreId }, { publicBuild: true })).toBeNull();
  });

  it.runIf(localId)("the local site prefers the SofaScore photo when present", () => {
    const url = playerImage(
      { sofascoreId: localId, photoFile: "7.jpg" },
      { publicBuild: false, freePhotos: true },
    );
    expect(url).toBe(`/players/${localId}.webp`);
    expect(isFreePhoto(url)).toBe(false);
  });
});
