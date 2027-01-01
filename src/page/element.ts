// The only way in which this page makes elements. What comes from a run gets in as text alone: nothing here, and nothing
// that uses this, reads HTML. The browser refuses it too, by the page's security policy.

type Child = Node | string | null;

interface Given {
  class?: string;
  title?: string;
  /** Attributes by their own names. Never one from a run besides those that are only read out, and values of a choice. */
  attributes?: Record<string, string>;
  onClick?: (event: MouseEvent) => void;
}

export function make<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, given: Given = {}, ...children: Child[]): HTMLElementTagNameMap[Tag] {
  const element = document.createElement(tag);
  if (given.class) element.className = given.class;
  if (given.title) element.title = given.title;
  for (const [name, value] of Object.entries(given.attributes ?? {})) element.setAttribute(name, value);
  if (given.onClick) element.addEventListener("click", given.onClick as EventListener);
  if (element instanceof HTMLButtonElement) element.type = "button";
  element.append(...children.filter((child) => child !== null));
  return element;
}

export function makeDrawing(tag: string, attributes: Record<string, string> = {}, ...children: Element[]): SVGElement {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}

/** Only if it is new: whoever selects something or listens to a screen reader isn't disturbed every second. */
export function setText(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

export const find = <Found extends HTMLElement = HTMLElement>(id: string): Found => document.getElementById(id) as Found;

export interface Row<Item> {
  element: HTMLElement;
  update(item: Item): void;
}

/** Keeps the element of each item for as long as the item is there, so that what has the focus keeps it. */
export class List<Item> {
  readonly #rows = new Map<number | string, Row<Item>>();

  constructor(
    private readonly root: HTMLElement,
    private readonly keyOf: (item: Item) => number | string,
    private readonly makeRow: (item: Item) => Row<Item>,
  ) {}

  show(items: readonly Item[]): void {
    const keys = new Set(items.map(this.keyOf));
    for (const [key, row] of this.#rows) {
      if (keys.has(key)) continue;
      row.element.remove();
      this.#rows.delete(key);
    }
    const focused = document.activeElement;
    items.forEach((item, i) => {
      const key = this.keyOf(item);
      const row = this.#rows.get(key) ?? this.makeRow(item);
      this.#rows.set(key, row);
      row.update(item);
      if (this.root.children[i] !== row.element) this.root.insertBefore(row.element, this.root.children[i] ?? null);
    });
    // Moving an element takes its focus away.
    if (focused instanceof HTMLElement && focused !== document.activeElement && this.root.contains(focused)) focused.focus();
  }
}
