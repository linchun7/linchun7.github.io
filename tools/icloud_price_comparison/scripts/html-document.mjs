import { JSDOM, VirtualConsole } from 'jsdom';
import { jQueryFactory } from 'jquery/factory-slim';

// The updater reads an inert document only. Never opt into script execution
// or external resource loading, including for the archived Apple pages.
export function load(html) {
  const document = new JSDOM(html, { virtualConsole: new VirtualConsole() });
  const $ = jQueryFactory(document.window);
  $.root = () => $(document.window.document);
  $.html = () => document.serialize();
  $.close = () => document.window.close();
  return $;
}

export function readHTML(html, reader) {
  const $ = load(html);
  try {
    return reader($);
  } finally {
    $.close();
  }
}
