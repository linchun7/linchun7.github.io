import { JSDOM, VirtualConsole } from 'jsdom';
import { jQueryFactory } from 'jquery/factory-slim';
import { createRequire } from 'node:module';

// jsdom 28 loads parse5 through require(). Keep that same loading path to
// avoid an ESM/require cycle on the supported minimum Node 22.12 runtime.
const { parse, serialize } = createRequire(import.meta.url)('parse5');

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

// Cheerio's HTML parser used scripting-enabled tokenization, so markup in
// <noscript> was never a price table or list. An inert browser DOM instead
// exposes those fallback elements. Parse only when there might be a fallback,
// remove actual noscript nodes from the scripting-enabled HTML tree, and keep
// script execution disabled throughout. Never use regex to match element bodies.
function withoutNoScriptMarkup(html) {
  if (typeof html !== 'string' || !/<noscript(?=[\t\n\f\r />])/i.test(html)) return html;
  const tree = parse(html, { scriptingEnabled: true });
  const pending = [tree];
  let removed = false;
  while (pending.length) {
    const node = pending.pop();
    if (node.content) pending.push(node.content); // HTML template content
    if (!node.childNodes) continue;
    node.childNodes = node.childNodes.filter((child) => {
      if (child.tagName === 'noscript' && child.namespaceURI === 'http://www.w3.org/1999/xhtml') {
        removed = true;
        return false;
      }
      pending.push(child);
      return true;
    });
  }
  return removed ? serialize(tree) : html;
}

export function readHTML(html, reader) {
  const $ = load(withoutNoScriptMarkup(html));
  try {
    return reader($);
  } finally {
    $.close();
  }
}
