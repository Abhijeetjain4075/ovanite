import { Breadcrumbs } from "@/components/layout/Breadcrumbs";
import { Container } from "@/components/layout/Container";
import { PageMeta } from "@/components/layout/PageMeta";
import { useSiteContent } from "@/hooks/useSiteContent";
import { isCareersOpen } from "@/lib/careers";
import { isIntakeOpen } from "@/lib/intake";
import { intakeApiOrigin } from "@/lib/runtimeConfigStore";
import { resolveSiteCopy } from "@/lib/siteCopy";

function buildIntakePrivacyParagraphs(origin: string | null): string[] {
  const hostNote = origin
    ? ` Requests are sent to the configured intake endpoint (${origin}).`
    : "";
  return [
    "Participant submissions, contact messages and waitlist registrations are stored so Ovanite can review them and reply. A record contains only what you type into the form: your name, your email address, and the details you choose to provide.",
    "Submissions are kept while they are under review and for up to 12 months afterwards, then deleted. They are not sold, shared for advertising, or used to profile you. You can ask for a submission to be deleted at any time through the contact page.",
    "If you attach files, such as a zip of your source code, they are stored with your submission under a generated name, are never unpacked, never run, and never published or served to anyone but the reviewer handling your submission. Attachments are deleted together with the submission, and a submission without attachments is unaffected.",
    `The submission service stores a salted digest of your network address instead of the address itself, and uses it only to limit abusive traffic.${hostNote}`,
  ];
}

const CAREERS_PRIVACY_PARAGRAPHS = [
  "Careers applications are collected to evaluate candidates for published roles, administer assessments, and communicate status updates. Records include your contact details, links, written project explanations, optional compensation expectation, availability, consent timestamp, and any uploaded resume or evidence files.",
  "Recruitment records and attachments are retained only for the active hiring process and up to 12 months afterwards unless you ask for earlier deletion or a longer period is required by law. You can request access, correction, or deletion of your application data at any time through the contact page.",
];

const PROCESSOR_PARAGRAPH =
  "Infrastructure processors delivering and operating this site include Vercel (frontend hosting and edge request logs) and, when intake or careers services are configured, Cloudflare (Workers compute, D1 database storage, and R2 object storage for uploaded files). Each provider processes technical request data under its own terms.";

/**
 * Split a policy body into paragraphs on blank lines, dropping empty entries so
 * stray whitespace never renders an empty `<p>`.
 */
function toParagraphs(body: string): string[] {
  return body
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

export default function Privacy() {
  const { data } = useSiteContent();
  const copy = resolveSiteCopy(data);
  const intakeOpen = isIntakeOpen();
  const careersOpen = isCareersOpen();
  const origin = intakeApiOrigin();

  const paragraphs = [
    ...toParagraphs(copy.privacyBody),
    ...(intakeOpen ? buildIntakePrivacyParagraphs(origin) : []),
    ...(careersOpen ? CAREERS_PRIVACY_PARAGRAPHS : []),
    PROCESSOR_PARAGRAPH,
  ];

  const metaDescription =
    intakeOpen || careersOpen
      ? "How Ovanite collects, stores, retains, and deletes contact, waitlist, participant submission, and careers application data."
      : "Current Ovanite contact, waitlist, and analytics collection status and the conditions before these features are enabled.";

  return (
    <>
      <PageMeta title="Privacy" description={metaDescription} />
      <Breadcrumbs items={[{ label: "Home", to: "/" }, { label: "Privacy" }]} />

      <Container className="py-16 md:py-24">
        <div className="flex items-baseline gap-3 border-t border-border pt-4">
          <span className="font-mono text-xs font-medium tracking-[0.22em] text-primary">
            01
          </span>
          <span className="eyebrow">Legal</span>
        </div>

        <div className="mt-10 min-w-0 max-w-3xl">
          <h1 className="text-balance break-words font-display text-4xl font-bold tracking-tight md:text-5xl">
            Privacy Policy
          </h1>
          <div className="mt-8 space-y-5 text-pretty break-words text-lg leading-relaxed text-muted-foreground">
            {paragraphs.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
        </div>
      </Container>
    </>
  );
}
