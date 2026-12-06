import { describe, expect, it } from "vitest";
import {
  formatAssetBytes,
  getSafeDisplayPath,
  getPreviewKind,
} from "./AssetInventoryPanel";

describe("formatAssetBytes", () => {
  it("formats bytes under 1024", () => {
    expect(formatAssetBytes(0)).toBe("0 B");
    expect(formatAssetBytes(512)).toBe("512 B");
    expect(formatAssetBytes(1023)).toBe("1023 B");
  });

  it("formats KiB", () => {
    expect(formatAssetBytes(1024)).toBe("1.0 KiB");
    expect(formatAssetBytes(1536)).toBe("1.5 KiB");
  });

  it("formats MiB", () => {
    expect(formatAssetBytes(1048576)).toBe("1.0 MiB");
  });

  it("formats GiB", () => {
    expect(formatAssetBytes(1073741824)).toBe("1.0 GiB");
  });
});

describe("getSafeDisplayPath", () => {
  it("returns pathname from valid URL", () => {
    expect(getSafeDisplayPath("https://example.com/assets/image.png")).toBe(
      "/assets/image.png"
    );
    expect(getSafeDisplayPath("https://example.com/")).toBe("/");
  });

  it("returns null for invalid URL", () => {
    expect(getSafeDisplayPath("not-a-url")).toBeNull();
    expect(getSafeDisplayPath("")).toBeNull();
  });
});

describe("getPreviewKind", () => {
  const baseAsset = {
    downloadStatus: "downloaded" as const,
    mimeType: "",
  } as any;

  it("returns image for supported image MIME types", () => {
    expect(getPreviewKind({ ...baseAsset, mimeType: "image/png" })).toBe(
      "image"
    );
    expect(getPreviewKind({ ...baseAsset, mimeType: "image/svg+xml" })).toBe(
      "image"
    );
    expect(getPreviewKind({ ...baseAsset, mimeType: "image/webp" })).toBe(
      "image"
    );
  });

  it("returns audio for supported audio MIME types", () => {
    expect(getPreviewKind({ ...baseAsset, mimeType: "audio/mpeg" })).toBe(
      "audio"
    );
    expect(getPreviewKind({ ...baseAsset, mimeType: "audio/wav" })).toBe(
      "audio"
    );
  });

  it("returns video for supported video MIME types", () => {
    expect(getPreviewKind({ ...baseAsset, mimeType: "video/mp4" })).toBe(
      "video"
    );
    expect(getPreviewKind({ ...baseAsset, mimeType: "video/webm" })).toBe(
      "video"
    );
  });

  it("returns null for unsupported or not downloaded assets", () => {
    expect(getPreviewKind({ ...baseAsset, mimeType: "text/html" })).toBeNull();
    expect(getPreviewKind({ ...baseAsset, mimeType: "application/javascript" })).toBeNull();
    expect(getPreviewKind({ ...baseAsset, downloadStatus: "failed", mimeType: "image/png" })).toBeNull();
  });
});