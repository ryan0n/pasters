import { JSDOM } from 'jsdom';

// The modules under test read `document`/`window`/`localStorage` as globals,
// some at import time, so callers must set this up before importing them.
export function setupDom(html = '', { url = 'https://pasters.io/' } = {}) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.Event = dom.window.Event;
  globalThis.AbortController = dom.window.AbortController;
  globalThis.localStorage = dom.window.localStorage;

  // jsdom implements neither, and the modules call both.
  dom.window.Element.prototype.scrollIntoView = () => {};
  document.execCommand = () => false;

  return dom;
}

export const click = (dom, el) =>
  el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));

export const mousedown = (dom, el) =>
  el.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));

export const fire = (dom, el, type) =>
  el.dispatchEvent(new dom.window.Event(type, { bubbles: true }));

export const key = (dom, el, k) =>
  el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true }));

export const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
