import { ImagePlus } from "lucide-react";
import { useState } from "react";

import { PrimaryButton, SecondaryButton } from "@/components/shared/primitives";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { productImageUrlError } from "@/lib/productImageUrl";
import { safeProductLink } from "@/lib/productLink";
import type { Product, ProductInput } from "@/types/content";

type ProductFormProps = {
  /** Existing product when editing; omit to create. */
  product?: Product;
  onSubmit: (input: ProductInput) => void;
  onCancel: () => void;
  isPending: boolean;
  errorMessage?: string;
};

const MAX_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 1000;
const MAX_URL_LENGTH = 2048;

function parseSortOrder(value: string): bigint {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return 0n;
  return BigInt(trimmed);
}

/**
 * Create/edit form for a product. Independent deployments use public HTTPS
 * image URLs.
 */
export function ProductForm({
  product,
  onSubmit,
  onCancel,
  isPending,
  errorMessage,
}: ProductFormProps) {
  const [name, setName] = useState(product?.name ?? "");
  const [description, setDescription] = useState(product?.description ?? "");
  const [link, setLink] = useState(product?.link ?? "");
  const [imageUrl, setImageUrl] = useState(product?.imageUrl ?? "");
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  const [sortOrder, setSortOrder] = useState(
    product ? String(product.sortOrder) : "0",
  );
  const [submitted, setSubmitted] = useState(false);

  const rawNameError =
    name.trim() === ""
      ? "A product name is required."
      : name.trim().length > MAX_NAME_LENGTH
        ? `Name must be ${MAX_NAME_LENGTH} characters or fewer.`
        : null;
  const rawDescriptionError =
    description.trim() === ""
      ? "A description is required."
      : description.trim().length > MAX_DESCRIPTION_LENGTH
        ? `Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`
        : null;
  const rawLinkError =
    link.trim() !== "" && safeProductLink(link) === null
      ? "Enter a valid HTTPS product link without embedded credentials."
      : null;

  const nameError = submitted ? rawNameError : null;
  const descriptionError = submitted ? rawDescriptionError : null;
  const linkError = submitted || link.trim() !== "" ? rawLinkError : null;
  const imageUrlError = productImageUrlError(imageUrl);
  const normalizedImageUrl = imageUrl.trim();
  const safeImageUrl =
    normalizedImageUrl && !imageUrlError ? normalizedImageUrl : null;
  const showUrlPreview =
    safeImageUrl !== null && failedPreviewUrl !== safeImageUrl;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    if (rawNameError || rawDescriptionError || rawLinkError || imageUrlError) {
      return;
    }
    const normalizedLink = link.trim() ? (safeProductLink(link) ?? "") : "";
    onSubmit({
      name: name.trim(),
      description: description.trim(),
      link: normalizedLink,
      imageUrl: normalizedImageUrl,
      sortOrder: parseSortOrder(sortOrder),
    });
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      data-ocid="admin.product_form"
      className="space-y-6 border border-border bg-card p-6 md:p-8"
    >
      <div>
        <Label htmlFor="product-name" className="mb-2">
          Name
        </Label>
        <Input
          id="product-name"
          maxLength={MAX_NAME_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? "product-name-error" : undefined}
          data-ocid="admin.product.name_input"
          className="h-11 rounded-sm"
        />
        {nameError ? (
          <p
            id="product-name-error"
            role="alert"
            data-ocid="admin.product.name_error"
            className="mt-2 text-sm text-destructive"
          >
            {nameError}
          </p>
        ) : null}
      </div>

      <div>
        <Label htmlFor="product-description" className="mb-2">
          Description
        </Label>
        <Textarea
          id="product-description"
          rows={4}
          maxLength={MAX_DESCRIPTION_LENGTH}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          aria-invalid={descriptionError ? true : undefined}
          aria-describedby={
            descriptionError ? "product-description-error" : undefined
          }
          data-ocid="admin.product.description_textarea"
          className="min-h-28 rounded-sm"
        />
        {descriptionError ? (
          <p
            id="product-description-error"
            role="alert"
            data-ocid="admin.product.description_error"
            className="mt-2 text-sm text-destructive"
          >
            {descriptionError}
          </p>
        ) : null}
      </div>

      <div className="grid gap-6 sm:grid-cols-2">
        <div>
          <Label htmlFor="product-link" className="mb-2">
            Link <span className="text-muted-foreground">(optional)</span>
          </Label>
          <Input
            id="product-link"
            type="url"
            inputMode="url"
            maxLength={MAX_URL_LENGTH}
            placeholder="https://"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            aria-invalid={linkError ? true : undefined}
            aria-describedby={linkError ? "product-link-error" : undefined}
            data-ocid="admin.product.link_input"
            className="h-11 rounded-sm"
          />
          {linkError ? (
            <p
              id="product-link-error"
              role="alert"
              data-ocid="admin.product.link_error"
              className="mt-2 text-sm text-destructive"
            >
              {linkError}
            </p>
          ) : null}
        </div>
        <div>
          <Label htmlFor="product-sort-order" className="mb-2">
            Order
          </Label>
          <Input
            id="product-sort-order"
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={sortOrder}
            onChange={(event) => setSortOrder(event.target.value)}
            data-ocid="admin.product.sort_order_input"
            className="h-11 rounded-sm"
          />
          <p className="mt-2 text-xs text-muted-foreground">
            Lower numbers appear first.
          </p>
        </div>
      </div>

      <div>
        <Label htmlFor="product-image-url" className="mb-2">
          Image URL <span className="text-muted-foreground">(optional)</span>
        </Label>
        <div className="flex items-start gap-4">
          {showUrlPreview ? (
            <img
              src={safeImageUrl ?? undefined}
              alt="Product URL preview"
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setFailedPreviewUrl(safeImageUrl)}
              className="h-16 w-16 rounded-sm border border-border object-cover"
            />
          ) : (
            <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-sm border border-dashed border-border text-muted-foreground">
              <ImagePlus aria-hidden="true" className="h-5 w-5" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <Input
              id="product-image-url"
              type="url"
              inputMode="url"
              maxLength={MAX_URL_LENGTH}
              placeholder="https://cdn.example.com/product-logo.webp"
              value={imageUrl}
              onChange={(event) => {
                setImageUrl(event.target.value);
                setFailedPreviewUrl(null);
              }}
              aria-invalid={imageUrlError ? true : undefined}
              aria-describedby={
                imageUrlError
                  ? "product-image-url-error"
                  : "product-image-url-help"
              }
              data-ocid="admin.product.image_url_input"
              className="h-11 rounded-sm"
            />
            {imageUrlError ? (
              <p
                id="product-image-url-error"
                role="alert"
                data-ocid="admin.product.image_url_error"
                className="mt-2 text-sm text-destructive"
              >
                {imageUrlError}
              </p>
            ) : (
              <p
                id="product-image-url-help"
                className="mt-2 text-xs text-muted-foreground"
              >
                Public HTTPS images load directly in visitors&apos; browsers.
                Ovanite does not upload or proxy URL images. Direct file uploads
                remain disabled until a native storage gateway is verified.
              </p>
            )}
          </div>
        </div>
      </div>

      {errorMessage ? (
        <p
          role="alert"
          data-ocid="admin.product.form_error"
          className="border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          {errorMessage}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-3 border-t border-border pt-6">
        <PrimaryButton
          type="submit"
          disabled={isPending || Boolean(imageUrlError)}
          data-ocid="admin.product.submit_button"
        >
          {isPending ? "Saving…" : product ? "Save changes" : "Create product"}
        </PrimaryButton>
        <SecondaryButton
          type="button"
          onClick={onCancel}
          disabled={isPending}
          data-ocid="admin.product.cancel_button"
        >
          Cancel
        </SecondaryButton>
      </div>
    </form>
  );
}
