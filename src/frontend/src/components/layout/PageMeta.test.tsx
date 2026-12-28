import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PageMeta } from "@/components/layout/PageMeta";

function metaContent(selector: string): string | null {
  return (
    document.head
      .querySelector<HTMLMetaElement>(selector)
      ?.getAttribute("content") ?? null
  );
}

afterEach(() => {
  cleanup();
  for (const element of document.head.querySelectorAll(
    'meta[property="og:image"], meta[property="og:image:alt"], meta[property="og:image:type"], meta[property="og:image:width"], meta[property="og:image:height"], meta[name="twitter:image"], meta[name="twitter:image:alt"], meta[name="twitter:card"], meta[name="twitter:title"], meta[name="twitter:description"], meta[name="robots"], meta[name="description"], meta[name="author"], meta[name="application-name"], meta[property="og:site_name"], meta[property="og:locale"], meta[property="og:title"], meta[property="og:description"], meta[property="og:type"], meta[property="og:url"], link[rel="canonical"]',
  )) {
    element.remove();
  }
});

describe("PageMeta", () => {
  it("sets a unique document title and description for the route", () => {
    render(<PageMeta title="Products" description="Explore our products." />);

    expect(document.title).toBe("Products — Ovanite");
    expect(metaContent('meta[name="description"]')).toBe(
      "Explore our products.",
    );
  });

  it("uses the default first-party share image and canonical URL", () => {
    render(<PageMeta title="About" description="About Ovanite." />);

    expect(metaContent('meta[property="og:title"]')).toBe("About — Ovanite");
    expect(metaContent('meta[property="og:description"]')).toBe(
      "About Ovanite.",
    );
    expect(metaContent('meta[property="og:image"]')).toBe(
      "https://ovanite.vercel.app/assets/images/ovanite-social.png",
    );
    expect(metaContent('meta[property="og:image:alt"]')).toBe(
      "About — Ovanite: About Ovanite.",
    );
    expect(metaContent('meta[property="og:image:width"]')).toBe("1200");
    expect(metaContent('meta[property="og:image:height"]')).toBe("630");
    expect(metaContent('meta[name="twitter:image"]')).toBe(
      "https://ovanite.vercel.app/assets/images/ovanite-social.png",
    );
    expect(metaContent('meta[name="twitter:card"]')).toBe(
      "summary_large_image",
    );
    expect(
      document.head
        .querySelector('link[rel="canonical"]')
        ?.getAttribute("href"),
    ).toBe("https://ovanite.vercel.app/");
    expect(metaContent('meta[property="og:url"]')).toBe(
      "https://ovanite.vercel.app/",
    );
    expect(metaContent('meta[name="robots"]')).toContain("index, follow");
    expect(metaContent('meta[property="og:site_name"]')).toBe("Ovanite");
  });

  it("supports an explicit no-index route", () => {
    render(<PageMeta title="Missing" description="Not found." noIndex />);

    expect(metaContent('meta[name="robots"]')).toBe("noindex, nofollow");
  });

  it("sets an explicitly supplied social image without hardcoding default dimensions", () => {
    render(
      <PageMeta
        title="About"
        description="About Ovanite."
        image="https://ovanite.vercel.app/assets/images/custom-social.png"
      />,
    );

    expect(metaContent('meta[property="og:image"]')).toBe(
      "https://ovanite.vercel.app/assets/images/custom-social.png",
    );
    expect(metaContent('meta[property="og:image:alt"]')).toBe(
      "About — Ovanite: About Ovanite.",
    );
    expect(metaContent('meta[property="og:image:type"]')).toBeNull();
    expect(metaContent('meta[property="og:image:width"]')).toBeNull();
    expect(metaContent('meta[property="og:image:height"]')).toBeNull();
    expect(metaContent('meta[name="twitter:image"]')).toBe(
      "https://ovanite.vercel.app/assets/images/custom-social.png",
    );
    expect(metaContent('meta[name="twitter:card"]')).toBe(
      "summary_large_image",
    );
  });

  it("restores the default share image when the next route has no explicit image", () => {
    const { rerender } = render(
      <PageMeta
        title="About"
        description="About Ovanite."
        image="https://ovanite.vercel.app/assets/images/custom-social.png"
      />,
    );
    expect(metaContent('meta[property="og:image"]')).toBe(
      "https://ovanite.vercel.app/assets/images/custom-social.png",
    );

    rerender(
      <PageMeta title="Contact" description="Contact intake is closed." />,
    );

    expect(metaContent('meta[property="og:image"]')).toBe(
      "https://ovanite.vercel.app/assets/images/ovanite-social.png",
    );
    expect(metaContent('meta[property="og:image:width"]')).toBe("1200");
    expect(metaContent('meta[name="twitter:image"]')).toBe(
      "https://ovanite.vercel.app/assets/images/ovanite-social.png",
    );
  });

  it("updates the title when the route changes", () => {
    const { rerender } = render(
      <PageMeta title="Products" description="Explore our products." />,
    );
    expect(document.title).toBe("Products — Ovanite");

    rerender(<PageMeta title="Contact" description="Get in touch." />);

    expect(document.title).toBe("Contact — Ovanite");
    expect(metaContent('meta[name="description"]')).toBe("Get in touch.");
  });
});
