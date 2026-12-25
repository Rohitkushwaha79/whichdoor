// Small helpers for building the page. Everything goes through textContent, never innerHTML,
// so text from a job posting or the AI can't become markup.

type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child): child is Node | string => Boolean(child)));
  return node;
}

/** Finds an element that panel.html must contain. A missing one is a bug, so it fails loudly. */
export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`panel.html has no element with the ID "${id}"`);
  return node as T;
}

/** `url` must already have passed safeLink. */
export function outsideLink(url: string, className: string, ...children: Child[]): HTMLAnchorElement {
  const link = el("a", className, ...children);
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

/** Adds, moves and removes only what changed, so other items keep their focus and don't replay their animation. */
export function syncChildren(parent: HTMLElement, wanted: HTMLElement[]): void {
  const keep = new Set<Element>(wanted);
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  wanted.forEach((child, i) => {
    if (parent.children[i] !== child) parent.insertBefore(child, parent.children[i] ?? null);
  });
}

const announcements: string[] = [];
let announceTimer: ReturnType<typeof setTimeout> | undefined;

/** Tells screen readers about a change. Changes that arrive together are read as one message. */
export function announce(message: string): void {
  announcements.push(message);
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    byId("announcer").textContent = announcements.splice(0).slice(-3).join(" ");
  }, 600);
}
