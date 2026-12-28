import { useEffect } from "react";
import { useInRouterContext, useLocation } from "react-router-dom";

import {
  DEFAULT_SOCIAL_IMAGE,
  SOCIAL_IMAGE_PATH,
  currentPublicOrigin,
  isPrivateRoute,
} from "@/lib/seo";

type PageMetaProps = {
  title: string;
  description: string;
  /** Optional absolute URL for an Ovanite-controlled social preview image. */
  image?: string;
  /** Explicitly opt a route out of search indexing. */
  noIndex?: boolean;
  /** Open Graph object type for the route. */
  type?: "website" | "article";
};

function setMeta(
  selector: string,
  attr: "name" | "property",
  key: string,
  content: string,
) {
  let element = document.head.querySelector<HTMLMetaElement>(selector);
  if (!element) {
    element = document.createElement("meta");
    element.setAttribute(attr, key);
    document.head.appendChild(element);
  }
  element.setAttribute("content", content);
}

function removeMeta(selector: string) {
  document.head.querySelector(selector)?.remove();
}

function setCanonical(href: string) {
  let element = document.head.querySelector<HTMLLinkElement>(
    'link[rel="canonical"]',
  );
  if (!element) {
    element = document.createElement("link");
    element.setAttribute("rel", "canonical");
    document.head.appendChild(element);
  }
  element.setAttribute("href", href);
}

function PageMetaInner({
  title,
  description,
  image,
  noIndex = false,
  type = "website",
  pathname,
}: PageMetaProps & { pathname: string }) {
  useEffect(() => {
    const fullTitle = `${title} — Ovanite`;
    const origin = currentPublicOrigin();
    const collapsedPath = `/${pathname.replace(/^\/+/, "")}`;
    const normalizedPath =
      collapsedPath === "/" ? "/" : collapsedPath.replace(/\/+$/, "") || "/";
    const canonical = `${origin}${normalizedPath}`;
    const defaultShareImage = `${origin}${SOCIAL_IMAGE_PATH}`;
    const shareImage = image ?? defaultShareImage;
    const isDefaultImage = shareImage === defaultShareImage;
    const imageAlt = `${fullTitle}: ${description}`;
    const robots =
      noIndex || isPrivateRoute(normalizedPath)
        ? "noindex, nofollow"
        : "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1";

    document.title = fullTitle;
    setCanonical(canonical);

    setMeta('meta[name="description"]', "name", "description", description);
    setMeta('meta[name="robots"]', "name", "robots", robots);
    setMeta('meta[name="author"]', "name", "author", "Ovanite");
    setMeta(
      'meta[name="application-name"]',
      "name",
      "application-name",
      "Ovanite",
    );
    setMeta(
      'meta[property="og:site_name"]',
      "property",
      "og:site_name",
      "Ovanite",
    );
    setMeta('meta[property="og:locale"]', "property", "og:locale", "en_US");
    setMeta('meta[property="og:title"]', "property", "og:title", fullTitle);
    setMeta(
      'meta[property="og:description"]',
      "property",
      "og:description",
      description,
    );
    setMeta('meta[property="og:type"]', "property", "og:type", type);
    setMeta('meta[property="og:url"]', "property", "og:url", canonical);
    setMeta('meta[property="og:image"]', "property", "og:image", shareImage);
    setMeta(
      'meta[property="og:image:alt"]',
      "property",
      "og:image:alt",
      imageAlt,
    );
    if (isDefaultImage) {
      setMeta(
        'meta[property="og:image:type"]',
        "property",
        "og:image:type",
        "image/png",
      );
      setMeta(
        'meta[property="og:image:width"]',
        "property",
        "og:image:width",
        "1200",
      );
      setMeta(
        'meta[property="og:image:height"]',
        "property",
        "og:image:height",
        "630",
      );
    } else {
      removeMeta('meta[property="og:image:type"]');
      removeMeta('meta[property="og:image:width"]');
      removeMeta('meta[property="og:image:height"]');
    }
    setMeta(
      'meta[name="twitter:card"]',
      "name",
      "twitter:card",
      "summary_large_image",
    );
    setMeta('meta[name="twitter:title"]', "name", "twitter:title", fullTitle);
    setMeta(
      'meta[name="twitter:description"]',
      "name",
      "twitter:description",
      description,
    );
    setMeta('meta[name="twitter:image"]', "name", "twitter:image", shareImage);
    setMeta(
      'meta[name="twitter:image:alt"]',
      "name",
      "twitter:image:alt",
      imageAlt,
    );
  }, [title, description, image, noIndex, type, pathname]);

  return null;
}

function PageMetaWithRouter(props: PageMetaProps) {
  const { pathname } = useLocation();
  return <PageMetaInner {...props} pathname={pathname || "/"} />;
}

/**
 * Sets the document title plus description / canonical / Open Graph / Twitter
 * metadata for the active route. Rendered by each page so every public route
 * has unique, crawlable metadata.
 */
export function PageMeta(props: PageMetaProps) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <PageMetaWithRouter {...props} />;
  }
  const fallbackPathname =
    typeof window !== "undefined" ? window.location.pathname || "/" : "/";
  return <PageMetaInner {...props} pathname={fallbackPathname} />;
}

/** Exported for tests and fallbacks that need the default card URL. */
export { DEFAULT_SOCIAL_IMAGE };
