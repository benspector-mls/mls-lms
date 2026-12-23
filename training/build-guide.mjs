// Converts FEATURES.md into training/guide.html, the page published for the programs team.
// FEATURES.md is the source. Edit FEATURES.md, run `node training/build-guide.mjs`, then republish
// training/guide.html. Never edit guide.html by hand, because the next run overwrites it.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { marked } from "marked";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "..", "FEATURES.md"), "utf8");

/** The anchor GitHub gives a heading, which is what the links inside FEATURES.md already point at. */
function slug(text) {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z]+;/g, "")
    .replace(/[^a-z0-9 -]/g, "")
    .trim()
    .replace(/ /g, "-");
}

let html = marked.parse(source, { gfm: true });

// The page's own header carries the title, so the document's first heading is dropped.
html = html.replace(/<h1[^>]*>[\s\S]*?<\/h1>/, "");

const sections = [];
// Two headings with one anchor would send a link from the quick reference to the wrong place, so the build stops.
const usedIds = new Set();
html = html.replace(/<h([234])[^>]*>([\s\S]*?)<\/h\1>/g, (_match, level, inner) => {
  const id = slug(inner);
  if (usedIds.has(id)) throw new Error(`Two headings in FEATURES.md share the anchor #${id}. Rename one.`);
  usedIds.add(id);
  const title = inner.replace(/<[^>]+>/g, "");
  if (level === "2") sections.push({ id, title, tasks: [] });
  else if (level === "3" && sections.length > 0) sections[sections.length - 1].tasks.push({ id, title, parts: [] });
  else if (level === "4") {
    const tasks = sections.length > 0 ? sections[sections.length - 1].tasks : [];
    if (tasks.length > 0) tasks[tasks.length - 1].parts.push({ id, title });
  }
  return `<h${level} id="${id}">${inner}</h${level}>`;
});

// A task with sub-headings opens with a list of them, so a reader can jump to the part they came for.
for (const task of sections.flatMap((section) => section.tasks)) {
  if (task.parts.length === 0) continue;
  const links = task.parts.map((part) => `<li><a href="#${part.id}">${part.title}</a></li>`).join("");
  const heading = new RegExp(`(<h3 id="${task.id}">[\\s\\S]*?</h3>)`);
  html = html.replace(heading, `$1<nav class="in-section" aria-label="In this section"><p>In this section</p><ul>${links}</ul></nav>`);
}

// A wide table scrolls inside its own box, so the page itself never scrolls sideways.
html = html.replace(/<table>/g, '<div class="table-wrap"><table>').replace(/<\/table>/g, "</table></div>");

// Links to other files in the repository lead nowhere from the published page, so they become text.
html = html.replace(/<a href="[^"#]+\.md[^"]*">([\s\S]*?)<\/a>/g, "$1");

const contents = sections
  .map((section) => {
    const tasks = section.tasks
      .map((task) => `<li><a href="#${task.id}">${task.title}</a></li>`)
      .join("");
    return `<li><a class="group" href="#${section.id}">${section.title}</a>${tasks ? `<ul>${tasks}</ul>` : ""}</li>`;
  })
  .join("");

const page = `<title>Marcy LMS Guide</title>
<meta name="claude:search" content="A reference guide for staff using the Marcy LMS, the school's learning management system. It explains, section by section, how to set up programs and courses, write and grade assignments, take attendance, read fellows' performance and trends, and run coaching sessions. A long single page with a table of contents, like a product manual or help center.">
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Space+Grotesk:wght@500;600&display=swap">
<style>
  /* Layout: a list of tasks fixed at the left, one readable column of the guide at the right. */
  :root {
    --bg: #f6f8fb;
    --surface: #ffffff;
    --ink: #17202e;
    --muted: #5a6779;
    --line: #dbe1ea;
    --accent: #1f5fbf;
    --accent-soft: #e6eefb;
    --font-display: "Space Grotesk", "Segoe UI", system-ui, sans-serif;
    --font-body: Inter, "Segoe UI", system-ui, sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --bg: #10151d; --surface: #171e29; --ink: #e6ebf2; --muted: #9aa7b8; --line: #2a3443;
      --accent: #7fb0f5; --accent-soft: #1c2a40; color-scheme: dark;
    }
  }
  :root[data-theme="dark"] {
    --bg: #10151d; --surface: #171e29; --ink: #e6ebf2; --muted: #9aa7b8; --line: #2a3443;
    --accent: #7fb0f5; --accent-soft: #1c2a40; color-scheme: dark;
  }
  body { background: var(--bg); color: var(--ink); font-family: var(--font-body); font-size: 16px; line-height: 1.6; }
  .page {
    display: grid; grid-template-columns: 17rem minmax(0, 1fr); gap: 2.5rem; max-width: 76rem; margin: 0 auto;
    padding-block: 2rem 4rem;
    padding-left: max(16px, env(safe-area-inset-left, 0px));
    padding-right: max(16px, env(safe-area-inset-right, 0px));
  }
  nav.contents { position: sticky; top: calc(env(safe-area-inset-top, 0px) + 1rem); align-self: start; max-height: calc(100vh - 2rem); overflow-y: auto; font-size: 0.875rem; }
  nav.contents summary { font-family: var(--font-display); font-weight: 600; cursor: pointer; padding: 0.25rem 0; }
  nav.contents ul { list-style: none; margin: 0; padding: 0; }
  nav.contents > details > ul > li { margin-top: 0.9rem; }
  nav.contents a { display: block; padding: 0.2rem 0.5rem; border-radius: 4px; color: var(--muted); text-decoration: none; }
  nav.contents a.group { color: var(--ink); font-weight: 600; }
  nav.contents a:hover, nav.contents a:focus-visible { background: var(--accent-soft); color: var(--accent); outline: none; }
  main { min-width: 0; max-width: 46rem; }
  header.top h1 { font-family: var(--font-display); font-size: 2.25rem; line-height: 1.15; margin: 0 0 0.5rem; text-wrap: balance; }
  header.top p { color: var(--muted); margin: 0 0 1.5rem; }
  main h2 { font-family: var(--font-display); font-size: 1.6rem; line-height: 1.2; margin: 3rem 0 0.75rem; padding-top: 1.5rem; border-top: 2px solid var(--ink); text-wrap: balance; }
  main h3 { font-family: var(--font-display); font-size: 1.2rem; line-height: 1.3; margin: 2.25rem 0 0.5rem; color: var(--accent); text-wrap: balance; }
  main h4 { font-family: var(--font-display); font-size: 1.05rem; line-height: 1.3; margin: 2rem 0 0.4rem; text-wrap: balance; }
  main h2, main h3, main h4 { scroll-margin-top: calc(env(safe-area-inset-top, 0px) + 1rem); }
  nav.contents a.current { background: var(--accent-soft); color: var(--accent); }
  nav.in-section { margin: 0.75rem 0 1.5rem; padding: 0.75rem 1rem; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); font-size: 0.9rem; }
  nav.in-section p { margin: 0 0 0.35rem; font-weight: 600; color: var(--muted); }
  nav.in-section ul { margin: 0; padding: 0; list-style: none; columns: 2 14rem; column-gap: 1.5rem; }
  nav.in-section li { break-inside: avoid; padding: 0.1rem 0; }
  main details { margin: 1rem 0; padding: 0.5rem 1rem; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); }
  main summary { cursor: pointer; font-weight: 500; color: var(--accent); }
  main details[open] summary { margin-bottom: 0.5rem; }
  main li + li { margin-top: 0.25rem; }
  main p, main li { overflow-wrap: anywhere; }
  main a { color: var(--accent); }
  main hr { border: 0; margin: 0; }
  main code { font-size: 0.9em; background: var(--accent-soft); padding: 0.1em 0.3em; border-radius: 3px; }
  .table-wrap { overflow-x: auto; margin: 1rem 0; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); }
  table { border-collapse: collapse; width: 100%; font-size: 0.9rem; }
  th, td { text-align: left; vertical-align: top; padding: 0.55rem 0.75rem; border-bottom: 1px solid var(--line); min-width: 9rem; }
  th { font-weight: 600; color: var(--muted); }
  tr:last-child td { border-bottom: 0; }
  @media (max-width: 60rem) {
    .page { grid-template-columns: minmax(0, 1fr); gap: 1rem; }
    nav.contents { position: static; max-height: none; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); padding: 0.5rem 0.75rem; }
  }
</style>
<div class="page">
  <nav class="contents" aria-label="Tasks in this guide">
    <details id="contents-list" open>
      <summary>Tasks in this guide</summary>
      <ul>${contents}</ul>
    </details>
  </nav>
  <main>
    <header class="top">
      <h1>Marcy LMS Guide</h1>
      <p>What admins, instructors and fellows can do in the LMS, one task at a time.</p>
    </header>
    ${html}
  </main>
</div>
<script>
  // On a phone the list of tasks starts closed, so the guide itself is the first thing on screen.
  if (window.matchMedia("(max-width: 60rem)").matches) document.getElementById("contents-list").open = false;

  // The sidebar marks the task being read, so a reader deep in a long task can see where they are.
  {
    const contents = document.querySelector("nav.contents");
    const headings = [...document.querySelectorAll("main h2[id], main h3[id]")];
    const linkFor = new Map([...contents.querySelectorAll("a")].map((link) => [link.getAttribute("href").slice(1), link]));
    let current = null;
    const mark = () => {
      let reading = null;
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top > 120) break;
        reading = heading;
      }
      const link = reading ? linkFor.get(reading.id) : null;
      if (link === current) return;
      current?.classList.remove("current");
      current?.removeAttribute("aria-current");
      current = link;
      if (!link) return;
      link.classList.add("current");
      link.setAttribute("aria-current", "location");
      // Scrolling the sidebar itself, rather than calling scrollIntoView, keeps the page where the reader left it.
      const top = link.getBoundingClientRect().top - contents.getBoundingClientRect().top + contents.scrollTop;
      if (top < contents.scrollTop || top > contents.scrollTop + contents.clientHeight - link.offsetHeight) {
        contents.scrollTop = top - contents.clientHeight / 3;
      }
    };
    let queued = false;
    addEventListener("scroll", () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; mark(); });
    }, { passive: true });
    mark();
  }
</script>
`;

writeFileSync(join(here, "guide.html"), page);
console.log(`Wrote training/guide.html with ${sections.length} sections.`);
