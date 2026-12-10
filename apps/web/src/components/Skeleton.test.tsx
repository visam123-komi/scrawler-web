import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { Skeleton } from "./Skeleton";

describe("Skeleton", () => {
  it("renders a skeleton div when loading", () => {
    const html = renderToString(<Skeleton loading />);
    expect(html).toMatch(/class="skeleton(?:\s[^"]*)?"/);
    expect(html).toContain("aria-busy=\"true\"");
    expect(html).toContain("aria-hidden=\"true\"");
  });

  it("renders children when not loading", () => {
    const html = renderToString(
      <Skeleton loading={false}>
        <span>Loaded content</span>
      </Skeleton>
    );
    expect(html).toContain("Loaded content");
    expect(html).not.toContain("class=\"skeleton\"");
  });

  it("applies custom className", () => {
    const html = renderToString(<Skeleton className="custom-skeleton" />);
    expect(html).toContain("custom-skeleton");
  });
});
