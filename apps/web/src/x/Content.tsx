import {
  xPostUrl,
  type XBlock,
  type XContent,
  type XPart,
  type XPost,
  type XThread,
} from "@url-keep/shared";
import { ArrowUpRight, Bookmark, ChevronDown, ImageOff, Play, Plus } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Dialog, formatDate } from "../ui";
import { XMark } from "./library";

const external = { target: "_blank", rel: "noopener noreferrer" };
type Images = XThread["images"];
type Photo = XContent["media"][number];

export function XOutbound() {
  return (
    <span className="x-outbound" role="img" aria-label="View on X" title="View on X">
      <XMark size={17} aria-hidden="true" />
      <ArrowUpRight size={15} aria-hidden="true" />
    </span>
  );
}

function TextParts({ parts }: { parts: XPart[] }) {
  return parts.map((part, index) => {
    let node: ReactNode = part.text;
    if (part.code) node = <code>{node}</code>;
    if (part.italic) node = <em>{node}</em>;
    if (part.bold) node = <strong>{node}</strong>;
    if (part.strike) node = <s>{node}</s>;
    return part.href ? (
      <a key={index} href={part.href} {...external}>
        {node}
      </a>
    ) : (
      <Fragment key={index}>{node}</Fragment>
    );
  });
}

function Picture({
  photo,
  images,
  sensitive,
  href,
}: {
  photo: Photo;
  images: Images;
  sensitive: boolean;
  href: string;
}) {
  const [revealed, reveal] = useState(!sensitive);
  const [open, expand] = useState(false);
  const src = images[photo.url];
  if (!revealed)
    return (
      <button className="x-placeholder" type="button" onClick={() => reveal(true)}>
        Show sensitive media
      </button>
    );
  if (!src)
    return (
      <a className="x-placeholder" href={href} {...external}>
        <ImageOff size={16} aria-hidden="true" /> {photo.alt || "Image not downloaded"} <XOutbound />
      </a>
    );
  const image = (
    <img src={src} alt={photo.alt} loading="lazy" width={photo.width} height={photo.height} />
  );
  return (
    <figure className="x-picture">
      {photo.video ? (
        <a className="x-video" href={href} {...external}>
          {image}
          <span>
            <Play size={14} /> Play on X
          </span>
        </a>
      ) : (
        <button type="button" onClick={() => expand(true)} aria-label={photo.alt || "Enlarge image"}>
          {image}
        </button>
      )}
      {open && (
        <Dialog title="Image" className="x-lightbox" onClose={() => expand(false)}>
          <img src={src} alt={photo.alt} />
          {photo.alt && <p>{photo.alt}</p>}
        </Dialog>
      )}
    </figure>
  );
}

export function blockId(id: string, index: number) {
  return `section-${id}-${index}`;
}

export function ArticleBlocks({ post, images }: { post: XContent; images: Images }) {
  const blocks = post.blocks ?? [];
  const nodes: ReactNode[] = [];
  const text = (block: XBlock) => <TextParts parts={block.parts} />;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const key = blockId(post.id, i);
    const margin = b.depth ? { marginInlineStart: b.depth * 1.15 + "em" } : undefined;
    switch (b.kind) {
      case "heading":
        nodes.push(
          <h2 tabIndex={-1} id={key} key={key}>
            {text(b)}
          </h2>,
        );
        break;
      case "subheading":
        nodes.push(
          <h3 tabIndex={-1} id={key} key={key}>
            {text(b)}
          </h3>,
        );
        break;
      case "quote":
        nodes.push(<blockquote key={key}>{text(b)}</blockquote>);
        break;
      case "divider":
        nodes.push(<hr key={key} />);
        break;
      case "code": {
        const lines = [b.parts.map((p) => p.text).join("")];
        while (blocks[i + 1]?.kind === "code") lines.push(blocks[++i].parts.map((p) => p.text).join(""));
        nodes.push(
          <pre key={key}>
            <code>{lines.join("\n")}</code>
          </pre>,
        );
        break;
      }
      case "number":
      case "list": {
        const items = [b];
        while (blocks[i + 1]?.kind === b.kind && blocks[i + 1].depth === b.depth)
          items.push(blocks[++i]);
        const list = items.map((entry, index) => <li key={index}>{text(entry)}</li>);
        nodes.push(
          b.kind === "list" ? (
            <ul key={key} style={margin}>
              {list}
            </ul>
          ) : (
            <ol start={b.number} key={key} style={margin}>
              {list}
            </ol>
          ),
        );
        break;
      }
      case "media":
        if (b.image)
          nodes.push(
            <Picture
              key={key}
              photo={b.image}
              images={images}
              sensitive={post.sensitive}
              href={xPostUrl(post)}
            />,
          );
        break;
      case "embed":
        nodes.push(
          <a key={key} href={b.parts[0]?.href || xPostUrl(post)} {...external}>
            {b.parts[0]?.href ? "Embedded post" : "Attachment"} <XOutbound />
          </a>,
        );
        break;
      default:
        nodes.push(
          <p key={key} style={margin} dir="auto">
            {text(b)}
          </p>,
        );
    }
  }
  return <div className="x-blocks">{nodes}</div>;
}

function Attribution({ post, images }: { post: XContent; images: Images }) {
  const avatar = post.avatar && images[post.avatar];
  return (
    <>
      {post.reposted_by && (
        <a className="x-byline" {...external} href={"https://x.com/" + post.reposted_by}>
          Reposted by @{post.reposted_by}
        </a>
      )}
      <div className="x-credit">
        <a className="x-author" href={"https://x.com/" + post.handle} {...external}>
          {avatar ? (
            <img width="34" height="34" src={avatar} alt="" />
          ) : (
            <span className="x-initial" aria-hidden="true">
              {post.name.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? post.handle[0]?.toUpperCase()}
            </span>
          )}
          <span>
            <strong dir="auto">{post.name}</strong>
            <span>@{post.handle}</span>
          </span>
        </a>
        <a className="x-source" {...external} href={xPostUrl(post)}>
          {post.published && (
            <time dateTime={post.published} title={new Date(post.published).toLocaleString()}>
              {formatDate(post.published)}
            </time>
          )}
          <XOutbound />
        </a>
      </div>
    </>
  );
}

function Attachments({ post, images }: { post: XContent; images: Images }) {
  return (
    <>
      {post.media.length > 0 && (
        <div className="x-media" data-count={post.media.length}>
          {post.media.map((media) => (
            <Picture
              key={media.url}
              photo={media}
              images={images}
              sensitive={post.sensitive}
              href={xPostUrl(post)}
            />
          ))}
        </div>
      )}
      {post.poll && (
        <div className="x-poll">
          <p>Poll at download</p>
          {post.poll.map((choice, i) => (
            <div key={i}>
              <span>{choice.label}</span>
              <span>{choice.votes.toLocaleString()} votes</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function QuotedPost({ post, images }: { post: XContent; images: Images }) {
  const [expanded, setExpanded] = useState(false);
  const long = post.parts.reduce((n, p) => n + p.text.length, 0) > 280 || !!post.blocks?.length;
  return (
    <aside className="x-quote" aria-label={"Quoted post by @" + post.handle}>
      <Attribution post={post} images={images} />
      {post.headline && <strong>{post.headline}</strong>}
      <div className={long && !expanded ? "x-text x-collapsed" : "x-text"} dir="auto">
        <TextParts parts={post.parts} />
      </div>
      {(!long || expanded) && (
        <>
          <Attachments post={post} images={images} />
          {post.blocks?.length ? <ArticleBlocks post={post} images={images} /> : null}
        </>
      )}
      {long && (
        <button
          type="button"
          className="x-quote-toggle"
          aria-label={expanded ? "Collapse quote" : "Expand quote"}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown size={22} aria-hidden="true" />
        </button>
      )}
    </aside>
  );
}

export function ReadingPost({
  post,
  images,
  index,
  count,
  saved,
  size,
  online,
  single = false,
}: {
  post: XPost;
  images: Images;
  index: number;
  count: number;
  saved: boolean;
  size: string;
  online: boolean;
  single?: boolean;
}) {
  const article = post.parts.find((p) => p.article)?.article;
  const firstRun = post.parts[0];
  const opening =
    !post.headline && !firstRun?.href && firstRun?.text.match(/^([^\n]{2,87}[^.\n。])\n\s*\n/);
  const sections = opening
    ? [{ text: firstRun.text.slice(opening[0].length) }, ...post.parts.slice(1)]
    : post.parts;
  const title = post.headline || (opening && opening[1]);
  const first = single || index === 0;
  const Title = first ? "h1" : "h2";
  return (
    <article className="x-post" id={"post-" + post.id} tabIndex={-1} data-saved={saved || undefined}>
      {count > 1 && (
        <div className="x-rail">
          <span>{String(index + 1).padStart(2, "0")}</span>
          {saved && (
            <span className="x-pin">
              <Bookmark size={12} fill="currentColor" /> Saved here
            </span>
          )}
        </div>
      )}
      {title ? (
        <Title dir="auto" className="x-headline">
          {title}
        </Title>
      ) : first ? (
        <h1 className="visually-hidden">{single || count === 1 ? "Post" : "Thread"} by @{post.handle}</h1>
      ) : null}
      <Attribution post={post} images={images} />
      <div className={"reader-content reader-content-size-" + size}>
        {sections.length > 0 && (
          <div className="x-text" dir="auto">
            <TextParts parts={sections} />
          </div>
        )}
        <Attachments post={post} images={images} />
        {post.blocks?.length ? <ArticleBlocks post={post} images={images} /> : null}
        {post.preview && (
          <a className="x-notice x-preview" {...external} href={xPostUrl(post)}>
            Only a preview was available. <XOutbound />
          </a>
        )}
        {post.quote && <QuotedPost post={post.quote} images={images} />}
        {post.quote_missing && <p className="x-notice">Quoted post unavailable</p>}
      </div>
      {article && online && (
        <Link className="x-save-article" to="/add" state={{ modal: true, url: article }}>
          <Plus size={15} /> Save linked article · {new URL(article).hostname.replace(/^www\./, "")}
        </Link>
      )}
    </article>
  );
}
