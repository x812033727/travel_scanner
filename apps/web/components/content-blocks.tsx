import { Fragment, type ReactNode } from "react";
import {
  contentBlockLink,
  contentImageSrc,
  licenseUrl,
  type CalloutTone,
  type FaqBlock,
  type ImageCredit,
  type RichContentBlock,
} from "@/lib/content-blocks";
import { siteUrl } from "@/lib/seo";
import { GuideImage } from "@/components/guides/guide-image";
import { GuideCodeBlock, type CodeLabels } from "@/components/guide-code-block";
import { VideoEmbed } from "@/components/guides/video-embed";
import { TermLink, type TermLinkLabels } from "@/components/guides/term-link";
import type { ArticleReference } from "@/lib/guide-series";

/** The words the renderer cannot invent: a credit prefix and one name per callout tone. A
 *  caller that renders only the four shared blocks (the legal pages) passes nothing. */
export type ContentBlockLabels = {
  imageCredit: string;
  /** The toggle over an image's folded long description. Without it the disclosure is named
   *  after the picture (its alt) rather than drawn blank. */
  imageDescription?: string;
  /** Dated news articles offer the locally hosted original for large raster figures. */
  viewOriginalImage?: string;
  tip: string;
  warning: string;
  info: string;
  code?: CodeLabels;
  /** The headings over a summary card and a FAQ section drawn in the body (the admin
   *  preview); the article page places its summary and names its FAQ sections itself. */
  summary?: string;
  faq?: string;
  /** "Step", drawn before a step's number; without it the number stands alone. */
  step?: string;
  pros?: string;
  cons?: string;
  playVideo?: string;
};

/** The width a 1600px-wide diagram is drawn at so its smallest label reaches the reader.
 *  `pack_ingest.MIN_LABEL_PX` is 15, and 15 * 1180/1600 = 11.1 CSS px; below about 11 a
 *  Han or Hangul glyph stops resolving. A diagram authored narrower keeps its own width. */
const DIAGRAM_READABLE_WIDTH = 1180;
const ARTICLE_COLUMN_WIDTH = 728;

const TONE_CLASSES: Record<CalloutTone, string> = {
  tip: "border-[var(--teal)] bg-[color-mix(in_srgb,var(--teal-soft)_52%,var(--surface))]",
  warning: "border-[var(--warning,#b45309)] bg-[color-mix(in_srgb,var(--coral-soft)_52%,var(--surface))]",
  info: "border-[var(--muted)] bg-[var(--surface)]",
};

/** Links back into this site open in the same tab; only genuinely external ones open a new one. */
function sameSite(href: string): boolean {
  try {
    return new URL(href).host === new URL(siteUrl).host;
  } catch {
    return false;
  }
}

/** Credit line with the author linked to the source page and the licence to its deed where one
 *  exists. Shared with the article hero, so the two credits agree. */
export function ImageCreditLine({ credit, prefix }: { credit: ImageCredit; prefix: string }) {
  const source = credit.source_url ? contentBlockLink(credit.source_url) : null;
  const terms = licenseUrl(credit.license);
  return (
    <span>
      {prefix}
      {source ? (
        <a href={source} target="_blank" rel="noopener noreferrer" className="underline">{credit.author}</a>
      ) : credit.author}
      {" ("}
      {terms ? (
        <a href={terms} target="_blank" rel="noopener noreferrer" className="underline">{credit.license}</a>
      ) : credit.license}
      {")"}
    </span>
  );
}

/** The article's answer, as a card: the two to five sentences a reader takes away. `id` is
 *  the article page's, so its speakable selector points here; the preview passes none. */
export function SummaryCard({ items, heading, id, moreLabel }: {
  items: readonly string[]; heading?: string; id?: string; moreLabel?: string;
}) {
  const hasMore = Boolean(moreLabel && items.length > 1);
  return (
    <aside id={id} aria-label={heading} className="app-summary-card rounded-2xl p-4 md:p-5">
      {heading ? <p className="text-[length:var(--text-xs)] font-extrabold uppercase tracking-wider text-[var(--teal-dark)]">{heading}</p> : null}
      <ul className="mt-2.5 list-disc space-y-2 pl-5 marker:text-[var(--teal)]">
        {(hasMore ? items.slice(0, 1) : items).map((item, index) => <li key={index}>{item}</li>)}
      </ul>
      {hasMore ? (
        <details className="mt-1">
          <summary className="min-h-11 w-fit cursor-pointer content-center rounded-sm pr-2 text-sm font-semibold text-[var(--teal-dark)] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2">
            {moreLabel}
          </summary>
          <ul className="list-disc space-y-2 pl-5 marker:text-[var(--teal)]">
            {items.slice(1).map((item, index) => <li key={index}>{item}</li>)}
          </ul>
        </details>
      ) : null}
    </aside>
  );
}

/** Questions readers ask, each answered in place. A native disclosure per question: the
 *  answers are in the HTML for a crawler and a reader without JavaScript, folded for one
 *  scanning the list. */
export function FaqSection({ items, heading, id }: { items: readonly { question: string; answer: string }[]; heading?: string; id?: string }) {
  return (
    <section id={id} aria-label={heading} className="border-t border-[var(--line)] pt-6">
      {heading ? <h2 className="text-xl font-bold tracking-tight">{heading}</h2> : null}
      <div className="mt-3 divide-y divide-[var(--line)] rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 shadow-[var(--shadow-sm)]">
        {items.map((item, index) => (
          <details key={index} className="group py-2.5">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 font-semibold text-[var(--ink)] transition-colors hover:text-[var(--teal)] after:shrink-0 after:font-mono after:text-base after:text-[var(--muted)] after:content-['+'] group-open:after:content-['−'] [&::-webkit-details-marker]:hidden">{item.question}</summary>
            <p className="mt-1 pb-2 whitespace-pre-wrap leading-7 text-[var(--muted)]">{item.answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

/**
 * One renderer for every structured body on the site. The admin preview and the public page
 * both draw through this, which is the only reason a preview can be trusted to match what a
 * reader will actually see.
 *
 * `headingStart` numbers the level-2 headings (`section-1`, `section-2`, ...) so an article's
 * table of contents can point at them; a caller that renders the body in slices passes each
 * slice the count that precedes it, and `subsectionStart` the level-3 headings earlier slices
 * already drew in the section still open. Left out, headings carry no ids, which is what the
 * legal pages want.
 */
export function ContentBlocks({
  blocks, labels, headingStart, subsectionStart = 0, articleLinks = [], locale = "en", termLabels, renderFaq, constrainDiagrams = false, newsReading = false,
}: {
  blocks: readonly RichContentBlock[];
  labels?: ContentBlockLabels;
  headingStart?: number;
  subsectionStart?: number;
  articleLinks?: readonly ArticleReference[];
  locale?: string;
  /** The words of the definition card under a term link; without them a term is a plain link. */
  termLabels?: TermLinkLabels;
  /** The article keeps FAQ answers beside their authored heading and gives them stable ids.
   *  Without this callback the shared/admin preview retains its own labelled FAQ section. */
  renderFaq?: (block: FaqBlock, index: number) => ReactNode;
  /** Keeps wide SVG diagrams inside their own horizontal scroller when an article sits in an
   *  elevated reading sheet or beside a desktop sticky navigation rail. */
  constrainDiagrams?: boolean;
  newsReading?: boolean;
}) {
  // Heading ids are decided in one pass before rendering: level-2 headings continue the
  // sequence the caller started, and level-3 headings count within their section
  // (`section-3-2`) so a citation can point at a sub-answer, continuing any count an earlier
  // slice of the same section started.
  const headingIds = new Map<number, string>();
  if (headingStart !== undefined) {
    let section = headingStart;
    let subsection = subsectionStart;
    blocks.forEach((block, index) => {
      if (block.type !== "heading") return;
      if (block.level === 3) {
        headingIds.set(index, `section-${section}-${++subsection}`);
      } else {
        subsection = 0;
        headingIds.set(index, `section-${++section}`);
      }
    });
  }
  // Steps count from one after each heading, so an edit can never leave them out of order.
  const stepNumbers = new Map<number, number>();
  let step = 0;
  blocks.forEach((block, index) => {
    if (block.type === "heading") step = 0;
    else if (block.type === "step") stepNumbers.set(index, ++step);
  });
  return <>{blocks.map((block, index) => {
    if (block.type === "step") {
      const number = stepNumbers.get(index) ?? 1;
      return (
        <div key={index} data-step={number} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 pt-3">
          <span className="row-span-2 grid size-9 place-items-center rounded-full bg-[var(--teal)] text-sm font-extrabold text-white" aria-hidden="true">{number}</span>
          <h3 className="pt-1 text-lg font-bold tracking-tight">
            <span className="sr-only">{labels?.step ? `${labels.step} ${number}: ` : `${number}. `}</span>{block.title}
          </h3>
          {block.text?.trim() ? <p className="col-start-2 whitespace-pre-wrap leading-8">{block.text}</p> : null}
        </div>
      );
    }
    if (block.type === "pros_cons") {
      const columns = [
        { key: "pros", mark: "+", heading: labels?.pros, items: block.pros, tone: "border-emerald-600/35 bg-emerald-50/60" },
        { key: "cons", mark: "−", heading: labels?.cons, items: block.cons, tone: "border-rose-600/30 bg-rose-50/60" },
      ];
      return (
        <section key={index} className="grid gap-3">
          {block.title?.trim() ? <h3 className="text-lg font-bold tracking-tight">{block.title}</h3> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            {columns.map((column) => (
              <div key={column.key} data-side={column.key} className={`rounded-2xl border px-4 py-3.5 text-[var(--ink)] ${column.tone}`}>
                {column.heading ? <p className="mb-1.5 text-sm font-bold">{column.heading}</p> : null}
                <ul className="grid gap-1.5 leading-7">
                  {column.items.map((item, i) => (
                    <li key={i} className="grid grid-cols-[1rem_minmax(0,1fr)] gap-1.5"><span aria-hidden="true" className="font-bold">{column.mark}</span><span>{item}</span></li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      );
    }
    if (block.type === "video") {
      return <VideoEmbed key={index} videoId={block.video_id} title={block.title} caption={block.caption} playLabel={labels?.playVideo} />;
    }
    if (block.type === "code") return <GuideCodeBlock key={index} block={block} labels={labels?.code} />;
    if (block.type === "rich_paragraph") return <p key={index} className="whitespace-pre-wrap leading-8">{block.inlines.map((node, i) => {
      if (node.type === "code") return <code key={i} className="rounded-md border border-[var(--line)] bg-[var(--surface-tint)] px-1.5 py-0.5 font-mono text-[0.92em]">{node.text}</code>;
      if (node.type === "article") {
        const target = articleLinks.find(ref => ref.slug === node.slug && ref.kind === node.kind);
        if (!target) return <span key={i}>{node.text}</span>;
        const path = target.kind === "life" ? `/life/${target.slug}` : `/guides/${target.kind}/${target.slug}`;
        const href = `/${locale}${path}`;
        // A target with a published description gets the definition card; one without (an
        // older API, a catalogue reference) stays the plain link it always was.
        if (target.description && termLabels) {
          return <TermLink key={i} href={href} text={node.text} title={target.title} description={target.description} labels={termLabels} />;
        }
        return <a key={i} href={href} className="text-[var(--teal)] underline underline-offset-4">{node.text}</a>;
      }
      if (node.type === "link") {
        const href = contentBlockLink(node.url);
        if (!href) return <span key={i}>{node.text}</span>;
        const external = !sameSite(href);
        const parsed = new URL(href);
        const targetHref = external ? href : parsed.pathname + parsed.search + parsed.hash;
        return <a key={i} href={targetHref} target={external ? "_blank" : undefined} rel={external ? "noopener noreferrer" : undefined} className="text-[var(--teal)] underline underline-offset-4">{node.text}</a>;
      }
      return <span key={i}>{node.text}</span>;
    })}</p>;
    if (block.type === "heading") {
      const id = headingIds.get(index);
      if (block.level === 3) return <h3 key={index} id={id} className="scroll-mt-24 pt-3 text-lg font-bold tracking-tight">{block.text}</h3>;
      return <h2 key={index} id={id} className="article-h2 scroll-mt-24 pt-6 text-xl font-extrabold tracking-tight sm:text-2xl">{block.text}</h2>;
    }
    if (block.type === "paragraph") return <p key={index} className="whitespace-pre-wrap leading-8">{block.text}</p>;
    if (block.type === "summary") return <SummaryCard key={index} items={block.items} heading={labels?.summary} />;
    if (block.type === "faq") return renderFaq
      ? <Fragment key={index}>{renderFaq(block, index)}</Fragment>
      : <FaqSection key={index} items={block.items} heading={labels?.faq} />;
    if (block.type === "list") {
      const List = block.ordered ? "ol" : "ul";
      return <List key={index} className={`space-y-2 pl-6 leading-8 ${block.ordered ? "list-decimal" : "list-disc"}`}>{block.items.map((text, i) => <li key={i}>{text}</li>)}</List>;
    }
    if (block.type === "image") {
      const src = contentImageSrc(block.src);
      if (!src) return null;
      const caption = block.caption?.trim() ?? "";
      // A diagram's long description (its `<desc>`: the fares, times and labels it draws) goes
      // under the caption as a native disclosure, folded. The text is in the HTML for a
      // crawler and a screen reader while first paint stays what it was. Text only: the SVG
      // itself is never inlined, because `contentImageSrc` vets the path, not the file.
      const description = block.description?.trim() ?? "";
      // A diagram is drawn on a 1600x900 canvas, but the article column tops out at 728px at
      // every viewport, so the 15px floor `pack_ingest` enforces reaches the reader at 6.8px
      // on a laptop and 3.1px on a phone. Fitting it to the column is what makes it
      // decorative. Give it its own scroller and a width where that floor clears 11px; a
      // photograph keeps fitting the column, because its detail does not live in 15px text.
      const diagram = src.endsWith(".svg");
      const originalLabel = !diagram && block.width > ARTICLE_COLUMN_WIDTH ? labels?.viewOriginalImage : undefined;
      const image = (
        <GuideImage
          src={src} alt={block.alt} width={block.width} height={block.height}
          loading="lazy" decoding="async"
          className={diagram ? "h-auto rounded-2xl" : "h-auto w-full rounded-2xl"}
          // `maxWidth` rides with the width rather than sitting in a class: Tailwind's
          // preflight caps every image at 100% of its box, and a utility that only this
          // branch uses is one dead-code pass away from never reaching the stylesheet.
          style={diagram
            ? { width: Math.min(block.width ?? DIAGRAM_READABLE_WIDTH, DIAGRAM_READABLE_WIDTH), maxWidth: "none" }
            : undefined}
        />
      );
      return (
        <figure key={index} className="my-2">
          {diagram ? (
            // `tabIndex` so the box can be scrolled from the keyboard: it holds no focusable
            // child, and only Firefox focuses a scroll container on its own. It carries no
            // `aria-label`; the image inside already has the alt, and naming the group would
            // read it out twice.
            //
            // `-mx-5 px-5` cancels the article's own gutter (`main` is `px-5`, 20px at every
            // breakpoint) and puts it back inside the scroller. The window into the diagram
            // is then the full 375px of a phone rather than 335, which is what lets a column
            // of the common three-up decoder -- 490 canvas px, 361 on screen -- be seen whole;
            // at 335 none of its three columns ever was. The padding keeps the diagram's left
            // edge lined up with the text at rest, and the right edge running off the screen
            // is the cue that there is more. No `100vw`: it counts the scrollbar and would
            // give the page the sideways scroll this is meant to avoid.
            //
            // From `xl` the window stops being the constraint. `main` is `max-w-3xl` with
            // `px-5`, so the column the figure sits in is 768 - 40 = 728px, and
            // (1180 - 728) / 2 = 226px a side opens the box to the diagram's full width. The
            // gutter inside it goes with it: nothing overflows, so there is nothing to
            // scroll. 1280px is the narrowest breakpoint where that margin is certainly
            // free -- even with a classic 15px scrollbar the page has 268px a side to give
            // and only 226 is taken.
            // The gutter comes back on the left only. That one lines the diagram up with the
            // text before any scrolling; a matching one on the right earns nothing and costs
            // the end of the scroll, which stopped on 20px of blank with the last column's
            // leading edge pushed out of frame.
            <div
              tabIndex={0}
              role="group"
              className={constrainDiagrams
                ? "-mx-4 overflow-x-auto pl-4 sm:mx-0 sm:pl-0"
                : "-mx-5 overflow-x-auto pl-5 xl:-mx-[226px] xl:pl-0"}
            >
              {image}
            </div>
          ) : image}
          {caption || block.credit || originalLabel ? (
            <figcaption className="mt-2 text-sm leading-6 text-[var(--muted)]">
              {caption}
              {caption && block.credit ? " · " : null}
              {block.credit ? <ImageCreditLine credit={block.credit} prefix={labels?.imageCredit ?? ""} /> : null}
              {originalLabel ? (
                <a
                  href={src}
                  aria-label={block.alt ? `${originalLabel} · ${block.alt}` : undefined}
                  className="flex min-h-11 w-fit items-center rounded-sm font-semibold text-[var(--teal-dark)] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  {originalLabel}
                </a>
              ) : null}
            </figcaption>
          ) : null}
          {description ? (
            <details className="text-sm leading-6 text-[var(--muted)]">
              <summary className="cursor-pointer py-2.5 font-semibold">{labels?.imageDescription ?? block.alt}</summary>
              <p className="whitespace-pre-wrap pb-2">{description}</p>
            </details>
          ) : null}
        </figure>
      );
    }
    if (block.type === "table") {
      const caption = block.caption?.trim() ?? "";
      const wideNewsTable = newsReading && block.header.length >= 3;
      const scrollLabel = wideNewsTable ? caption || block.header.filter(Boolean).join(" · ") : undefined;
      return (
        <div
          key={index}
          data-news-table={newsReading ? block.header.length : undefined}
          tabIndex={wideNewsTable ? 0 : undefined}
          role={scrollLabel ? "region" : undefined}
          aria-label={scrollLabel}
          className="overflow-x-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-[var(--shadow-sm)]"
        >
          <table className="w-full border-collapse text-sm [overflow-wrap:normal]">
            {caption ? (
              <caption className="caption-bottom border-t border-[var(--line)] px-4 py-2.5 text-left text-[length:var(--text-xs)] text-[var(--muted)]">
                {newsReading ? <span>{caption}</span> : caption}
              </caption>
            ) : null}
            <thead className="bg-[var(--surface-tint)]">
              <tr>{block.header.map((cell, i) => <th key={i} scope="col" className="min-w-28 border-b-2 border-[var(--line)] px-4 py-3 text-left font-bold text-[var(--ink)]">{cell}</th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className="transition-colors even:bg-[var(--paper)]/45 hover:bg-[var(--teal-soft)]/30">{row.map((cell, c) => <td key={c} className="min-w-28 border-b border-[var(--line)] px-4 py-3 align-top leading-6">{cell}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    if (block.type === "callout") {
      const title = block.title?.trim() ?? "";
      const tone = labels?.[block.tone] ?? "";
      const heading = [tone, title].filter(Boolean).join(" · ");
      return (
        <aside key={index} role="note" className={`rounded-2xl border border-l-4 px-4 py-3.5 leading-7 shadow-[var(--shadow-sm)] ${TONE_CLASSES[block.tone]}`}>
          {heading ? <p className="mb-1 text-sm font-bold text-[var(--ink)]">{heading}</p> : null}
          <p className="whitespace-pre-wrap">{block.text}</p>
        </aside>
      );
    }
    // Only a link block is drawn as a link. Anything the renderer does not know -- a partner
    // link that escaped `splitGuideBlocks`, a block from a newer API -- draws nothing rather
    // than falling through here and putting its URL on the page unqualified.
    if (block.type !== "link") return null;
    const href = contentBlockLink(block.url);
    if (!href) return null;
    const external = !href.startsWith("mailto:") && !sameSite(href);
    return (
      <p key={index}>
        <a
          href={href}
          target={external ? "_blank" : undefined}
          rel={external ? "noopener noreferrer" : undefined}
          className="inline-flex min-h-11 items-center rounded-full border border-[var(--teal)]/40 bg-[var(--teal-soft)]/45 px-4 py-1.5 text-sm font-semibold text-[var(--teal-dark)] transition-colors hover:border-[var(--teal)] hover:bg-[var(--teal-soft)]"
        >
          {block.text}
        </a>
      </p>
    );
  })}</>;
}
